// Server facet for `myroam.kanban`: serves the global `KanbanBoardKind` thing with live `SessionAccess`-scoped
// redaction, serves the session-scoped `KanbanAgentBridge` remote for authenticated Worker/Orchestrator tools,
// registers the native Inbox `KanbanApprovalRequest` type, persists all board state atomically in `KanbanBoardDoc`,
// and runs an owned background reconciliation/sync/dispatch/wakeup loop tied to the store's lifecycle.

import {
	type Admission,
	type AdmitSelf,
	allow,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	constant,
	defineFacet,
	deny,
	type EpochMs,
	epochNow,
	forbidden,
	int,
	invalid,
	method,
	obj,
	type PersonId,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	until,
	uuidv7,
	type Watchable,
	withAbortSignal,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	Gives,
	OwnerAccess,
	People,
	ServerRuntime,
	serveRequestTypes,
	SessionAccess,
	Things,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { measureTree } from "../tasks/domain/progress.ts";
import { pendingReviewCount } from "../tasks/domain/task.ts";
import {
	applyCreateApproval,
	applyInvalidateCardApprovals,
	computeEvidenceDigest,
	computeParamDigest,
	raiseNativeApproval,
	readNativeApprovalOutcome,
} from "./approvals.server.ts";
import {
	type AgentCardSummary,
	type BoardState,
	BoardState as BoardStateSchema,
	KanbanAgentBridge,
	KanbanApprovalRequest,
	KanbanBoardKind,
	formatCardNumber,
} from "./contract.ts";
import {
	type DispatchGuardResult,
	applyQueueDispatch,
	deliverDispatchViaSessionControl,
	runDispatchAttempt,
} from "./dispatch.server.ts";
import { applyIngest } from "./ingest.server.ts";
import {
	type EventCenterDeliveryEvent,
	runEventCenterPoller,
	toKanbanEventEnvelope,
	waitKanbanEventCenterChange,
	withKanbanEventCenterProvider,
} from "./integrations/event-center.server.ts";
import {
	applyBindGoal,
	applySyncGoalError,
	applySyncGoalTree,
	readSessionBusyState,
	readTasksGoal,
	redactBoardForReader,
	redactCardForReader,
	referencedSessionIds,
} from "./integrations/tasks.server.ts";
import { errorMessage } from "./messages.ts";
import { kanbanPlugin } from "./plugin.ts";
import { assertRunModeAllows } from "./policy.server.ts";
import { applyAcknowledgeWake, applyFailWake } from "./scheduler.server.ts";
import { type ApprovalValidationOutcome, reconcileBoard } from "./recovery.server.ts";
import {
	KanbanBoardDoc,
	KanbanDomainError,
	type TransitionMeta,
	addAudit,
	applyAcceptCard,
	applyArchiveCard,
	applyBatchArchive,
	applyCreateCard,
	applyDeleteCard,
	applyMoveCard,
	applyRemoveBinding,
	applyRestoreCard,
	applyReturnCard,
	applyUpdateCard,
	applyUpdateConfig,
	applyUpsertBinding,
	failDomain,
	requireCard,
} from "./store.server.ts";
import { applyWorkerReportBlocker, applyWorkerSubmitEvidence, runOrchestratorAction } from "./tools.ts";

const BACKGROUND_INTERVAL_MS = 2_000;
const WAKE_AUTHOR = { kind: "plugin" as const, plugin: kanbanPlugin.name, name: "Kanban" };

/** Internal local store exposing the single persisted `KanbanBoardDoc` and owning the background loop. */
const KanbanStore = kanbanPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		board: BoardStateSchema,
		replace: method(obj({ state: BoardStateSchema }), obj({ revision: int({ min: 0 }) })),
	},
});

function toChordError(error: unknown): unknown {
	if (!(error instanceof KanbanDomainError)) return error;
	const msg = errorMessage(error.code);
	if (
		error.code === "forbidden" ||
		error.code === "workerForbidden" ||
		error.code === "orchestratorCannotDelete" ||
		error.code === "orchestratorCannotClearReview" ||
		error.code === "sessionRevoked"
	) {
		return forbidden(error.message, { message: msg });
	}
	return invalid("args", error.message, { message: msg });
}

function actorFrom(caller: { readonly kind: string; readonly person?: string; readonly session?: string }): {
	readonly actor: string;
	readonly actorKind: TransitionMeta["actorKind"];
} {
	if (caller.kind === "person") {
		return { actor: `person:${caller.person ?? "unknown"}`, actorKind: "person" };
	}
	if (caller.kind === "agent" || caller.kind === "worker") {
		return { actor: `worker:${caller.session ?? "unknown"}`, actorKind: "worker" };
	}
	return { actor: "server", actorKind: "system" };
}

function clonePlain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function writeDraftState(draft: BoardState, next: BoardState): void {
	draft.revision = next.revision;
	draft.nextNumber = next.nextNumber;
	draft.config = next.config;
	draft.bindings = next.bindings;
	draft.cards = next.cards;
	draft.tombstones = next.tombstones;
	draft.tombstoneByCorrelation = next.tombstoneByCorrelation;
	draft.cardByCorrelation = next.cardByCorrelation;
	draft.seenEvents = next.seenEvents;
	draft.dispatches = next.dispatches;
	draft.approvals = next.approvals;
	draft.decisions = next.decisions;
	draft.audit = next.audit;
	draft.deadLetters = next.deadLetters;
	if (next.lease === undefined) delete (draft as { lease?: BoardState["lease"] }).lease;
	else draft.lease = next.lease;
}

async function resolveSessionTicks(
	ctx: Ctx<PiRoamPrincipal>,
	principal: PiRoamPrincipal | undefined,
	sessionId: SessionId,
): Promise<{ readonly allowed: boolean; readonly ticks: readonly string[] }> {
	if (principal === undefined || principal.kind === "server") {
		return { allowed: true, ticks: ["read", "send", "stop"] };
	}
	if (principal.kind === "worker") {
		return principal.session === sessionId
			? { allowed: true, ticks: ["read", "send", "stop"] }
			: { allowed: false, ticks: [] };
	}
	const access = await ctx.get(SessionAccess, { session: sessionId, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (answer === null || answer === undefined) return { allowed: false, ticks: [] };
		return { allowed: true, ticks: answer.ticks };
	} finally {
		access.release();
	}
}

async function assertSessionBindingAccess(
	ctx: Ctx<PiRoamPrincipal>,
	principal: PiRoamPrincipal | undefined,
	sessionId: SessionId,
	readOnly: boolean,
): Promise<void> {
	const access = await resolveSessionTicks(ctx, principal, sessionId);
	if (!access.allowed || !access.ticks.includes("read")) {
		throw toChordError(new KanbanDomainError("sessionRevoked", "No access to target session"));
	}
	if (!readOnly && !access.ticks.includes("send")) {
		throw toChordError(new KanbanDomainError("forbidden", "Send access is required for a writable binding"));
	}
}

/** Approval and automation policy belong to the Pi owner or an administrator of the board workspace. */
async function assertGovernanceAdmin(ctx: Ctx<PiRoamPrincipal>, workspace: WorkspaceId): Promise<void> {
	if (ctx.principal?.kind === "server") return;
	if (ctx.principal?.kind !== "person") {
		throw forbidden("Only an authorized administrator can change approval or orchestration governance");
	}
	const key = callerKey(ctx.principal);
	const owner = await ctx.get(OwnerAccess, { callerKey: key });
	let isOwner = false;
	try {
		isOwner = owner.owner.value === true;
	} finally {
		owner.release();
	}
	if (isOwner) return;
	const gives = await ctx.get(Gives, { workspace, callerKey: key });
	try {
		const isAdmin = Object.values(gives.answers.value).some(
			(answer) => answer.kind === "pi.things.workspace" && answer.ticks.includes("share"),
		);
		if (!isAdmin) {
			throw forbidden("Only an authorized administrator can change approval or orchestration governance");
		}
	} finally {
		gives.release();
	}
}

async function verifyPersonExists(ctx: Ctx<PiRoamPrincipal>, personId: string): Promise<PersonId> {
	const people = await ctx.get(People, {});
	try {
		const found = await people.named({ person: personId as PersonId }, ctx);
		if (found === null) {
			throw toChordError(new KanbanDomainError("forbidden", "Designated approver person does not exist"));
		}
		return found.person;
	} finally {
		people.release();
	}
}

async function verifyApproverAccess(
	ctx: Ctx<PiRoamPrincipal>,
	personId: PersonId,
	sessionId: SessionId | undefined,
): Promise<boolean> {
	const people = await ctx.get(People, {});
	try {
		const found = await people.named({ person: personId }, ctx);
		if (found === null) return false;
	} finally {
		people.release();
	}
	if (sessionId === undefined) return true;
	const access = await resolveSessionTicks(ctx, { kind: "person", person: personId, name: "" }, sessionId);
	return access.allowed && access.ticks.includes("read");
}

async function validateLiveTasksForApproval(
	root: Ctx<PiRoamPrincipal>,
	state: BoardState,
	approvalId: string,
): Promise<ApprovalValidationOutcome> {
	const approval = state.approvals[approvalId];
	if (approval === undefined) return { kind: "invalidate", reason: "Approval record missing" };
	const card = state.cards[approval.cardId];
	if (card === undefined || card.archived !== undefined) {
		return { kind: "invalidate", reason: "Card removed or archived" };
	}
	if (approval.approverPersonId !== undefined) {
		const boundSession = card.binding?.sessionId ?? card.workerSessionId;
		const stillAllowed = await verifyApproverAccess(root, approval.approverPersonId as PersonId, boundSession);
		if (!stillAllowed) {
			return { kind: "invalidate", reason: "Designated approver access revoked" };
		}
	}
	if (approval.dispatchId !== undefined && card.activeDispatchId !== approval.dispatchId) {
		return { kind: "invalidate", reason: "Dispatch changed since approval request" };
	}
	if (approval.goalId !== undefined && card.binding?.goalId !== approval.goalId) {
		return { kind: "invalidate", reason: "Bound Goal changed since approval request" };
	}
	if (approval.evidenceDigest !== undefined && computeEvidenceDigest(card.evidence) !== approval.evidenceDigest) {
		return { kind: "invalidate", reason: "Card evidence changed since approval request" };
	}
	const needsTasksCheck =
		approval.goalId !== undefined ||
		(card.binding?.status === "active" && (approval.action === "accept" || approval.action === "transition_done"));
	if (!needsTasksCheck) return { kind: "ok" };
	if (card.binding === undefined || card.binding.status !== "active") {
		return { kind: "invalidate", reason: "Tasks Goal binding is no longer active" };
	}
	try {
		const { tree } = await readTasksGoal(root, card.binding.sessionId, card.binding.goalId);
		const measure = measureTree(tree);
		const waiting = pendingReviewCount(tree.tasks);
		if (waiting > 0) {
			return { kind: "invalidate", reason: "Tasks human sign-off (requiresReview) is pending" };
		}
		if (measure.total === 0 || measure.completed !== measure.total) {
			return { kind: "invalidate", reason: `Tasks Goal is incomplete (${measure.percent}%)` };
		}
		if (approval.goalRevision !== undefined && tree.revision !== approval.goalRevision) {
			return { kind: "invalidate", reason: "Tasks Goal revision changed since approval request" };
		}
		return { kind: "ok" };
	} catch {
		return { kind: "defer", reason: "Tasks Goal could not be re-read" };
	}
}

async function assertLiveTasksReadyForDone(
	ctx: Ctx<PiRoamPrincipal>,
	store: {
		readonly board: { readonly value: unknown };
		readonly replace: (args: { readonly state: BoardState }, ctx: Context) => Promise<unknown>;
	},
	serialize: <T>(work: () => Promise<T>) => Promise<T>,
	cardId: string,
	meta: TransitionMeta,
): Promise<void> {
	const current = clonePlain(store.board.value as BoardState);
	const card = current.cards[cardId];
	if (card === undefined || card.binding?.status !== "active") return;
	let tree: Awaited<ReturnType<typeof readTasksGoal>>["tree"];
	try {
		({ tree } = await readTasksGoal(ctx, card.binding.sessionId, card.binding.goalId));
	} catch (error) {
		throw toChordError(
			new KanbanDomainError(
				"syncErrorBlocksAccept",
				error instanceof Error ? error.message : "Tasks Goal could not be read",
			),
		);
	}
	const measure = measureTree(tree);
	const waiting = pendingReviewCount(tree.tasks);
	if (waiting > 0 || measure.total === 0 || measure.completed !== measure.total) {
		const reason =
			waiting > 0
				? "Tasks human sign-off (requiresReview) is still pending"
				: `Tasks Goal is not 100% complete (${measure.percent}%)`;
		await serialize(async () => {
			const latest = clonePlain(store.board.value as BoardState);
			const synced = applySyncGoalTree(latest, cardId, tree, meta).state;
			const inv = applyInvalidateCardApprovals(synced, cardId, reason, meta).state;
			await store.replace({ state: inv }, ctx);
		});
		throw toChordError(new KanbanDomainError("approvalInvalid", reason));
	}
}

async function evaluateDispatchGuard(
	root: Ctx<PiRoamPrincipal>,
	state: BoardState,
	dispatch: {
		readonly sessionId: SessionId;
		readonly projectId: string;
		readonly cardId: string;
		readonly bindingGen?: number;
		readonly authorizedBy?: string;
		readonly readOnly?: boolean;
		readonly auto?: boolean;
	},
): Promise<DispatchGuardResult> {
	const binding = state.bindings[dispatch.projectId];
	const card = state.cards[dispatch.cardId];
	if (dispatch.authorizedBy === undefined || dispatch.bindingGen === undefined) {
		return { kind: "cancel", reason: "Missing historical authorization record" };
	}
	if (
		binding === undefined ||
		!binding.authorized ||
		binding.readOnly ||
		dispatch.readOnly === true ||
		binding.projectId !== dispatch.projectId ||
		binding.sessionId !== dispatch.sessionId ||
		binding.bindingGen !== dispatch.bindingGen ||
		binding.authorizedBy !== dispatch.authorizedBy
	) {
		return { kind: "cancel", reason: "Binding revoked or changed" };
	}
	if (dispatch.auto === true && state.config.runMode !== "limited") {
		return { kind: "cancel", reason: "Run mode downgraded; automatic dispatch refused" };
	}
	if (dispatch.auto === true && card?.source === "event_center") {
		return {
			kind: "cancel",
			reason: "External event auto-dispatch is disabled until Worker tool isolation can be verified",
		};
	}
	if (dispatch.authorizedBy.startsWith("person:")) {
		const authorizerId = dispatch.authorizedBy.slice("person:".length) as PersonId;
		const access = await resolveSessionTicks(
			root,
			{ kind: "person", person: authorizerId, name: "" },
			dispatch.sessionId,
		);
		if (!access.allowed || !access.ticks.includes("send")) {
			return { kind: "cancel", reason: "Original authorizer lost send access" };
		}
	}
	try {
		const busy = await readSessionBusyState(root, dispatch.sessionId, card?.binding?.goalId);
		if (busy.busy) return { kind: "defer", reason: busy.reason ?? "sessionBusy" };
		return undefined;
	} catch {
		return { kind: "cancel", reason: "Target session unavailable" };
	}
}

async function resolvePiWorkspace(ctx: Ctx<PiRoamPrincipal>, fallback?: WorkspaceId): Promise<WorkspaceId> {
	if (fallback !== undefined) return fallback;
	const things = await ctx.get(Things, {});
	try {
		return (await things.pi({}, ctx)) as WorkspaceId;
	} finally {
		things.release();
	}
}

function summarizeCardForOrchestrator(board: BoardState, cardId: string): AgentCardSummary {
	const card = board.cards[cardId]!;
	return {
		id: card.id,
		number: card.number,
		stage: card.stage,
		version: card.version,
		title: card.title,
		...(card.projectId === undefined ? {} : { projectId: card.projectId }),
		...(card.repoId === undefined ? {} : { repoId: card.repoId }),
		priority: card.priority,
		unassigned: card.flags.unassigned,
		queued: card.flags.queued,
		paused: card.flags.paused,
		awaitingApproval: card.flags.awaitingApproval,
		deliveryFailed: card.flags.deliveryFailed,
		...(card.flags.blockedReason === undefined ? {} : { blockedReason: card.flags.blockedReason }),
		...(card.flags.syncError === undefined ? {} : { syncError: card.flags.syncError }),
		...(card.goalSummary === undefined
			? {}
			: {
					goalId: card.goalSummary.goalId,
					percent: card.goalSummary.percent,
					waitingReview: card.goalSummary.waitingReview,
				}),
		evidenceCount: card.evidence.filter((item) => !item.stale).length,
	};
}

function admitAgentBridge(
	{ session }: { readonly session: SessionId },
	principal: PiRoamPrincipal,
	_self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	switch (principal.kind) {
		case "server":
			return constant(allow({}));
		case "worker":
			return constant(
				principal.session === session
					? allow({})
					: deny("myroam.kanban: a worker reaches only its own session bridge"),
			);
		case "person":
			return constant(deny("myroam.kanban: agent bridge is restricted to worker sessions and server"));
	}
}

export default defineFacet((host, self) => {
	serveRequestTypes(self, [KanbanApprovalRequest]);

	// Serialize mutations against the persisted document without losing concurrent updates.
	let queue: Promise<unknown> = Promise.resolve();
	const serialize = <T>(work: () => Promise<T>): Promise<T> => {
		const run = queue.then(work, work);
		queue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	};

	let boardWorkspace: WorkspaceId | undefined;
	let loopTrigger: (() => void) | undefined;
	let lastSourceIdsKey: string | undefined;
	const sourceWaiters = new Set<() => void>();

	const notifySourcesChanged = () => {
		for (const wake of [...sourceWaiters]) {
			sourceWaiters.delete(wake);
			wake();
		}
	};

	const waitForSourcesChange = (signal: AbortSignal) =>
		new Promise<void>((resolve) => {
			if (signal.aborted) return resolve();
			const done = () => {
				sourceWaiters.delete(done);
				signal.removeEventListener("abort", done);
				resolve();
			};
			sourceWaiters.add(done);
			signal.addEventListener("abort", done, { once: true });
		});

	const triggerBackground = () => {
		loopTrigger?.();
	};

	host.serve(KanbanStore, (_params, storeSelf) => {
		const doc = storeSelf.document(KanbanBoardDoc);
		const runtime = storeSelf.registry(ServerRuntime);

		const readState = () => clonePlain(doc.value as BoardState);
		const writeState = (state: BoardState, ctx: Context) => {
			const nextKey = JSON.stringify(state.config.eventCenterSourceIds ?? []);
			const changedSources = lastSourceIdsKey !== undefined && lastSourceIdsKey !== nextKey;
			lastSourceIdsKey = nextKey;
			return doc
				.change((draft) => {
					writeDraftState(draft as BoardState, state);
					return { revision: state.revision };
				}, ctx)
				.then((res) => {
					if (changedSources) notifySourcesChanged();
					return res;
				});
		};

		const dispatchGuard = (
			root: Ctx<PiRoamPrincipal>,
			state: BoardState,
			dispatch: {
				readonly sessionId: SessionId;
				readonly projectId: string;
				readonly cardId: string;
				readonly bindingGen?: number;
				readonly authorizedBy?: string;
				readonly readOnly?: boolean;
				readonly auto?: boolean;
			},
		): Promise<DispatchGuardResult> => evaluateDispatchGuard(root, state, dispatch);

		const syncGoalsInternal = (root: Ctx<PiRoamPrincipal>, signal: AbortSignal): Promise<number> =>
			serialize(async () => {
				if (signal.aborted) return 0;
				const snapshotState = readState();
				let synced = 0;
				let working = snapshotState;
				const meta: TransitionMeta = {
					now: epochNow(),
					actor: "tasks-sync",
					actorKind: "system",
					newId: () => uuidv7(),
				};
				for (const card of Object.values(snapshotState.cards)) {
					if (signal.aborted) break;
					if (card.archived !== undefined || card.binding?.status !== "active") continue;
					const binding = card.projectId ? snapshotState.bindings[card.projectId] : undefined;
					if (
						binding === undefined ||
						!binding.authorized ||
						binding.sessionId !== card.binding.sessionId ||
						(card.binding.bindingGen !== undefined && binding.bindingGen !== card.binding.bindingGen) ||
						(card.activeDispatchId !== undefined && card.activeDispatchId !== card.binding.dispatchId)
					) {
						working = applySyncGoalError(working, card.id, "Binding revoked or superseded", meta).state;
						continue;
					}
					try {
						const { tree } = await readTasksGoal(root, card.binding.sessionId, card.binding.goalId);
						working = applySyncGoalTree(working, card.id, tree, meta).state;
						synced++;
					} catch (error) {
						const reason = error instanceof Error ? error.message : String(error);
						working = applySyncGoalError(working, card.id, reason, meta).state;
					}
				}
				if (!signal.aborted && working !== snapshotState) {
					await writeState(working, root);
				}
				return synced;
			});

		const reconcileInternal = (root: Ctx<PiRoamPrincipal>, signal: AbortSignal) =>
			serialize(async () => {
				if (signal.aborted) return { approvalsConsumed: 0, dispatchesRetried: 0, autoArchived: 0 };
				const snapshotState = readState();
				const outcome = await reconcileBoard(
					snapshotState,
					{
						sendDispatch: (dispatch) => deliverDispatchViaSessionControl(root, dispatch),
						guardDispatch: (state, dispatch) => dispatchGuard(root, state, dispatch),
						readApprovalOutcome: (requestId) => readNativeApprovalOutcome(root, requestId),
						validateApproval: (state, approvalId) => validateLiveTasksForApproval(root, state, approvalId),
					},
					{ now: epochNow(), actor: "recovery", actorKind: "system", newId: () => uuidv7() },
				);
				if (!signal.aborted && outcome.state !== snapshotState) {
					await writeState(outcome.state, root);
				}
				return outcome;
			});

		const wakeOrchestratorInternal = async (root: Ctx<PiRoamPrincipal>, signal: AbortSignal) => {
			if (signal.aborted) return;
			const current = readState();
			const orchestratorId = current.config.orchestratorSessionId;
			const lease = current.lease;
			const now = epochNow();
			if (
				current.config.runMode === "manual" ||
				current.config.paused ||
				current.config.dailyBudgetExhausted ||
				orchestratorId === undefined ||
				lease?.pendingWake !== true ||
				(lease.wakeNextAttemptAt !== undefined && lease.wakeNextAttemptAt > now)
			) {
				return;
			}
			const targetVersion = lease.wakeVersion ?? 0;
			const ackedVersion = lease.ackedWakeVersion ?? 0;
			if (targetVersion > 0 && ackedVersion >= targetVersion) return;
			const reason = lease.wakeReason ?? "board.updated";
			try {
				const control = await root.get(SessionControl, { session: orchestratorId });
				try {
					await control.send(
						{
							text: `Kanban update (wake v${targetVersion}, reason: ${reason}). Review backlog/review/blocked items using your Kanban Orchestrator tools.`,
							author: WAKE_AUTHOR,
							requestId: `kanban-wake:v${targetVersion}:${orchestratorId}`,
							whenBusy: "followUp",
						},
						root,
					);
				} finally {
					control.release();
				}
				await serialize(async () => {
					if (signal.aborted) return;
					const acked = applyAcknowledgeWake(readState(), targetVersion, epochNow());
					await writeState(acked, root);
				});
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				await serialize(async () => {
					if (signal.aborted) return;
					const failed = addAudit(
						applyFailWake(readState(), msg, epochNow()),
						{ now: epochNow(), actor: "scheduler", actorKind: "system", newId: () => uuidv7() },
						"orchestrator.wake_failed",
						msg,
						"failed",
					);
					await writeState(failed, root);
				});
			}
		};

		const eventCenterSources = () => serialize(async () => [...(readState().config.eventCenterSourceIds ?? [])]);

		const commitEventCenterDelivery = (root: Ctx<PiRoamPrincipal>, event: EventCenterDeliveryEvent) =>
			serialize(async () => {
				if (root.abortSignal?.aborted) return { acked: false, reason: "cancelled" };
				const current = readState();
				if (!(current.config.eventCenterSourceIds ?? []).includes(event.source_id)) {
					return { acked: false, reason: "source_not_authorized" };
				}
				const result = applyIngest(current, toKanbanEventEnvelope(event), {
					now: epochNow(),
					actor: "event-center",
					actorKind: "system",
					newId: () => uuidv7(),
				});
				if (result.state !== current) await writeState(result.state, root);
				return { acked: result.acked, ...(result.acked ? {} : { reason: "kanban_ingest_refused" }) };
			});

		// Lifecycle-owned background loop: starts when KanbanStore opens and stops cleanly on close/reload.
		storeSelf.open(
			async () => {
				const controller = new AbortController();
				let ticking = false;
				let dirty = false;
				let inFlight: Promise<void> | undefined;

				const runOnce = () => {
					if (controller.signal.aborted) return;
					if (ticking) {
						dirty = true;
						return;
					}
					ticking = true;
					inFlight = (async () => {
						do {
							dirty = false;
							if (controller.signal.aborted) break;
							try {
								await runtime.value.host.root(async (root) => {
									await syncGoalsInternal(root, controller.signal);
									await reconcileInternal(root, controller.signal);
									await wakeOrchestratorInternal(root, controller.signal);
								}, BACKGROUND_CONTEXT);
							} catch {
								// Shutdown or transient runtime failure; next tick retries cleanly.
							}
						} while (dirty && !controller.signal.aborted);
						ticking = false;
					})();
				};

				lastSourceIdsKey = JSON.stringify(readState().config.eventCenterSourceIds ?? []);
				const timer = setInterval(runOnce, BACKGROUND_INTERVAL_MS);
				timer.unref?.();
				loopTrigger = runOnce;
				const providerLoop = runEventCenterPoller({
					signal: controller.signal,
					getSources: eventCenterSources,
					waitForSourcesChange,
					waitForChange: (after, signal) =>
						runtime.value.host.root(
							(root) => waitKanbanEventCenterChange(root, after),
							withAbortSignal(signal, BACKGROUND_CONTEXT),
						),
					withProvider: (work) =>
						runtime.value.host.root(
							(root) => withKanbanEventCenterProvider(root, work),
							withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
						),
					commit: (event) =>
						runtime.value.host.root(
							(root) => commitEventCenterDelivery(root, event),
							withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
						),
				}).catch(() => undefined);
				return {
					stop: async () => {
						loopTrigger = undefined;
						clearInterval(timer);
						controller.abort();
						if (inFlight !== undefined) {
							await inFlight.catch(() => undefined);
						}
						await providerLoop;
					},
				};
			},
			async (handle) => {
				await handle.stop();
			},
		);

		return {
			board: doc,
			replace: async ({ state }, ctx) => writeState(state, ctx),
		};
	});

	/** Shared dispatch helper running on server root with live `SessionAccess` and `TasksBoard` busy guards. */
	const runBackgroundDispatch = (
		store: Reference<typeof KanbanStore>,
		runtime: typeof ServerRuntime extends { readonly "~V"?: infer _ }
			? never
			: {
					readonly value: {
						readonly host: {
							root: <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>, context: Context) => Promise<T>;
						};
					};
				},
		dispatchId: string,
	) => {
		void serialize(() =>
			runtime.value.host.root(async (root) => {
				const current = clonePlain(store.board.value as BoardState);
				const next = await runDispatchAttempt(
					current,
					dispatchId,
					(dispatch) => deliverDispatchViaSessionControl(root, dispatch),
					{ now: epochNow(), actor: "scheduler", actorKind: "system", newId: () => uuidv7() },
					(state, dispatch) => evaluateDispatchGuard(root, state, dispatch),
				);
				if (next.state !== current) {
					await store.replace({ state: next.state }, root);
				}
			}, BACKGROUND_CONTEXT),
		);
	};

	const raiseAndRecordApproval = async (
		ctx: Ctx<PiRoamPrincipal>,
		runtime: {
			readonly value: {
				readonly host: {
					root: <T>(fn: (root: Ctx<PiRoamPrincipal>) => Promise<T>, context: Context) => Promise<T>;
				};
			};
		},
		store: Reference<typeof KanbanStore>,
		workspace: WorkspaceId,
		input: {
			readonly cardId: string;
			readonly action: "accept" | "transition_done" | "high_risk";
			readonly target?: string;
			readonly approver?: string;
			readonly plan: string;
			readonly risk: string;
			readonly alternative: string;
			readonly recommendation: string;
			readonly ttlMs?: number;
		},
		meta: TransitionMeta,
	) => {
		const snapshot = clonePlain(store.board.value as BoardState);
		const card = requireCard(snapshot, input.cardId);
		if (card.archived !== undefined) throw toChordError(new KanbanDomainError("cardArchived", "Card is archived"));
		const target = input.target?.trim() || card.projectId || formatCardNumber(card.number);
		const isAiCaller = meta.actorKind === "ai" || meta.actorKind === "worker";
		if (isAiCaller && input.approver !== undefined) {
			throw toChordError(new KanbanDomainError("forbidden", "AI callers cannot specify a substitute approver"));
		}
		const configuredPersonId = snapshot.config.approverPersonId?.trim();
		const approvalId = meta.newId();
		const now = meta.now as EpochMs;
		const expiresAt = (meta.now + (input.ttlMs ?? 24 * 60 * 60 * 1000)) as EpochMs;

		const prepared = await runtime.value.host.root(async (root) => {
			let approverPersonId: PersonId | undefined;
			if (isAiCaller) {
				if (!configuredPersonId) {
					throw toChordError(
						new KanbanDomainError(
							"approvalRequired",
							"Configure approverPersonId in Board Settings before AI can request approvals",
						),
					);
				}
				approverPersonId = await verifyPersonExists(root, configuredPersonId);
			} else if (configuredPersonId) {
				approverPersonId = await verifyPersonExists(root, configuredPersonId);
			} else if (meta.actorKind === "person" && meta.actor.startsWith("person:")) {
				approverPersonId = await verifyPersonExists(root, meta.actor.slice("person:".length));
			}
			if (approverPersonId === undefined) {
				throw toChordError(
					new KanbanDomainError("approvalRequired", "No valid designated approver person is configured"),
				);
			}
			const boundSession = card.binding?.sessionId ?? card.workerSessionId;
			if (!(await verifyApproverAccess(root, approverPersonId, boundSession))) {
				throw toChordError(
					new KanbanDomainError("forbidden", "Designated approver lacks access to the target session"),
				);
			}
			const approver = `person:${approverPersonId}`;
			let goalRevision = card.goalSummary?.syncVersion;
			if (card.binding?.status === "active") {
				try {
					const { tree } = await readTasksGoal(root, card.binding.sessionId, card.binding.goalId);
					const measure = measureTree(tree);
					const waiting = pendingReviewCount(tree.tasks);
					goalRevision = tree.revision;
					if (
						(input.action === "accept" || input.action === "transition_done") &&
						(waiting > 0 || measure.total === 0 || measure.completed !== measure.total)
					) {
						throw toChordError(
							new KanbanDomainError(
								"approvalInvalid",
								waiting > 0
									? "Tasks human sign-off (requiresReview) is pending"
									: `Tasks Goal is not 100% complete (${measure.percent}%)`,
							),
						);
					}
				} catch (error) {
					if (error instanceof KanbanDomainError || (error && typeof error === "object" && "code" in error)) {
						throw error;
					}
					throw toChordError(new KanbanDomainError("syncErrorBlocksAccept", "Tasks Goal could not be read"));
				}
			}
			const evidenceDigest = computeEvidenceDigest(card.evidence);
			const paramDigest = computeParamDigest({
				action: input.action,
				cardId: card.id,
				cardVersion: card.version,
				dispatchId: card.activeDispatchId ?? null,
				goalId: card.binding?.goalId ?? null,
				goalRevision: goalRevision ?? null,
				evidenceDigest,
				target,
				plan: input.plan,
			});
			// Check duplicate rejection before raising a native Inbox prompt.
			for (const existing of Object.values(snapshot.approvals)) {
				if (
					existing.cardId === card.id &&
					existing.paramDigest === paramDigest &&
					existing.action === input.action &&
					(existing.status === "pending" || existing.status === "rejected")
				) {
					throw toChordError(
						new KanbanDomainError("approvalInvalid", "Identical approval request already pending or rejected"),
					);
				}
			}
			const requestId = await raiseNativeApproval(
				root,
				workspace,
				{
					id: approvalId,
					requestId: "",
					cardId: card.id,
					cardVersion: card.version,
					action: input.action,
					paramDigest,
					target,
					approver,
					approverPersonId,
					plan: input.plan,
					risk: input.risk,
					alternative: input.alternative,
					recommendation: input.recommendation,
					status: "pending",
					createdAt: now,
					expiresAt,
				},
				card.number,
				card.title,
				[approverPersonId],
			);
			return { approverPersonId, approver, goalRevision, evidenceDigest, paramDigest, requestId };
		}, ctx);
		return serialize(async () => {
			const current = clonePlain(store.board.value as BoardState);
			let res: ReturnType<typeof applyCreateApproval>;
			try {
				res = applyCreateApproval(
					current,
					{
						id: approvalId,
						cardId: card.id,
						expectedCardVersion: card.version,
						dispatchId: card.activeDispatchId,
						goalId: card.binding?.goalId,
						goalRevision: prepared.goalRevision,
						evidenceDigest: prepared.evidenceDigest,
						action: input.action,
						paramDigest: prepared.paramDigest,
						target,
						approver: prepared.approver,
						approverPersonId: prepared.approverPersonId,
						plan: input.plan,
						risk: input.risk,
						alternative: input.alternative,
						recommendation: input.recommendation,
						requestId: prepared.requestId,
						ttlMs: input.ttlMs,
					},
					meta,
				);
			} catch (error) {
				throw toChordError(error);
			}
			await store.replace({ state: res.state }, ctx);
			return res.approval;
		});
	};

	// Serve session-scoped Worker and Orchestrator bridge (never exposed to people or other sessions' workers).
	host.serve(
		KanbanAgentBridge,
		({ session }, _principal, _admitted, bridgeSelf) => {
			const store = bridgeSelf.get(KanbanStore, {});
			const runtime = bridgeSelf.registry(ServerRuntime);

			const isOrchestrator = bridgeSelf.derive(
				[store.board],
				([value]) =>
					(value as BoardState).config.orchestratorSessionId === session &&
					(value as BoardState).config.runMode !== "manual",
			);

			const assertOrchestrator = (state: BoardState, requireAutoActive = true): void => {
				if (state.config.orchestratorSessionId !== session) {
					failDomain("forbidden", "myroam.kanban: caller is not the configured Orchestrator session");
				}
				if (state.config.runMode === "manual") {
					failDomain("paused", "myroam.kanban: Orchestrator tools are disabled in manual mode");
				}
				if (requireAutoActive && (state.config.paused || state.config.dailyBudgetExhausted)) {
					failDomain("paused", "myroam.kanban: Orchestrator scheduling is paused or over budget");
				}
			};

			const workerMeta = (): TransitionMeta => ({
				now: epochNow(),
				actor: `worker:${session}`,
				actorKind: "worker",
				newId: () => uuidv7(),
			});

			const orchestratorMeta = (): TransitionMeta => ({
				now: epochNow(),
				actor: `orchestrator:${session}`,
				actorKind: "ai",
				newId: () => uuidv7(),
			});

			return {
				isOrchestrator,
				bindGoal: async (args, ctx) => {
					// Verify the Goal actually exists in this Worker session's TasksBoard before binding.
					try {
						await runtime.value.host.root((root) => readTasksGoal(root, session, args.goalId), ctx);
					} catch {
						throw toChordError(
							new KanbanDomainError("goalMismatch", "Reported Goal does not exist in this session's TasksBoard"),
						);
					}
					return serialize(async () => {
						const current = clonePlain(store.board.value as BoardState);
						let res: ReturnType<typeof applyBindGoal>;
						try {
							res = applyBindGoal(
								current,
								{ ...args, sessionId: session, callerSessionId: session },
								workerMeta(),
							);
						} catch (error) {
							throw toChordError(error);
						}
						if (res.state !== current) await store.replace({ state: res.state }, ctx);
						triggerBackground();
						return { card: res.card, duplicate: res.duplicate };
					});
				},
				reportEvidence: (args, ctx) =>
					serialize(async () => {
						const current = clonePlain(store.board.value as BoardState);
						let res: ReturnType<typeof applyWorkerSubmitEvidence>;
						try {
							res = applyWorkerSubmitEvidence(current, { ...args, callerSessionId: session }, workerMeta());
						} catch (error) {
							throw toChordError(error);
						}
						await store.replace({ state: res.state }, ctx);
						return res.card;
					}),
				reportBlocker: (args, ctx) =>
					serialize(async () => {
						const current = clonePlain(store.board.value as BoardState);
						let res: ReturnType<typeof applyWorkerReportBlocker>;
						try {
							res = applyWorkerReportBlocker(current, { ...args, callerSessionId: session }, workerMeta());
						} catch (error) {
							throw toChordError(error);
						}
						await store.replace({ state: res.state }, ctx);
						return res.card;
					}),
				listCards: async (args, _ctx) => {
					const current = clonePlain(store.board.value as BoardState);
					try {
						assertOrchestrator(current, false);
					} catch (error) {
						throw toChordError(error);
					}
					const cards = Object.values(current.cards)
						.filter(
							(card) => card.archived === undefined && (args.stage === undefined || card.stage === args.stage),
						)
						.sort((a, b) => a.order - b.order || a.number - b.number)
						.map((card) => summarizeCardForOrchestrator(current, card.id));
					return { cards };
				},
				orchestratorAction: async (args, ctx) => {
					const current = clonePlain(store.board.value as BoardState);
					try {
						assertOrchestrator(current, true);
						assertRunModeAllows(current.config.runMode, args.kind, current.config.allowedAutoActions);
					} catch (error) {
						throw toChordError(error);
					}
					const meta = orchestratorMeta();
					if (args.kind === "dispatch") {
						const card = current.cards[args.cardId];
						const binding = card?.projectId ? current.bindings[card.projectId] : undefined;
						if (binding !== undefined && binding.authorized) {
							await runtime.value.host.root(async (root) => {
								if (binding.authorizedBy?.startsWith("person:")) {
									const authorizerId = binding.authorizedBy.slice("person:".length) as PersonId;
									const authAccess = await resolveSessionTicks(
										root,
										{ kind: "person", person: authorizerId, name: "" },
										binding.sessionId,
									);
									if (!authAccess.allowed || !authAccess.ticks.includes("send")) {
										throw toChordError(
											new KanbanDomainError("sessionRevoked", "Original authorizer lost send access"),
										);
									}
								}
								const busy = await readSessionBusyState(root, binding.sessionId, card?.binding?.goalId);
								if (busy.busy) {
									throw toChordError(
										new KanbanDomainError("sessionBusy", `Target session busy: ${busy.reason ?? "busy"}`),
									);
								}
							}, ctx);
						}
						const queued = await serialize(async () => {
							const latest = clonePlain(store.board.value as BoardState);
							assertOrchestrator(latest, true);
							assertRunModeAllows(latest.config.runMode, "dispatch", latest.config.allowedAutoActions);
							let res: ReturnType<typeof applyQueueDispatch>;
							try {
								res = applyQueueDispatch(
									latest,
									{
										cardId: args.cardId,
										expectedVersion: args.expectedVersion,
										prompt: args.prompt,
										autoDispatch: true,
									},
									meta,
								);
							} catch (error) {
								throw toChordError(error);
							}
							await store.replace({ state: res.state }, ctx);
							return res.dispatch;
						});
						runBackgroundDispatch(store, runtime, queued.dispatchId);
						return {
							ok: true,
							cardId: args.cardId,
							summary: `Queued dispatch ${queued.dispatchId}`,
							dispatchId: queued.dispatchId,
						};
					}
					if (args.kind === "request_approval") {
						const workspace = await resolvePiWorkspace(ctx, boardWorkspace);
						const approval = await raiseAndRecordApproval(ctx, runtime, store, workspace, args, meta);
						return {
							ok: true,
							cardId: args.cardId,
							summary: `Raised approval ${approval.id}`,
							approvalId: approval.id,
						};
					}
					return serialize(async () => {
						if (args.kind === "accept") {
							// Already inside the board mutation queue: re-read live Tasks and reject before any write.
							await runtime.value.host.root(
								(root) =>
									assertLiveTasksReadyForDone(root, store, (work) => work(), args.cardId, orchestratorMeta()),
								ctx,
							);
						}
						const latest = clonePlain(store.board.value as BoardState);
						let res: ReturnType<typeof runOrchestratorAction>;
						try {
							assertOrchestrator(latest, true);
							assertRunModeAllows(latest.config.runMode, args.kind, latest.config.allowedAutoActions);
							res = runOrchestratorAction(latest, args, meta);
						} catch (error) {
							throw toChordError(error);
						}
						await store.replace({ state: res.state }, ctx);
						return { ok: true, cardId: args.cardId, summary: `Applied ${args.kind}` };
					});
				},
			};
		},
		{ admit: admitAgentBridge },
	);

	thingServer(host, KanbanBoardKind, {
		implement: ({ caller, workspace, self: thingSelf }) => {
			boardWorkspace = workspace;
			const store = thingSelf.get(KanbanStore, {});
			const runtime = thingSelf.registry(ServerRuntime);
			const who = actorFrom(caller);
			const makeMeta = (): TransitionMeta => ({
				now: epochNow(),
				actor: who.actor,
				actorKind: who.actorKind,
				newId: () => uuidv7(),
			});

			const mutate = <T>(
				ctx: Ctx<PiRoamPrincipal>,
				fn: (current: BoardState, meta: TransitionMeta) => { readonly state: BoardState; readonly result: T },
			): Promise<T> =>
				serialize(async () => {
					const current = clonePlain(store.board.value as BoardState);
					let out: { readonly state: BoardState; readonly result: T };
					try {
						out = fn(current, makeMeta());
					} catch (error) {
						throw toChordError(error);
					}
					if (out.state !== current) {
						await store.replace({ state: out.state }, ctx);
					}
					return out.result;
				});

			// Live per-caller redacted board watchable: watches both `store.board` and every referenced `SessionAccess`
			// so revocation drops private Worker/Goal/evidence/binding/dispatch fields immediately.
			const callerPrincipal: PiRoamPrincipal =
				caller.kind === "person"
					? { kind: "person", person: caller.person, name: "" }
					: caller.kind === "agent"
						? { kind: "worker", session: caller.session }
						: { kind: "server" };

			const redactedBoard: Watchable<BoardState> =
				callerPrincipal.kind === "server"
					? store.board
					: thingSelf.follow(async (observer, attachCtx) => {
							const controller = new AbortController();
							const accessible = new Set<SessionId>();
							const sessionWatches = new Map<SessionId, AbortController>();
							let latestBoard = clonePlain(store.board.value as BoardState);

							const publish = () => {
								if (controller.signal.aborted) return;
								const redacted = redactBoardForReader(latestBoard, accessible);
								observer.advance(
									{ kind: "value", value: redacted, ops: [["r", redacted]], retired: false },
									BACKGROUND_CONTEXT,
								);
							};

							const watchSession = (sid: SessionId, key: ReturnType<typeof callerKey>): Promise<void> =>
								new Promise<void>((resolveReady) => {
									const sessionAbort = new AbortController();
									const sessionCtx = withAbortSignal(sessionAbort.signal, BACKGROUND_CONTEXT);
									sessionWatches.set(sid, sessionAbort);
									let settled = false;
									const finishReady = () => {
										if (settled) return;
										settled = true;
										resolveReady();
									};
									void runtime.value.host
										.root(async (root) => {
											try {
												const ref = await root.get(SessionAccess, { session: sid, callerKey: key });
												try {
													const initial = await until(ref.answer, (now) => now !== undefined, sessionCtx);
													if (initial !== null && initial !== undefined) accessible.add(sid);
													else accessible.delete(sid);
													const handle = await ref.answer.watch(sessionCtx);
													handle.start(async (call) => {
														if (call.kind !== "value" || sessionAbort.signal.aborted) return;
														const granted = call.value !== null && call.value !== undefined;
														const had = accessible.has(sid);
														if (granted) accessible.add(sid);
														else accessible.delete(sid);
														if (granted !== had) publish();
													});
													finishReady();
													await new Promise<void>((resolveEnd) => {
														if (sessionAbort.signal.aborted) resolveEnd();
														else
															sessionAbort.signal.addEventListener("abort", () => resolveEnd(), {
																once: true,
															});
													});
													await handle.stop().catch(() => undefined);
												} finally {
													ref.release();
												}
											} catch {
												accessible.delete(sid);
												finishReady();
											}
										}, BACKGROUND_CONTEXT)
										.catch(() => {
											accessible.delete(sid);
											finishReady();
										});
								});

							const syncSessionWatches = async (board: BoardState) => {
								const wanted = new Set(referencedSessionIds(board));
								if (callerPrincipal.kind === "worker") {
									accessible.clear();
									if (wanted.has(callerPrincipal.session)) accessible.add(callerPrincipal.session);
									return;
								}
								const key = callerKey(callerPrincipal);
								// Detach watches for sessions no longer referenced.
								for (const [sid, sessionAbort] of sessionWatches) {
									if (wanted.has(sid)) continue;
									sessionWatches.delete(sid);
									accessible.delete(sid);
									sessionAbort.abort();
								}
								// Attach long-lived watches for newly referenced sessions.
								const pending: Promise<void>[] = [];
								for (const sid of wanted) {
									if (sessionWatches.has(sid) || controller.signal.aborted) continue;
									pending.push(watchSession(sid, key));
								}
								if (pending.length > 0) await Promise.all(pending);
							};

							const boardCtx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
							const boardHandle = await store.board.watch(boardCtx);
							await syncSessionWatches(latestBoard);
							boardHandle.start(async (call) => {
								if (call.kind !== "value" || controller.signal.aborted) return;
								latestBoard = clonePlain(call.value as BoardState);
								await syncSessionWatches(latestBoard);
								publish();
							});

							// Prevent unused parameter lint warning.
							void attachCtx;

							return {
								value: redactBoardForReader(latestBoard, accessible),
								detach: () => {
									controller.abort();
									void boardHandle.stop();
									for (const sessionAbort of sessionWatches.values()) {
										sessionAbort.abort();
									}
									sessionWatches.clear();
								},
							};
						});

			const cardSessionsOf = (card: BoardState["cards"][string]): SessionId[] => {
				const ids = new Set<SessionId>();
				if (card.binding !== undefined) ids.add(card.binding.sessionId);
				if (card.workerSessionId !== undefined) ids.add(card.workerSessionId);
				if (card.goalSummary !== undefined) ids.add(card.goalSummary.sessionId);
				return [...ids];
			};

			const canCallerReadCard = async (
				ctx: Ctx<PiRoamPrincipal>,
				card: BoardState["cards"][string],
			): Promise<boolean> => {
				const sessions = cardSessionsOf(card);
				for (const sid of sessions) {
					const access = await resolveSessionTicks(ctx, ctx.principal, sid);
					if (!access.allowed || !access.ticks.includes("read")) return false;
				}
				return true;
			};

			const redactForCaller = async (
				ctx: Ctx<PiRoamPrincipal>,
				card: BoardState["cards"][string],
			): Promise<BoardState["cards"][string]> => {
				const allowed = await canCallerReadCard(ctx, card);
				return redactCardForReader(card, allowed);
			};

			const assertCallerCanReadCard = async (ctx: Ctx<PiRoamPrincipal>, cardId: string): Promise<void> => {
				const current = clonePlain(store.board.value as BoardState);
				const card = current.cards[cardId];
				if (card === undefined) return;
				if (!(await canCallerReadCard(ctx, card))) {
					throw toChordError(new KanbanDomainError("forbidden", "No read access to bound session"));
				}
			};

			return {
				board: () => redactedBoard,
				createCard: async (args, ctx) => {
					const card = await mutate(ctx, (s, meta) => {
						const res = applyCreateCard(s, args, meta);
						return { state: res.state, result: res.card };
					});
					return redactForCaller(ctx, card);
				},
				updateCard: async (args, ctx) => {
					const card = await mutate(ctx, (s, meta) => {
						const res = applyUpdateCard(s, args, meta);
						return { state: res.state, result: res.card };
					});
					return redactForCaller(ctx, card);
				},
				moveCard: async (args, ctx) => {
					if (args.stage === "done") {
						await assertCallerCanReadCard(ctx, args.cardId);
						await assertLiveTasksReadyForDone(ctx, store, serialize, args.cardId, makeMeta());
					}
					const card = await mutate(ctx, (s, meta) => {
						const res = applyMoveCard(s, args, meta);
						return { state: res.state, result: res.card };
					});
					return redactForCaller(ctx, card);
				},
				archiveCard: async (args, ctx) => {
					const card = await mutate(ctx, (s, meta) => {
						const res = applyArchiveCard(s, args, meta);
						return { state: res.state, result: res.card };
					});
					return redactForCaller(ctx, card);
				},
				batchArchive: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyBatchArchive(s, args, meta);
						return { state: res.state, result: { archived: res.archived, skipped: res.skipped } };
					}),
				restoreCard: async (args, ctx) => {
					const card = await mutate(ctx, (s, meta) => {
						const res = applyRestoreCard(s, args, meta);
						return { state: res.state, result: res.card };
					});
					return redactForCaller(ctx, card);
				},
				deleteCard: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyDeleteCard(s, args, meta);
						return { state: res.state, result: { deleted: res.deleted, cardId: res.cardId } };
					}),
				acceptCard: async (args, ctx) => {
					await assertCallerCanReadCard(ctx, args.cardId);
					await assertLiveTasksReadyForDone(ctx, store, serialize, args.cardId, makeMeta());
					const card = await mutate(ctx, (s, meta) => {
						const res = applyAcceptCard(s, args, meta);
						return { state: res.state, result: res.card };
					});
					return redactForCaller(ctx, card);
				},
				returnCard: async (args, ctx) => {
					await assertCallerCanReadCard(ctx, args.cardId);
					const card = await mutate(ctx, (s, meta) => {
						const res = applyReturnCard(s, args, meta);
						return { state: res.state, result: res.card };
					});
					return redactForCaller(ctx, card);
				},
				updateConfig: async (args, ctx) => {
					if (
						args.approverPersonId !== undefined ||
						args.orchestratorSessionId !== undefined ||
						args.runMode !== undefined ||
						args.allowedAutoActions !== undefined ||
						args.eventCenterSourceIds !== undefined
					) {
						await assertGovernanceAdmin(ctx, workspace);
					}
					if (args.orchestratorSessionId !== undefined && args.orchestratorSessionId !== null) {
						await assertSessionBindingAccess(ctx, ctx.principal, args.orchestratorSessionId, false);
					}
					if (args.approverPersonId !== undefined && args.approverPersonId !== null) {
						await verifyPersonExists(ctx, args.approverPersonId);
					}
					const config = await mutate(ctx, (s, meta) => {
						const res = applyUpdateConfig(s, args, meta);
						return { state: res.state, result: res.config };
					});
					triggerBackground();
					return config;
				},
				upsertBinding: async (args, ctx) => {
					// Authorizing a binding requires live session access (plus `send` tick when writable).
					// Revoking (`authorized: false`) is always permitted so broken bindings can be turned off.
					if (args.authorized !== false) {
						await assertSessionBindingAccess(ctx, ctx.principal, args.sessionId, args.readOnly ?? false);
					}
					return mutate(ctx, (s, meta) => {
						const res = applyUpsertBinding(s, args, meta);
						return { state: res.state, result: res.binding };
					});
				},
				removeBinding: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyRemoveBinding(s, args.projectId, meta);
						return { state: res.state, result: { removed: res.removed } };
					}),
				ingestEvent: async (args, ctx) => {
					const out = await mutate(ctx, (s, meta) => {
						const res = applyIngest(s, args, meta);
						return {
							state: res.state,
							result: {
								status: res.status,
								...(res.cardId === undefined ? {} : { cardId: res.cardId }),
								acked: res.acked,
							},
						};
					});
					triggerBackground();
					return out;
				},
				dispatchCard: async (args, ctx) => {
					const preflight = clonePlain(store.board.value as BoardState);
					const card = preflight.cards[args.cardId];
					const binding = card?.projectId ? preflight.bindings[card.projectId] : undefined;
					if (binding !== undefined && binding.authorized) {
						await assertSessionBindingAccess(ctx, ctx.principal, binding.sessionId, binding.readOnly);
						const busy = await readSessionBusyState(ctx, binding.sessionId, card?.binding?.goalId);
						if (busy.busy) {
							throw toChordError(
								new KanbanDomainError("sessionBusy", `Target session busy: ${busy.reason ?? "busy"}`),
							);
						}
					}
					const dispatch = await mutate(ctx, (s, meta) => {
						const res = applyQueueDispatch(s, args, meta);
						return { state: res.state, result: res.dispatch };
					});
					runBackgroundDispatch(store, runtime, dispatch.dispatchId);
					return dispatch;
				},
				bindGoal: async (args, ctx) => {
					await assertSessionBindingAccess(ctx, ctx.principal, args.sessionId, false);
					const callerSessionId = ctx.principal?.kind === "worker" ? ctx.principal.session : undefined;
					const out = await mutate(ctx, (s, meta) => {
						const res = applyBindGoal(s, { ...args, callerSessionId }, meta);
						return { state: res.state, result: { card: res.card, duplicate: res.duplicate } };
					});
					triggerBackground();
					return { card: await redactForCaller(ctx, out.card), duplicate: out.duplicate };
				},
				requestApproval: (args, ctx) => raiseAndRecordApproval(ctx, runtime, store, workspace, args, makeMeta()),
				syncGoals: (_args, ctx) =>
					serialize(async () => {
						const snapshotState = clonePlain(store.board.value as BoardState);
						let synced = 0;
						let working = snapshotState;
						const meta: TransitionMeta = {
							now: epochNow(),
							actor: "tasks-sync",
							actorKind: "system",
							newId: () => uuidv7(),
						};
						for (const card of Object.values(snapshotState.cards)) {
							if (card.archived !== undefined || card.binding?.status !== "active") continue;
							const access = await resolveSessionTicks(ctx, ctx.principal, card.binding.sessionId);
							if (!access.allowed || !access.ticks.includes("read")) continue;
							try {
								const { tree } = await readTasksGoal(ctx, card.binding.sessionId, card.binding.goalId);
								working = applySyncGoalTree(working, card.id, tree, meta).state;
								synced++;
							} catch (error) {
								const reason = error instanceof Error ? error.message : String(error);
								working = applySyncGoalError(working, card.id, reason, meta).state;
							}
						}
						if (working !== snapshotState) {
							await store.replace({ state: working }, ctx);
						}
						return { synced };
					}),
				reconcile: (_args, ctx) =>
					serialize(async () => {
						const snapshotState = clonePlain(store.board.value as BoardState);
						const outcome = await runtime.value.host.root(async (root) => {
							return reconcileBoard(
								snapshotState,
								{
									sendDispatch: (dispatch) => deliverDispatchViaSessionControl(root, dispatch),
									guardDispatch: (state, dispatch) => evaluateDispatchGuard(root, state, dispatch),
									readApprovalOutcome: (requestId) => readNativeApprovalOutcome(root, requestId),
									validateApproval: (state, approvalId) =>
										validateLiveTasksForApproval(root, state, approvalId),
								},
								{ now: epochNow(), actor: "recovery", actorKind: "system", newId: () => uuidv7() },
							);
						}, ctx);
						if (outcome.state !== snapshotState) {
							await store.replace({ state: outcome.state }, ctx);
						}
						return {
							approvalsConsumed: outcome.approvalsConsumed,
							dispatchesRetried: outcome.dispatchesRetried,
							autoArchived: outcome.autoArchived,
						};
					}),
			};
		},
	});
});

// Server facet for `myroam.kanban`: serves the global `KanbanBoardKind` thing, registers the native Inbox
// `KanbanApprovalRequest` type, persists all board state atomically in `KanbanBoardDoc`, runs background dispatches
// via `SessionControl` outside page request lifetimes, syncs bound Tasks goals, and reconciles on recovery.

import {
	BACKGROUND_CONTEXT,
	type Ctx,
	defineFacet,
	epochNow,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	type SessionId,
	until,
	uuidv7,
	obj,
	method,
	int,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	ServerRuntime,
	serveRequestTypes,
	SessionAccess,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { readNativeApprovalOutcome } from "./approvals.server.ts";
import { type BoardState, BoardState as BoardStateSchema, KanbanApprovalRequest, KanbanBoardKind } from "./contract.ts";
import { applyQueueDispatch, deliverDispatchViaSessionControl, runDispatchAttempt } from "./dispatch.server.ts";
import { applyIngest } from "./ingest.server.ts";
import {
	applySyncGoalError,
	applySyncGoalTree,
	readTasksGoal,
	redactCardForReader,
} from "./integrations/tasks.server.ts";
import { errorMessage } from "./messages.ts";
import { kanbanPlugin } from "./plugin.ts";
import { reconcileBoard } from "./recovery.server.ts";
import {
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
	KanbanBoardDoc,
	KanbanDomainError,
	type TransitionMeta,
} from "./store.server.ts";

/** Internal local store exposing the single persisted `KanbanBoardDoc`. */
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

function actorFrom(caller: { readonly kind: string; readonly person?: string; readonly name?: string }): {
	readonly actor: string;
	readonly actorKind: TransitionMeta["actorKind"];
} {
	if (caller.kind === "person") {
		return { actor: caller.name ? caller.name : `person:${caller.person ?? "unknown"}`, actorKind: "person" };
	}
	if (caller.kind === "worker") return { actor: "worker", actorKind: "worker" };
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

async function canReadSession(
	ctx: Ctx<PiRoamPrincipal>,
	principal: PiRoamPrincipal | undefined,
	sessionId: SessionId,
): Promise<boolean> {
	if (principal === undefined || principal.kind === "server") return true;
	if (principal.kind === "worker") return principal.session === sessionId;
	const access = await ctx.get(SessionAccess, { session: sessionId, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		return answer !== null;
	} finally {
		access.release();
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

	host.serve(KanbanStore, (_params, storeSelf) => {
		const doc = storeSelf.document(KanbanBoardDoc);
		return {
			board: doc,
			replace: async ({ state }, ctx) => {
				return doc.change((draft) => {
					writeDraftState(draft as BoardState, state);
					return { revision: state.revision };
				}, ctx);
			},
		};
	});

	thingServer(host, KanbanBoardKind, {
		implement: ({ caller, self: thingSelf }) => {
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

			const runBackgroundDispatch = (dispatchId: string) => {
				// Run on the server host root so closing the browser cannot abort delivery.
				void serialize(() =>
					runtime.value.host.root(async (root) => {
						const current = clonePlain(store.board.value as BoardState);
						const next = await runDispatchAttempt(
							current,
							dispatchId,
							(dispatch) => deliverDispatchViaSessionControl(root, dispatch),
							{ now: epochNow(), actor: "scheduler", actorKind: "system", newId: () => uuidv7() },
						);
						if (next.state !== current) {
							await store.replace({ state: next.state }, root);
						}
					}, BACKGROUND_CONTEXT),
				);
			};

			return {
				board: () => store.board,
				createCard: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyCreateCard(s, args, meta);
						return { state: res.state, result: res.card };
					}),
				updateCard: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyUpdateCard(s, args, meta);
						return { state: res.state, result: res.card };
					}),
				moveCard: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyMoveCard(s, args, meta);
						return { state: res.state, result: res.card };
					}),
				archiveCard: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyArchiveCard(s, args, meta);
						return { state: res.state, result: res.card };
					}),
				batchArchive: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyBatchArchive(s, args, meta);
						return { state: res.state, result: { archived: res.archived, skipped: res.skipped } };
					}),
				restoreCard: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyRestoreCard(s, args, meta);
						return { state: res.state, result: res.card };
					}),
				deleteCard: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyDeleteCard(s, args, meta);
						return { state: res.state, result: { deleted: res.deleted, cardId: res.cardId } };
					}),
				acceptCard: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyAcceptCard(s, args, meta);
						return { state: res.state, result: res.card };
					}),
				returnCard: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyReturnCard(s, args, meta);
						return { state: res.state, result: res.card };
					}),
				updateConfig: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyUpdateConfig(s, args, meta);
						return { state: res.state, result: res.config };
					}),
				upsertBinding: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyUpsertBinding(s, args, meta);
						return { state: res.state, result: res.binding };
					}),
				removeBinding: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyRemoveBinding(s, args.projectId, meta);
						return { state: res.state, result: { removed: res.removed } };
					}),
				ingestEvent: (args, ctx) =>
					mutate(ctx, (s, meta) => {
						const res = applyIngest(s, args, meta);
						return {
							state: res.state,
							result: {
								status: res.status,
								...(res.cardId === undefined ? {} : { cardId: res.cardId }),
								acked: res.acked,
							},
						};
					}),
				dispatchCard: async (args, ctx) => {
					const dispatch = await mutate(ctx, (s, meta) => {
						const res = applyQueueDispatch(s, args, meta);
						return { state: res.state, result: res.dispatch };
					});
					runBackgroundDispatch(dispatch.dispatchId);
					return dispatch;
				},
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
							const allowed = await canReadSession(ctx, ctx.principal, card.binding.sessionId);
							if (!allowed) {
								void redactCardForReader(card, false);
								continue;
							}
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
									readApprovalOutcome: (requestId) => readNativeApprovalOutcome(root, requestId),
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

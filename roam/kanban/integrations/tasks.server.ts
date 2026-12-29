// Restricted server-side adapter integrating `myroam.kanban` with `myroam.tasks` (`TasksBoard` v6).
// Reuses Tasks' exact weighted progress (`measureTree`) and human sign-off (`pendingReviewCount`) helpers without
// duplicating calculation logic, tracks pinned Goal IDs across active-goal switches, and redacts private details when
// the reader lacks access to the bound session.

import type { Ctx, PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import { TasksBoard, type TaskTree, type TasksSnapshot, type TreeId } from "../../tasks/contract.ts";
import { measureTree } from "../../tasks/domain/progress.ts";
import { pendingReviewCount } from "../../tasks/domain/task.ts";
import { applyInvalidateCardApprovals, computeEvidenceDigest } from "../approvals.server.ts";
import {
	type BoardState,
	CARD_LIMITS,
	type EpochMs,
	type GoalBinding,
	type GoalSummary,
	type KanbanCard,
	formatCardNumber,
} from "../contract.ts";
import {
	addActivity,
	addAudit,
	failDomain,
	markPendingWake,
	nextOrderInStage,
	requireCard,
	type TransitionMeta,
} from "../store.server.ts";

/** Checks whether a target Worker session is busy before dispatching new work (never preempts). */
export function checkSessionBusy(input: {
	readonly activeTreeId: string;
	readonly targetGoalId?: string;
	readonly unfinishedTaskCount: number;
	readonly pendingControlCount: number;
	readonly pendingReviewCount: number;
}): { readonly busy: boolean; readonly reason?: string } {
	if (input.pendingControlCount > 0) {
		return { busy: true, reason: "pendingControl" };
	}
	if (input.pendingReviewCount > 0 && input.activeTreeId !== input.targetGoalId) {
		return { busy: true, reason: "pendingReview" };
	}
	if (input.unfinishedTaskCount > 0 && input.activeTreeId !== input.targetGoalId) {
		return { busy: true, reason: "activeUnfinishedGoal" };
	}
	return { busy: false };
}

/** Binds an active card to a Worker session's stable Goal ID, checking caller identity and uniqueness. */
export function applyBindGoal(
	state: BoardState,
	input: {
		readonly cardId: string;
		readonly sessionId: SessionId;
		readonly goalId: string;
		readonly dispatchId: string;
		readonly callerSessionId?: SessionId;
		readonly role?: "primary" | "collaborator";
		readonly weight?: number;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard; readonly duplicate: boolean } {
	const card = requireCard(state, input.cardId);
	if (card.archived !== undefined) failDomain("cardArchived");
	if (input.callerSessionId !== undefined && input.callerSessionId !== input.sessionId) {
		failDomain("forbidden", "myroam.kanban: caller session does not match binding session");
	}
	if (!card.projectId) failDomain("projectUnbound");
	const projectBinding = state.bindings[card.projectId];
	if (projectBinding === undefined || !projectBinding.authorized) failDomain("sessionRevoked");
	if (projectBinding.sessionId !== input.sessionId) {
		failDomain("forbidden", "myroam.kanban: session is not bound to this card's project");
	}
	if (card.activeDispatchId === undefined || card.activeDispatchId !== input.dispatchId) {
		failDomain("goalMismatch", "myroam.kanban: dispatchId does not match the active dispatch");
	}

	// Idempotent repeat binding.
	if (
		card.binding !== undefined &&
		card.binding.status === "active" &&
		card.binding.sessionId === input.sessionId &&
		card.binding.goalId === input.goalId &&
		card.binding.dispatchId === input.dispatchId
	) {
		return { state, card, duplicate: true };
	}

	// Enforce uniqueness: one (sessionId, goalId) cannot bind multiple active cards simultaneously.
	for (const other of Object.values(state.cards)) {
		if (other.id === card.id || other.archived !== undefined) continue;
		if (
			other.binding?.status === "active" &&
			other.binding.sessionId === input.sessionId &&
			other.binding.goalId === input.goalId
		) {
			failDomain("goalAlreadyBound");
		}
	}

	const binding: GoalBinding = {
		cardId: card.id,
		projectId: card.projectId,
		sessionId: input.sessionId,
		goalId: input.goalId,
		dispatchId: input.dispatchId,
		...(projectBinding.bindingGen === undefined ? {} : { bindingGen: projectBinding.bindingGen }),
		role: input.role ?? "primary",
		weight: input.weight ?? 1,
		lastSyncVersion: 0,
		status: "active",
	};

	const updated = addActivity(
		{
			...card,
			binding,
			workerSessionId: input.sessionId,
			owner: input.sessionId,
			flags: { ...card.flags, queued: false },
			version: card.version + 1,
			updatedAt: meta.now as EpochMs,
		},
		meta,
		`Bound Goal ${input.goalId} on ${input.sessionId}`,
	);
	let next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [updated.id]: updated },
		},
		meta,
		"goal.bind",
		`Bound ${formatCardNumber(updated.number)} -> ${input.goalId}`,
		"ok",
		updated.id,
	);
	next = applyInvalidateCardApprovals(next, updated.id, "Goal binding changed", meta).state;
	return { state: next, card: next.cards[updated.id]!, duplicate: false };
}

function currentStepOf(tree: TaskTree): string {
	const active = tree.tasks.find((t) => !t.archived && t.stage === "in_progress");
	if (active !== undefined) return active.title;
	const waiting = tree.tasks.find((t) => !t.archived && t.stage === "review");
	if (waiting !== undefined) return waiting.title;
	const todo = tree.tasks.find((t) => !t.archived && t.stage === "todo");
	if (todo !== undefined) return todo.title;
	return tree.tasks.length > 0 ? "Completed" : "No tasks";
}

function blockedReasonOf(tree: TaskTree): string | undefined {
	const blocked = tree.tasks.find((t) => !t.archived && t.execution === "blocked");
	return blocked?.blockReason ?? (blocked ? "Blocked in Tasks" : undefined);
}

function hasGoalEvidence(tree: TaskTree): boolean {
	return tree.tasks.some((t) => !t.archived && t.evidence.length > 0);
}

/**
 * Syncs a bound Tasks `TaskTree` into the global card summary using `measureTree` and `pendingReviewCount`.
 * Enforces:
 * - pinned goal ID check (`goalMismatch`)
 * - task-level `requiresReview` stays in `in_progress` (does not equate to whole-card Review)
 * - non-empty Goal at 100% with evidence moves card to `review`
 * - reopened Goal rolls `done`/`review` back to `in_progress` and invalidates prior acceptance
 */
export function applySyncGoalTree(
	state: BoardState,
	cardId: string,
	tree: TaskTree,
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	const card = requireCard(state, cardId);
	if (card.binding === undefined || card.binding.status !== "active") failDomain("goalMismatch");
	if (card.binding.goalId !== tree.id) failDomain("goalMismatch");
	const projectBinding = card.projectId ? state.bindings[card.projectId] : undefined;
	if (
		projectBinding !== undefined &&
		(!projectBinding.authorized ||
			projectBinding.sessionId !== card.binding.sessionId ||
			(card.binding.bindingGen !== undefined && projectBinding.bindingGen !== card.binding.bindingGen))
	) {
		failDomain("sessionRevoked", "Binding changed or revoked since goal was bound");
	}
	if (card.activeDispatchId !== undefined && card.activeDispatchId !== card.binding.dispatchId) {
		failDomain("goalMismatch", "Dispatch superseded since goal was bound");
	}

	const measure = measureTree(tree);
	const waitingReview = pendingReviewCount(tree.tasks);
	const paused = tree.goalPaused === true || tree.tasks.some((t) => !t.archived && t.execution === "paused");
	const blockedReason = blockedReasonOf(tree);
	const now = meta.now as EpochMs;
	const goalSummary: GoalSummary = {
		goalId: tree.id,
		title: tree.title.slice(0, 200),
		sessionId: card.binding.sessionId,
		percent: measure.percent,
		completed: measure.completed,
		total: measure.total,
		waitingReview,
		currentStep: currentStepOf(tree).slice(0, 200),
		...(blockedReason === undefined ? {} : { blockedReason: blockedReason.slice(0, 300) }),
		paused,
		syncVersion: tree.revision,
		lastSyncAt: now,
		segments: {
			done: measure.segments.done,
			in_progress: measure.segments.in_progress,
			review: measure.segments.review,
			paused: measure.segments.paused,
			blocked: measure.segments.blocked,
			todo: measure.segments.todo,
		},
	};

	const flags = {
		...card.flags,
		queued: false,
		paused,
		...(blockedReason === undefined ? {} : { blockedReason: blockedReason.slice(0, 300) }),
	};
	if (blockedReason === undefined) delete (flags as { blockedReason?: string }).blockedReason;
	delete (flags as { syncError?: string }).syncError;

	const isComplete = measure.total > 0 && measure.completed === measure.total;
	const withEvidence = hasGoalEvidence(tree);
	let stage = card.stage;
	let order = card.order;
	let acceptedAt = card.acceptedAt;
	let doneAt = card.doneAt;
	let activityText: string | undefined;
	let evidence = card.evidence;

	if (isComplete && withEvidence && card.stage === "in_progress" && card.archived === undefined) {
		stage = "review";
		order = nextOrderInStage(state, "review");
		activityText = `Goal ${tree.id} reached 100% (${measure.completed}/${measure.total}); moved to Review`;
		if (!evidence.some((item) => item.sourceVersion === `goal:${tree.id}:r${tree.revision}`)) {
			evidence = [
				{
					id: meta.newId(),
					label: `Tasks Goal ${tree.id} completed (${measure.completed}/${measure.total})`,
					sourceVersion: `goal:${tree.id}:r${tree.revision}`,
					stale: false,
					at: now,
				},
				...evidence,
			].slice(0, CARD_LIMITS.evidence);
		}
	} else if (!isComplete && card.stage === "done" && card.archived === undefined) {
		stage = "in_progress";
		order = nextOrderInStage(state, "in_progress");
		acceptedAt = undefined;
		doneAt = undefined;
		activityText = `Goal ${tree.id} reopened (${measure.percent}%); prior acceptance invalidated`;
	} else if (!isComplete && card.stage === "review" && card.archived === undefined) {
		stage = "in_progress";
		order = nextOrderInStage(state, "in_progress");
		activityText = `Goal ${tree.id} is no longer 100% (${measure.percent}%); returned to In Progress`;
	}

	const nextCard: KanbanCard = {
		...card,
		stage,
		order,
		flags,
		binding: { ...card.binding, lastSyncVersion: tree.revision },
		goalSummary,
		evidence,
		version: stage !== card.stage ? card.version + 1 : card.version,
		updatedAt: now,
		...(acceptedAt === undefined ? {} : { acceptedAt }),
		...(doneAt === undefined ? {} : { doneAt }),
	};
	if (acceptedAt === undefined) delete (nextCard as { acceptedAt?: EpochMs }).acceptedAt;
	if (doneAt === undefined) delete (nextCard as { doneAt?: EpochMs }).doneAt;

	const finalCard = activityText === undefined ? nextCard : addActivity(nextCard, meta, activityText);
	const prevEvidenceDigest = computeEvidenceDigest(card.evidence);
	const nextEvidenceDigest = computeEvidenceDigest(evidence);
	const shouldInvalidate =
		!isComplete ||
		waitingReview > 0 ||
		prevEvidenceDigest !== nextEvidenceDigest ||
		(card.stage === "done" && !isComplete);
	let nextState: BoardState = {
		...state,
		revision: state.revision + 1,
		cards: { ...state.cards, [finalCard.id]: finalCard },
	};
	if (
		shouldInvalidate &&
		Object.values(nextState.approvals).some((row) => row.cardId === card.id && row.status === "pending")
	) {
		const invReason =
			waitingReview > 0
				? "Tasks human sign-off (requiresReview) is pending"
				: !isComplete
					? `Tasks Goal regressed to ${measure.percent}%`
					: "Card evidence changed";
		nextState = applyInvalidateCardApprovals(nextState, card.id, invReason, meta).state;
	}
	const meaningfulChange =
		stage !== card.stage ||
		card.goalSummary?.completed !== goalSummary.completed ||
		card.goalSummary?.waitingReview !== goalSummary.waitingReview ||
		card.goalSummary?.blockedReason !== goalSummary.blockedReason;
	if (meaningfulChange) {
		nextState = markPendingWake(
			nextState,
			stage === "review" ? "goal.review" : isComplete ? "goal.complete" : "goal.progress",
			meta.now,
		);
	}
	return { state: nextState, card: nextState.cards[finalCard.id]! };
}

/** Records a Tasks sync failure while preserving `lastSyncAt` so stale progress cannot authorize acceptance. */
export function applySyncGoalError(
	state: BoardState,
	cardId: string,
	reason: string,
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	const card = requireCard(state, cardId);
	const clean = reason.trim().slice(0, 300) || "Tasks sync failed";
	const nextSummary = card.goalSummary === undefined ? undefined : { ...card.goalSummary, syncError: clean };
	const updated = addActivity(
		{
			...card,
			version: card.version + 1,
			flags: { ...card.flags, syncError: clean },
			...(nextSummary === undefined ? {} : { goalSummary: nextSummary }),
			updatedAt: meta.now as EpochMs,
		},
		meta,
		`Sync error: ${clean}`,
	);
	const next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [updated.id]: updated },
		},
		meta,
		"goal.sync_error",
		`${formatCardNumber(updated.number)}: ${clean}`,
		"failed",
		updated.id,
	);
	return { state: next, card: updated };
}

/** Strips private Worker/Goal/evidence details when the reader lacks permission to the bound session. */
export function redactCardForReader(card: KanbanCard, canReadBoundSession: boolean): KanbanCard {
	if (canReadBoundSession) return card;
	const copy: KanbanCard = {
		...card,
		owner: card.flags.unassigned ? "Unassigned" : "Restricted",
		evidence: [],
		activities: [],
		flags: { ...card.flags },
	};
	delete (copy as { goalSummary?: GoalSummary }).goalSummary;
	delete (copy as { workerSessionId?: SessionId }).workerSessionId;
	delete (copy as { binding?: GoalBinding }).binding;
	delete (copy as { activeDispatchId?: string }).activeDispatchId;
	delete (copy.flags as { blockedReason?: string }).blockedReason;
	delete (copy.flags as { deliveryError?: string }).deliveryError;
	return copy;
}

/** Collects every session ID referenced by `state` so callers can resolve live `SessionAccess` grants. */
export function referencedSessionIds(state: BoardState): SessionId[] {
	const ids = new Set<SessionId>();
	if (state.config.orchestratorSessionId !== undefined) ids.add(state.config.orchestratorSessionId);
	for (const binding of Object.values(state.bindings)) ids.add(binding.sessionId);
	for (const dispatch of Object.values(state.dispatches)) ids.add(dispatch.sessionId);
	for (const card of Object.values(state.cards)) {
		if (card.binding !== undefined) ids.add(card.binding.sessionId);
		if (card.workerSessionId !== undefined) ids.add(card.workerSessionId);
		if (card.goalSummary !== undefined) ids.add(card.goalSummary.sessionId);
	}
	return [...ids];
}

function cardSessionIds(card: KanbanCard): SessionId[] {
	const ids = new Set<SessionId>();
	if (card.binding !== undefined) ids.add(card.binding.sessionId);
	if (card.workerSessionId !== undefined) ids.add(card.workerSessionId);
	if (card.goalSummary !== undefined) ids.add(card.goalSummary.sessionId);
	return [...ids];
}

/** Redacts the entire board snapshot strictly to sessions present in `accessibleSessionIds`. */
export function redactBoardForReader(state: BoardState, accessibleSessionIds: ReadonlySet<SessionId>): BoardState {
	const canRead = (sessionId: SessionId | undefined) => sessionId === undefined || accessibleSessionIds.has(sessionId);
	const redactedCardIds = new Set<string>();
	const cards: BoardState["cards"] = {};
	for (const [id, card] of Object.entries(state.cards)) {
		const sessions = cardSessionIds(card);
		const allowed = sessions.every((sessionId) => accessibleSessionIds.has(sessionId));
		if (!allowed) redactedCardIds.add(id);
		cards[id] = redactCardForReader(card, allowed);
	}
	const bindings: BoardState["bindings"] = {};
	for (const [projectId, binding] of Object.entries(state.bindings)) {
		if (accessibleSessionIds.has(binding.sessionId)) bindings[projectId] = binding;
	}
	const dispatches: BoardState["dispatches"] = {};
	for (const [dispatchId, dispatch] of Object.entries(state.dispatches)) {
		if (accessibleSessionIds.has(dispatch.sessionId) && !redactedCardIds.has(dispatch.cardId)) {
			dispatches[dispatchId] = dispatch;
		}
	}
	const approvals: BoardState["approvals"] = {};
	for (const [approvalId, approval] of Object.entries(state.approvals)) {
		if (!redactedCardIds.has(approval.cardId)) approvals[approvalId] = approval;
	}
	const config: BoardState["config"] = { ...state.config };
	if (!canRead(config.orchestratorSessionId)) {
		delete (config as { orchestratorSessionId?: SessionId }).orchestratorSessionId;
	}
	const decisions = state.decisions.filter((entry) => !redactedCardIds.has(entry.cardId));
	const audit = state.audit.filter((entry) => {
		if (entry.cardId !== undefined && redactedCardIds.has(entry.cardId)) return false;
		if (
			entry.action.startsWith("binding.") ||
			entry.action.startsWith("dispatch.") ||
			entry.action.startsWith("goal.")
		) {
			for (const sessionId of referencedSessionIds(state)) {
				if (!accessibleSessionIds.has(sessionId) && entry.summary.includes(sessionId)) return false;
			}
		}
		return true;
	});
	return { ...state, config, bindings, cards, dispatches, approvals, decisions, audit };
}

/** Reads a specific session's live `TasksBoard` snapshot to check whether it is busy with unrelated work. */
export async function readSessionBusyState(
	ctx: Ctx<PiRoamPrincipal>,
	sessionId: SessionId,
	targetGoalId?: string,
): Promise<{ readonly busy: boolean; readonly reason?: string }> {
	const board = await ctx.get(TasksBoard, { session: sessionId });
	try {
		const snapshot = board.snapshot.value as TasksSnapshot;
		const tree = snapshot.tree;
		const unfinishedTaskCount = tree.tasks.filter((t) => !t.archived && t.stage !== "done").length;
		const pendingControlCount = tree.controlRequests.filter((r) => r.status === "pending").length;
		const reviewCount = pendingReviewCount(tree.tasks);
		return checkSessionBusy({
			activeTreeId: snapshot.active,
			targetGoalId,
			unfinishedTaskCount,
			pendingControlCount,
			pendingReviewCount: reviewCount,
		});
	} finally {
		board.release();
	}
}

/** Reads a specific Goal tree directly from `myroam.tasks` (`TasksBoard` v6) through the server host context. */
export async function readTasksGoal(
	ctx: Ctx<PiRoamPrincipal>,
	sessionId: SessionId,
	goalId: string,
): Promise<{ readonly snapshot: TasksSnapshot; readonly tree: TaskTree }> {
	const board = await ctx.get(TasksBoard, { session: sessionId });
	try {
		const snapshot = board.snapshot.value as TasksSnapshot;
		const tree =
			snapshot.active === goalId
				? snapshot.tree
				: ((await board.readTree({ tree: goalId as TreeId }, ctx)) as TaskTree);
		return { snapshot, tree };
	} finally {
		board.release();
	}
}

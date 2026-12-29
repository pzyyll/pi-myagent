// Role-guarded Orchestrator and Worker command handlers.
// Workers may submit evidence or report blockers ONLY on cards bound to their own authenticated session.
// Neither Workers nor the Orchestrator may delete cards or clear Tasks `requiresReview`; Workers cannot accept cards.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { applyInvalidateCardApprovals } from "./approvals.server.ts";
import {
	type BoardState,
	CARD_LIMITS,
	type EpochMs,
	type KanbanCard,
	type KanbanPriority,
	formatCardNumber,
} from "./contract.ts";
import { assertRunModeAllows } from "./policy.server.ts";
import {
	addActivity,
	addAudit,
	addDecision,
	applyAcceptCard,
	applyArchiveCard,
	applyReturnCard,
	applyUpdateCard,
	failDomain,
	markPendingWake,
	requireCard,
	type TransitionMeta,
} from "./store.server.ts";

export type OrchestratorAction =
	| {
			readonly kind: "prioritize";
			readonly cardId: string;
			readonly expectedVersion: number;
			readonly priority: KanbanPriority;
	  }
	| { readonly kind: "accept"; readonly cardId: string; readonly expectedVersion: number; readonly reason?: string }
	| { readonly kind: "return"; readonly cardId: string; readonly expectedVersion: number; readonly reason: string }
	| { readonly kind: "followup_blocked"; readonly cardId: string; readonly note: string }
	| { readonly kind: "archive_duplicate"; readonly cardId: string; readonly reason: string }
	| { readonly kind: "delete"; readonly cardId: string }
	| { readonly kind: "clear_review"; readonly cardId: string };

/** Runs one policy-checked Orchestrator decision, refusing forbidden actions regardless of caller wording. */
export function runOrchestratorAction(
	state: BoardState,
	action: OrchestratorAction,
	meta: TransitionMeta,
): { readonly state: BoardState } {
	if (action.kind === "clear_review") {
		failDomain("orchestratorCannotClearReview");
	}
	if (action.kind === "delete") {
		failDomain("orchestratorCannotDelete");
	}
	if (meta.actorKind === "worker") failDomain("workerForbidden");
	if (meta.actorKind === "ai" || meta.actorKind === undefined) {
		assertRunModeAllows(state.config.runMode, action.kind, state.config.allowedAutoActions);
	}
	if (action.kind === "accept") {
		const res = applyAcceptCard(
			state,
			{ cardId: action.cardId, expectedVersion: action.expectedVersion, reason: action.reason },
			meta,
		);
		return {
			state: addDecision(
				res.state,
				meta,
				action.cardId,
				action.expectedVersion,
				"Accepted low-risk Review card",
				"applied",
			),
		};
	}
	if (action.kind === "return") {
		const res = applyReturnCard(
			state,
			{ cardId: action.cardId, expectedVersion: action.expectedVersion, reason: action.reason },
			meta,
		);
		return {
			state: addDecision(
				res.state,
				meta,
				action.cardId,
				action.expectedVersion,
				`Returned: ${action.reason}`,
				"applied",
			),
		};
	}
	if (action.kind === "prioritize") {
		const res = applyUpdateCard(
			state,
			{ cardId: action.cardId, expectedVersion: action.expectedVersion, priority: action.priority },
			{ ...meta, actorKind: meta.actorKind ?? "ai" },
		);
		return {
			state: addDecision(
				res.state,
				meta,
				action.cardId,
				action.expectedVersion,
				`Set priority to ${action.priority}`,
				"applied",
			),
		};
	}
	if (action.kind === "archive_duplicate") {
		const res = applyArchiveCard(state, { cardId: action.cardId, reason: action.reason }, meta);
		return { state: res.state };
	}
	// followup_blocked
	const card = requireCard(state, action.cardId);
	const updated = addActivity(
		{ ...card, updatedAt: meta.now as EpochMs },
		meta,
		`Follow-up on blocker: ${action.note.trim().slice(0, 300)}`,
	);
	return {
		state: addAudit(
			{ ...state, revision: state.revision + 1, cards: { ...state.cards, [updated.id]: updated } },
			meta,
			"orchestrator.followup",
			`Follow-up on ${formatCardNumber(updated.number)}`,
			"ok",
			updated.id,
		),
	};
}

function assertWorkerOwnsCard(
	state: BoardState,
	card: KanbanCard,
	callerSessionId: SessionId,
	dispatchId: string,
): void {
	if (card.activeDispatchId === undefined || card.activeDispatchId !== dispatchId) {
		failDomain("workerForbidden", "Worker report does not match the active dispatch");
	}
	const projectBinding = card.projectId ? state.bindings[card.projectId] : undefined;
	if (
		projectBinding === undefined ||
		!projectBinding.authorized ||
		projectBinding.sessionId !== callerSessionId ||
		projectBinding.bindingGen === undefined
	) {
		failDomain("workerForbidden", "Worker session is not the active authorized binding for this card");
	}
	const dispatch = state.dispatches[dispatchId];
	if (
		dispatch === undefined ||
		dispatch.cardId !== card.id ||
		dispatch.projectId !== projectBinding.projectId ||
		dispatch.sessionId !== callerSessionId ||
		dispatch.bindingGen !== projectBinding.bindingGen ||
		dispatch.status === "cancelled" ||
		dispatch.status === "escalated"
	) {
		failDomain("workerForbidden", "Worker report does not match an active authorized dispatch");
	}
	if (card.binding !== undefined) {
		if (
			card.binding.status !== "active" ||
			card.binding.sessionId !== callerSessionId ||
			card.binding.dispatchId !== dispatchId ||
			card.activeDispatchId !== card.binding.dispatchId ||
			card.binding.bindingGen !== projectBinding.bindingGen
		) {
			failDomain("workerForbidden", "Card binding is detached or belongs to an older generation");
		}
		return;
	}
	if (
		card.workerSessionId === undefined ||
		card.workerSessionId !== callerSessionId ||
		card.activeDispatchId === undefined
	) {
		failDomain("workerForbidden", "Worker session does not own this active dispatch");
	}
}

/** Records verifiable evidence submitted by the card's bound Worker session. */
export function applyWorkerSubmitEvidence(
	state: BoardState,
	input: {
		readonly cardId: string;
		readonly dispatchId: string;
		readonly callerSessionId: SessionId;
		readonly label: string;
		readonly sourceVersion?: string;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	const card = requireCard(state, input.cardId);
	if (card.archived !== undefined) failDomain("cardArchived");
	assertWorkerOwnsCard(state, card, input.callerSessionId, input.dispatchId);
	const label = input.label.trim().slice(0, 500);
	if (!label) failDomain("evidenceRequired");
	const item = {
		id: meta.newId(),
		label,
		...(input.sourceVersion === undefined ? {} : { sourceVersion: input.sourceVersion }),
		stale: false,
		at: meta.now as EpochMs,
	};
	const updated = addActivity(
		{
			...card,
			version: card.version + 1,
			evidence: [item, ...card.evidence].slice(0, CARD_LIMITS.evidence),
			updatedAt: meta.now as EpochMs,
		},
		meta,
		`Worker evidence submitted: ${label}`,
	);
	const baseState = { ...state, revision: state.revision + 1, cards: { ...state.cards, [updated.id]: updated } };
	const invalidated = applyInvalidateCardApprovals(baseState, updated.id, "Evidence changed", meta).state;
	const woken = markPendingWake(invalidated, "worker.evidence", meta.now);
	return { state: woken, card: woken.cards[updated.id]! };
}

/** Records a blocker reported by the card's bound Worker session. */
export function applyWorkerReportBlocker(
	state: BoardState,
	input: {
		readonly cardId: string;
		readonly dispatchId: string;
		readonly callerSessionId: SessionId;
		readonly reason: string;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	const card = requireCard(state, input.cardId);
	if (card.archived !== undefined) failDomain("cardArchived");
	assertWorkerOwnsCard(state, card, input.callerSessionId, input.dispatchId);
	const reason = input.reason.trim().slice(0, 300);
	const updated = addActivity(
		{
			...card,
			version: card.version + 1,
			flags: { ...card.flags, blockedReason: reason },
			updatedAt: meta.now as EpochMs,
		},
		meta,
		`Worker reported blocker: ${reason}`,
	);
	return {
		state: markPendingWake(
			{ ...state, revision: state.revision + 1, cards: { ...state.cards, [updated.id]: updated } },
			"worker.blocker",
			meta.now,
		),
		card: updated,
	};
}

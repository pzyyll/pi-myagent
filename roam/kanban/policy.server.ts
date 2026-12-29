// Authorization and concurrency policy: resolves dispatch targets strictly from server-side project bindings
// (never trusting model-supplied session IDs), checks pause state, archived state, authorization, and per-project caps.

import { type BoardState, type KanbanCard, type ProjectBinding, type RunMode } from "./contract.ts";
import { failDomain, requireCard } from "./store.server.ts";

export type OrchestratorActionKind =
	| "list_cards"
	| "followup_blocked"
	| "prioritize"
	| "return"
	| "accept"
	| "archive_duplicate"
	| "dispatch"
	| "request_approval";

/** Enforces the three run modes (`manual`, `suggest`, `limited`) strictly for AI/Orchestrator actions. */
export function assertRunModeAllows(runMode: RunMode, action: OrchestratorActionKind): void {
	if (runMode === "manual") {
		failDomain("paused", "Orchestrator actions are disabled in manual mode");
	}
	if (runMode === "suggest") {
		if (action === "list_cards" || action === "followup_blocked") return;
		failDomain("forbidden", `Run mode 'suggest' forbids '${action}'; only reading and suggestion notes are allowed`);
	}
}

/** Returns the count of active (non-archived `in_progress`) cards currently owned by `projectId`. */
export function activeCardCountForProject(state: BoardState, projectId: string, excludeCardId?: string): number {
	let count = 0;
	for (const card of Object.values(state.cards)) {
		if (card.archived !== undefined || card.id === excludeCardId) continue;
		if (card.projectId === projectId && card.stage === "in_progress") count++;
	}
	return count;
}

/**
 * Resolves the authorized target binding for dispatching `cardId`. Refuses unbound projects, revoked sessions,
 * archived cards, globally paused boards, and projects already at their concurrency limit.
 */
export function resolveDispatchTarget(
	state: BoardState,
	cardId: string,
	options: { readonly ignorePause?: boolean; readonly autoDispatch?: boolean } = {},
): { readonly card: KanbanCard; readonly binding: ProjectBinding } {
	const card = requireCard(state, cardId);
	if (card.archived !== undefined) failDomain("cardArchived");
	if (!options.ignorePause && state.config.paused) failDomain("paused");
	if (!card.projectId) failDomain("projectUnbound");
	const binding = state.bindings[card.projectId];
	if (binding === undefined || binding.projectId !== card.projectId) failDomain("projectUnbound");
	if (!binding.authorized) failDomain("sessionRevoked");
	if (binding.authorizedBy === undefined || binding.bindingGen === undefined) {
		failDomain("sessionRevoked", "Missing binding authorization record");
	}
	if (binding.readOnly) {
		failDomain("forbidden", "Read-only binding cannot enforce tool restrictions for dispatch");
	}
	if (options.autoDispatch && card.source === "event_center" && !binding.toolIsolationVerified) {
		failDomain("forbidden", "Worker lacks verified tool isolation for external event dispatch");
	}
	const active = activeCardCountForProject(state, card.projectId, card.id);
	if (active >= binding.maxConcurrent) failDomain("projectBusy");
	return { card, binding };
}

/** Validates whether a card update or dispatch can proceed under a caller's identity. */
export function assertOrchestratorCannotClearReview(action: string): never {
	failDomain("orchestratorCannotClearReview", `myroam.kanban: ${action} cannot clear requiresReview`);
}

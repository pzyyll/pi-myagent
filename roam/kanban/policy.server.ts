// Authorization and concurrency policy: resolves dispatch targets strictly from server-side project bindings
// (never trusting model-supplied session IDs), checks pause state, archived state, authorization, and per-project caps.

import { type BoardState, type KanbanCard, type ProjectBinding } from "./contract.ts";
import { failDomain, requireCard } from "./store.server.ts";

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
	options: { readonly ignorePause?: boolean } = {},
): { readonly card: KanbanCard; readonly binding: ProjectBinding } {
	const card = requireCard(state, cardId);
	if (card.archived !== undefined) failDomain("cardArchived");
	if (!options.ignorePause && state.config.paused) failDomain("paused");
	if (!card.projectId) failDomain("projectUnbound");
	const binding = state.bindings[card.projectId];
	if (binding === undefined) failDomain("projectUnbound");
	if (!binding.authorized) failDomain("sessionRevoked");
	const active = activeCardCountForProject(state, card.projectId, card.id);
	if (active >= binding.maxConcurrent) failDomain("projectBusy");
	return { card, binding };
}

/** Validates whether a card update or dispatch can proceed under a caller's identity. */
export function assertOrchestratorCannotClearReview(action: string): never {
	failDomain("orchestratorCannotClearReview", `myroam.kanban: ${action} cannot clear requiresReview`);
}

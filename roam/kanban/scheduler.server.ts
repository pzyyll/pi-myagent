// Background scheduler: per-board lease management, wakeup coalescing, budget/model availability guards,
// and model-free Done auto-archive sweep.

import { type BoardState, type EpochMs, DEFAULT_LEASE_TTL_MS, formatCardNumber } from "./contract.ts";
import { addActivity, addAudit, archiveBlockOfSafe, type TransitionMeta } from "./scheduler-helpers.ts";

/** Acquires or renews the board's scheduler lease so only one background runner schedules wakes at a time. */
export function acquireBoardLease(
	state: BoardState,
	holder: string,
	now: number,
	ttlMs: number = DEFAULT_LEASE_TTL_MS,
): { readonly state: BoardState; readonly acquired: boolean } {
	const current = state.lease;
	if (current !== undefined && current.holder !== holder && current.expiresAt > now) {
		return { state, acquired: false };
	}
	return {
		acquired: true,
		state: {
			...state,
			lease: {
				holder,
				expiresAt: (now + ttlMs) as EpochMs,
				pendingWake: current?.pendingWake ?? false,
				...(current?.lastWakeAt === undefined ? {} : { lastWakeAt: current.lastWakeAt }),
			},
		},
	};
}

/** Auto-archives eligible Done cards past `config.autoArchiveDays` without calling any model. */
export function runAutoArchiveSweep(
	state: BoardState,
	meta: TransitionMeta,
): { readonly state: BoardState; readonly archived: string[] } {
	const days = state.config.autoArchiveDays;
	if (days <= 0) return { state, archived: [] };
	const thresholdMs = days * 24 * 60 * 60 * 1000;
	let current = state;
	const archived: string[] = [];

	for (const card of Object.values(state.cards)) {
		if (card.archived !== undefined || card.stage !== "done") continue;
		if (card.doneAt === undefined || meta.now - card.doneAt < thresholdMs) continue;
		if (archiveBlockOfSafe(card, current.approvals) !== undefined) continue;
		const reason = `Auto-archived after ${days} days in Done`;
		const updated = addActivity(
			{
				...card,
				version: card.version + 1,
				updatedAt: meta.now as EpochMs,
				archived: {
					at: meta.now as EpochMs,
					by: "scheduler",
					reason,
					prevStage: "done",
				},
			},
			meta,
			reason,
		);
		current = addAudit(
			{
				...current,
				revision: current.revision + 1,
				cards: { ...current.cards, [updated.id]: updated },
			},
			meta,
			"card.auto_archive",
			`${formatCardNumber(updated.number)} auto-archived`,
			"ok",
			updated.id,
		);
		archived.push(updated.id);
	}
	return { state: current, archived };
}

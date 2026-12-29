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

const WAKE_BASE_BACKOFF_MS = 2_000;
const WAKE_MAX_BACKOFF_MS = 60_000;

/** Acknowledges only `sentVersion`; if a newer event bumped `wakeVersion` during send, `pendingWake` stays true. */
export function applyAcknowledgeWake(state: BoardState, sentVersion: number, now: number): BoardState {
	const lease = state.lease;
	if (lease === undefined) return state;
	const latestVersion = lease.wakeVersion ?? 0;
	const ackedWakeVersion = Math.max(lease.ackedWakeVersion ?? 0, sentVersion);
	const stillPending = latestVersion > ackedWakeVersion;
	const nextLease = {
		...lease,
		lastWakeAt: now as EpochMs,
		ackedWakeVersion,
		pendingWake: stillPending,
		wakeAttempts: 0,
	};
	delete (nextLease as { wakeNextAttemptAt?: EpochMs }).wakeNextAttemptAt;
	delete (nextLease as { wakeLastError?: string }).wakeLastError;
	return { ...state, revision: state.revision + 1, lease: nextLease };
}

/** Retains `pendingWake: true` with exponential backoff when an Orchestrator wakeup send fails. */
export function applyFailWake(state: BoardState, error: string, now: number): BoardState {
	const lease = state.lease;
	if (lease === undefined) return state;
	const attempts = (lease.wakeAttempts ?? 0) + 1;
	const delayMs = Math.min(WAKE_MAX_BACKOFF_MS, WAKE_BASE_BACKOFF_MS * 2 ** (attempts - 1));
	return {
		...state,
		revision: state.revision + 1,
		lease: {
			...lease,
			pendingWake: true,
			wakeAttempts: attempts,
			wakeNextAttemptAt: (now + delayMs) as EpochMs,
			wakeLastError: error.slice(0, 300),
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

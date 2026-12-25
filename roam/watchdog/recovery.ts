// Per-conversation, per-run recovery accounting: distinct confirmed watchdog interruptions count against a streak.
// State is local to the worker and transient; a new run or detaching resets a conversation's count.

import { defineTask } from "@earendil-works/pi-roam/v1/worker";
import { WATCHDOG_RECOVERY_BUDGET, WATCHDOG_RECOVERY_LIMIT } from "./policy.ts";

export type RecoveryDecision = "continue" | "stop";

export type RecoveryEvent = {
	readonly conversation: string;
	/** `LiveRun.first` of the run, or `undefined` when the run key is missing. */
	readonly runKey: string | undefined;
	/** Host-issued ID of the managed task the watchdog interrupted. */
	readonly taskId: string;
};

export type ConversationRecovery = {
	readonly runKey: string;
	readonly taskIds: readonly string[];
	readonly limitReached: boolean;
};

export type RecoveryState = {
	readonly conversations: Readonly<Record<string, ConversationRecovery>>;
};

export type RecoveryResult = {
	readonly state: RecoveryState;
	/** `stop` only on the incident that newly reaches the streak limit. */
	readonly decision: RecoveryDecision;
	/** False when the run key is missing: per-call limits stay, but run-level protection is unavailable. */
	readonly runLevelAvailable: boolean;
};

const EMPTY: RecoveryState = { conversations: {} };

/**
 * Records one confirmed watchdog intervention. Distinct managed task IDs count once per conversation and run; the
 * third distinct ID without recovery reaches the budget and answers `stop` once. A missing run key records nothing and reports
 * run-level protection unavailable. A different run key starts a fresh count.
 */
export function recordIncident(state: RecoveryState | undefined, event: RecoveryEvent): RecoveryResult {
	const base = state ?? EMPTY;
	if (event.runKey === undefined) {
		if (base.conversations[event.conversation] === undefined) {
			return { state: base, decision: "continue", runLevelAvailable: false };
		}
		const conversations = { ...base.conversations };
		delete conversations[event.conversation];
		return { state: { conversations }, decision: "continue", runLevelAvailable: false };
	}
	const existing = base.conversations[event.conversation];
	const sameRun = existing !== undefined && existing.runKey === event.runKey;
	if (sameRun && (existing.limitReached || existing.taskIds.includes(event.taskId))) {
		return { state: base, decision: "continue", runLevelAvailable: true };
	}
	const taskIds = sameRun ? [...existing.taskIds, event.taskId] : [event.taskId];
	const reached = taskIds.length >= WATCHDOG_RECOVERY_BUDGET;
	const next: ConversationRecovery = { runKey: event.runKey, taskIds, limitReached: reached };
	const conversations = { ...base.conversations, [event.conversation]: next };
	return {
		state: { conversations },
		decision: reached && !(sameRun && existing.limitReached) ? "stop" : "continue",
		runLevelAvailable: true,
	};
}

/** Forgets a conversation's recovery count (its observation detached, or the run ended). */
export function detachRecovery(state: RecoveryState | undefined, conversation: string): RecoveryState {
	const base = state ?? EMPTY;
	if (base.conversations[conversation] === undefined) return base;
	const conversations = { ...base.conversations };
	delete conversations[conversation];
	return { conversations };
}

/** Whether this conversation and run already reached the streak limit and new managed calls must be blocked. */
export function isRecoveryStopped(
	state: RecoveryState | undefined,
	conversation: string,
	runKey: string | undefined,
): boolean {
	if (runKey === undefined) return false;
	const entry = state?.conversations[conversation];
	return entry !== undefined && entry.runKey === runKey && entry.limitReached;
}

/** Input of the after-tools task that ends a run at its tool-round boundary. */
export type WatchdogTerminationInput = { readonly reason: string };

/** What the after-tools task answers: end the run at this round boundary, without another model request. */
export type WatchdogTerminationResult = { readonly terminate: true };

/**
 * The after-tools task of the recovery limit: it completes at once with `{ terminate: true }`, which ends the run as
 * a terminated round. It runs as a child of the generation, not as a tool control of an aborted call.
 */
export const WatchdogTerminationTask = defineTask<
	WatchdogTerminationInput,
	{ phase: "answer" },
	WatchdogTerminationResult,
	object
>({
	name: "myroam.watchdog.termination",
	version: 1,
	initial: () => ({ phase: "answer" }),
	phases: {
		answer: (_task, runtime, context) =>
			runtime.commit(
				() => ({
					status: "terminal",
					outcome: { status: "completed", result: { terminate: true } },
				}),
				context,
			),
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/** One worker's recovery counts, with the report-once guard for missing run keys. */
export type RecoveryTracker = {
	record(event: RecoveryEvent): RecoveryResult;
	stopped(conversation: string, runKey: string | undefined): boolean;
	detach(conversation: string): void;
	reset(): void;
	/** True the first time a missing run key is reported for this conversation since its last reset or detach. */
	noteUnavailable(conversation: string): boolean;
	noteResult(conversation: string, failed: boolean, managed: boolean): void;
	finishRound(conversation: string, runKey: string | undefined): void;
};

/** Makes an empty tracker; its state lives only in this worker. */
export function createRecoveryTracker(): RecoveryTracker {
	let state: RecoveryState | undefined;
	const reportedUnavailable = new Set<string>();
	// A failed child disqualifies the whole round, even if its parent handles the error.
	const rounds = new Map<string, "failed" | "clean">();
	return {
		record(event) {
			const result = recordIncident(state, event);
			state = result.state;
			rounds.set(event.conversation, "failed");
			if (result.runLevelAvailable) reportedUnavailable.delete(event.conversation);
			return result;
		},
		noteResult(conversation, failed, managed) {
			if (!state?.conversations[conversation]) return;
			if (failed) rounds.set(conversation, "failed");
			else if (managed && !rounds.has(conversation)) rounds.set(conversation, "clean");
		},
		finishRound(conversation, runKey) {
			const clean = rounds.get(conversation) === "clean";
			rounds.delete(conversation);
			const streak = state?.conversations[conversation];
			if (clean && streak && streak.runKey === runKey && !streak.limitReached) {
				state = detachRecovery(state, conversation);
			}
		},
		stopped: (conversation, runKey) => isRecoveryStopped(state, conversation, runKey),
		detach(conversation) {
			rounds.delete(conversation);
			state = detachRecovery(state, conversation);
			reportedUnavailable.delete(conversation);
		},
		reset() {
			state = undefined;
			reportedUnavailable.clear();
			rounds.clear();
		},
		noteUnavailable(conversation) {
			if (reportedUnavailable.has(conversation)) return false;
			reportedUnavailable.add(conversation);
			return true;
		},
	};
}

/** The after-tools task input for the fixed recovery stop reason. */
export const RECOVERY_TERMINATION_INPUT: WatchdogTerminationInput = { reason: WATCHDOG_RECOVERY_LIMIT };

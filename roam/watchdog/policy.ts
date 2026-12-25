export const BASH_TIMEOUT_MIN_MINUTES = 1;
export const BASH_TIMEOUT_MAX_MINUTES = 120;
export const BASH_TIMEOUT_DEFAULT_MINUTES = 15;

/** Seconds a Bash call may run when the caller gives no timeout. */
export const WATCHDOG_BASH_DEFAULT_SECONDS = BASH_TIMEOUT_DEFAULT_MINUTES * 60;

/** The longest Bash timeout the watchdog leaves in place, in seconds. */
export const WATCHDOG_BASH_MAX_SECONDS = BASH_TIMEOUT_MAX_MINUTES * 60;

/** The largest timeout Durable's Bash tool accepts, in seconds; larger values stay for the host's validation to refuse. */
const BASH_TOOL_MAX_TIMEOUT_SECONDS = 2_147_483.647;

/** Milliseconds of active code-mode script execution without an unfinished nested call, per call. */
export const WATCHDOG_SCRIPT_ACTIVE_MS = 900_000;

/** Milliseconds between the monitor's own ticks, independent of output. */
export const WATCHDOG_TICK_MS = 1_000;

/** Milliseconds the monitor waits for a marked task's terminal result before it reports an unconfirmed cancellation. */
export const WATCHDOG_CANCEL_CONFIRM_MS = 10_000;

/** Matching repeated traceback blocks needed within the window before a call is suspect. */
export const WATCHDOG_PROGRESS_MATCHES = 20;

/** Milliseconds of the window in which 20 matching blocks mark a call suspect. */
export const WATCHDOG_PROGRESS_WINDOW_MS = 10_000;

/** Milliseconds of continued matching failures required after suspicion before an early interruption. */
export const WATCHDOG_PROGRESS_GRACE_MS = 15_000;

/** Milliseconds without new output after which a call is marked suspect only. */
export const WATCHDOG_PROGRESS_SILENCE_MS = 600_000;

/** UTF-8 bytes of raw output text retained per call for block parsing and window comparison. */
export const WATCHDOG_PROGRESS_RETAINED_BYTES = 16 * 1024;

/** Occurrence times retained per call. */
export const WATCHDOG_PROGRESS_OCCURRENCES = 20;

/** Distinct confirmed watchdog interruptions without a successful recovery round. */
export const WATCHDOG_RECOVERY_BUDGET = 3;

/** The fixed reason and diagnostic codes the watchdog uses, never built from command output. */
export const WATCHDOG_TIMEOUT_CAPPED = "WATCHDOG_TIMEOUT_CAPPED";
export const WATCHDOG_ACTIVE_TIME = "WATCHDOG_ACTIVE_TIME";
export const WATCHDOG_REPEATED_ERROR = "WATCHDOG_REPEATED_ERROR";
export const WATCHDOG_BASH_TIMEOUT = "WATCHDOG_BASH_TIMEOUT";
export const WATCHDOG_CANCEL_UNCONFIRMED = "WATCHDOG_CANCEL_UNCONFIRMED";
export const WATCHDOG_RECOVERY_LIMIT = "WATCHDOG_RECOVERY_LIMIT";
export const WATCHDOG_RUN_LEVEL_UNAVAILABLE = "WATCHDOG_RUN_LEVEL_UNAVAILABLE";
export const WATCHDOG_OBSERVATION_LOST = "WATCHDOG_OBSERVATION_LOST";

/** The progress detector's limits. */
export type ProgressLimits = {
	readonly matches: number;
	readonly windowMs: number;
	readonly graceMs: number;
	readonly silenceMs: number;
	readonly retainedBytes: number;
	readonly occurrences: number;
};

/** The progress limits of the first release. */
export const DEFAULT_PROGRESS_LIMITS: ProgressLimits = {
	matches: WATCHDOG_PROGRESS_MATCHES,
	windowMs: WATCHDOG_PROGRESS_WINDOW_MS,
	graceMs: WATCHDOG_PROGRESS_GRACE_MS,
	silenceMs: WATCHDOG_PROGRESS_SILENCE_MS,
	retainedBytes: WATCHDOG_PROGRESS_RETAINED_BYTES,
	occurrences: WATCHDOG_PROGRESS_OCCURRENCES,
};

/** Milliseconds as seconds with one decimal, for the fixed watchdog texts. */
export function formatElapsed(elapsedMs: number): string {
	return `${(elapsedMs / 1000).toFixed(1)} s`;
}

/** The fixed model-facing text of one watchdog interruption: reason, elapsed time, and what to do next. */
export function interruptionMessage(code: string, elapsedMs: number): string {
	const measure =
		code === WATCHDOG_ACTIVE_TIME ? `${formatElapsed(elapsedMs)} of active script time` : formatElapsed(elapsedMs);
	return `Watchdog interrupted this call: ${code} after ${measure}. Check partial effects, then change strategy.`;
}

/** The fixed text of the recovery limit: a visible stop reason that never claims the user's task succeeded. */
export function recoveryLimitMessage(): string {
	return `Watchdog stopped automatic recovery for this run (${WATCHDOG_RECOVERY_LIMIT}) after ${WATCHDOG_RECOVERY_BUDGET} watchdog interruptions without a successful recovery round. The run ended at the tool-round boundary and the task is not complete. Check partial effects, then start a new request to continue.`;
}

/** The limits of the first release. A test worker entry may pass other values to the same factory. */
export type WatchdogPolicy = {
	readonly bashDefaultSeconds: number;
	readonly bashMaxSeconds: number;
	readonly scriptActiveMs: number;
	readonly tickMs: number;
	readonly cancelConfirmMs: number;
	readonly progress: ProgressLimits;
};

/** The policy when no test entry overrides it. */
export const DEFAULT_WATCHDOG_POLICY: WatchdogPolicy = {
	bashDefaultSeconds: WATCHDOG_BASH_DEFAULT_SECONDS,
	bashMaxSeconds: WATCHDOG_BASH_MAX_SECONDS,
	scriptActiveMs: WATCHDOG_SCRIPT_ACTIVE_MS,
	tickMs: WATCHDOG_TICK_MS,
	cancelConfirmMs: WATCHDOG_CANCEL_CONFIRM_MS,
	progress: DEFAULT_PROGRESS_LIMITS,
};

/** Why a Bash call runs with the timeout it gets. */
export type BashTimeoutSource = "caller" | "default" | "capped";

/** A Bash call's timeout after the watchdog bounded it. */
export type BoundedBashTimeout = {
	readonly arguments: Readonly<Record<string, unknown>>;
	/** The timeout the call runs with, in seconds. */
	readonly effectiveSeconds: number;
	/** The valid timeout the caller asked for; `undefined` when it gave none. */
	readonly requestedSeconds: number | undefined;
	readonly source: BashTimeoutSource;
};

function isValidBashTimeout(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= BASH_TOOL_MAX_TIMEOUT_SECONDS;
}

/**
 * Bounds one Bash call's timeout: a missing timeout gets the policy's default; a valid explicit timeout within the cap
 * is kept; a valid larger one is capped. Invalid values are left to the host's validation. The result is idempotent: a
 * second call on its own arguments keeps the same effective limit.
 */
export function boundBashArguments(
	args: Readonly<Record<string, unknown>>,
	policy: Pick<WatchdogPolicy, "bashDefaultSeconds" | "bashMaxSeconds">,
): BoundedBashTimeout | undefined {
	const copy: Record<string, unknown> = { ...args };
	const timeout = args.timeout;
	if (timeout === undefined) {
		copy.timeout = policy.bashDefaultSeconds;
		return {
			arguments: copy,
			effectiveSeconds: policy.bashDefaultSeconds,
			requestedSeconds: undefined,
			source: "default",
		};
	}
	if (!isValidBashTimeout(timeout)) return undefined;
	if (timeout > policy.bashMaxSeconds) {
		copy.timeout = policy.bashMaxSeconds;
		return {
			arguments: copy,
			effectiveSeconds: policy.bashMaxSeconds,
			requestedSeconds: timeout,
			source: "capped",
		};
	}
	return {
		arguments: copy,
		effectiveSeconds: timeout,
		requestedSeconds: timeout,
		source: "caller",
	};
}

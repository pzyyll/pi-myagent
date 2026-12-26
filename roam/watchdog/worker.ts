// The watchdog on a session's worker: one always-installed extension and the monitor that follows the session's live
// calls. The default facet uses the named policy; a test worker entry may call `setupWatchdog` with shorter limits.

import {
	contribute,
	defineFacet,
	type Context,
	type FacetHost,
	type FacetSelf,
	type PiRoamPrincipal,
	reportError,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	defineExtension,
	type Extension,
	GenerationTask,
	type GenerationHooks,
	hook,
	type HookApi,
	hookTask,
	LiveDoc,
	type ToolExecutionResult,
	type ToolHooks,
	ToolTask,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	type HeldThing,
	SessionHarness,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { WatchdogSettingsKind } from "./contract.ts";
import { CallMonitor } from "./monitor.ts";
import { watchdogPlugin } from "./plugin.ts";
import {
	DEFAULT_WATCHDOG_POLICY,
	interruptionMessage,
	recoveryLimitMessage,
	WATCHDOG_BASH_TIMEOUT,
	WATCHDOG_RECOVERY_LIMIT,
	WATCHDOG_RUN_LEVEL_UNAVAILABLE,
	type WatchdogPolicy,
} from "./policy.ts";
import {
	createRecoveryTracker,
	RECOVERY_TERMINATION_INPUT,
	type RecoveryTracker,
	WatchdogTerminationTask,
} from "./recovery.ts";

/** Whether a tool result carries the Harness's own abort diagnostic. */
function hasAbortDiagnostic(result: ToolExecutionResult): boolean {
	return (
		result.diagnostics?.some((diagnostic) => diagnostic.severity === "error" && diagnostic.code === "aborted") ===
		true
	);
}

function hasDiagnostic(result: ToolExecutionResult, code: string): boolean {
	return result.diagnostics?.some((diagnostic) => diagnostic.code === code) === true;
}

/** Whether the result is Durable Bash tool's own timeout thrown for the timeout the watchdog gave the call. */
function isHostTimeout(result: ToolExecutionResult, effectiveSeconds: number): boolean {
	const expected = `Command timed out after ${effectiveSeconds} seconds`;
	return (
		result.diagnostics?.some(
			(diagnostic) =>
				diagnostic.severity === "error" && diagnostic.code === "tool_error" && diagnostic.message === expected,
		) === true
	);
}

/** Appends the fixed interruption diagnostic and model-facing text, keeping the original error state and output. */
export function appendInterruption(result: ToolExecutionResult, code: string, elapsedMs: number): ToolExecutionResult {
	const message = interruptionMessage(code, elapsedMs);
	return {
		...result,
		output: [...(result.output ?? []), { type: "text", text: message }],
		diagnostics: [...(result.diagnostics ?? []), { severity: "error", code, message }],
	};
}

/** Appends the fixed recovery-limit diagnostic and model-facing text, keeping the original error state. */
export function appendRecoveryLimit(result: ToolExecutionResult): ToolExecutionResult {
	const message = recoveryLimitMessage();
	return {
		...result,
		output: [...(result.output ?? []), { type: "text", text: message }],
		diagnostics: [...(result.diagnostics ?? []), { severity: "error", code: WATCHDOG_RECOVERY_LIMIT, message }],
	};
}

/** The run key of a hook's conversation: `LiveRun.first`, never the generation task ID. */
async function runKeyOf(api: HookApi, context: Context): Promise<string | undefined> {
	const live = await api.snapshot(LiveDoc, api.conversationId, context);
	const first = live?.run?.first;
	return first === undefined ? undefined : String(first);
}

/** The watchdog extension of one worker: hooks over its policy's limits, the monitor's marks and recovery counts. */
export function createWatchdogExtension(
	policy: WatchdogPolicy,
	monitor: CallMonitor,
	recovery: RecoveryTracker,
): Extension {
	const beforeTool: ToolHooks["beforeTool"] = async (call, api, context) => {
		if (call.name !== "bash" && call.name !== "codemode") return undefined;
		if (call.name === "bash" && call.arguments.timeout !== undefined) return undefined;
		try {
			await monitor.ensureObserved(api.conversationId, context);
		} catch {
			// Observation loss must not block a tool: the monitor reports it and per-call limits stay in effect.
		}
		try {
			const runKey = await runKeyOf(api, context);
			if (runKey !== undefined && recovery.stopped(String(api.conversationId), runKey)) {
				return { block: recoveryLimitMessage() };
			}
		} catch {
			// A missing run key keeps per-call limits and leaves run-level protection unavailable.
		}
		if (call.name !== "bash") return undefined;
		const timeout = policy.bashDefaultSeconds;
		monitor.watchBash(api.taskId, timeout);
		return { arguments: { ...call.arguments, timeout } };
	};

	const afterTool: ToolHooks["afterTool"] = async (call, result, api, context) => {
		let updated = result;
		let confirmedCode: string | undefined;
		if (call.name === "bash") {
			const timeout = monitor.finishBash(api.taskId);
			if (timeout === undefined) return undefined;
			if (isHostTimeout(updated, timeout)) {
				if (!hasDiagnostic(updated, WATCHDOG_BASH_TIMEOUT)) {
					updated = appendInterruption(updated, WATCHDOG_BASH_TIMEOUT, timeout * 1000);
				}
				confirmedCode = WATCHDOG_BASH_TIMEOUT;
			}
		}
		const mark = monitor.markFor(api.conversationId, api.taskId);
		if (mark !== undefined && hasAbortDiagnostic(updated)) {
			if (!hasDiagnostic(updated, mark.code)) {
				updated = appendInterruption(updated, mark.code, mark.elapsedMs);
			}
			confirmedCode = mark.code;
		}
		let runKey: string | undefined | null;
		const getRunKey = async (): Promise<string | undefined> => {
			if (runKey === undefined) runKey = (await runKeyOf(api, context)) ?? null;
			return runKey === null ? undefined : runKey;
		};
		const conversation = String(api.conversationId);
		if (confirmedCode !== undefined) {
			const currentRun = await getRunKey();
			const outcome = recovery.record({
				conversation,
				runKey: currentRun,
				taskId: String(api.taskId),
			});
			if (!outcome.runLevelAvailable && recovery.noteUnavailable(conversation)) {
				reportError(
					`watchdog: ${WATCHDOG_RUN_LEVEL_UNAVAILABLE}`,
					new Error("Run-level recovery protection is unavailable because the run key is missing."),
					context,
				);
			}
		}
		const managed = call.name === "bash" || call.name === "codemode";
		recovery.noteResult(conversation, updated.isError === true, managed);
		if (call.parent === undefined && managed) {
			const currentRun = await getRunKey();
			if (
				currentRun !== undefined &&
				recovery.stopped(conversation, currentRun) &&
				!hasDiagnostic(updated, WATCHDOG_RECOVERY_LIMIT)
			) {
				updated = appendRecoveryLimit(updated);
			}
		}
		return updated === result ? undefined : updated;
	};

	const afterTools: NonNullable<GenerationHooks["afterTools"]> = async (_assistant, _results, api, context) => {
		const runKey = await runKeyOf(api, context);
		const conversation = String(api.conversationId);
		recovery.finishRound(conversation, runKey);
		if (!recovery.stopped(conversation, runKey)) return undefined;
		return { tasks: [hookTask(WatchdogTerminationTask, { ...RECOVERY_TERMINATION_INPUT })] };
	};

	return defineExtension({
		name: watchdogPlugin.id("agent"),
		hooks: [hook(ToolTask, { beforeTool, afterTool }), hook(GenerationTask, { afterTools })],
		tasks: [WatchdogTerminationTask],
	});
}

/** Registers the watchdog's extension and monitor for `policy`; tests may add their own fixture extensions. */
export function setupWatchdog(
	host: FacetHost<PiRoamPrincipal>,
	self: FacetSelf,
	policy: WatchdogPolicy,
	extras: readonly Extension[] = [],
): void {
	const recovery = createRecoveryTracker();
	const monitor = new CallMonitor({
		policy,
		onDetach: (conversation) => recovery.detach(conversation),
		onReset: () => recovery.reset(),
	});
	self.contribute(HarnessPlugins, [createWatchdogExtension(policy, monitor, recovery), ...extras]);
	contribute(host, watchdogPlugin.id("monitor"), (object) => {
		const harnesses = object.registry(SessionHarness);
		object.onLive(async (context) => {
			await monitor.run(harnesses, context);
		});
	});
}

export default defineFacet((host, self) => {
	let settings: HeldThing<typeof WatchdogSettingsKind> | undefined;
	// A kind implementing an interface registers on every host (a holder through the interface needs it).
	thingHarness(self, WatchdogSettingsKind, (things) => {
		settings = things.at(-1);
		return {};
	});
	setupWatchdog(host, self, {
		...DEFAULT_WATCHDOG_POLICY,
		get bashDefaultSeconds() {
			const ref = settings?.ref;
			const read = ref?.state.value.kind === "live" ? withTicks(ref, "read") : undefined;
			return read ? read.bashTimeoutMinutes.value * 60 : DEFAULT_WATCHDOG_POLICY.bashDefaultSeconds;
		},
	});
});

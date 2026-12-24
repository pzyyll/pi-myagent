// One tool call's lifetime: the caller's cancellation and the 30-second timeout, as one signal; how a failure reads
// to the model (never a remote body, header or credential).

import { WebToolsAbortError, WebToolsError } from "./deepseek.ts";

export const DEFAULT_TIMEOUT_MS = 30_000;

export interface ToolCall {
	readonly signal: AbortSignal;
	readonly timeoutMessage: string;
	throwIfStopped(): void;
	describeFailure(error: unknown): string;
}

/** A call's signal (cancelled by `userSignal` or by `timeoutMs`) and its failure wording. */
export function startCall(userSignal: AbortSignal | undefined, timeoutMs: number = DEFAULT_TIMEOUT_MS): ToolCall {
	const deadline = performance.now() + timeoutMs;
	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	const signal = userSignal ? AbortSignal.any([userSignal, timeoutSignal]) : timeoutSignal;
	const timeoutMessage = `DeepSeek tools API request timed out after ${timeoutMs} ms.`;

	return {
		signal,
		timeoutMessage,
		throwIfStopped() {
			signal.throwIfAborted();
			if (performance.now() >= deadline) throw new WebToolsError(timeoutMessage);
		},
		describeFailure(error: unknown): string {
			if (userSignal?.aborted) return "Request cancelled.";
			if (timeoutSignal.aborted) return timeoutMessage;
			if (error instanceof WebToolsError) return error.message;
			if (error instanceof WebToolsAbortError) return "Request cancelled.";
			return "DeepSeek request failed.";
		},
	};
}

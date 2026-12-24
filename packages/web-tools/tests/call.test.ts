// Shared Web Tools call lifetime and failure wording.
import { describe, expect, it } from "bun:test";
import { startCall } from "../src/call.ts";
import { WebToolsAbortError, WebToolsError } from "../src/deepseek.ts";

describe("web-tools call lifetime", () => {
	it("reports a caller's cancellation first", () => {
		const controller = new AbortController();
		controller.abort();
		const call = startCall(controller.signal);
		expect(call.signal.aborted).toBe(true);
		expect(call.describeFailure(new Error("anything"))).toBe("Request cancelled.");
		expect(() => call.throwIfStopped()).toThrow();
	});

	it("reports the timeout when the deadline passes", async () => {
		const call = startCall(undefined, 10);
		await new Promise<void>((resolve) => call.signal.addEventListener("abort", () => resolve(), { once: true }));
		expect(call.describeFailure(new WebToolsAbortError("Request aborted."))).toBe(call.timeoutMessage);
		expect(call.timeoutMessage).toContain("timed out after 10 ms");
		expect(() => call.throwIfStopped()).toThrow();
	});

	it("maps known and unknown failures", () => {
		const call = startCall(undefined, 1_000);
		expect(call.describeFailure(new WebToolsError("HTTP 500."))).toBe("HTTP 500.");
		expect(call.describeFailure(new WebToolsAbortError("Request aborted."))).toBe("Request cancelled.");
		expect(call.describeFailure(new Error("socket closed"))).toBe("DeepSeek request failed.");
		expect(call.describeFailure("text")).toBe("DeepSeek request failed.");
		expect(() => call.throwIfStopped()).not.toThrow();
	});
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { startCall } from "../../../shared/web-tools/call.ts";
import { WebToolsAbortError, WebToolsError } from "../../../shared/web-tools/deepseek.ts";

describe("web-tools call lifetime", () => {
	it("reports a caller's cancellation first", () => {
		const controller = new AbortController();
		controller.abort();
		const call = startCall(controller.signal);
		assert.equal(call.signal.aborted, true);
		assert.equal(call.describeFailure(new Error("anything")), "Request cancelled.");
		assert.throws(() => call.throwIfStopped());
	});

	it("reports the timeout when the deadline passes", async () => {
		const call = startCall(undefined, 10);
		await new Promise<void>((resolve) => call.signal.addEventListener("abort", () => resolve(), { once: true }));
		assert.equal(call.describeFailure(new WebToolsAbortError("Request aborted.")), call.timeoutMessage);
		assert.ok(call.timeoutMessage.includes("timed out after 10 ms"));
		assert.throws(() => call.throwIfStopped());
	});

	it("maps known and unknown failures", () => {
		const call = startCall(undefined, 1_000);
		assert.equal(call.describeFailure(new WebToolsError("HTTP 500.")), "HTTP 500.");
		assert.equal(call.describeFailure(new WebToolsAbortError("Request aborted.")), "Request cancelled.");
		assert.equal(call.describeFailure(new Error("socket closed")), "DeepSeek request failed.");
		assert.equal(call.describeFailure("text"), "DeepSeek request failed.");
		assert.doesNotThrow(() => call.throwIfStopped());
	});
});

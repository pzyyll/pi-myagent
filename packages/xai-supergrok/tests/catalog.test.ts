// Shared SuperGrok catalog parsing and effort menus.
import { describe, expect, it } from "bun:test";
import { parseRemoteModelEntry } from "../src/catalog.ts";

describe("parseRemoteModelEntry", () => {
	it("parses camelCase grok-build style entries", () => {
		const model = parseRemoteModelEntry({
			id: "grok-build",
			name: "Grok Build",
			contextWindow: 500_000,
			maxCompletionTokens: 64_000,
			supportsReasoningEffort: true,
			supportedInApi: false,
		});
		expect(model).toEqual({
			id: "grok-build",
			name: "Grok Build",
			reasoning: true,
			input: ["text", "image"],
			cost: { input: 1.0, output: 2.0, cacheRead: 0.2, cacheWrite: 0 },
			contextWindow: 500_000,
			maxTokens: 64_000,
		});
		expect(model?.reasoningEfforts).toBeUndefined();
	});
});

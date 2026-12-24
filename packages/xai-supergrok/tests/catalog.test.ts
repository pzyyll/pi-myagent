// Shared SuperGrok catalog parsing and effort menus.
import { describe, expect, it } from "bun:test";
import { catalogFromCacheModelsMap, parseRemoteModelEntry } from "../src/catalog.ts";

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

describe("catalogFromCacheModelsMap", () => {
	it("reads bare and wrapped entries, de-duplicates ids and skips malformed input", () => {
		const models = catalogFromCacheModelsMap({
			bare: { id: "grok-4.5", name: "Bare", contextWindow: 500_000, supportsReasoningEffort: true },
			wrapped: { info: { model: "grok-build", name: "Wrapped" }, api_key: "ignored" },
			duplicate: { id: "grok-4.5", name: "Duplicate" },
			hidden: { id: "secret", hidden: true },
			malformed: 42,
			empty: { model: "" },
		});
		expect(models.map((model) => model.id)).toEqual(["grok-4.5", "grok-build"]);
		expect(models[0]?.name).toBe("Bare");
		expect(models[0]?.reasoning).toBe(true);
		expect(models[1]?.name).toBe("Wrapped");
		expect(models[1]?.reasoning).toBe(false);
		expect(catalogFromCacheModelsMap(null)).toEqual([]);
		expect(catalogFromCacheModelsMap("not a map")).toEqual([]);
		expect(catalogFromCacheModelsMap([])).toEqual([]);
	});
});

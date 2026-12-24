// Shared fallback pricing for the SuperGrok catalog.
import { describe, expect, it } from "bun:test";
import { FALLBACK_CATALOG } from "../src/catalog.ts";
import { OFFICIAL_XAI_PRICING, resolveXaiModelCost, ZERO_COST } from "../src/pricing.ts";

describe("fallback pricing", () => {
	it("prices the fallback catalog from the official table", () => {
		const grok45 = FALLBACK_CATALOG.find((model) => model.id === "grok-4.5");
		expect(grok45?.cost).toEqual(OFFICIAL_XAI_PRICING["grok-4.5"]);
		expect(resolveXaiModelCost("grok-build")).toEqual({
			input: 1.0,
			output: 2.0,
			cacheRead: 0.2,
			cacheWrite: 0,
		});
		expect(resolveXaiModelCost("unknown-model")).toEqual(ZERO_COST);
	});
});

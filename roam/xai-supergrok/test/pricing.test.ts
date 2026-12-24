// The prefab xAI price table.
import assert from "node:assert/strict";
import { it } from "node:test";
import { OFFICIAL_XAI_PRICING, resolveXaiModelCost, ZERO_COST } from "../../../shared/xai-supergrok/pricing.ts";

it("resolves aliases and leaves unknown ids at zero", () => {
	assert.deepEqual(resolveXaiModelCost("grok-4.5"), OFFICIAL_XAI_PRICING["grok-4.5"]);
	assert.deepEqual(resolveXaiModelCost("grok-build"), OFFICIAL_XAI_PRICING["grok-build-0.1"]);
	assert.deepEqual(resolveXaiModelCost("composer-2.5-fast"), OFFICIAL_XAI_PRICING["grok-composer-2.5-fast"]);
	assert.deepEqual(resolveXaiModelCost("unknown-model"), ZERO_COST);
});

// Catalog parsing, effort menus, pricing and JWT peeks of the SuperGrok plugin.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	ALWAYS_ON_REASONING_THINKING_LEVEL_MAP,
	buildThinkingLevelMap,
	DEFAULT_CONTEXT_WINDOW,
	FALLBACK_CATALOG,
	LEGACY_REASONING_EFFORTS,
	modelsListUrl,
	parseReasoningEffortOptions,
	parseRemoteModelEntry,
	parseRemoteModels,
	peekJwtUserId,
	sanitizeModelsCatalog,
	thinkingLevelMapForCatalog,
} from "../../../shared/xai-supergrok/catalog.ts";

function jwt(payload: Record<string, unknown>): string {
	const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${encode({ alg: "none" })}.${encode(payload)}.sig`;
}

describe("fallback catalog", () => {
	it("has grok-4.5 and grok-build with their prices", () => {
		assert.deepEqual(
			FALLBACK_CATALOG.map((m) => m.id),
			["grok-4.5", "grok-build"],
		);
		const grok45 = FALLBACK_CATALOG.find((m) => m.id === "grok-4.5");
		assert.equal(grok45?.name, "Grok 4.5");
		assert.equal(grok45?.reasoning, true);
		assert.equal(grok45?.contextWindow, 500_000);
		assert.deepEqual(grok45?.cost, { input: 2.0, output: 6.0, cacheRead: 0.5, cacheWrite: 0 });
	});
});

describe("remote catalog parsing", () => {
	it("reads aliases, drops hidden models, and fills official prices", () => {
		const models = parseRemoteModels({
			data: [
				{ id: "grok-4.5", name: "Grok 4.5", supportsReasoningEffort: true, contextWindow: 500_000 },
				{ model: "grok-build", supportsReasoningEffort: false, hidden: false },
				{ id: "secret", hidden: true },
				{ _meta: { modelId: "grok-composer-2.5-fast", hidden: false } },
				{ id: "grok-4.5" },
				{},
			],
		});
		assert.deepEqual(
			models.map((m) => m.id),
			["grok-4.5", "grok-build", "grok-composer-2.5-fast"],
		);
		const build = models[1]!;
		assert.equal(build.contextWindow, DEFAULT_CONTEXT_WINDOW);
		assert.equal(build.reasoning, false);
		assert.deepEqual(build.cost, { input: 1.0, output: 2.0, cacheRead: 0.2, cacheWrite: 0 });
		assert.equal(models[2]!.reasoning, true);
	});
});

describe("reasoning efforts", () => {
	it("parses strings and value tables, canonicalising max to xhigh", () => {
		assert.deepEqual(parseReasoningEffortOptions(["low", { value: "max" }, "bogus", "low", { value: "minimal" }]), [
			"low",
			"xhigh",
			"minimal",
		]);
		assert.equal(parseReasoningEffortOptions([]), undefined);
	});
	it("builds the legacy menu and the offered menu", () => {
		assert.deepEqual(buildThinkingLevelMap(), {
			off: null,
			minimal: null,
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: "xhigh",
		});
		assert.deepEqual(buildThinkingLevelMap(["none", "high"]), {
			off: "none",
			minimal: null,
			low: null,
			medium: null,
			high: "high",
			xhigh: null,
		});
	});
	it("gives always-on composer models a fixed map and others none", () => {
		const composer = {
			id: "grok-composer-2.5-fast",
			name: "",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1,
			maxTokens: 1,
		};
		assert.deepEqual(thinkingLevelMapForCatalog(composer as never), ALWAYS_ON_REASONING_THINKING_LEVEL_MAP);
		const plain = { ...composer, id: "grok-build", reasoning: false };
		assert.equal(thinkingLevelMapForCatalog(plain as never), undefined);
		const server = parseRemoteModelEntry({
			id: "grok-x",
			supportsReasoningEffort: true,
			reasoningEfforts: ["low", "high"],
		});
		assert.deepEqual(buildThinkingLevelMap(server?.reasoningEfforts ?? LEGACY_REASONING_EFFORTS), {
			off: null,
			minimal: null,
			low: "low",
			medium: null,
			high: "high",
			xhigh: null,
		});
	});
	it("sanitises stored catalogs", () => {
		const good = FALLBACK_CATALOG[0]!;
		assert.deepEqual(
			sanitizeModelsCatalog([good, { id: "broken" }])?.map((m) => m.id),
			["grok-4.5"],
		);
		assert.equal(sanitizeModelsCatalog([{ id: "broken" }]), undefined);
	});
});

describe("attribution helpers", () => {
	it("peeks a JWT subject and builds the models URL", () => {
		assert.equal(peekJwtUserId(jwt({ sub: "user-1" })), "user-1");
		assert.equal(peekJwtUserId(jwt({ user_id: "user-2" })), "user-2");
		assert.equal(peekJwtUserId("not-a-jwt"), undefined);
		assert.equal(modelsListUrl("https://cli-chat-proxy.grok.com/v1/"), "https://cli-chat-proxy.grok.com/v1/models");
	});
});

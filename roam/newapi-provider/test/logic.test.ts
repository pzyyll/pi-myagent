// models.dev metadata, thinking-level maps, API routing and compat of the NewAPI gateway plugin.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	getGoogleThinkingConfig,
	getModelRoute,
	getThinkingLevelMap,
	modelsFromIds,
	parsePublicModelMetadataEntries,
	settingsFromEnv,
	toModelDefinition,
	toPublicModelMetadataMap,
} from "../logic.ts";

const MODEL_ID = "gpt-5.4";
const CANONICAL_ID = `openai/${MODEL_ID}`;
const EFFORTS = ["none", "low", "medium", "high", "xhigh"];

function catalog(reasoningOptions: unknown) {
	return {
		models: {
			[CANONICAL_ID]: {
				id: CANONICAL_ID,
				name: "GPT-5.4",
				reasoning: true,
				limit: { context: 1_050_000 },
				modalities: { input: ["text", "image"] },
			},
		},
		providers: {
			openai: {
				models: {
					[MODEL_ID]: {
						id: MODEL_ID,
						reasoning: true,
						reasoning_options: reasoningOptions,
						limit: { context: 200_000 },
					},
				},
			},
			openrouter: { models: { [CANONICAL_ID]: { reasoning_options: [{ type: "effort", values: ["max"] }] } } },
		},
	};
}

function metadataFrom(payload: Record<string, unknown>, id = MODEL_ID) {
	return toPublicModelMetadataMap(parsePublicModelMetadataEntries(payload)).get(id);
}

describe("models.dev metadata", () => {
	it("joins official effort data without replacing model facts", () => {
		const metadata = metadataFrom(catalog([{ type: "effort", values: EFFORTS }]));
		assert.equal(metadata?.contextWindow, 1_050_000);
		assert.deepEqual(metadata?.input, ["text", "image"]);
		assert.equal(metadata?.id, CANONICAL_ID);
		assert.deepEqual(metadata?.reasoningEfforts, EFFORTS);
		assert.deepEqual(getThinkingLevelMap(MODEL_ID, metadata), {
			off: "none",
			minimal: null,
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: "xhigh",
			max: null,
		});
	});
	it("effort data overrides model-name hardcodes", () => {
		assert.deepEqual(getThinkingLevelMap("gpt-5.6", { reasoningEfforts: ["high"] }), {
			off: null,
			minimal: null,
			low: null,
			medium: null,
			high: "high",
			xhigh: null,
			max: null,
		});
	});
	it("unknown, default and null effort values do not enable levels", () => {
		const metadata = metadataFrom(
			catalog([{ type: "effort", values: [null, "null", "default", "future", "low", "low"] }]),
		);
		assert.deepEqual(metadata?.reasoningEfforts, ["default", "future", "low"]);
		assert.deepEqual(getThinkingLevelMap(MODEL_ID, metadata), {
			off: null,
			minimal: null,
			low: "low",
			medium: null,
			high: null,
			xhigh: null,
			max: null,
		});
	});
	it("an explicit empty effort list disables all levels; toggles and budgets are not effort lists", () => {
		const empty = metadataFrom(catalog([{ type: "effort", values: [] }]));
		assert.ok(Object.values(getThinkingLevelMap(MODEL_ID, empty) ?? {}).every((value) => value === null));
		for (const options of [
			[],
			[{ type: "toggle" }],
			[{ type: "budget_tokens", min: 0 }],
			[null, { type: "effort", values: "high" }],
		]) {
			const metadata = metadataFrom(catalog(options));
			assert.equal(metadata?.reasoningEfforts, undefined);
			assert.deepEqual(getThinkingLevelMap(MODEL_ID, metadata), getThinkingLevelMap(MODEL_ID, undefined));
		}
	});
	it("legacy flat metadata and provider-only answers remain readable", () => {
		const payload = catalog([{ type: "effort", values: EFFORTS }]);
		assert.equal(
			metadataFrom((payload as { models: unknown }).models as Record<string, unknown>)?.reasoningEfforts,
			undefined,
		);
		assert.deepEqual(metadataFrom(payload.providers as Record<string, unknown>)?.reasoningEfforts, EFFORTS);
		const providerOnly = { ...payload, models: {} };
		assert.equal(metadataFrom(providerOnly)?.contextWindow, 200_000);
		assert.deepEqual(metadataFrom(providerOnly)?.reasoningEfforts, EFFORTS);
	});
});

describe("Gemini and other thinking maps", () => {
	it("keeps the Gemini 2.5 Pro budget mapping without effort metadata and prefers efforts when given", () => {
		assert.deepEqual(getThinkingLevelMap("gemini-2.5-pro", undefined), {
			off: null,
			minimal: "128",
			low: "2048",
			medium: "8192",
			high: "32768",
			xhigh: null,
			max: null,
		});
		const map = getThinkingLevelMap("gemini-2.5-pro", { reasoningEfforts: ["low", "high"] });
		assert.deepEqual(map, {
			off: null,
			minimal: null,
			low: "low",
			medium: null,
			high: "high",
			xhigh: null,
			max: null,
		});
		assert.deepEqual(getGoogleThinkingConfig({ id: "gemini-2.5-pro", thinkingLevelMap: map }, "high"), {
			enabled: true,
			level: "HIGH",
		});
		assert.throws(
			() => getGoogleThinkingConfig({ id: "gemini-2.5-pro", thinkingLevelMap: map }, "medium"),
			/Unsupported Google thinking level/,
		);
	});
	it("takes Gemini named levels from official data only", () => {
		for (const id of ["gemini-3-pro-preview", "gemini-3.1-pro-preview", "gemini-3.8-flash"]) {
			const metadata = metadataFrom(
				{ google: { models: { [id]: { reasoning_options: [{ type: "effort", values: ["medium"] }] } } } },
				id,
			);
			const map = getThinkingLevelMap(id, metadata);
			assert.deepEqual(map, {
				off: null,
				minimal: null,
				low: null,
				medium: "medium",
				high: null,
				xhigh: null,
				max: null,
			});
			assert.deepEqual(getGoogleThinkingConfig({ id, thinkingLevelMap: map }, "medium"), {
				enabled: true,
				level: "MEDIUM",
			});
		}
		const bare = getThinkingLevelMap("gemini-3-pro-preview", undefined);
		assert.deepEqual(bare, { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null });
		assert.throws(
			() => getGoogleThinkingConfig({ id: "gemini-3-pro-preview", thinkingLevelMap: bare }, "low"),
			/Unsupported Google thinking level/,
		);
	});
	it("uses the installed effort map for Gemini requests", () => {
		for (const [effort, level] of [
			["minimal", "MINIMAL"],
			["low", "LOW"],
			["medium", "MEDIUM"],
			["high", "HIGH"],
			["xhigh", "HIGH"],
			["max", "HIGH"],
		]) {
			assert.deepEqual(
				getGoogleThinkingConfig(
					{ id: "gemini-3-flash-preview", thinkingLevelMap: { high: effort as string } },
					"high",
				),
				{ enabled: true, level },
			);
		}
		assert.deepEqual(getGoogleThinkingConfig({ id: "gemini-3-flash-preview" }, undefined), { enabled: false });
		for (const id of ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite"]) {
			const map = getThinkingLevelMap(id, undefined);
			assert.deepEqual(getGoogleThinkingConfig({ id, thinkingLevelMap: map }, "high"), {
				enabled: true,
				budgetTokens: Number(map?.high),
			});
		}
		assert.deepEqual(getGoogleThinkingConfig({ id: "gemini-2.5-pro" }, undefined), {
			enabled: true,
			budgetTokens: 128,
		});
	});
	it("keeps DeepSeek high and max levels, and maps other families", () => {
		for (const metadata of [undefined, { reasoningEfforts: ["high", "max"] }]) {
			const map = getThinkingLevelMap("deepseek-v4.1-flash", metadata);
			assert.equal(map?.high, "high");
			assert.equal(map?.max, "max");
			assert.equal(map?.low, null);
		}
		assert.equal(getThinkingLevelMap("claude-opus-4-6", undefined)?.max, "max");
		assert.equal(getThinkingLevelMap("gpt-5-pro", undefined)?.high, "high");
	});
});

describe("model definitions and routing", () => {
	const settings = settingsFromEnv({});
	it("routes Claude, Gemini, GPT-5 and the rest to their APIs and addresses", () => {
		assert.deepEqual(getModelRoute("claude-opus-4-6", undefined, "https://gw.example"), {
			api: "anthropic-messages",
			baseUrl: "https://gw.example",
		});
		assert.deepEqual(getModelRoute("gemini-2.5-pro", undefined, "https://gw.example"), {
			api: "google-generative-ai",
			baseUrl: "https://gw.example/v1beta",
		});
		assert.deepEqual(getModelRoute("gpt-5.4", undefined, "https://gw.example"), {
			api: "openai-responses",
			baseUrl: "https://gw.example/v1",
		});
		assert.deepEqual(getModelRoute("qwen3-coder", undefined, "https://gw.example"), {
			api: "openai-completions",
			baseUrl: "https://gw.example/v1",
		});
	});
	it("builds a full definition with metadata, compat and thinking map", () => {
		const metadata = toPublicModelMetadataMap(
			parsePublicModelMetadataEntries(catalog([{ type: "effort", values: EFFORTS }])),
		);
		const model = toModelDefinition(MODEL_ID, metadata, "https://gw.example", settings);
		assert.equal(model.provider, "newapi");
		assert.equal(model.api, "openai-responses");
		assert.equal(model.baseUrl, "https://gw.example/v1");
		assert.equal(model.name, "GPT-5.4");
		assert.equal(model.contextWindow, 1_050_000);
		assert.deepEqual(model.input, ["text", "image"]);
		assert.equal(model.compat.maxTokensField, "max_completion_tokens");
		assert.equal(model.compat.supportsDeveloperRole, true);
		assert.equal(model.thinkingLevelMap?.high, "high");
	});
	it("names unknown models by formatting their id and using fallback limits", () => {
		const model = modelsFromIds(["qwen3-coder"], new Map(), "https://gw.example", settings)[0]!;
		assert.equal(model.id, "qwen3-coder");
		assert.equal(model.api, "openai-completions");
		assert.equal(model.baseUrl, "https://gw.example/v1");
		assert.equal(model.reasoning, false);
		assert.equal(model.contextWindow, 128_000);
		assert.equal(model.maxTokens, 4096);
		assert.equal(model.compat.maxTokensField, "max_tokens");
		assert.equal(model.compat.thinkingFormat, "qwen");
	});
});

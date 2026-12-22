// The NewAPI sign-in flow: it asks for the gateway key and base URL, lists the gateway's models, reads models.dev
// metadata and returns the credential with its catalog snapshot; a failed gateway falls back to NEWAPI_MODELS.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { modelsFromIds, settingsFromEnv } from "../logic.ts";
import { newApiFlow } from "../server.ts";

const originalFetch = globalThis.fetch;
const originalModels = process.env.NEWAPI_MODELS;
afterEach(() => {
	globalThis.fetch = originalFetch;
	if (originalModels === undefined) delete process.env.NEWAPI_MODELS;
	else process.env.NEWAPI_MODELS = originalModels;
});

function interaction(answers: string[]) {
	let index = 0;
	return {
		signal: new AbortController().signal,
		notify: () => {},
		prompt: async () => answers[index++] ?? "",
	};
}

describe("the NewAPI sign-in flow", () => {
	it("lists the gateway's models and routes them by model id", async () => {
		const seen: string[] = [];
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			seen.push(url);
			if (url.includes("models.dev"))
				return new Response(JSON.stringify({ models: {}, providers: {} }), { status: 200 });
			assert.equal(url, "https://gw.example/v1/models");
			const headers = new Headers(init?.headers as HeadersInit);
			assert.equal(headers.get("authorization"), "Bearer sk-flow");
			return new Response(
				JSON.stringify({
					data: [{ id: "gpt-5.4" }, { id: "qwen3-coder" }, { id: "claude-opus-4-6" }, { id: "gpt-5.4" }],
				}),
				{ status: 200 },
			);
		}) as typeof fetch;
		const flow = newApiFlow();
		assert.equal(flow.flow, "myroam.newapi.gateway");
		assert.deepEqual(
			flow.methods.map((method) => method.method),
			["api_key"],
		);
		const result = (await flow.run(
			interaction(["sk-flow", "https://gw.example/v1/"]) as never,
			{ method: "api_key", thing: null },
			{ abortSignal: undefined } as never,
		)) as {
			credential: { key: string; baseUrl: string };
			catalog: { models: { id: string; api: string; baseUrl: string }[]; fetchedAt: number; listed?: boolean };
		};
		assert.deepEqual(result.credential, { key: "sk-flow", baseUrl: "https://gw.example" });
		assert.equal(result.catalog.listed, true);
		assert.ok(result.catalog.fetchedAt > 0);
		assert.deepEqual(result.catalog.models.map((model) => model.id).sort(), [
			"claude-opus-4-6",
			"gpt-5.4",
			"qwen3-coder",
		]);
		const byId = new Map(result.catalog.models.map((model) => [model.id, model]));
		assert.equal(byId.get("gpt-5.4")?.api, "openai-responses");
		assert.equal(byId.get("gpt-5.4")?.baseUrl, "https://gw.example/v1");
		assert.equal(byId.get("qwen3-coder")?.api, "openai-completions");
		assert.equal(byId.get("claude-opus-4-6")?.api, "anthropic-messages");
		assert.equal(byId.get("claude-opus-4-6")?.baseUrl, "https://gw.example");
		assert.ok(seen.some((url) => url.includes("models.dev")));
	});

	it("falls back to NEWAPI_MODELS when the gateway does not answer", async () => {
		process.env.NEWAPI_MODELS = "alpha,beta";
		globalThis.fetch = (async (input: string | URL | Request) => {
			if (String(input).includes("models.dev")) return new Response(JSON.stringify({}), { status: 200 });
			return new Response("no gateway", { status: 502 });
		}) as typeof fetch;
		const result = (await newApiFlow().run(
			interaction(["sk-flow", "https://gw.example"]) as never,
			{ method: "api_key", thing: null },
			{ abortSignal: undefined } as never,
		)) as { catalog: { models: { id: string }[]; fetchedAt: number; listed?: boolean } };
		assert.deepEqual(
			result.catalog.models.map((model) => model.id),
			["alpha", "beta"],
		);
		assert.equal(result.catalog.fetchedAt, 0);
		assert.equal(result.catalog.listed, undefined);
		// The same fallback the helper builds from the current settings.
		const settings = settingsFromEnv();
		assert.deepEqual(
			modelsFromIds(["alpha", "beta"], new Map(), "https://gw.example", settings).map((model) => model.id),
			["alpha", "beta"],
		);
	});
});

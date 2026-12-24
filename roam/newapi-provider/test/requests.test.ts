// The gateway request code: each model's API and address from its definition, the key, provider headers and the
// session id header on the wire.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Api, Model } from "@earendil-works/pi-roam/v1/worker";
import { modelsFromIds, settingsFromEnv } from "../logic.ts";
import { newApiProvider, withSessionHeader } from "../requests.ts";

async function captureRequest(modelId: string, baseUrl = "https://gw.example", apiKey = "sk-test") {
	const settings = settingsFromEnv({});
	const model = modelsFromIds([modelId], new Map(), baseUrl, settings)[0]! as unknown as Model<Api>;
	const original = globalThis.fetch;
	let seen: { url: string; init: RequestInit | undefined } | undefined;
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		seen = { url: String(input), init };
		return new Response("upstream failed", { status: 500, headers: { "content-type": "text/plain" } });
	}) as typeof fetch;
	try {
		const stream = newApiProvider(settings).streamSimple(
			model,
			{ messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never,
			{
				apiKey,
				sessionId: "sess-1",
				headers: { "User-Agent": "test-agent", "X-Gateway-Test": "one" },
				env: { NEWAPI_SESSION_ID_HEADER: "x-session-id" },
				maxRetries: 0,
			},
		);
		const events = [];
		for await (const event of stream) events.push(event);
		assert.ok(seen, "the request went out");
		assert.ok(events.length > 0);
		return seen;
	} finally {
		globalThis.fetch = original;
	}
}

describe("the NewAPI gateway request code", () => {
	it("sends an openai-completions model to /v1/chat/completions with the key and session header", async () => {
		const seen = await captureRequest("qwen3-coder");
		assert.equal(seen.url, "https://gw.example/v1/chat/completions");
		const headers = new Headers(seen.init?.headers as HeadersInit);
		assert.equal(headers.get("authorization"), "Bearer sk-test");
		assert.equal(headers.get("x-session-id"), "sess-1");
		assert.equal(headers.get("user-agent"), "test-agent");
		assert.equal(headers.get("x-gateway-test"), "one");
		const body = JSON.parse(String(seen.init?.body)) as Record<string, unknown>;
		assert.equal(body.model, "qwen3-coder");
	});
	it("sends an openai-responses model to /v1/responses", async () => {
		const seen = await captureRequest("gpt-5.4");
		assert.equal(seen.url, "https://gw.example/v1/responses");
		const headers = new Headers(seen.init?.headers as HeadersInit);
		assert.equal(headers.get("authorization"), "Bearer sk-test");
		assert.equal(headers.get("x-session-id"), "sess-1");
	});
	it("sends a Claude model to the gateway itself as anthropic-messages and a Gemini model to /v1beta", async () => {
		const claude = await captureRequest("claude-opus-4-6");
		assert.match(claude.url, /^https:\/\/gw\.example\/v1\/messages(?:\?|$)/);
		const gemini = await captureRequest("gemini-2.5-pro");
		assert.match(gemini.url, /^https:\/\/gw\.example\/v1beta\//);
	});
	it("leaves the session header out when the request asked for no cache retention", () => {
		const options = withSessionHeader(
			{ headers: { A: "b" }, sessionId: "sess-1", cacheRetention: "none" as const },
			"x-session-id",
		);
		assert.deepEqual(options.headers, { A: "b" });
		const cached = withSessionHeader(
			{ headers: { A: "b" }, sessionId: "sess-1", cacheRetention: "short" as const },
			"x-session-id",
		);
		assert.deepEqual(cached.headers, { A: "b", "x-session-id": "sess-1" });
	});
});

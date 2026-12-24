// The SuperGrok wire contract: Responses payload alignment, product headers and model definitions.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Api, Model } from "@earendil-works/pi-roam/v1/worker";
import { FALLBACK_CATALOG } from "../../../shared/xai-supergrok/catalog.ts";
import { catalogToDefinition, XAI_RESPONSES_COMPAT } from "../models.ts";
import {
	alignGrokBuildResponsesPayload,
	applyGrokBuildProductHeaders,
	buildUserAgent,
	requestHeaders,
	streamSuperGrok,
} from "../provider-code.ts";

describe("Responses payload alignment", () => {
	it("strips cache fields and forces a concise reasoning summary", () => {
		const aligned = alignGrokBuildResponsesPayload({
			prompt_cache_key: "k",
			prompt_cache_retention: "24h",
			reasoning: { effort: "high" },
		});
		assert.deepEqual(aligned, { reasoning: { effort: "high", summary: "concise" } });
	});
	it("adds reasoning to a body without it and leaves non-objects alone", () => {
		assert.deepEqual(alignGrokBuildResponsesPayload({ input: [] }), { input: [], reasoning: { summary: "concise" } });
		assert.equal(alignGrokBuildResponsesPayload("text"), "text");
		assert.equal(alignGrokBuildResponsesPayload(null), null);
	});
	it("strips effort for always-on composer models only", () => {
		assert.deepEqual(
			alignGrokBuildResponsesPayload(
				{ reasoning: { effort: "high", summary: "auto" } },
				{ modelId: "grok-composer-2.5-fast" },
			),
			{ reasoning: { summary: "concise" } },
		);
		assert.deepEqual(alignGrokBuildResponsesPayload({ reasoning: { effort: "high" } }, { modelId: "grok-4.5" }), {
			reasoning: { effort: "high", summary: "concise" },
		});
	});
});

describe("product headers", () => {
	it("builds the grok-shell user agent", () => {
		assert.match(buildUserAgent("1.0.46"), /^grok-shell\/1\.0\.46 \([a-z0-9_]+; [a-z0-9_]+\)$/);
	});
	it("adds attribution and peeks the user id from the bearer when none is given", () => {
		const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
		const token = `${encode({ alg: "none" })}.${encode({ sub: "user-9" })}.sig`;
		const headers: Record<string, string | null> = {};
		applyGrokBuildProductHeaders(headers, {
			convId: "c1",
			reqId: "r1",
			sessionId: "s1",
			modelId: "grok-4.5",
			agentId: "a1",
			accessToken: token,
		});
		assert.equal(headers["x-grok-conv-id"], "c1");
		assert.equal(headers["x-grok-req-id"], "r1");
		assert.equal(headers["x-grok-session-id"], "s1");
		assert.equal(headers["x-grok-model-override"], "grok-4.5");
		assert.equal(headers["x-grok-agent-id"], "a1");
		assert.equal(headers["x-grok-user-id"], "user-9");
	});
});

describe("request headers", () => {
	const model = catalogToDefinition(FALLBACK_CATALOG[0]!) as unknown as Model<Api>;
	it("marks proxy requests with token-auth attribution and no OpenAI session header", () => {
		const headers = requestHeaders(model, {
			apiKey: "token-1",
			env: { XAI_SUPERGROK_AGENT_ID: "agent-1", XAI_SUPERGROK_USER_ID: "user-1" },
			sessionId: "conv-1",
		});
		assert.equal(headers["Authorization"], undefined);
		assert.equal(headers["authorization"], undefined);
		assert.equal(headers["x-xai-token-auth"], "xai-grok-cli");
		assert.equal(headers["x-authenticateresponse"], "authenticate-response");
		assert.equal(headers["x-grok-session-id"], "conv-1");
		assert.equal(headers["x-grok-agent-id"], "agent-1");
		assert.equal(headers["x-grok-user-id"], "user-1");
		assert.equal(headers.session_id, null);
		assert.equal(headers["x-grok-client-identifier"], "grok-shell");
	});
	it("does not attribute token-auth headers on the public api.x.ai endpoint", () => {
		const apiModel = { ...model, baseUrl: "https://api.x.ai/v1" } as Model<Api>;
		const headers = requestHeaders(apiModel, {
			apiKey: "token-1",
			env: { XAI_SUPERGROK_AGENT_ID: "agent-1", XAI_SUPERGROK_USER_ID: "user-1" },
		});
		assert.equal(headers["x-xai-token-auth"], null);
		assert.equal(headers["x-authenticateresponse"], null);
		assert.equal(headers["x-grok-user-id"], undefined);
	});
});

describe("model definitions", () => {
	it("maps a catalog entry to an openai-responses model with compat and effort map", () => {
		const definition = catalogToDefinition(FALLBACK_CATALOG[0]!, "https://cli-chat-proxy.grok.com/v1");
		assert.equal(definition.api, "openai-responses");
		assert.equal(definition.provider, "xai-supergrok");
		assert.equal(definition.baseUrl, "https://cli-chat-proxy.grok.com/v1");
		assert.deepEqual(definition.compat, XAI_RESPONSES_COMPAT);
		assert.equal(definition.maxTokens, 128_000);
		assert.equal((definition.thinkingLevelMap as Record<string, unknown>).high, "high");
		const build = catalogToDefinition(FALLBACK_CATALOG[1]!);
		assert.equal(build.reasoning, false);
		assert.equal("thinkingLevelMap" in build, false);
	});
});

describe("the request stream", () => {
	it("sends an aligned Responses request to cli-chat-proxy with product headers", async () => {
		const definition = catalogToDefinition(FALLBACK_CATALOG[0]!, "https://cli-chat-proxy.grok.com/v1");
		const model = definition as unknown as Model<Api>;
		const original = globalThis.fetch;
		let seen: { url: string; init: RequestInit | undefined } | undefined;
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			seen = { url: String(input), init };
			return new Response("upstream failed", { status: 500, headers: { "content-type": "text/plain" } });
		}) as typeof fetch;
		try {
			const stream = streamSuperGrok(model, { messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never, {
				apiKey: "access-token",
				sessionId: "session-1",
				env: { XAI_SUPERGROK_AGENT_ID: "agent-1", XAI_SUPERGROK_USER_ID: "user-1" },
				maxRetries: 0,
			});
			const events = [];
			for await (const event of stream) events.push(event);
			assert.ok(seen, "the request went out");
			assert.equal(seen.url, "https://cli-chat-proxy.grok.com/v1/responses");
			const headers = new Headers(seen.init?.headers as HeadersInit);
			assert.equal(headers.get("authorization"), "Bearer access-token");
			assert.equal(headers.get("x-xai-token-auth"), "xai-grok-cli");
			assert.equal(headers.get("x-grok-client-identifier"), "grok-shell");
			assert.equal(headers.get("x-grok-session-id"), "session-1");
			assert.equal(headers.get("x-grok-agent-id"), "agent-1");
			assert.equal(headers.get("x-grok-user-id"), "user-1");
			assert.equal(headers.get("session_id"), null);
			const body = JSON.parse(String(seen.init?.body)) as Record<string, unknown>;
			assert.equal("prompt_cache_key" in body, false);
			assert.equal("prompt_cache_retention" in body, false);
			assert.deepEqual(body.reasoning, { summary: "concise" });
			assert.ok(events.length > 0);
		} finally {
			globalThis.fetch = original;
		}
	});
});

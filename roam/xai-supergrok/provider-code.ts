// The SuperGrok request code on a session's worker: the subscription wire contract at the provider layer.
// Every request goes to pi-ai's OpenAI Responses implementation with grok-build's headers and payload shape.

import type {
	Api,
	Model,
	OpenAIResponsesOptions,
	Provider,
	ProviderStreams,
	SimpleStreamOptions,
	TranscriptContext,
} from "@earendil-works/pi-roam/v1/worker";
import { openAIResponsesApi } from "@earendil-works/pi-roam/v1/worker";
import { isAlwaysOnReasoningModel, isRecord, peekJwtUserId } from "../../shared/xai-supergrok/catalog.ts";
import { SUPERGROK_PROVIDER } from "./contract.ts";
import { ENV_AGENT_ID, ENV_USER_ID, XAI_RESPONSES_COMPAT } from "./models.ts";

// Lockstepped grok-build CLI version sent as x-grok-client-version header.
const GROK_CLIENT_VERSION = "1.0.46";
// Match grok-build sampler DEFAULT_CLIENT_IDENTIFIER / AGENT_PRODUCT.
const CLIENT_IDENTIFIER = "grok-shell";
const CLIENT_MODE_HEADER = "x-grok-client-mode";
const CLIENT_MODE_VALUE = "interactive";
const CLIENT_IDENTIFIER_HEADER = "x-grok-client-identifier";
const TOKEN_AUTH_HEADER = "X-XAI-Token-Auth";
const TOKEN_AUTH_VALUE = "xai-grok-cli";
const AUTHENTICATE_RESPONSE_HEADER = "x-authenticateresponse";
const AUTHENTICATE_RESPONSE_VALUE = "authenticate-response";
const SESSION_ID_HEADER = "x-grok-session-id";
const MODEL_OVERRIDE_HEADER = "x-grok-model-override";
const USER_ID_HEADER = "x-grok-user-id";

/** Map process.platform → grok-build PlatformInfo.os. */
function platformOs(): string {
	switch (process.platform) {
		case "darwin":
			return "macos";
		case "win32":
			return "windows";
		default:
			return process.platform;
	}
}

/** Map process.arch → grok-build PlatformInfo.arch. */
function platformArch(): string {
	switch (process.arch) {
		case "arm64":
			return "aarch64";
		case "x64":
			return "x86_64";
		default:
			return process.arch;
	}
}

/** User-Agent matching grok-build sampler: `grok-shell/<ver> (os; arch)`. */
export function buildUserAgent(version: string = GROK_CLIENT_VERSION): string {
	return `${CLIENT_IDENTIFIER}/${version} (${platformOs()}; ${platformArch()})`;
}

/**
 * Strip OpenAI-style cache fields pi-ai may inject.
 * grok-build CreateResponse leaves prompt_cache_key / prompt_cache_retention unset
 * and always sets reasoning.summary = concise (effort may be unset).
 * Always-on models (composer-2.5) reject explicit effort, so it is stripped too.
 */
export function alignGrokBuildResponsesPayload(payload: unknown, opts?: { modelId?: string }): unknown {
	if (!isRecord(payload)) return payload;
	const next: Record<string, unknown> = { ...payload };
	delete next.prompt_cache_key;
	delete next.prompt_cache_retention;

	const stripEffort = opts?.modelId ? isAlwaysOnReasoningModel(opts.modelId) : false;
	if (isRecord(next.reasoning)) {
		const reasoning: Record<string, unknown> = { ...next.reasoning, summary: "concise" };
		if (stripEffort) delete reasoning.effort;
		next.reasoning = reasoning;
	} else {
		next.reasoning = { summary: "concise" };
	}
	return next;
}

/** Product headers grok-build attaches on every sampling request (GrokRequestHeaders). */
export function applyGrokBuildProductHeaders(
	headers: Record<string, string | null>,
	opts: {
		convId?: string;
		reqId?: string;
		sessionId?: string;
		modelId?: string;
		agentId?: string;
		accessToken?: string;
		userId?: string;
		turnIdx?: string;
	},
): void {
	if (opts.convId) headers["x-grok-conv-id"] = opts.convId;
	if (opts.reqId) headers["x-grok-req-id"] = opts.reqId;
	if (opts.sessionId) headers[SESSION_ID_HEADER] = opts.sessionId;
	if (opts.modelId) headers[MODEL_OVERRIDE_HEADER] = opts.modelId;
	if (opts.agentId) headers["x-grok-agent-id"] = opts.agentId;
	if (opts.turnIdx) headers["x-grok-turn-idx"] = opts.turnIdx;
	const userId = opts.userId || (opts.accessToken ? peekJwtUserId(opts.accessToken) : undefined);
	if (userId) headers[USER_ID_HEADER] = userId;
}

function productHeaders(): Record<string, string> {
	return {
		"User-Agent": buildUserAgent(),
		"x-grok-client-version": GROK_CLIENT_VERSION,
		[CLIENT_IDENTIFIER_HEADER]: CLIENT_IDENTIFIER,
		[CLIENT_MODE_HEADER]: CLIENT_MODE_VALUE,
	};
}

/** True for the cli-chat-proxy production host, or loopback (local test servers). */
function isCliChatProxyUrl(url: string | undefined): boolean {
	if (!url) return false;
	try {
		const host = new URL(url).hostname;
		return host === "cli-chat-proxy.grok.com" || host === "localhost" || host === "127.0.0.1" || host === "[::1]";
	} catch {
		return false;
	}
}

/** Every header of one request: product headers, attribution, and suppression of the API's own session header. */
export function requestHeaders(model: Model<Api>, options: SimpleStreamOptions): Record<string, string | null> {
	const headers: Record<string, string | null> = {};
	for (const source of [model.headers, options.headers]) {
		for (const [name, value] of Object.entries(source ?? {})) headers[name.toLowerCase()] = value;
	}
	delete headers["user-agent"];
	Object.assign(headers, productHeaders());

	const env = options.env ?? {};
	const sessionId = options.sessionId || headers[SESSION_ID_HEADER] || crypto.randomUUID();
	const authorization = headers.authorization;
	const accessToken =
		(typeof authorization === "string" ? authorization.match(/^Bearer\s+(.+)$/i)?.[1] : undefined) ?? options.apiKey;
	const proxy = isCliChatProxyUrl(model.baseUrl);
	const convId = headers["x-grok-conv-id"];
	applyGrokBuildProductHeaders(headers, {
		convId: typeof convId === "string" && convId ? convId : sessionId,
		reqId: `xai-perm-auto-${crypto.randomUUID()}`,
		sessionId,
		modelId: model.id,
		agentId: env[ENV_AGENT_ID],
		accessToken: proxy ? accessToken : undefined,
		userId: proxy ? env[ENV_USER_ID] : undefined,
	});

	headers[TOKEN_AUTH_HEADER.toLowerCase()] = proxy ? TOKEN_AUTH_VALUE : null;
	headers[AUTHENTICATE_RESPONSE_HEADER] = proxy ? AUTHENTICATE_RESPONSE_VALUE : null;
	headers.session_id = null;
	return headers;
}

let streams: ProviderStreams | undefined;
function responses(): ProviderStreams {
	streams ??= openAIResponsesApi();
	return streams;
}

/** Apply the subscription wire contract for every caller, including direct runtime requests. */
export function streamSuperGrok(
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions & OpenAIResponsesOptions = {},
): ReturnType<ProviderStreams["streamSimple"]> {
	const requestModel = {
		...model,
		api: "openai-responses",
		headers: undefined,
		compat: { ...model.compat, ...XAI_RESPONSES_COMPAT },
	} as Model<"openai-responses">;
	const requestOptions: SimpleStreamOptions & OpenAIResponsesOptions = {
		...options,
		headers: requestHeaders(model, options),
		onPayload: async (payload, responded) => {
			const aligned = alignGrokBuildResponsesPayload(payload, { modelId: model.id });
			const replacement = await options.onPayload?.(aligned, responded);
			return alignGrokBuildResponsesPayload(replacement === undefined ? aligned : replacement, {
				modelId: model.id,
			});
		},
	};
	const api = responses();
	const full = "reasoningEffort" in options || "reasoningSummary" in options || "serviceTier" in options;
	return full
		? api.stream(requestModel, context, requestOptions)
		: api.streamSimple(requestModel, context, requestOptions as SimpleStreamOptions);
}

/** This plugin's request code for `ModelProviderCode`: a provider whose requests speak the SuperGrok wire contract. */
export function superGrokProvider(): Provider {
	return {
		id: SUPERGROK_PROVIDER,
		name: "xAI SuperGrok",
		auth: { apiKey: { name: "OAuth", resolve: async () => undefined } },
		getModels: () => [],
		stream: (model, context, options) =>
			streamSuperGrok(model, context, (options ?? {}) as SimpleStreamOptions & OpenAIResponsesOptions),
		streamSimple: (model, context, options) =>
			streamSuperGrok(model, context, (options ?? {}) as SimpleStreamOptions & OpenAIResponsesOptions),
	};
}

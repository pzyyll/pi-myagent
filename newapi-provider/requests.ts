// The NewAPI gateway request code on a session's worker: each model's definition names its backend API and
// base URL; requests go to pi-ai's implementation of that API, with the gateway's session id header added.

import type {
	Api,
	Model,
	Provider,
	ProviderStreams,
	SimpleStreamOptions,
	StreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import {
	anthropicMessagesApi,
	googleGenerativeAIApi,
	openAICompletionsApi,
	openAIResponsesApi,
} from "@earendil-works/pi-roam/v1/worker";
import { NEWAPI_PROVIDER, type NewApiBackendApi, type NewApiSettings, settingsFromEnv } from "./logic.ts";

/** pi-ai's lazy request code of each API a NewAPI model routes to. */
const FACTORIES: Record<NewApiBackendApi, () => ProviderStreams> = {
	"openai-completions": openAICompletionsApi,
	"openai-responses": openAIResponsesApi,
	"anthropic-messages": anthropicMessagesApi,
	"google-generative-ai": googleGenerativeAIApi,
};

function isBackendApi(api: string): api is NewApiBackendApi {
	return (
		api === "openai-completions" ||
		api === "openai-responses" ||
		api === "anthropic-messages" ||
		api === "google-generative-ai"
	);
}

/** Adds the gateway's session id header to a request (unless the request asked for no caching). */
export function withSessionHeader<O extends StreamOptions | SimpleStreamOptions | undefined>(
	options: O,
	sessionIdHeader: string,
): O {
	if (options === undefined) return options;
	const sessionId = options.cacheRetention === "none" ? undefined : options.sessionId;
	if (!sessionId) return options;
	return { ...options, headers: { ...(options.headers ?? {}), [sessionIdHeader]: sessionId } };
}

/** The gateway's request code: one model provider whose models speak the APIs their definitions name. */
export function newApiProvider(settings: NewApiSettings = settingsFromEnv()): Provider {
	const made = new Map<NewApiBackendApi, ProviderStreams>();
	const streamsOf = (api: string): ProviderStreams => {
		if (!isBackendApi(api)) throw new Error(`NewAPI gateway: no request code for the API ${api}`);
		let streams = made.get(api);
		if (streams === undefined) {
			streams = FACTORIES[api]();
			made.set(api, streams);
		}
		return streams;
	};
	return {
		id: NEWAPI_PROVIDER,
		name: settings.providerName,
		auth: { apiKey: { name: "API key", resolve: async () => undefined } },
		getModels: () => [],
		stream: (model: Model<Api>, context, options) => {
			const sessionOptions = options as StreamOptions | undefined;
			return streamsOf(model.api).stream(
				model,
				context,
				withSessionHeader(
					sessionOptions,
					sessionOptions?.env?.NEWAPI_SESSION_ID_HEADER ?? settings.sessionIdHeader,
				),
			);
		},
		streamSimple: (model: Model<Api>, context, options) => {
			const sessionOptions = options as SimpleStreamOptions | undefined;
			return streamsOf(model.api).streamSimple(
				model,
				context,
				withSessionHeader(
					sessionOptions,
					sessionOptions?.env?.NEWAPI_SESSION_ID_HEADER ?? settings.sessionIdHeader,
				),
			);
		},
	};
}

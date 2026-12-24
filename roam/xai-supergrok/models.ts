// How a catalog entry becomes a pi-ai model definition: shared by the server's definitions and the worker's requests.

import type { CatalogModel } from "../../shared/xai-supergrok/catalog.ts";
import { thinkingLevelMapForCatalog } from "../../shared/xai-supergrok/catalog.ts";
import { SUPERGROK_PROVIDER } from "./contract.ts";

/** The environment key the server passes the account's user id in, when its credential knows one. */
export const ENV_USER_ID = "XAI_SUPERGROK_USER_ID";
/** The environment key the server passes the Pi's stable x-grok-agent-id in. */
export const ENV_AGENT_ID = "XAI_SUPERGROK_AGENT_ID";

/** The subscription wire contract for Responses requests on cli-chat-proxy (grok-build's shape). */
export const XAI_RESPONSES_COMPAT = {
	supportsDeveloperRole: false,
	sessionAffinityFormat: "openai-nosession",
	supportsLongCacheRetention: false,
} as const;

/**
 * The cli-chat-proxy base URL, or api.x.ai when GROK_OAUTH_USE_API_URL is set to anything but "0"/"false".
 * Read on the server for definitions and catalog fetches.
 */
export function oauthBaseUrl(env: Record<string, string | undefined> = process.env): string {
	const flag = env.GROK_OAUTH_USE_API_URL;
	return flag && flag !== "0" && flag !== "false" ? "https://api.x.ai/v1" : "https://cli-chat-proxy.grok.com/v1";
}

/** A catalog entry's fields as a plain pi-ai model definition (JSON: undefined fields are left out). */
export function catalogToDefinition(entry: CatalogModel, baseUrl: string = oauthBaseUrl()): Record<string, unknown> {
	const thinkingLevelMap = thinkingLevelMapForCatalog(entry);
	return {
		id: entry.id,
		name: entry.name,
		api: "openai-responses",
		provider: SUPERGROK_PROVIDER,
		baseUrl,
		reasoning: entry.reasoning,
		...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
		input: [...entry.input],
		cost: { ...entry.cost },
		contextWindow: entry.contextWindow,
		maxTokens: entry.maxTokens,
		compat: { ...XAI_RESPONSES_COMPAT },
	};
}

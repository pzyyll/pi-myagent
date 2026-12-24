// Where the local Grok Build files live, for the optional read-only import of its session and catalog.
// This plugin never writes ~/.grok: Pi Roam keeps its own credential in the vault and its catalog in its store.

import { homedir } from "node:os";
import { join } from "node:path";

export { authScopeKey, OIDC_CLIENT_ID, OIDC_ISSUER } from "../../packages/xai-supergrok/src/grok-auth.ts";

export const GROK_AUTH_FILE = "auth.json";
export const GROK_BUILD_MODELS_CACHE_FILE = "models_cache.json";
export const GROK_AGENT_ID_FILE = "agent_id";

export function grokHome(): string {
	return process.env.GROK_HOME || join(homedir(), ".grok");
}

export function grokAgentIdPath(): string {
	return join(grokHome(), GROK_AGENT_ID_FILE);
}

export function grokAuthPath(): string {
	return join(grokHome(), GROK_AUTH_FILE);
}

export function grokBuildModelsCachePath(): string {
	return join(grokHome(), GROK_BUILD_MODELS_CACHE_FILE);
}

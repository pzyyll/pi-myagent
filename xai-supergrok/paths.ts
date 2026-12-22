// Where the local Grok Build files live, for the optional read-only import of its session and catalog.
// This plugin never writes ~/.grok: Pi Roam keeps its own credential in the vault and its catalog in its store.

import { homedir } from "node:os";
import { join } from "node:path";

export const OIDC_ISSUER = "https://auth.x.ai";
export const OIDC_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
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

/** auth.json scope key: `{issuer}::{client_id}` (grok-build GrokComConfig::auth_scope). */
export function authScopeKey(issuer: string = OIDC_ISSUER, clientId: string = OIDC_CLIENT_ID): string {
	return `${issuer.replace(/\/+$/, "")}::${clientId}`;
}

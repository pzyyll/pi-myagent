// SuperGrok billing: GET the credits endpoint with the provider's refreshed access token.
// Client headers match the SuperGrok provider. There is no second login flow here.
// A weekly used percent of 0 is a real value.

import { parseGrokQuota } from "../../../packages/usage-bar/src/channels/grok.ts";
import { bearer, jwtPayload } from "../parse.ts";
import type { ParsedUsage } from "../snapshot.ts";
import type { ChannelAuth } from "../request.ts";

export const GROK_BILLING_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";

// Lockstepped with `xai-supergrok/provider-code.ts`.
const CLIENT_VERSION = "1.0.46";
const TOKEN_AUTH_VALUE = "xai-grok-cli";
const USER_ID_ENV = "XAI_SUPERGROK_USER_ID";

/** Grok billing headers, or a missing access token. Optional user id is sent only when the provider supplied one. */
export function grokHeaders(
	auth: ChannelAuth,
): { readonly headers: Record<string, string> } | { readonly missing: true } {
	const token = bearer(auth);
	if (token === undefined) return { missing: true };
	const headers: Record<string, string> = {
		Accept: "application/json",
		Authorization: `Bearer ${token}`,
		"User-Agent": userAgent(),
		"X-XAI-Token-Auth": TOKEN_AUTH_VALUE,
		"x-grok-client-version": CLIENT_VERSION,
		"x-grok-client-identifier": "grok-shell",
		"x-grok-client-mode": "interactive",
	};
	const userId = grokUserId(auth, token);
	if (userId !== undefined) headers["x-grok-user-id"] = userId;
	return { headers };
}

/**
 * The weekly credit window, or the legacy monthly used/limit window.
 * Proto3 JSON omits a zero credit percent; a present period still makes a 0% window.
 * A non-zero prepaid balance is kept even when it is the only number.
 */
export function parseGrok(body: unknown, _now: number): ParsedUsage | undefined {
	const quota = parseGrokQuota(body);
	if (quota.windows.length === 0 && quota.balance === undefined) return undefined;
	return quota.balance === undefined ? { windows: quota.windows } : { windows: quota.windows, balance: quota.balance };
}

/** The provider's user id wins over a claim inside the access token. */
function grokUserId(auth: ChannelAuth, token: string): string | undefined {
	const supplied = auth.env?.[USER_ID_ENV]?.trim();
	if (supplied !== undefined && supplied.length > 0) return supplied;
	const payload = jwtPayload(token);
	if (payload === undefined) return undefined;
	for (const key of ["sub", "user_id", "userId"]) {
		const value = payload[key];
		if (typeof value === "string" && value.trim().length > 0) return value.trim();
	}
	return undefined;
}

function userAgent(): string {
	const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
	const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch;
	return `grok-shell/${CLIENT_VERSION} (${os}; ${arch})`;
}

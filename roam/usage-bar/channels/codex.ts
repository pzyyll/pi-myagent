// OpenAI Codex OAuth usage: GET https://chatgpt.com/backend-api/wham/usage.
// Header rules follow the Codex client. The supplied ChatGPT account id wins over the token claim.

import { parseCodexQuota } from "../../../packages/usage-bar/src/channels/codex.ts";
import { bearer, header, isRecord, jwtPayload } from "../parse.ts";
import type { ParsedUsage } from "../snapshot.ts";
import type { ChannelAuth } from "../request.ts";

export const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

const ACCOUNT_CLAIM = "https://api.openai.com/auth";

/** Codex request headers, or a missing token. Only the required headers are set. */
export function codexHeaders(
	auth: ChannelAuth,
): { readonly headers: Record<string, string> } | { readonly missing: true } {
	const token = bearer(auth);
	if (token === undefined) return { missing: true };
	const headers: Record<string, string> = {
		Accept: "application/json",
		Authorization: `Bearer ${token}`,
		"User-Agent": "codex-cli",
		originator: "pi",
	};
	const account = accountId(auth, token);
	if (account !== undefined) headers["chatgpt-account-id"] = account;
	return { headers };
}

/** Codex windows in primary, then secondary, order. Nothing when the body has no window and no balance. */
export function parseCodex(body: unknown, now: number): ParsedUsage | undefined {
	return parseCodexQuota(body, now);
}

/** The supplied account id, else the ChatGPT account claim inside the access token. */
function accountId(auth: ChannelAuth, token: string): string | undefined {
	const supplied = header(auth.auth?.headers, "chatgpt-account-id");
	if (supplied !== undefined) return supplied;
	const payload = jwtPayload(token);
	const claim = payload === undefined ? undefined : payload[ACCOUNT_CLAIM];
	if (!isRecord(claim)) return undefined;
	const id = claim["chatgpt_account_id"];
	return typeof id === "string" && id.trim().length > 0 ? id.trim() : undefined;
}

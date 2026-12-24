// OpenAI Codex OAuth usage: GET https://chatgpt.com/backend-api/wham/usage.
// Header rules follow the Codex client. The supplied ChatGPT account id wins over the token claim.

import { bearer, header, clampPercent, finite, isRecord, jwtPayload } from "../parse.ts";
import { usageWindow, type ParsedUsage, type WindowId } from "../snapshot.ts";
import type { ChannelAuth } from "../request.ts";

export const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

const FIVE_HOURS_SECONDS = 18_000;
const WEEK_SECONDS = 604_800;
const DURATION_TOLERANCE_SECONDS = 60;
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
	if (!isRecord(body)) return undefined;
	const rateLimit = isRecord(body["rate_limit"]) ? body["rate_limit"] : undefined;
	const windows = [
		parseWindow(rateLimit?.["primary_window"], "five-hour", now),
		parseWindow(rateLimit?.["secondary_window"], "week", now),
	].filter((window) => window !== undefined);
	const balance = credits(body["credits"]);
	if (windows.length === 0 && balance === undefined) return undefined;
	return balance === undefined ? { windows } : { windows, balance };
}

function parseWindow(value: unknown, fallback: WindowId, now: number) {
	if (!isRecord(value)) return undefined;
	const used = finite(value["used_percent"]);
	if (used === undefined) return undefined;
	return usageWindow(windowId(finite(value["limit_window_seconds"]), fallback), clampPercent(used), {
		resetsAt: resetsAt(value, now),
	});
}

function windowId(seconds: number | undefined, fallback: WindowId): WindowId {
	if (seconds === undefined) return fallback;
	if (Math.abs(seconds - FIVE_HOURS_SECONDS) <= DURATION_TOLERANCE_SECONDS) return "five-hour";
	if (Math.abs(seconds - WEEK_SECONDS) <= DURATION_TOLERANCE_SECONDS) return "week";
	return fallback;
}

/** Absolute reset time. `reset_at` is unix seconds and wins over a relative delay. */
function resetsAt(value: Record<string, unknown>, now: number): number | undefined {
	const at = finite(value["reset_at"]);
	if (at !== undefined) return at * 1_000;
	const after = finite(value["reset_after_seconds"]);
	if (after !== undefined && after >= 0) return now + after * 1_000;
	return undefined;
}

/** A finite credit balance. Unlimited or absent credit does not invent a number. */
function credits(value: unknown): ParsedUsage["balance"] {
	if (!isRecord(value)) return undefined;
	if (value["unlimited"] === true) return undefined;
	const raw = value["balance"];
	if (typeof raw === "string" && !raw.trim()) return undefined;
	const amount = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : Number.NaN;
	if (!Number.isFinite(amount)) return undefined;
	return { kind: "credits", amount };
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

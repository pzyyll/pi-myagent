// SuperGrok billing: GET the credits endpoint with the provider's refreshed access token.
// Client headers match the SuperGrok provider. There is no second login flow here.
// A weekly used percent of 0 is a real value.

import { clampPercent, finite, bearer, isRecord, jwtPayload } from "../parse.ts";
import { usageWindow, type ParsedUsage, type WindowId } from "../snapshot.ts";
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
	if (!isRecord(body)) return undefined;
	const config = isRecord(body["config"]) ? body["config"] : body;
	const balance = prepaid(config["prepaidBalance"] ?? config["prepaid_balance"]);
	const window = creditWindow(config) ?? legacyWindow(config);
	if (window === undefined && balance === undefined) return undefined;
	const windows = window === undefined ? [] : [window];
	return balance === undefined ? { windows } : { windows, balance };
}

function creditWindow(config: Record<string, unknown>) {
	const period = isRecord(config["currentPeriod"])
		? config["currentPeriod"]
		: isRecord(config["current_period"])
			? config["current_period"]
			: undefined;
	const raw = finite(config["creditUsagePercent"] ?? config["credit_usage_percent"]);
	if (raw === undefined && period === undefined) return undefined;
	const used = raw ?? 0;
	const type = text(period?.["type"] ?? period?.["period_type"] ?? period?.["periodType"]);
	const end = text(period?.["end"] ?? config["billingPeriodEnd"] ?? config["billing_period_end"]);
	return usageWindow(periodId(type, "week"), clampPercent(used), {
		resetsAt: end === undefined ? undefined : parsed(end),
	});
}

function legacyWindow(config: Record<string, unknown>) {
	const used = cents(config["used"]);
	const limit = cents(config["monthlyLimit"] ?? config["monthly_limit"]);
	if (used === undefined || limit === undefined || limit <= 0) return undefined;
	return usageWindow("month", clampPercent((used / limit) * 100));
}

function periodId(type: string | undefined, fallback: WindowId): WindowId {
	const normalized = type?.toUpperCase() ?? "";
	if (normalized.includes("WEEK")) return "week";
	if (normalized.includes("MONTH")) return "month";
	if (normalized.includes("HOUR")) return "five-hour";
	return fallback;
}

function prepaid(value: unknown): ParsedUsage["balance"] {
	const raw = cents(value);
	if (raw === undefined) return undefined;
	const amount = Math.abs(raw);
	if (amount === 0) return undefined;
	return { kind: "prepaid", amount };
}

function cents(value: unknown): number | undefined {
	const direct = finite(value);
	if (direct !== undefined) return Math.trunc(direct);
	if (!isRecord(value)) return undefined;
	const nested = finite(value["val"] ?? value["value"]);
	return nested === undefined ? undefined : Math.trunc(nested);
}

function parsed(iso: string): number | undefined {
	const at = Date.parse(iso);
	return Number.isFinite(at) ? at : undefined;
}

function text(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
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

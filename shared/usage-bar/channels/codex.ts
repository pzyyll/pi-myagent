// Codex usage payload decoding shared by the hosts. Hosts keep their own headers and views.

import {
	clampPercent,
	finite,
	isRecord,
	usageWindow,
	type QuotaBalance,
	type QuotaUsage,
	type QuotaWindow,
	type WindowId,
} from "../types.ts";

const FIVE_HOURS_SECONDS = 18_000;
const WEEK_SECONDS = 604_800;
const DURATION_TOLERANCE_SECONDS = 60;

export interface CodexWindow extends QuotaWindow {
	readonly durationSeconds?: number;
}

export interface CodexCreditsFields {
	readonly hasCredits?: boolean;
	readonly unlimited?: boolean;
	readonly balance?: string;
}

/** Primary then secondary Codex windows, as the response contains them. */
export function parseCodexRateLimitWindows(rateLimit: unknown, now: number): CodexWindow[] {
	if (!isRecord(rateLimit)) return [];
	const windows: CodexWindow[] = [];
	const primary = parseWindow(rateLimit["primary_window"], "five-hour", now);
	const secondary = parseWindow(rateLimit["secondary_window"], "week", now);
	if (primary !== undefined) windows.push(primary);
	if (secondary !== undefined) windows.push(secondary);
	return windows;
}

export function decodeCodexCredits(value: unknown): CodexCreditsFields | undefined {
	if (!isRecord(value)) return undefined;
	const hasCredits = typeof value["has_credits"] === "boolean" ? value["has_credits"] : undefined;
	const unlimited = typeof value["unlimited"] === "boolean" ? value["unlimited"] : undefined;
	const raw = value["balance"];
	const balance =
		typeof raw === "string" ? raw : typeof raw === "number" && Number.isFinite(raw) ? String(raw) : undefined;
	return {
		...(hasCredits === undefined ? {} : { hasCredits }),
		...(unlimited === undefined ? {} : { unlimited }),
		...(balance === undefined ? {} : { balance }),
	};
}

/** Codex windows and finite credits balance; nothing when the body has neither. */
export function parseCodexQuota(body: unknown, now: number): QuotaUsage | undefined {
	if (!isRecord(body)) return undefined;
	const root = isRecord(body["data"]) ? body["data"] : body;
	const rateLimit = isRecord(root["rate_limit"]) ? root["rate_limit"] : undefined;
	const windows = parseCodexRateLimitWindows(rateLimit, now).map((window) =>
		usageWindow(window.id, window.usedPercent, { resetsAt: window.resetsAt }),
	);
	const balance = creditBalance(root["credits"]);
	if (windows.length === 0 && balance === undefined) return undefined;
	return balance === undefined ? { windows } : { windows, balance };
}

function parseWindow(value: unknown, fallback: WindowId, now: number): CodexWindow | undefined {
	if (!isRecord(value)) return undefined;
	const used = finite(value["used_percent"]);
	if (used === undefined) return undefined;
	const durationSeconds = finite(value["limit_window_seconds"]);
	const id = windowId(durationSeconds, fallback);
	const resetsAt = resetsAtOf(value, now);
	return {
		id,
		usedPercent: clampPercent(used),
		...(durationSeconds === undefined ? {} : { durationSeconds }),
		...(resetsAt === undefined ? {} : { resetsAt }),
	};
}

function windowId(seconds: number | undefined, fallback: WindowId): WindowId {
	if (seconds === undefined) return fallback;
	if (Math.abs(seconds - FIVE_HOURS_SECONDS) <= DURATION_TOLERANCE_SECONDS) return "five-hour";
	if (Math.abs(seconds - WEEK_SECONDS) <= DURATION_TOLERANCE_SECONDS) return "week";
	return fallback;
}

function resetsAtOf(value: Record<string, unknown>, now: number): number | undefined {
	const at = finite(value["reset_at"]);
	if (at !== undefined) return at * 1_000;
	const after = finite(value["reset_after_seconds"]);
	if (after !== undefined && after >= 0) return now + after * 1_000;
	return undefined;
}

function creditBalance(value: unknown): QuotaBalance | undefined {
	if (!isRecord(value)) return undefined;
	if (value["unlimited"] === true) return undefined;
	const raw = value["balance"];
	if (typeof raw === "string" && !raw.trim()) return undefined;
	const amount = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : Number.NaN;
	if (!Number.isFinite(amount)) return undefined;
	return { kind: "credits", amount };
}

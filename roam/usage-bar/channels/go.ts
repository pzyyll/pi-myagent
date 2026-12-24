// OpenCode Go usage: GET https://opencode.ai/zen/go/v1/usage with the provider's bearer key.
// Absent windows stay absent. A rate-limited window keeps its flag and its reset time.

import { clampPercent, finite, bearer, isRecord } from "../parse.ts";
import { usageWindow, type ParsedUsage, type WindowId } from "../snapshot.ts";
import type { ChannelAuth } from "../request.ts";

export const GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";

const WINDOWS: readonly { readonly key: "rolling" | "weekly" | "monthly"; readonly id: WindowId }[] = [
	{ key: "rolling", id: "five-hour" },
	{ key: "weekly", id: "week" },
	{ key: "monthly", id: "month" },
];

/** Go request headers. Only Accept and the bearer key. */
export function goHeaders(
	auth: ChannelAuth,
): { readonly headers: Record<string, string> } | { readonly missing: true } {
	const token = bearer(auth);
	if (token === undefined) return { missing: true };
	return {
		headers: {
			Accept: "application/json",
			Authorization: `Bearer ${token}`,
		},
	};
}

/** The rolling, weekly and monthly windows that the body actually contains, in that order. */
export function parseGo(body: unknown, now: number): ParsedUsage | undefined {
	if (!isRecord(body)) return undefined;
	const usage = isRecord(body["usage"]) ? body["usage"] : body;
	const windows = WINDOWS.flatMap((spec) => {
		const window = parseWindow(usage[spec.key], spec.id, now);
		return window === undefined ? [] : [window];
	});
	if (windows.length === 0) return undefined;
	return { windows };
}

function parseWindow(value: unknown, id: WindowId, now: number) {
	if (!isRecord(value)) return undefined;
	const used = finite(value["percent"] ?? value["usagePercent"] ?? value["usage_percent"]);
	if (used === undefined) return undefined;
	const status = typeof value["status"] === "string" ? value["status"].trim().toLowerCase() : undefined;
	return usageWindow(id, clampPercent(used), {
		resetsAt: resetsAt(value, now),
		rateLimited: status === "rate-limited",
	});
}

function resetsAt(value: Record<string, unknown>, now: number): number | undefined {
	const iso = firstText(value["resetsAt"] ?? value["resets_at"]);
	if (iso !== undefined) {
		const at = Date.parse(iso);
		if (Number.isFinite(at)) return at;
	}
	const after = finite(value["resetInSec"] ?? value["reset_in_sec"]);
	if (after !== undefined && after >= 0) return now + after * 1_000;
	return undefined;
}

function firstText(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

// OpenCode Go usage payload decoding shared by the hosts. Hosts keep their own headers and views.

import { clampPercent, finite, isRecord, usageWindow, type QuotaUsage, type WindowId } from "../types.ts";

export type GoWindowKey = "rolling" | "weekly" | "monthly";

export interface GoWindow {
	readonly key: GoWindowKey;
	readonly id: WindowId;
	readonly usedPercent: number;
	readonly status?: string;
	readonly resetsAtIso?: string;
	readonly resetsInSec?: number;
	readonly resetsAt?: number;
	readonly rateLimited: boolean;
}

const WINDOWS: readonly { readonly key: GoWindowKey; readonly id: WindowId }[] = [
	{ key: "rolling", id: "five-hour" },
	{ key: "weekly", id: "week" },
	{ key: "monthly", id: "month" },
];

export function decodeGoWindows(body: unknown, now: number): GoWindow[] {
	if (!isRecord(body)) return [];
	const usage = isRecord(body["usage"]) ? body["usage"] : body;
	const windows: GoWindow[] = [];
	for (const spec of WINDOWS) {
		const window = parseWindow(usage[spec.key], spec.key, spec.id, now);
		if (window !== undefined) windows.push(window);
	}
	return windows;
}

/** The rolling, weekly and monthly windows that the body actually contains, in that order. */
export function parseGoQuota(body: unknown, now: number): QuotaUsage | undefined {
	const windows = decodeGoWindows(body, now).map((window) =>
		usageWindow(window.id, window.usedPercent, { resetsAt: window.resetsAt, rateLimited: window.rateLimited }),
	);
	return windows.length === 0 ? undefined : { windows };
}

function parseWindow(value: unknown, key: GoWindowKey, id: WindowId, now: number): GoWindow | undefined {
	if (!isRecord(value)) return undefined;
	const used = finite(value["percent"] ?? value["usagePercent"] ?? value["usage_percent"]);
	if (used === undefined) return undefined;
	const status = firstText(value["status"]);
	const resetsAtIso = firstText(value["resetsAt"] ?? value["resets_at"]);
	const resetsInSec = finite(value["resetInSec"] ?? value["reset_in_sec"]);
	let resetsAt: number | undefined;
	if (resetsAtIso !== undefined) {
		const at = Date.parse(resetsAtIso);
		if (Number.isFinite(at)) resetsAt = at;
	}
	if (resetsAt === undefined && resetsInSec !== undefined && resetsInSec >= 0) {
		resetsAt = now + resetsInSec * 1_000;
	}
	return {
		key,
		id,
		usedPercent: clampPercent(used),
		...(status === undefined ? {} : { status }),
		...(resetsAtIso === undefined ? {} : { resetsAtIso }),
		...(resetsInSec === undefined ? {} : { resetsInSec }),
		...(resetsAt === undefined ? {} : { resetsAt }),
		rateLimited: status?.toLowerCase() === "rate-limited",
	};
}

export function isGoRateLimited(status: string | undefined): boolean {
	return status?.trim().toLowerCase() === "rate-limited";
}

function firstText(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

// Shared quota shapes and payload helpers. Hosts map these values to their own views.

export type WindowId = "five-hour" | "week" | "month";

export interface QuotaWindow {
	readonly id: WindowId;
	readonly usedPercent: number;
	readonly resetsAt?: number;
	readonly rateLimited?: true;
}

export type QuotaBalance =
	| { readonly kind: "credits"; readonly amount: number }
	| { readonly kind: "prepaid"; readonly amount: number };

export interface QuotaUsage {
	readonly windows: readonly QuotaWindow[];
	readonly balance?: QuotaBalance;
}

/** Severity of a quota window, from the share of the allowance already used. */
export type UsageLevel = "ok" | "warning" | "critical";

/** The thresholds of the Pi CLI usage bar: 70% used warns, 90% used is critical. */
export function usageLevel(usedPercent: number): UsageLevel {
	return usedPercent >= 90 ? "critical" : usedPercent >= 70 ? "warning" : "ok";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function finite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function clampPercent(value: number): number {
	return Math.min(100, Math.max(0, value));
}

export function usageWindow(
	id: WindowId,
	usedPercent: number,
	extra?: { readonly resetsAt?: number; readonly rateLimited?: boolean },
): QuotaWindow {
	const window: { id: WindowId; usedPercent: number; resetsAt?: number; rateLimited?: true } = {
		id,
		usedPercent,
	};
	if (extra?.resetsAt !== undefined && Number.isFinite(extra.resetsAt)) window.resetsAt = extra.resetsAt;
	if (extra?.rateLimited === true) window.rateLimited = true;
	return window;
}

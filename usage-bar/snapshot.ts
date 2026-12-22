// The usage numbers a channel may return. The page schema in `contract.ts` matches this shape.
// Optional fields are omitted, not set to undefined, so a snapshot stays valid JSON.

export type WindowId = "five-hour" | "week" | "month";

export type UsageChannelId = "codex" | "go" | "grok";

/** One allowance window. `resetsAt` is an absolute time in epoch milliseconds. */
export type UsageWindow = {
	readonly id: WindowId;
	readonly usedPercent: number;
	readonly resetsAt?: number;
	readonly rateLimited?: true;
};

/** A finite balance the response actually reported. `prepaid` is cents. `credits` is the credit amount. */
export type UsageBalance = {
	readonly kind: "credits" | "prepaid";
	readonly amount: number;
};

export type ParsedUsage = {
	readonly windows: readonly UsageWindow[];
	readonly balance?: UsageBalance;
};

/** A window object with only the fields that have values. */
export function usageWindow(
	id: WindowId,
	usedPercent: number,
	extra?: { readonly resetsAt?: number; readonly rateLimited?: boolean },
): UsageWindow {
	const window: { id: WindowId; usedPercent: number; resetsAt?: number; rateLimited?: true } = {
		id,
		usedPercent,
	};
	if (extra?.resetsAt !== undefined && Number.isFinite(extra.resetsAt)) window.resetsAt = extra.resetsAt;
	if (extra?.rateLimited === true) window.rateLimited = true;
	return window;
}

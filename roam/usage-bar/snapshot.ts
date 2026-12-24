// The usage numbers a channel may return. The page schema in `contract.ts` matches this shape.
// Optional fields are omitted, not set to undefined, so a snapshot stays valid JSON.

export type WindowId = "five-hour" | "week" | "month";

export type UsageChannelId = "codex" | "go" | "grok" | "deepseek";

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

/** DeepSeek wallet amounts in minor units. 3936 CNY cents is ¥39.36. */
export type UsageWallet = {
	readonly currency: "CNY" | "USD";
	readonly toppedUp: number;
	readonly granted: number;
};

export type ParsedUsage = {
	readonly windows: readonly UsageWindow[];
	readonly balance?: UsageBalance;
	readonly wallet?: UsageWallet;
};

/** The topped-up amount, or the granted amount when nothing has been topped up. */
export function shownMinor(wallet: UsageWallet): number {
	return wallet.toppedUp > 0 || wallet.granted === 0 ? wallet.toppedUp : wallet.granted;
}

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

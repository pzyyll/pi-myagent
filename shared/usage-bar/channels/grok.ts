// SuperGrok billing payload decoding shared by the hosts. Hosts keep their own headers and view mapping.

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

export interface GrokProductUsage {
	/** Display label, e.g. Build / API / Chat. */
	readonly label: string;
	/** Raw product enum if present, e.g. PRODUCT_GROK_BUILD. */
	readonly product: string | undefined;
	/** Share of the pooled allowance used by this product (0–100). */
	readonly usagePct: number;
}

export interface GrokQuota extends QuotaUsage {
	readonly windows: readonly QuotaWindow[];
	readonly balance?: QuotaBalance;
	readonly creditUsagePercent?: number;
	readonly periodPresent: boolean;
	readonly periodType?: string;
	readonly periodEndIso?: string;
	readonly legacyUsedCents?: number;
	readonly legacyMonthlyLimitCents?: number;
	readonly prepaidBalanceCents?: number;
	readonly subscriptionTier?: string;
	readonly onDemandEnabled?: boolean;
	readonly onDemandCapCents?: number;
	readonly onDemandUsedCents?: number;
	readonly isUnifiedBillingUser?: boolean;
	readonly productUsage: readonly GrokProductUsage[];
}

export function parseGrokQuota(raw: unknown): GrokQuota {
	const root = isRecord(raw) ? raw : undefined;
	const config = root && isRecord(root["config"]) ? root["config"] : root;
	const subscriptionTier = firstString(
		root?.["subscriptionTier"] ?? root?.["subscription_tier"] ?? config?.["subscriptionTier"],
	);
	const onDemandEnabled = typeof root?.["onDemandEnabled"] === "boolean" ? root["onDemandEnabled"] : undefined;

	const creditUsagePercent = finite(config?.["creditUsagePercent"] ?? config?.["credit_usage_percent"]);
	const legacyMonthlyLimitCents = cents(config?.["monthlyLimit"] ?? config?.["monthly_limit"]);
	const legacyUsedCents = cents(config?.["used"]);
	const prepaidBalanceCents = cents(config?.["prepaidBalance"] ?? config?.["prepaid_balance"]);
	const onDemandCapCents = cents(config?.["onDemandCap"] ?? config?.["on_demand_cap"]);
	const onDemandUsedCents = cents(config?.["onDemandUsed"] ?? config?.["on_demand_used"]);

	const period = isRecord(config?.["currentPeriod"])
		? config["currentPeriod"]
		: isRecord(config?.["current_period"])
			? config["current_period"]
			: undefined;
	const periodType = firstString(period?.["type"] ?? period?.["period_type"] ?? period?.["periodType"]);
	const periodEndIso =
		firstString(period?.["end"]) ?? firstString(config?.["billingPeriodEnd"] ?? config?.["billing_period_end"]);

	const isUnifiedBillingUser =
		typeof config?.["isUnifiedBillingUser"] === "boolean"
			? config["isUnifiedBillingUser"]
			: typeof config?.["is_unified_billing_user"] === "boolean"
				? config["is_unified_billing_user"]
				: undefined;

	const productUsage = parseProductUsage(config?.["productUsage"] ?? config?.["product_usage"]);

	const windows: QuotaWindow[] = [];
	if (creditUsagePercent !== undefined || period !== undefined) {
		const resetsAt = periodEndIso === undefined ? undefined : parsed(periodEndIso);
		windows.push(usageWindow(periodId(periodType, "week"), clampPercent(creditUsagePercent ?? 0), { resetsAt }));
	} else if (legacyUsedCents !== undefined && legacyMonthlyLimitCents !== undefined && legacyMonthlyLimitCents > 0) {
		windows.push(usageWindow("month", clampPercent((legacyUsedCents / legacyMonthlyLimitCents) * 100)));
	}

	let balance: QuotaBalance | undefined;
	if (prepaidBalanceCents !== undefined) {
		const amount = Math.abs(prepaidBalanceCents);
		if (amount !== 0) balance = { kind: "prepaid", amount };
	}

	return {
		windows,
		...(balance === undefined ? {} : { balance }),
		...(creditUsagePercent === undefined ? {} : { creditUsagePercent }),
		periodPresent: period !== undefined,
		...(periodType === undefined ? {} : { periodType }),
		...(periodEndIso === undefined ? {} : { periodEndIso }),
		...(legacyUsedCents === undefined ? {} : { legacyUsedCents }),
		...(legacyMonthlyLimitCents === undefined ? {} : { legacyMonthlyLimitCents }),
		...(prepaidBalanceCents === undefined ? {} : { prepaidBalanceCents }),
		...(subscriptionTier === undefined ? {} : { subscriptionTier }),
		...(onDemandEnabled === undefined ? {} : { onDemandEnabled }),
		...(onDemandCapCents === undefined ? {} : { onDemandCapCents }),
		...(onDemandUsedCents === undefined ? {} : { onDemandUsedCents }),
		...(isUnifiedBillingUser === undefined ? {} : { isUnifiedBillingUser }),
		productUsage,
	};
}

function periodId(type: string | undefined, fallback: WindowId): WindowId {
	const normalized = type?.toUpperCase() ?? "";
	if (normalized.includes("WEEK")) return "week";
	if (normalized.includes("MONTH")) return "month";
	if (normalized.includes("HOUR")) return "five-hour";
	return fallback;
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

function firstString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function parseProductUsage(raw: unknown): GrokProductUsage[] {
	if (!Array.isArray(raw)) return [];
	const items: GrokProductUsage[] = [];
	for (const entry of raw) {
		if (!isRecord(entry)) continue;
		const pctRaw = entry["usagePercent"] ?? entry["usage_percent"];
		if (finite(pctRaw) === undefined) continue;
		const product = firstString(entry["product"] ?? entry["product_type"] ?? entry["name"]);
		const label =
			firstString(entry["label"] ?? entry["displayName"] ?? entry["display_name"]) ?? formatProductLabel(product);
		if (!label) continue;
		items.push({
			label,
			product,
			usagePct: clampPercent(finite(pctRaw)!),
		});
	}
	items.sort((a, b) => b.usagePct - a.usagePct || a.label.localeCompare(b.label));
	return items;
}

function formatProductLabel(product: string | undefined): string | undefined {
	if (!product) return undefined;
	const known: Record<string, string> = {
		PRODUCT_API: "API",
		PRODUCT_XAI_API: "API",
		PRODUCT_GROK_API: "API",
		PRODUCT_GROK_BUILD: "Build",
		PRODUCT_BUILD: "Build",
		PRODUCT_CHAT: "Chat",
		PRODUCT_GROK_CHAT: "Chat",
		PRODUCT_IMAGINE: "Imagine",
		PRODUCT_GROK_IMAGINE: "Imagine",
		PRODUCT_VOICE: "Voice",
		PRODUCT_GROK_VOICE: "Voice",
	};
	const upper = product.trim().toUpperCase();
	if (known[upper]) return known[upper];
	const stripped = upper
		.replace(/^PRODUCT_/, "")
		.replace(/^GROK_/, "")
		.replace(/_/g, " ")
		.trim();
	if (!stripped) return undefined;
	return stripped
		.split(/\s+/)
		.map((part) => {
			if (part === "API") return "API";
			return part.charAt(0) + part.slice(1).toLowerCase();
		})
		.join(" ");
}

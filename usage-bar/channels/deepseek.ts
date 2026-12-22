// DeepSeek balance: GET https://api.deepseek.com/user/balance with the provider's bearer key.
// Amounts stay in minor units. CNY wins when the account reports more than one currency.

import { bearer, isRecord } from "../parse.ts";
import type { ParsedUsage, UsageWallet } from "../snapshot.ts";
import type { ChannelAuth } from "../request.ts";

export const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";

/** DeepSeek request headers. Only Accept and the bearer key. */
export function deepseekHeaders(
	auth: ChannelAuth,
): { readonly headers: Record<string, string> } | { readonly missing: true } {
	const token = bearer(auth);
	if (token === undefined) return { missing: true };
	return { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } };
}

/** The CNY wallet when present, otherwise USD. Nothing when neither amount parses. */
export function parseDeepseek(body: unknown): ParsedUsage | undefined {
	if (!isRecord(body) || !Array.isArray(body["balance_infos"])) return undefined;
	const wallets = body["balance_infos"].flatMap((entry) => {
		const wallet = parseWallet(entry);
		return wallet === undefined ? [] : [wallet];
	});
	const wallet =
		wallets.find((entry) => entry.currency === "CNY") ?? wallets.find((entry) => entry.currency === "USD");
	return wallet === undefined ? undefined : { windows: [], wallet };
}

function parseWallet(value: unknown): UsageWallet | undefined {
	if (!isRecord(value)) return undefined;
	const currency = value["currency"];
	if (currency !== "CNY" && currency !== "USD") return undefined;
	const toppedUp = minor(value["topped_up_balance"]);
	const granted = minor(value["granted_balance"]);
	if (toppedUp === undefined && granted === undefined) return undefined;
	return { currency, toppedUp: toppedUp ?? 0, granted: granted ?? 0 };
}

/** Whole minor units, dropping any digit past the second decimal. */
function minor(value: unknown): number | undefined {
	if (typeof value !== "string") return undefined;
	const match = /^(\d+)(?:\.(\d*))?$/.exec(value.trim());
	if (match === null) return undefined;
	const whole = Number(match[1]);
	const cents = Number((match[2] ?? "").padEnd(2, "0").slice(0, 2));
	if (!Number.isSafeInteger(whole) || whole > Number.MAX_SAFE_INTEGER / 100) return undefined;
	return whole * 100 + cents;
}

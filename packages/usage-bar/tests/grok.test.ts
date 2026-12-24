// Shared SuperGrok quota decoding. The host adapters keep their own headers and rendering.
import { describe, expect, it } from "bun:test";
import { parseGrokQuota } from "../src/channels/grok.ts";

describe("Grok quota decoding", () => {
	it("treats an omitted zero credit percent as a weekly window without a zero prepaid balance", () => {
		const reset = Date.parse("2026-12-29T13:37:21.626Z");
		const quota = parseGrokQuota({
			config: {
				currentPeriod: {
					type: "USAGE_PERIOD_TYPE_WEEKLY",
					start: "2026-12-22T13:37:21.626+00:00",
					end: "2026-12-29T13:37:21.626+00:00",
				},
				isUnifiedBillingUser: true,
				prepaidBalance: { val: 0 },
			},
		});
		expect(quota.windows).toEqual([{ id: "week", usedPercent: 0, resetsAt: reset }]);
		expect(quota.balance).toBeUndefined();
	});

	it("reads legacy used and monthlyLimit as a month window", () => {
		const quota = parseGrokQuota({ config: { used: 40, monthlyLimit: 100 } });
		expect(quota.windows).toEqual([{ id: "month", usedPercent: 40 }]);
		expect(quota.balance).toBeUndefined();
	});

	it("keeps a non-zero prepaid balance as a positive amount", () => {
		const quota = parseGrokQuota({ config: { creditUsagePercent: 10, prepaidBalance: { val: -1250 } } });
		expect(quota.windows).toEqual([{ id: "week", usedPercent: 10 }]);
		expect(quota.balance).toEqual({ kind: "prepaid", amount: 1250 });
	});
});

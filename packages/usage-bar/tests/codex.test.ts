// Shared Codex quota decoding. Hosts keep their own headers and views.
import { describe, expect, it } from "bun:test";
import { parseCodexQuota } from "../src/channels/codex.ts";

const NOW = 1_700_000_000_000;

describe("Codex quota decoding", () => {
	it("turns 38% primary and 75% secondary into five-hour and weekly windows with absolute resets", () => {
		const primaryReset = 1_700_000_900;
		const secondaryDelay = 432_000;
		const quota = parseCodexQuota(
			{
				rate_limit: {
					primary_window: { used_percent: 38, limit_window_seconds: 18_000, reset_at: primaryReset },
					secondary_window: {
						used_percent: 75,
						limit_window_seconds: 604_800,
						reset_after_seconds: secondaryDelay,
					},
				},
			},
			NOW,
		);
		expect(quota).toEqual({
			windows: [
				{ id: "five-hour", usedPercent: 38, resetsAt: primaryReset * 1_000 },
				{ id: "week", usedPercent: 75, resetsAt: NOW + secondaryDelay * 1_000 },
			],
		});
	});

	it("keeps a finite credit balance", () => {
		const quota = parseCodexQuota(
			{
				rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18_000 } },
				credits: { has_credits: true, unlimited: false, balance: "12.5" },
			},
			NOW,
		);
		expect(quota?.balance).toEqual({ kind: "credits", amount: 12.5 });
	});

	it("does not turn blank or unlimited credit into an allowance", () => {
		expect(parseCodexQuota({ credits: { balance: "  " } }, NOW)).toBeUndefined();
		expect(parseCodexQuota({ credits: { balance: "5", unlimited: true } }, NOW)).toBeUndefined();
	});
});

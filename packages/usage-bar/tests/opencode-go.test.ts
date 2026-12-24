// Shared OpenCode Go quota decoding. Hosts keep their own headers and views.
import { describe, expect, it } from "bun:test";
import { parseGoQuota } from "../src/channels/opencode-go.ts";

const NOW = 1_700_000_000_000;

describe("OpenCode Go quota decoding", () => {
	it("reads rolling, weekly and monthly percents with absolute reset times", () => {
		const resets = {
			rolling: Date.parse("2026-08-12T15:00:00.000Z"),
			weekly: Date.parse("2026-08-17T00:00:00.000Z"),
			monthly: Date.parse("2026-09-01T00:00:00.000Z"),
		};
		const quota = parseGoQuota(
			{
				usage: {
					rolling: { percent: 7, resetsAt: "2026-08-12T15:00:00.000Z" },
					weekly: { percent: 4, resetsAt: "2026-08-17T00:00:00.000Z" },
					monthly: { percent: 26, resetsAt: "2026-09-01T00:00:00.000Z" },
				},
			},
			NOW,
		);
		expect(quota).toEqual({
			windows: [
				{ id: "five-hour", usedPercent: 7, resetsAt: resets.rolling },
				{ id: "week", usedPercent: 4, resetsAt: resets.weekly },
				{ id: "month", usedPercent: 26, resetsAt: resets.monthly },
			],
		});
	});

	it("keeps one rate-limited window and does not invent the others", () => {
		const quota = parseGoQuota({ usage: { weekly: { percent: 100, status: "rate-limited", resetInSec: 120 } } }, NOW);
		expect(quota).toEqual({
			windows: [{ id: "week", usedPercent: 100, resetsAt: NOW + 120_000, rateLimited: true }],
		});
	});
});

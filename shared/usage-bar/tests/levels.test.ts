// Shared usage levels. The thresholds match the Pi CLI usage bar.
import { describe, expect, it } from "bun:test";
import { usageLevel } from "../types.ts";

describe("usage levels", () => {
	it("uses the CLI thresholds: 70% used warns and 90% used is critical", () => {
		expect(usageLevel(0)).toBe("ok");
		expect(usageLevel(69.9)).toBe("ok");
		expect(usageLevel(70)).toBe("warning");
		expect(usageLevel(89.9)).toBe("warning");
		expect(usageLevel(90)).toBe("critical");
		expect(usageLevel(100)).toBe("critical");
	});
});

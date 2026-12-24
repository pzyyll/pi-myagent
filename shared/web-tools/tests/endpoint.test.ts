// Shared Web Tools endpoint URL and origin rules.
import { describe, expect, it } from "bun:test";
import { buildToolEndpoint, DEFAULT_TOOL_BASE_URL, isSameOrigin, OFFICIAL_TOOL_ORIGIN } from "../endpoint.ts";

describe("Web Tools endpoint policy", () => {
	it("builds operation URLs under custom prefixes and repeated trailing slashes", () => {
		expect(DEFAULT_TOOL_BASE_URL).toBe("https://api.deepseek.com/v1/tools");
		expect(OFFICIAL_TOOL_ORIGIN).toBe("https://api.deepseek.com");
		expect(buildToolEndpoint(DEFAULT_TOOL_BASE_URL, "search")).toBe("https://api.deepseek.com/v1/tools/search");
		expect(buildToolEndpoint("https://gateway.example/compat/v1/tools///", "fetch")).toBe(
			"https://gateway.example/compat/v1/tools/fetch",
		);
		expect(buildToolEndpoint("https://gateway.example/compat/v1/tools/", "search")).toBe(
			"https://gateway.example/compat/v1/tools/search",
		);
	});

	it("compares origins exactly, including ports and deceptive suffixes", () => {
		expect(isSameOrigin("https://api.deepseek.com/v1/tools", OFFICIAL_TOOL_ORIGIN)).toBe(true);
		expect(isSameOrigin("https://api.deepseek.com:443/v1/tools", OFFICIAL_TOOL_ORIGIN)).toBe(true);
		expect(isSameOrigin("https://api.deepseek.com:8443/v1/tools", OFFICIAL_TOOL_ORIGIN)).toBe(false);
		expect(isSameOrigin("http://api.deepseek.com/v1/tools", OFFICIAL_TOOL_ORIGIN)).toBe(false);
		expect(isSameOrigin("https://api.deepseek.com.example/v1/tools", OFFICIAL_TOOL_ORIGIN)).toBe(false);
		expect(isSameOrigin("https://api.deepseek.com.evil.example/v1/tools", OFFICIAL_TOOL_ORIGIN)).toBe(false);
		expect(isSameOrigin("not a url", OFFICIAL_TOOL_ORIGIN)).toBe(false);
	});
});

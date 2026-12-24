import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildToolEndpoint,
	DEFAULT_TOOL_BASE_URL,
	isSameOrigin,
	OFFICIAL_TOOL_ORIGIN,
} from "../../../shared/web-tools/endpoint.ts";
import { normalizeToolBaseUrl, WebToolsConfigError } from "../config.ts";

describe("web-tools settings", () => {
	it("uses the official endpoint when the address is blank", () => {
		assert.equal(normalizeToolBaseUrl(""), DEFAULT_TOOL_BASE_URL);
		assert.equal(normalizeToolBaseUrl("   "), DEFAULT_TOOL_BASE_URL);
	});

	it("trims a custom base URL and strips its trailing slashes", () => {
		assert.equal(
			normalizeToolBaseUrl(" https://gateway.example/compat/v1/tools/// "),
			"https://gateway.example/compat/v1/tools",
		);
	});

	it("allows HTTP only on loopback addresses", () => {
		for (const origin of ["http://127.0.0.1:8080", "http://localhost:3000", "http://[::1]:8000"]) {
			assert.equal(normalizeToolBaseUrl(`${origin}/v1/tools`), `${origin}/v1/tools`);
		}
		assert.throws(
			() => normalizeToolBaseUrl("http://insecure.example/v1/tools"),
			(error: unknown) => error instanceof WebToolsConfigError && error.message.includes("loopback"),
		);
	});

	it("rejects invalid base URLs", () => {
		const invalid = [
			"ftp://example.com/tools",
			"https://",
			"https://user:pass@example.com/tools",
			"https://api.deepseek.com/v1/tools?",
			"https://api.deepseek.com/v1/tools#",
			"https://api.deepseek.com/v1/tools?x=1",
			"https://api.deepseek.com/v1/tools#fragment",
			"/v1/tools",
		];
		for (const baseUrl of invalid) {
			assert.throws(
				() => normalizeToolBaseUrl(baseUrl),
				(error: unknown) => error instanceof WebToolsConfigError && error.message.includes("base URL"),
				baseUrl,
			);
		}
	});

	it("builds operation endpoints under the configured prefix", () => {
		assert.equal(
			buildToolEndpoint("https://api.deepseek.com/v1/tools", "search"),
			"https://api.deepseek.com/v1/tools/search",
		);
		assert.equal(
			buildToolEndpoint("https://gateway.example/compat/v1/tools/", "fetch"),
			"https://gateway.example/compat/v1/tools/fetch",
		);
	});

	it("compares origins exactly", () => {
		assert.equal(isSameOrigin("https://api.deepseek.com/v1/tools", OFFICIAL_TOOL_ORIGIN), true);
		assert.equal(isSameOrigin("https://api.deepseek.com.example/v1/tools", OFFICIAL_TOOL_ORIGIN), false);
		assert.equal(isSameOrigin("https://api.deepseek.com:8443/v1/tools", OFFICIAL_TOOL_ORIGIN), false);
		assert.equal(isSameOrigin("http://api.deepseek.com/v1/tools", OFFICIAL_TOOL_ORIGIN), false);
		assert.equal(isSameOrigin("not a url", OFFICIAL_TOOL_ORIGIN), false);
	});
});

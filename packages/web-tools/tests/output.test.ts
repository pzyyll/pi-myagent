// Shared Web Tools output bounding and rendering.
import { describe, expect, it } from "bun:test";
import type { SearchSource } from "../src/deepseek.ts";
import {
	boundFetchedPage,
	boundFetchContent,
	boundSearchSources,
	clipDisplayField,
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	FETCH_TRUNCATED_NOTICE,
	mergeSources,
	NO_RESULTS_TEXT,
	renderFetchText,
	renderSearchText,
	SEARCH_TRUNCATED_NOTICE,
	UNTRUSTED_NOTICE,
} from "../src/output.ts";

const byteLength = (text: string) => Buffer.byteLength(text, "utf8");
const lineCount = (text: string) => (text === "" ? 0 : text.split("\n").length);

describe("web-tools output", () => {
	it("clips display fields to 800 code points and collapses whitespace", () => {
		expect(clipDisplayField(undefined)).toBeUndefined();
		expect(clipDisplayField("  a\n\tb  ")).toBe("a b");
		expect(clipDisplayField("   ")).toBeUndefined();
		const clipped = clipDisplayField("😀".repeat(900))!;
		expect(Array.from(clipped)).toHaveLength(800);
		expect(clipped.endsWith("…")).toBe(true);
	});

	it("merges distinct queries in rank order and de-duplicates by URL", () => {
		const first: SearchSource = { url: "https://example.com/1", title: "One", snippet: "first" };
		const shared: SearchSource = { url: "https://example.com/2", title: "Two", snippet: "shared" };
		const third: SearchSource = { url: "https://example.com/3", title: "Three", snippet: "third" };
		const fourth: SearchSource = { url: "https://example.com/4", title: "Four", snippet: "fourth" };
		const merged = mergeSources(
			[
				[first, shared, third],
				[shared, fourth],
			],
			10,
		);
		expect(merged.sources.map((source) => source.url)).toEqual([first.url, shared.url, fourth.url, third.url]);
		expect(merged.hasMore).toBe(false);
	});

	it("caps merged sources and reports more", () => {
		const results = Array.from({ length: 11 }, (_, index) => ({
			url: `https://example.com/${index}`,
			title: `Source ${index}`,
		}));
		const merged = mergeSources([results], 10);
		expect(merged.sources).toHaveLength(10);
		expect(merged.hasMore).toBe(true);
	});

	it("renders search text with the untrusted notice and truncation note", () => {
		expect(renderSearchText([], false)).toBe(`${UNTRUSTED_NOTICE}\n\n${NO_RESULTS_TEXT}`);
		const text = renderSearchText([{ url: "https://example.com", title: "Example", snippet: "A snippet" }], true);
		expect(text.startsWith(UNTRUSTED_NOTICE)).toBe(true);
		expect(text).toContain("1. Example\nhttps://example.com\nA snippet");
		expect(text).toContain(SEARCH_TRUNCATED_NOTICE);
	});

	it("bounds displayed sources within the output limit", () => {
		const results = Array.from({ length: 10 }, (_, index) => ({
			url: `https://example.com/${index}/${"u".repeat(6000)}`,
			title: `Source ${index}`,
			summary: index === 0 ? "Prefer this summary" : `Summary ${index}`,
			snippet: index === 0 ? "Avoid this snippet" : `Snippet ${index}`,
		}));
		results[1]!.summary = undefined as unknown as string;
		results[1]!.snippet = "Snippet fallback works";
		const merged = mergeSources([results], 10);
		const bounded = boundSearchSources(merged.sources, merged.hasMore);
		expect(byteLength(bounded.text)).toBeLessThanOrEqual(DEFAULT_MAX_BYTES);
		expect(lineCount(bounded.text)).toBeLessThanOrEqual(DEFAULT_MAX_LINES);
		expect(bounded.output.sources.length).toBeLessThan(results.length);
		expect(bounded.output.sources.length).toBeGreaterThan(0);
		expect(bounded.output.truncated).toBe(true);
		expect(bounded.text).toContain("Prefer this summary");
		expect(bounded.text).not.toContain("Avoid this snippet");
		expect(bounded.text).toContain("Snippet fallback works");
		for (const source of bounded.output.sources) expect(bounded.text).toContain(source.url);
		expect(bounded.text).not.toContain(results.at(-1)!.url);
	});

	it("bounds large Markdown within the output limit", () => {
		const markdown = Array.from({ length: 4000 }, (_, index) => `line ${index} ${"x".repeat(60)}`).join("\n");
		const bounded = boundFetchContent(markdown);
		const text = renderFetchText(bounded.content, bounded.truncated);
		expect(bounded.truncated).toBe(true);
		expect(bounded.content.length).toBeGreaterThan(0);
		expect(byteLength(text)).toBeLessThanOrEqual(DEFAULT_MAX_BYTES);
		expect(lineCount(text)).toBeLessThanOrEqual(DEFAULT_MAX_LINES);
		expect(text.startsWith(UNTRUSTED_NOTICE)).toBe(true);
		expect(text).toContain(FETCH_TRUNCATED_NOTICE);
	});

	it("bounds an overlong first line with multibyte characters", () => {
		const content = "深".repeat(40_000);
		const bounded = boundFetchContent(content);
		const text = renderFetchText(bounded.content, bounded.truncated);
		expect(bounded.truncated).toBe(true);
		expect(bounded.content.length).toBeGreaterThan(0);
		expect(bounded.content).toBe("深".repeat(bounded.content.length));
		expect(text).toContain(bounded.content);
		expect(byteLength(text)).toBeLessThanOrEqual(DEFAULT_MAX_BYTES);
		expect(lineCount(text)).toBeLessThanOrEqual(DEFAULT_MAX_LINES);
	});

	it("returns short content unchanged and omits an empty title", () => {
		expect(boundFetchContent("Short page")).toEqual({ content: "Short page", truncated: false });
		const output = boundFetchedPage("https://example.com/page", { title: "  ", content: "Page body" });
		expect(output).toEqual({
			url: "https://example.com/page",
			statusCode: 200,
			body: { kind: "text", content: "Page body" },
			truncated: false,
		});
		expect("title" in output).toBe(false);
	});
});

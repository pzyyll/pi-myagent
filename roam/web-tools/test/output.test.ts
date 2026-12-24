import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SearchSource } from "../../../shared/web-tools/deepseek.ts";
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
} from "../../../shared/web-tools/output.ts";

function byteLength(text: string): number {
	return Buffer.byteLength(text, "utf8");
}

function lineCount(text: string): number {
	return text === "" ? 0 : text.split("\n").length;
}

describe("web-tools output", () => {
	it("clips display fields to 800 code points and collapses whitespace", () => {
		assert.equal(clipDisplayField(undefined), undefined);
		assert.equal(clipDisplayField("  a\n\tb  "), "a b");
		assert.equal(clipDisplayField("   "), undefined);
		const long = "😀".repeat(900);
		const clipped = clipDisplayField(long)!;
		assert.equal(Array.from(clipped).length, 800);
		assert.ok(clipped.endsWith("…"));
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

		assert.deepEqual(
			merged.sources.map((source) => source.url),
			[first.url, shared.url, fourth.url, third.url],
		);
		assert.equal(merged.hasMore, false);
	});

	it("caps merged sources at 10 and reports more", () => {
		const results = Array.from({ length: 11 }, (_, index) => ({
			url: `https://example.com/${index}`,
			title: `Source ${index}`,
		}));
		const merged = mergeSources([results], 10);
		assert.equal(merged.sources.length, 10);
		assert.equal(merged.hasMore, true);
	});

	it("renders search text with the untrusted notice and truncation note", () => {
		assert.equal(renderSearchText([], false), `${UNTRUSTED_NOTICE}\n\n${NO_RESULTS_TEXT}`);
		const text = renderSearchText([{ url: "https://example.com", title: "Example", snippet: "A snippet" }], true);
		assert.ok(text.startsWith(UNTRUSTED_NOTICE));
		assert.ok(text.includes("1. Example\nhttps://example.com\nA snippet"));
		assert.ok(text.includes(SEARCH_TRUNCATED_NOTICE));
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

		assert.ok(byteLength(bounded.text) <= DEFAULT_MAX_BYTES);
		assert.ok(lineCount(bounded.text) <= DEFAULT_MAX_LINES);
		assert.ok(bounded.output.sources.length < results.length);
		assert.ok(bounded.output.sources.length > 0);
		assert.equal(bounded.output.truncated, true);
		assert.ok(bounded.text.includes("Prefer this summary"));
		assert.ok(!bounded.text.includes("Avoid this snippet"));
		assert.ok(bounded.text.includes("Snippet fallback works"));
		for (const source of bounded.output.sources) assert.ok(bounded.text.includes(source.url));
		assert.ok(!bounded.text.includes(results.at(-1)!.url));
	});

	it("bounds large Markdown within the output limit", () => {
		const markdown = Array.from({ length: 4000 }, (_, index) => `line ${index} ${"x".repeat(60)}`).join("\n");
		const bounded = boundFetchContent(markdown);
		const text = renderFetchText(bounded.content, bounded.truncated);

		assert.equal(bounded.truncated, true);
		assert.ok(bounded.content.length > 0);
		assert.ok(byteLength(text) <= DEFAULT_MAX_BYTES);
		assert.ok(lineCount(text) <= DEFAULT_MAX_LINES);
		assert.ok(text.startsWith(UNTRUSTED_NOTICE));
		assert.ok(text.includes(FETCH_TRUNCATED_NOTICE));
	});

	it("bounds an overlong first line with multibyte characters", () => {
		const content = "深".repeat(40_000);
		const bounded = boundFetchContent(content);
		const text = renderFetchText(bounded.content, bounded.truncated);

		assert.equal(bounded.truncated, true);
		assert.ok(bounded.content.length > 0);
		assert.equal(bounded.content, "深".repeat(bounded.content.length));
		assert.ok(text.includes(bounded.content));
		assert.ok(byteLength(text) <= DEFAULT_MAX_BYTES);
		assert.ok(lineCount(text) <= DEFAULT_MAX_LINES);
	});

	it("returns short content unchanged and omits an empty title", () => {
		assert.deepEqual(boundFetchContent("Short page"), { content: "Short page", truncated: false });
		const output = boundFetchedPage("https://example.com/page", { title: "  ", content: "Page body" });
		assert.deepEqual(output, {
			url: "https://example.com/page",
			statusCode: 200,
			body: { kind: "text", content: "Page body" },
			truncated: false,
		});
		assert.equal("title" in output, false);
	});
});

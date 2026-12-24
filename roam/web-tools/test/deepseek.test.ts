import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	fetchWebPage,
	MAX_URL_CODE_POINTS,
	pageUrlIssue,
	parseFetchUrl,
	parseSearchOptions,
	parseSearchQueries,
	searchWeb,
	WebToolsAbortError,
	WebToolsError,
	WebToolsInputError,
	type FetchLike,
} from "../../../shared/web-tools/deepseek.ts";

interface CapturedRequest {
	url: string;
	init: RequestInit;
	body: Record<string, unknown>;
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function captureFetch(handler: (request: CapturedRequest) => Response | Promise<Response>) {
	const requests: CapturedRequest[] = [];
	const fetch: FetchLike = async (input, init) => {
		const request: CapturedRequest = {
			url: input,
			init: init ?? {},
			body: init?.body ? JSON.parse(String(init.body)) : {},
		};
		requests.push(request);
		return handler(request);
	};
	return { fetch, requests };
}

const signal = new AbortController().signal;

describe("web-tools input checks", () => {
	it("checks page URLs by code points and credentials", () => {
		assert.equal(pageUrlIssue(""), "must not be blank.");
		assert.equal(parseFetchUrl("  https://example.com  "), "https://example.com");
		assert.equal(
			pageUrlIssue("ftp://example.com/file"),
			"must be an absolute HTTP(S) URL with a host and no credentials.",
		);
		assert.equal(pageUrlIssue("https://"), "must be an absolute HTTP(S) URL with a host and no credentials.");
		assert.equal(
			pageUrlIssue("https://user:pass@example.com/page"),
			"must be an absolute HTTP(S) URL with a host and no credentials.",
		);
		assert.equal(pageUrlIssue("https://example.com/page"), undefined);
		assert.equal(pageUrlIssue("http://example.com/page"), undefined);

		const prefix = "https://example.com/";
		const atLimit = prefix + "😀".repeat(MAX_URL_CODE_POINTS - prefix.length);
		const pastLimit = prefix + "😀".repeat(MAX_URL_CODE_POINTS - prefix.length + 1);
		assert.equal(pageUrlIssue(atLimit), undefined);
		assert.equal(pageUrlIssue(pastLimit), `must be at most ${MAX_URL_CODE_POINTS} Unicode code points.`);
	});

	it("checks search queries", () => {
		const invalid: unknown[] = [
			"not-an-array",
			[],
			Array.from({ length: 11 }, () => "same"),
			["   "],
			[123],
			["x".repeat(129)],
		];
		for (const value of invalid) {
			assert.throws(() => parseSearchQueries(value), WebToolsInputError, JSON.stringify(value));
		}
		const emoji = "😀".repeat(128);
		assert.deepEqual(parseSearchQueries([emoji, "same", "same"]), [emoji, "same", "same"]);
	});

	it("checks optional search fields and applies defaults", () => {
		assert.deepEqual(parseSearchOptions({}), { count: 10, needContent: false });
		assert.deepEqual(
			parseSearchOptions({
				count: 1,
				need_content: true,
				ori_question: "original question",
				localization: "1.2.3.4",
			}),
			{ count: 1, needContent: true, oriQuestion: "original question", localization: "1.2.3.4" },
		);
		assert.deepEqual(parseSearchOptions({ count: null, need_content: null, ori_question: null }), {
			count: 10,
			needContent: false,
		});
		assert.equal(parseSearchOptions({ count: 50 }).count, 50);
		assert.equal(parseSearchOptions({ ori_question: "x".repeat(10_000) }).oriQuestion, "x".repeat(10_000));

		const invalid: Record<string, unknown>[] = [
			{ count: 0 },
			{ count: 51 },
			{ count: 1.5 },
			{ count: "10" },
			{ need_content: "yes" },
			{ ori_question: "" },
			{ ori_question: "x".repeat(10_001) },
			{ ori_question: 42 },
			{ localization: 42 },
		];
		for (const value of invalid) {
			assert.throws(() => parseSearchOptions(value), WebToolsInputError, JSON.stringify(value));
		}
	});

	it("trims and checks fetch URLs", () => {
		assert.throws(() => parseFetchUrl(42), WebToolsInputError);
		assert.throws(
			() => parseFetchUrl("   "),
			(error: unknown) => error instanceof WebToolsInputError && error.message.includes("blank"),
		);
		assert.equal(parseFetchUrl("  https://example.com/page  "), "https://example.com/page");
	});
});

describe("web-tools DeepSeek client", () => {
	it("sends one search request per query and reads its sources", async () => {
		const http = captureFetch(() =>
			jsonResponse({
				results: [
					{
						url: "https://deepseek.com/docs",
						title: "API Docs",
						summary: "DeepSeek API reference",
						date: " 2026-01-01T00:00:00Z ",
					},
					{ url: "https://example.com/null", title: null },
				],
			}),
		);
		const results = await searchWeb({
			endpoint: "https://api.deepseek.com/v1/tools/search",
			apiKey: "plugin-key",
			fetch: http.fetch,
			signal,
			query: "site:deepseek.com API docs",
		});

		assert.equal(http.requests.length, 1);
		const request = http.requests[0]!;
		assert.equal(request.url, "https://api.deepseek.com/v1/tools/search");
		assert.equal(request.init.method, "POST");
		assert.deepEqual(request.init.headers, {
			Accept: "application/json",
			Authorization: "Bearer plugin-key",
			"Content-Type": "application/json",
		});
		assert.equal(request.init.redirect, "error");
		assert.deepEqual(request.body, { query: "site:deepseek.com API docs", count: 10, need_content: false });
		assert.deepEqual(results, [
			{
				url: "https://deepseek.com/docs",
				title: "API Docs",
				summary: "DeepSeek API reference",
				publishedAt: "2026-01-01T00:00:00Z",
			},
			{ url: "https://example.com/null" },
		]);
	});

	it("sends the optional search fields and reads all result fields", async () => {
		const http = captureFetch(() =>
			jsonResponse({
				results: [
					{
						url: "https://example.com/options",
						title: "Options",
						snippet: "Short",
						summary: "Long summary",
						content: "# Page content",
						date: "2026-06-01T00:00:00+00:00",
						rerank_score: 2.4,
						site_name: "Example",
						site_icon: "https://example.com/favicon.ico",
						authority: 3,
					},
				],
			}),
		);
		const results = await searchWeb({
			endpoint: "https://api.deepseek.com/v1/tools/search",
			apiKey: "plugin-key",
			fetch: http.fetch,
			signal,
			query: "options",
			count: 25,
			needContent: true,
			oriQuestion: "original question",
			localization: "1.2.3.4",
		});

		assert.deepEqual(http.requests[0]!.body, {
			query: "options",
			count: 25,
			need_content: true,
			ori_question: "original question",
			localization: "1.2.3.4",
		});
		assert.deepEqual(results, [
			{
				url: "https://example.com/options",
				title: "Options",
				snippet: "Short",
				summary: "Long summary",
				content: "# Page content",
				publishedAt: "2026-06-01T00:00:00+00:00",
				rerankScore: 2.4,
				siteName: "Example",
				siteIcon: "https://example.com/favicon.ico",
				authority: 3,
			},
		]);
	});

	it("sends the fetch request and reads its page", async () => {
		const http = captureFetch(() => jsonResponse({ title: "Example", content: "# Article\n\nBody" }));
		const page = await fetchWebPage({
			endpoint: "https://gateway.example/compat/v1/tools/fetch",
			apiKey: "gateway-key",
			fetch: http.fetch,
			signal,
			url: "https://example.com/article",
		});

		assert.equal(http.requests[0]!.url, "https://gateway.example/compat/v1/tools/fetch");
		assert.deepEqual(http.requests[0]!.body, { url: "https://example.com/article" });
		assert.deepEqual(page, { title: "Example", content: "# Article\n\nBody" });
	});

	it("maps HTTP failures without the response body", async () => {
		for (const [status, expected] of [
			[401, "401"],
			[402, "402"],
			[429, "429"],
			[500, "500"],
		] as const) {
			const http = captureFetch(() => new Response("upstream body sk-key-sentinel", { status }));
			await assert.rejects(
				() =>
					searchWeb({
						endpoint: "https://api.deepseek.com/v1/tools/search",
						apiKey: "plugin-key",
						fetch: http.fetch,
						signal,
						query: "failure",
					}),
				(error: unknown) =>
					error instanceof WebToolsError &&
					error.message.includes(expected) &&
					!error.message.includes("sk-key-sentinel"),
			);
		}
	});

	it("rejects redirects", async () => {
		const http = captureFetch(() => Response.redirect("https://evil.example/", 302));
		await assert.rejects(
			() =>
				fetchWebPage({
					endpoint: "https://api.deepseek.com/v1/tools/fetch",
					apiKey: "plugin-key",
					fetch: http.fetch,
					signal,
					url: "https://example.com",
				}),
			(error: unknown) => error instanceof WebToolsError && error.message.includes("redirect"),
		);
	});

	it("rejects malformed and unexpected payloads", async () => {
		const malformed = captureFetch(() => new Response("{not json", { status: 200 }));
		await assert.rejects(
			() =>
				searchWeb({
					endpoint: "https://api.deepseek.com/v1/tools/search",
					apiKey: "plugin-key",
					fetch: malformed.fetch,
					signal,
					query: "q",
				}),
			(error: unknown) => error instanceof WebToolsError && error.message.includes("invalid response"),
		);

		const wrongShape = captureFetch(() => jsonResponse({ results: "not an array" }));
		await assert.rejects(
			() =>
				fetchWebPage({
					endpoint: "https://api.deepseek.com/v1/tools/fetch",
					apiKey: "plugin-key",
					fetch: wrongShape.fetch,
					signal,
					url: "https://example.com",
				}),
			(error: unknown) => error instanceof WebToolsError && error.message.includes("invalid response"),
		);

		const badUrl = captureFetch(() => jsonResponse({ results: [{ url: "ftp://example.com" }] }));
		await assert.rejects(
			() =>
				searchWeb({
					endpoint: "https://api.deepseek.com/v1/tools/search",
					apiKey: "plugin-key",
					fetch: badUrl.fetch,
					signal,
					query: "q",
				}),
			(error: unknown) => error instanceof WebToolsError && error.message.includes("invalid response"),
		);
	});

	it("reports transport errors and aborts", async () => {
		const failing: FetchLike = async () => {
			throw new TypeError("socket closed: sk-key-sentinel");
		};
		await assert.rejects(
			() =>
				searchWeb({
					endpoint: "https://api.deepseek.com/v1/tools/search",
					apiKey: "plugin-key",
					fetch: failing,
					signal,
					query: "q",
				}),
			(error: unknown) =>
				error instanceof WebToolsError &&
				error.message === "Network error while contacting the DeepSeek tools API." &&
				!error.message.includes("sk-key-sentinel"),
		);

		const controller = new AbortController();
		controller.abort();
		const pending: FetchLike = (_input, init) =>
			new Promise((_resolve, reject) => {
				const requestSignal = init?.signal;
				if (requestSignal?.aborted) {
					reject(new DOMException("Aborted", "AbortError"));
					return;
				}
				requestSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
					once: true,
				});
			});
		await assert.rejects(
			() =>
				searchWeb({
					endpoint: "https://api.deepseek.com/v1/tools/search",
					apiKey: "plugin-key",
					fetch: pending,
					signal: controller.signal,
					query: "q",
				}),
			WebToolsAbortError,
		);
	});
});

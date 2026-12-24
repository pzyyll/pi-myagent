// Shared DeepSeek Search and Fetch request and response handling.
import { describe, expect, it } from "bun:test";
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
} from "../src/deepseek.ts";

const signal = new AbortController().signal;

describe("DeepSeek input checks", () => {
	it("checks page URLs by code points and credentials", () => {
		expect(pageUrlIssue("")).toBe("must not be blank.");
		expect(parseFetchUrl("  https://example.com  ")).toBe("https://example.com");
		expect(pageUrlIssue("ftp://example.com/file")).toBe(
			"must be an absolute HTTP(S) URL with a host and no credentials.",
		);
		expect(pageUrlIssue("https://")).toBe("must be an absolute HTTP(S) URL with a host and no credentials.");
		expect(pageUrlIssue("https://user:pass@example.com/page")).toBe(
			"must be an absolute HTTP(S) URL with a host and no credentials.",
		);
		expect(pageUrlIssue("https://example.com/page")).toBeUndefined();
		expect(pageUrlIssue("http://example.com/page")).toBeUndefined();

		const prefix = "https://example.com/";
		const atLimit = prefix + "😀".repeat(MAX_URL_CODE_POINTS - prefix.length);
		const pastLimit = prefix + "😀".repeat(MAX_URL_CODE_POINTS - prefix.length + 1);
		expect(pageUrlIssue(atLimit)).toBeUndefined();
		expect(pageUrlIssue(pastLimit)).toBe(`must be at most ${MAX_URL_CODE_POINTS} Unicode code points.`);
	});

	it("checks search queries and optional fields", () => {
		const invalidQueries: unknown[] = [
			"not-an-array",
			[],
			Array.from({ length: 11 }, () => "same"),
			["   "],
			[123],
			["x".repeat(129)],
		];
		for (const value of invalidQueries) {
			expect(() => parseSearchQueries(value)).toThrow(WebToolsInputError);
		}
		const emoji = "😀".repeat(128);
		expect(parseSearchQueries([emoji, "same", "same"])).toEqual([emoji, "same", "same"]);

		expect(parseSearchOptions({})).toEqual({ count: 10, needContent: false });
		expect(
			parseSearchOptions({
				count: 1,
				need_content: true,
				ori_question: "original question",
				localization: "1.2.3.4",
			}),
		).toEqual({ count: 1, needContent: true, oriQuestion: "original question", localization: "1.2.3.4" });
		for (const value of [
			{ count: 0 },
			{ count: 51 },
			{ count: 1.5 },
			{ need_content: "yes" },
			{ ori_question: "" },
		]) {
			expect(() => parseSearchOptions(value)).toThrow(WebToolsInputError);
		}
		expect(() => parseFetchUrl(42)).toThrow(WebToolsInputError);
	});
});

describe("DeepSeek requests", () => {
	it("sends one search request per query and reads its sources", async () => {
		const requests: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
		const fetch: FetchLike = async (input, init) => {
			requests.push({ url: input, init: init ?? {}, body: JSON.parse(String(init?.body)) });
			return Response.json({
				results: [
					{
						url: "https://deepseek.com/docs",
						title: "API Docs",
						summary: "DeepSeek API reference",
						date: " 2026-01-01T00:00:00Z ",
					},
					{ url: "https://example.com/null", title: null },
				],
				privateField: "ignored",
			});
		};
		const results = await searchWeb({
			endpoint: "https://api.deepseek.com/v1/tools/search",
			apiKey: "plugin-key",
			fetch,
			signal,
			query: "site:deepseek.com API docs",
		});

		expect(requests).toHaveLength(1);
		expect(requests[0]?.url).toBe("https://api.deepseek.com/v1/tools/search");
		expect(requests[0]?.init.method).toBe("POST");
		expect(requests[0]?.init.headers).toEqual({
			Accept: "application/json",
			Authorization: "Bearer plugin-key",
			"Content-Type": "application/json",
		});
		expect(requests[0]?.init.redirect).toBe("error");
		expect(requests[0]?.body).toEqual({ query: "site:deepseek.com API docs", count: 10, need_content: false });
		expect(results).toEqual([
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
		let body: unknown;
		const fetch: FetchLike = async (_input, init) => {
			body = JSON.parse(String(init?.body));
			return Response.json({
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
			});
		};
		const results = await searchWeb({
			endpoint: "https://api.deepseek.com/v1/tools/search",
			apiKey: "plugin-key",
			fetch,
			signal,
			query: "options",
			count: 25,
			needContent: true,
			oriQuestion: "original question",
			localization: "1.2.3.4",
		});

		expect(body).toEqual({
			query: "options",
			count: 25,
			need_content: true,
			ori_question: "original question",
			localization: "1.2.3.4",
		});
		expect(results).toEqual([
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
		let seen: { url: string; body: unknown } | undefined;
		const fetch: FetchLike = async (input, init) => {
			seen = { url: input, body: init?.body ? JSON.parse(String(init.body)) : undefined };
			return Response.json({ title: "Example", content: "# Article\n\nBody" });
		};
		const page = await fetchWebPage({
			endpoint: "https://gateway.example/compat/v1/tools/fetch",
			apiKey: "gateway-key",
			fetch,
			signal,
			url: "https://example.com/article",
		});
		expect(seen?.url).toBe("https://gateway.example/compat/v1/tools/fetch");
		expect(seen?.body).toEqual({ url: "https://example.com/article" });
		expect(page).toEqual({ title: "Example", content: "# Article\n\nBody" });
	});
});

describe("DeepSeek failures", () => {
	it("maps HTTP failures without the response body", async () => {
		for (const [status, expected] of [
			[401, "401"],
			[402, "402"],
			[429, "429"],
			[500, "500"],
		] as const) {
			const fetch: FetchLike = async () => new Response("upstream body sk-key-sentinel", { status });
			await expect(
				searchWeb({
					endpoint: "https://api.deepseek.com/v1/tools/search",
					apiKey: "plugin-key",
					fetch,
					signal,
					query: "failure",
				}),
			).rejects.toMatchObject({ message: expect.stringContaining(expected) });
		}
	});

	it("rejects redirects", async () => {
		const fetch: FetchLike = async () => Response.redirect("https://evil.example/", 302);
		await expect(
			fetchWebPage({
				endpoint: "https://api.deepseek.com/v1/tools/fetch",
				apiKey: "plugin-key",
				fetch,
				signal,
				url: "https://example.com",
			}),
		).rejects.toThrow(/redirect/);
	});

	it("rejects malformed and unexpected payloads", async () => {
		const malformed = async () => new Response("{not json", { status: 200 });
		await expect(
			searchWeb({
				endpoint: "https://api.deepseek.com/v1/tools/search",
				apiKey: "plugin-key",
				fetch: malformed,
				signal,
				query: "q",
			}),
		).rejects.toThrow(/invalid response/);

		const wrongShape = async () => Response.json({ results: "not an array" });
		await expect(
			fetchWebPage({
				endpoint: "https://api.deepseek.com/v1/tools/fetch",
				apiKey: "plugin-key",
				fetch: wrongShape,
				signal,
				url: "https://example.com",
			}),
		).rejects.toThrow(/invalid response/);

		const badUrl = async () => Response.json({ results: [{ url: "ftp://example.com" }] });
		await expect(
			searchWeb({
				endpoint: "https://api.deepseek.com/v1/tools/search",
				apiKey: "plugin-key",
				fetch: badUrl,
				signal,
				query: "q",
			}),
		).rejects.toThrow(/invalid response/);
	});

	it("reports transport errors and aborts", async () => {
		const failing: FetchLike = async () => {
			throw new TypeError("socket closed: sk-key-sentinel");
		};
		await expect(
			searchWeb({
				endpoint: "https://api.deepseek.com/v1/tools/search",
				apiKey: "plugin-key",
				fetch: failing,
				signal,
				query: "q",
			}),
		).rejects.toThrow("Network error while contacting the DeepSeek tools API.");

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
		await expect(
			searchWeb({
				endpoint: "https://api.deepseek.com/v1/tools/search",
				apiKey: "plugin-key",
				fetch: pending,
				signal: controller.signal,
				query: "q",
			}),
		).rejects.toThrow(WebToolsAbortError);
		expect(new WebToolsError("x")).toBeInstanceOf(Error);
	});
});

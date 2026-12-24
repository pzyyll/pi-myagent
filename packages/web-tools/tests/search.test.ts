// Shared Web Tools search batch execution: query scheduling, merging and sibling cancellation.
import { describe, expect, it } from "bun:test";
import { startCall } from "../src/call.ts";
import { runSearchBatch } from "../src/search.ts";
import type { FetchLike } from "../src/deepseek.ts";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("runSearchBatch", () => {
	it("sends one request per distinct query with the options and merges in rank order", async () => {
		const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
		const fetch: FetchLike = async (url, init) => {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			requests.push({ url, body });
			return jsonResponse({
				results: [
					{ url: `https://example.com/${body.query}`, title: `Result ${body.query}` },
					{ url: "https://example.com/shared", title: "Shared" },
				],
			});
		};
		const call = startCall(undefined, 5_000);
		const result = await runSearchBatch({
			endpoint: "https://api.deepseek.com/v1/tools/search",
			apiKey: "plugin-key",
			fetch,
			call,
			queries: ["alpha", "beta", "alpha"],
			options: { count: 2, needContent: true, oriQuestion: "original", localization: "1.2.3.4" },
		});
		expect(result.ok).toBe(true);
		expect(requests.map((request) => request.body.query)).toEqual(["alpha", "beta"]);
		expect(requests[0]!.body).toEqual({
			query: "alpha",
			count: 2,
			need_content: true,
			ori_question: "original",
			localization: "1.2.3.4",
		});
		if (!result.ok) return;
		expect(result.output.sources.map((source) => source.url)).toEqual([
			"https://example.com/alpha",
			"https://example.com/beta",
		]);
		expect(result.output.truncated).toBe(true);
	});

	it("aborts sibling requests and reports the first safe failure", async () => {
		let abortedSibling = false;
		const fetch: FetchLike = async (input, init) => {
			const query = JSON.parse(String(init?.body)).query as string;
			if (query === "fail") return new Response("upstream body sk-key-sentinel", { status: 500 });
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					abortedSibling = true;
					reject(new DOMException("Aborted", "AbortError"));
				});
			});
		};
		const call = startCall(undefined, 5_000);
		const result = await runSearchBatch({
			endpoint: "https://api.deepseek.com/v1/tools/search",
			apiKey: "plugin-key",
			fetch,
			call,
			queries: ["fail", "pending"],
			options: { count: 10, needContent: false },
		});
		expect(result).toEqual({ ok: false, error: "DeepSeek tools API returned HTTP 500." });
		expect(abortedSibling).toBe(true);
	});

	it("maps a caller cancellation through the call", async () => {
		const controller = new AbortController();
		controller.abort();
		const calls: number[] = [];
		const result = await runSearchBatch({
			endpoint: "https://api.deepseek.com/v1/tools/search",
			apiKey: "plugin-key",
			fetch: async () => {
				calls.push(1);
				return jsonResponse({ results: [] });
			},
			call: startCall(controller.signal, 5_000),
			queries: ["q"],
			options: { count: 10, needContent: false },
		});
		expect(result).toEqual({ ok: false, error: "Request cancelled." });
		expect(calls).toHaveLength(0);
	});
});

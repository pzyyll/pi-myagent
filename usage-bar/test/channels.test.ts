// Billing-channel behavior, with a fake fetch. No live account and no credential from the page.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchUsage, type ChannelAuth } from "../request.ts";

const NOW = 1_700_000_000_000;

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
	const headers = init?.headers;
	assert.ok(headers !== undefined && !Array.isArray(headers) && !(headers instanceof Headers));
	return headers;
}

function jwt(payload: Record<string, unknown>): string {
	const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.sig`;
}

describe("codex", () => {
	it("turns 38% primary and 75% secondary into five-hour and weekly windows with absolute resets", async () => {
		const primaryReset = 1_700_000_900;
		const secondaryDelay = 432_000;
		let calls = 0;
		const result = await fetchUsage("codex", { auth: { apiKey: "token" } }, new AbortController().signal, {
			now: NOW,
			fetch: async () => {
				calls += 1;
				return json({
					rate_limit: {
						primary_window: {
							used_percent: 38,
							limit_window_seconds: 18_000,
							reset_at: primaryReset,
						},
						secondary_window: {
							used_percent: 75,
							limit_window_seconds: 604_800,
							reset_after_seconds: secondaryDelay,
						},
					},
				});
			},
		});

		assert.equal(calls, 1);
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.windows, [
			{ id: "five-hour", usedPercent: 38, resetsAt: primaryReset * 1_000 },
			{ id: "week", usedPercent: 75, resetsAt: NOW + secondaryDelay * 1_000 },
		]);
	});

	it("prefers the supplied ChatGPT account id over the token claim", async () => {
		const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "from-token" } });
		let sent: Record<string, string> | undefined;
		await fetchUsage(
			"codex",
			{ auth: { apiKey: token, headers: { "chatgpt-account-id": "supplied" } } },
			new AbortController().signal,
			{
				fetch: async (_url, init) => {
					sent = headersOf(init);
					return json({ rate_limit: { primary_window: { used_percent: 1, limit_window_seconds: 18_000 } } });
				},
			},
		);
		assert.equal(sent?.["chatgpt-account-id"], "supplied");
		assert.equal(sent?.["Authorization"], `Bearer ${token}`);
		assert.equal(sent?.["User-Agent"], "codex-cli");
		assert.equal(sent?.["originator"], "pi");
	});

	it("uses the token claim when no account id was supplied", async () => {
		const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "from-token" } });
		let sent: Record<string, string> | undefined;
		await fetchUsage("codex", { auth: { apiKey: token } }, new AbortController().signal, {
			fetch: async (_url, init) => {
				sent = headersOf(init);
				return json({ rate_limit: { primary_window: { used_percent: 1, limit_window_seconds: 18_000 } } });
			},
		});
		assert.equal(sent?.["chatgpt-account-id"], "from-token");
	});

	it("keeps a finite credit balance", async () => {
		const result = await fetchUsage("codex", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async () =>
				json({
					rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18_000 } },
					credits: { has_credits: true, unlimited: false, balance: "12.5" },
				}),
		});
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.balance, { kind: "credits", amount: 12.5 });
	});

	it("does not follow a redirect", async () => {
		let calls = 0;
		let redirect: RequestRedirect | undefined;
		const result = await fetchUsage("codex", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async (_url, init) => {
				calls += 1;
				redirect = init?.redirect;
				return new Response(null, { status: 302, headers: { location: "https://example.invalid/next" } });
			},
		});
		assert.equal(calls, 1);
		assert.equal(redirect, "manual");
		assert.deepEqual(result, { ok: false, failure: { kind: "http", status: 302 } });
	});
});

describe("opencode go", () => {
	it("reads rolling, weekly and monthly percents with absolute reset times", async () => {
		const resets = {
			rolling: Date.parse("2026-08-12T15:00:00.000Z"),
			weekly: Date.parse("2026-08-17T00:00:00.000Z"),
			monthly: Date.parse("2026-09-01T00:00:00.000Z"),
		};
		let url: string | undefined;
		const result = await fetchUsage("go", { auth: { apiKey: "go-key" } }, new AbortController().signal, {
			now: NOW,
			fetch: async (input, init) => {
				url = String(input);
				assert.equal(headersOf(init)["Authorization"], "Bearer go-key");
				assert.deepEqual(Object.keys(headersOf(init)).sort(), ["Accept", "Authorization"]);
				return json({
					usage: {
						rolling: { percent: 7, resetsAt: "2026-08-12T15:00:00.000Z" },
						weekly: { percent: 4, resetsAt: "2026-08-17T00:00:00.000Z" },
						monthly: { percent: 26, resetsAt: "2026-09-01T00:00:00.000Z" },
					},
				});
			},
		});
		assert.equal(url, "https://opencode.ai/zen/go/v1/usage");
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.windows, [
			{ id: "five-hour", usedPercent: 7, resetsAt: resets.rolling },
			{ id: "week", usedPercent: 4, resetsAt: resets.weekly },
			{ id: "month", usedPercent: 26, resetsAt: resets.monthly },
		]);
	});

	it("keeps one rate-limited window and does not invent the others", async () => {
		const result = await fetchUsage("go", { auth: { apiKey: "go-key" } }, new AbortController().signal, {
			now: NOW,
			fetch: async () =>
				json({
					usage: { weekly: { percent: 100, status: "rate-limited", resetInSec: 120 } },
				}),
		});
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.windows, [
			{ id: "week", usedPercent: 100, resetsAt: NOW + 120_000, rateLimited: true },
		]);
	});
});

describe("supergrok", () => {
	it("accepts a weekly used percent of 0 and sends the provider client headers", async () => {
		const token = jwt({ sub: "from-token" });
		const reset = Date.parse("2026-08-17T00:00:00.000Z");
		let sent: Record<string, string> | undefined;
		let url: string | undefined;
		const auth: ChannelAuth = { auth: { apiKey: token }, env: { XAI_SUPERGROK_USER_ID: "user-1" } };
		const result = await fetchUsage("grok", auth, new AbortController().signal, {
			fetch: async (input, init) => {
				url = String(input);
				sent = headersOf(init);
				return json({
					config: {
						creditUsagePercent: 0,
						currentPeriod: { type: "WEEKLY", end: "2026-08-17T00:00:00.000Z" },
					},
				});
			},
		});
		assert.equal(url, "https://cli-chat-proxy.grok.com/v1/billing?format=credits");
		assert.equal(sent?.["X-XAI-Token-Auth"], "xai-grok-cli");
		assert.equal(sent?.["x-grok-client-version"], "1.0.46");
		assert.equal(sent?.["x-grok-client-identifier"], "grok-shell");
		assert.equal(sent?.["x-grok-client-mode"], "interactive");
		assert.equal(sent?.["x-grok-user-id"], "user-1");
		assert.ok(sent?.["User-Agent"]?.startsWith("grok-shell/1.0.46"));
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.windows, [{ id: "week", usedPercent: 0, resetsAt: reset }]);
	});

	it("treats an omitted zero credit percent as a weekly window without a zero prepaid balance", async () => {
		const reset = Date.parse("2026-12-29T13:37:21.626Z");
		const result = await fetchUsage("grok", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async () =>
				json({
					config: {
						currentPeriod: {
							type: "USAGE_PERIOD_TYPE_WEEKLY",
							start: "2026-12-22T13:37:21.626+00:00",
							end: "2026-12-29T13:37:21.626+00:00",
						},
						isUnifiedBillingUser: true,
						prepaidBalance: { val: 0 },
					},
				}),
		});
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.windows, [{ id: "week", usedPercent: 0, resetsAt: reset }]);
		assert.equal(result.usage.balance, undefined);
	});

	it("reads an empty zero Cent as no prepaid balance", async () => {
		const result = await fetchUsage("grok", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async () =>
				json({
					config: {
						currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY" },
						prepaidBalance: {},
					},
				}),
		});
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.windows, [{ id: "week", usedPercent: 0 }]);
		assert.equal(result.usage.balance, undefined);
	});

	it("reports negative prepaid cents as a positive prepaid balance", async () => {
		const result = await fetchUsage("grok", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async () => json({ config: { creditUsagePercent: 10, prepaidBalance: { val: -1250 } } }),
		});
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.balance, { kind: "prepaid", amount: 1250 });
	});

	it("reads legacy used and monthlyLimit as a month window", async () => {
		const result = await fetchUsage("grok", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async () => json({ config: { used: 40, monthlyLimit: 100 } }),
		});
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.windows, [{ id: "month", usedPercent: 40 }]);
	});

	it("keeps an optional prepaid balance", async () => {
		const result = await fetchUsage("grok", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async () => json({ config: { creditUsagePercent: 10, prepaidBalance: 2500 } }),
		});
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.balance, { kind: "prepaid", amount: 2500 });
		assert.equal(result.usage.windows[0]?.usedPercent, 10);
	});

	it("makes no request when the access token is missing", async () => {
		let calls = 0;
		const result = await fetchUsage("grok", { auth: {} }, new AbortController().signal, {
			fetch: async () => {
				calls += 1;
				return json({});
			},
		});
		assert.equal(calls, 0);
		assert.deepEqual(result, { ok: false, failure: { kind: "missing-auth" } });
	});
});

describe("deepseek", () => {
	it("reads the CNY topped-up and granted balances in cents and sends the bearer key", async () => {
		let url: string | undefined;
		let sent: Record<string, string> | undefined;
		const result = await fetchUsage("deepseek", { auth: { apiKey: "deepseek-key" } }, new AbortController().signal, {
			fetch: async (input, init) => {
				url = String(input);
				sent = headersOf(init);
				return json({
					is_available: true,
					balance_infos: [
						{ currency: "USD", total_balance: "1.00", granted_balance: "0.00", topped_up_balance: "1.00" },
						{
							currency: "CNY",
							total_balance: "39.36",
							granted_balance: "0.00",
							topped_up_balance: "39.36",
						},
					],
				});
			},
		});
		assert.equal(url, "https://api.deepseek.com/user/balance");
		assert.equal(sent?.["Authorization"], "Bearer deepseek-key");
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.windows, []);
		assert.deepEqual(result.usage.wallet, { currency: "CNY", toppedUp: 3936, granted: 0 });
	});

	it("keeps the granted balance when nothing has been topped up", async () => {
		const result = await fetchUsage("deepseek", { auth: { apiKey: "deepseek-key" } }, new AbortController().signal, {
			fetch: async () =>
				json({
					is_available: true,
					balance_infos: [{ currency: "CNY", granted_balance: "10.80", topped_up_balance: "0.00" }],
				}),
		});
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.usage.wallet, { currency: "CNY", toppedUp: 0, granted: 1080 });
	});

	it("makes no request when the API key is missing", async () => {
		let calls = 0;
		const result = await fetchUsage("deepseek", { auth: {} }, new AbortController().signal, {
			fetch: async () => {
				calls += 1;
				return json({});
			},
		});
		assert.equal(calls, 0);
		assert.deepEqual(result, { ok: false, failure: { kind: "missing-auth" } });
	});
});

describe("request failures", () => {
	it("cancels a pending retry wait and does not start another attempt", async () => {
		const controller = new AbortController();
		let calls = 0;
		let entered: () => void = () => {};
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const pending = fetchUsage("codex", { auth: { apiKey: "token" } }, controller.signal, {
			fetch: async () => {
				calls += 1;
				throw new TypeError("network down");
			},
			wait: (_ms, signal) =>
				new Promise((_resolve, reject) => {
					entered();
					const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
					if (signal.aborted) onAbort();
					else signal.addEventListener("abort", onAbort, { once: true });
				}),
		});
		await waiting;
		assert.equal(calls, 1);
		controller.abort();
		assert.deepEqual(await pending, { ok: false, failure: { kind: "cancelled" } });
		assert.equal(calls, 1);
	});

	it("times out three attempts and waits 8s then 16s", async () => {
		let calls = 0;
		const waits: number[] = [];
		const result = await fetchUsage("codex", { auth: { apiKey: "token" } }, new AbortController().signal, {
			timeoutMs: 20,
			wait: async (ms) => {
				waits.push(ms);
			},
			fetch: (_url, init) =>
				new Promise((_resolve, reject) => {
					calls += 1;
					const signal = init?.signal;
					const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
					if (signal === undefined || signal === null) return;
					if (signal.aborted) fail();
					else signal.addEventListener("abort", fail, { once: true });
				}),
		});
		assert.equal(calls, 3);
		assert.deepEqual(waits, [8_000, 16_000]);
		assert.deepEqual(result, { ok: false, failure: { kind: "timeout" } });
	});

	it("does not retry a malformed payload", async () => {
		let calls = 0;
		const result = await fetchUsage("codex", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async () => {
				calls += 1;
				return new Response("not-json", { status: 200 });
			},
			wait: async () => {
				throw new Error("retry");
			},
		});
		assert.equal(calls, 1);
		assert.deepEqual(result, { ok: false, failure: { kind: "malformed" } });
	});

	it("retries one transport failure, then uses the next response", async () => {
		let calls = 0;
		const waits: number[] = [];
		const result = await fetchUsage("codex", { auth: { apiKey: "token" } }, new AbortController().signal, {
			wait: async (ms) => {
				waits.push(ms);
			},
			fetch: async () => {
				calls += 1;
				if (calls === 1) throw new TypeError("network down");
				return json({ rate_limit: { primary_window: { used_percent: 38, limit_window_seconds: 18_000 } } });
			},
		});
		assert.equal(calls, 2);
		assert.deepEqual(waits, [8_000]);
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.equal(result.usage.windows[0]?.usedPercent, 38);
	});

	it("does not retry HTTP 401", async () => {
		let calls = 0;
		const result = await fetchUsage("codex", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async () => {
				calls += 1;
				return new Response("no", { status: 401 });
			},
			wait: async () => {
				throw new Error("retry");
			},
		});
		assert.equal(calls, 1);
		assert.deepEqual(result, { ok: false, failure: { kind: "http", status: 401 } });
	});
});

it("cancels a response body still loading after the headers arrived", async () => {
	const controller = new AbortController();
	let attached = false;
	const result = await fetchUsage("go", { auth: { apiKey: "test" } }, controller.signal, {
		fetch: async (_url, init) => {
			const stream = new ReadableStream({
				start(output) {
					init?.signal?.addEventListener("abort", () => {
						attached = true;
						output.error(new Error("aborted"));
					});
					setTimeout(() => {
						controller.abort();
						if (!attached) output.close();
					}, 10);
				},
			});
			return new Response(stream);
		},
	});
	assert.deepEqual(result, { ok: false, failure: { kind: "cancelled" } });
	assert.equal(attached, true);
});

it("does not turn blank or unlimited Codex credit into an allowance", async () => {
	for (const credits of [{ balance: "  " }, { balance: "5", unlimited: true }]) {
		const result = await fetchUsage("codex", { auth: { apiKey: "token" } }, new AbortController().signal, {
			fetch: async () => json({ credits }),
		});
		assert.deepEqual(result, { ok: false, failure: { kind: "malformed" } });
	}
});

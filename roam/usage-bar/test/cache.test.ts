import assert from "node:assert/strict";
import { it } from "node:test";
import { UsageCache } from "../cache.ts";
import type { FetchResult } from "../request.ts";

const scope = { key: "caller/session/go-1", revision: "a" };
const signal = new AbortController().signal;
const usage = (usedPercent: number): FetchResult => ({
	ok: true,
	usage: { windows: [{ id: "week", usedPercent }] },
});

it("shares pending reads including manual refresh only within one scope", async () => {
	const cache = new UsageCache();
	let calls = 0;
	const read = async () => usage(++calls);
	const other = { ...scope, key: "caller/session/go-2" };
	const [first, joined, second] = await Promise.all([
		cache.loadUsage(scope, false, signal, read),
		cache.loadUsage(scope, true, signal, read),
		cache.loadUsage(other, false, signal, read),
	]);
	assert.equal(calls, 2);
	assert.deepEqual(first.result, usage(1));
	assert.deepEqual(joined, first);
	assert.deepEqual(second.result, usage(2));
});

it("reuses success for less than 120 seconds unless refreshed", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1000 });
	const cache = new UsageCache();
	let calls = 0;
	const load = (refresh = false) => cache.loadUsage(scope, refresh, signal, async () => usage(++calls));
	const first = await load();
	t.mock.timers.tick(119_999);
	assert.deepEqual(await load(), first);
	t.mock.timers.tick(1);
	assert.deepEqual(await load(), { result: usage(2), readAt: 121_000 });
	assert.deepEqual((await load(true)).result, usage(3));
});

const cancelled: FetchResult = { ok: false, failure: { kind: "cancelled" } };

for (const change of ["replacement", "revocation"]) {
	it(`${change} drops saved data and rejects a late refresh`, async () => {
		const cache = new UsageCache();
		await cache.loadUsage(scope, false, signal, async () => usage(1));
		const late = Promise.withResolvers<FetchResult>();
		const pending = cache.loadUsage(scope, true, signal, () => late.promise);
		if (change === "revocation") cache.invalidate(scope.key);
		const current = change === "replacement" ? { ...scope, revision: "b" } : scope;
		const next = cache.loadUsage(current, false, signal, async () => usage(2));
		late.resolve(usage(3));
		assert.deepEqual((await pending).result, cancelled);
		assert.deepEqual((await next).result, usage(2));
		assert.deepEqual((await cache.loadUsage(current, false, signal, async () => usage(4))).result, usage(2));
	});
}

it("cancels individual callers and aborts the read only when the last caller leaves", async () => {
	const cache = new UsageCache();
	const first = new AbortController();
	const last = new AbortController();
	const late = Promise.withResolvers<FetchResult>();
	let shared = signal;
	const read = (s: AbortSignal) => {
		shared = s;
		return late.promise;
	};
	const a = cache.loadUsage(scope, false, first.signal, read);
	const b = cache.loadUsage(scope, false, last.signal, read);
	first.abort();
	assert.equal(shared.aborted, false);
	assert.deepEqual((await a).result, cancelled);
	last.abort();
	const retry = cache.loadUsage(scope, false, signal, async () => usage(2));
	assert.deepEqual((await b).result, cancelled);
	assert.equal(shared.aborted, true);
	late.resolve(usage(1));
	assert.deepEqual((await retry).result, usage(2));
	assert.deepEqual((await cache.loadUsage(scope, false, first.signal, read)).result, cancelled);
});

it("returns the original timestamp on transient failure and clears data on permanent failure", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1000 });
	const cache = new UsageCache();
	const first = await cache.loadUsage(scope, false, signal, async () => usage(1));
	t.mock.timers.tick(120_000);
	const timeout: FetchResult = { ok: false, failure: { kind: "timeout" } };
	assert.deepEqual(await cache.loadUsage(scope, false, signal, async () => timeout), first);
	const denied: FetchResult = { ok: false, failure: { kind: "http", status: 403 } };
	assert.deepEqual((await cache.loadUsage(scope, false, signal, async () => denied)).result, denied);
	assert.deepEqual((await cache.loadUsage(scope, false, signal, async () => timeout)).result, timeout);
});

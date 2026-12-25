// Watchdog integration tests through the real harness: Bash timeouts in model-issued and nested calls, active script
// time, repeated error interruption and the run-level recovery limit.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	PI_WORKSPACE,
	type ThingId,
	until,
	type RegistryValue,
	uuidv7,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { owner, within } from "@earendil-works/pi-roam/v1/testing";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { WatchdogSettingsKind } from "../contract.ts";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	LiveDoc,
	ROOT_CONVERSATION_ID,
	ToolTask,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { accountScriptTime, CallMonitor } from "../monitor.ts";
import { createRecoveryTracker } from "../recovery.ts";
import { createWatchdogExtension } from "../worker.ts";
import {
	boundBashArguments,
	DEFAULT_WATCHDOG_POLICY,
	WATCHDOG_ACTIVE_TIME,
	WATCHDOG_CANCEL_UNCONFIRMED,
} from "../policy.ts";
import { setTimeout as delay } from "node:timers/promises";
import {
	type WatchdogFixture,
	installErrorLoop,
	pidAlive,
	waitForPids,
	waitForPidsGone,
	watchdogHarness,
	withWatchdog,
} from "./harness.ts";

function toolUse(calls: readonly { readonly name: string; readonly args: Record<string, unknown> }[]) {
	return fauxAssistantMessage(
		calls.map((call) => fauxToolCall(call.name, call.args as never)),
		{ stopReason: "toolUse" },
	);
}

function answer(text: string) {
	return fauxAssistantMessage([fauxText(text)]);
}

function nestedCall(fixture: WatchdogFixture, command: string): Readonly<Record<string, unknown>> | undefined {
	for (const args of fixture.nestedArguments().values()) {
		if (typeof args.command === "string" && args.command.includes(command)) return args;
	}
	return undefined;
}

it("Bash settings: the saved timeout applies to new commands in the same worker", async () => {
	await withWatchdog({}, async (f) => {
		const principal = await owner(f.t, context);
		const thing = await f.t.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: WatchdogSettingsKind.name });
			await until(one.thing, (id) => id !== "", within("Watchdog settings", ctx));
			return one.thing.value as ThingId;
		}, context);
		const configure = (minutes: number) =>
			f.t.host.root(
				async (ctx) => {
					const ref = await ctx.get(WatchdogSettingsKind.contract, { workspace: PI_WORKSPACE, thing });
					await ref.setBashTimeoutMinutes!({ bashTimeoutMinutes: minutes }, ctx);
				},
				context,
				{ principal },
			);
		const run = async (label: string, expected: number) => {
			const code = `await tools.bash({command: "echo ${label}"}); await tools.bash({command: "echo explicit-${label}", timeout: 42})`;
			f.h.respond([toolUse([{ name: "codemode", args: { code } }]), answer("done")]);
			assert.equal((await f.h.ask(label, context)).status, "done");
			assert.equal(nestedCall(f, `echo ${label}`)?.timeout, expected);
			assert.equal(nestedCall(f, `echo explicit-${label}`)?.timeout, 42);
		};
		await run("default", 900);
		await configure(25);
		for (const invalid of [0, 1.5, 121]) await assert.rejects(configure(invalid));
		await run("custom", 1500);
		await configure(1);
		await run("minimum", 60);
		await configure(120);
		await run("maximum", 7200);
	});
});

it("bash budget: production policy allows long builds but caps excessive requests", () => {
	const limit = (timeout?: number) =>
		boundBashArguments({ command: "build", timeout }, DEFAULT_WATCHDOG_POLICY)?.effectiveSeconds;
	assert.equal(limit(), 900);
	assert.equal(limit(30), 30);
	assert.equal(limit(3600), 3600);
	assert.equal(limit(7201), 7200);
});

it("active budget: ten minutes of computation still leaves five minutes", () => {
	const slots = { present: ["script"], active: ["script"] };
	const account = (now: number) => accountScriptTime(start.state, slots, now, DEFAULT_WATCHDOG_POLICY.scriptActiveMs);
	const start = accountScriptTime({}, slots, 0, DEFAULT_WATCHDOG_POLICY.scriptActiveMs);
	assert.equal(account(600_000).interrupts.length, 0);
	assert.equal(account(900_000).interrupts.length, 1);
});

it("bash budget: a direct bash call without a timeout gets the test default", async () => {
	await withWatchdog({ bashDefaultSeconds: 1, bashMaxSeconds: 2 }, async (f) => {
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "sleep 3; echo unexpected" } }]),
			answer("observed the timeout"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Run a slow command.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "bash");
		assert.ok(result !== undefined, "the next provider request received the bash result");
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /Command timed out after 1 seconds/);
		assert.ok(!result.text.includes("unexpected"), result.text);
		assert.ok(elapsed < 2600, `the timeout arrived after ${elapsed} ms`);
	});
});

it("bash budget: tools.bash inside codemode is bounded and its final arguments show the timeout", async () => {
	await withWatchdog({ bashDefaultSeconds: 1, bashMaxSeconds: 2 }, async (f) => {
		f.h.respond([
			toolUse([
				{
					name: "codemode",
					args: { code: 'await tools.bash({ command: "sleep 3; echo unexpected" });' },
				},
			]),
			answer("observed the nested timeout"),
		]);
		const settled = await f.h.ask("Run a slow nested command.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "codemode");
		assert.ok(result !== undefined, "the next provider request received the codemode result");
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /timed out after 1 seconds/);
		assert.ok(!result.text.includes("unexpected"), result.text);
		const args = nestedCall(f, "sleep 3");
		assert.ok(args !== undefined, "the nested bash call was observed with its final arguments");
		assert.equal(args.timeout, 1);
	});
});

it("bash budget: a shorter explicit timeout is kept", async () => {
	await withWatchdog({ bashDefaultSeconds: 5, bashMaxSeconds: 5 }, async (f) => {
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "sleep 3; echo unexpected", timeout: 1 } }]),
			answer("observed the shorter timeout"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Run with a short timeout.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "bash");
		assert.ok(result !== undefined);
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /Command timed out after 1 seconds/);
		assert.ok(elapsed < 2600, `the shorter timeout arrived after ${elapsed} ms`);
	});
});

it("bash budget: a valid longer explicit timeout is retained", async () => {
	await withWatchdog({ bashDefaultSeconds: 1, bashMaxSeconds: 5 }, async (f) => {
		f.h.respond([
			toolUse([
				{
					name: "codemode",
					args: {
						code: 'const r = await tools.bash({ command: "sleep 2; echo explicit-ok", timeout: 3 }); text(r.output);',
					},
				},
			]),
			answer("observed the longer timeout"),
		]);
		const settled = await f.h.ask("Run with a longer timeout.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "codemode");
		assert.ok(result !== undefined);
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /explicit-ok/);
		const args = nestedCall(f, "sleep 2");
		assert.ok(args !== undefined, "the nested bash call was observed with its final arguments");
		assert.equal(args.timeout, 3);
	});
});

it("bash budget: a timeout above the cap reports the effective limit", async () => {
	await withWatchdog({ bashDefaultSeconds: 1, bashMaxSeconds: 2 }, async (f) => {
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "echo capped-ok", timeout: 100 } }]),
			answer("observed the capped limit"),
		]);
		const settled = await f.h.ask("Run with a huge timeout.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "bash");
		assert.ok(result !== undefined);
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /capped-ok/);
		assert.match(result.text, /Watchdog limited the bash timeout to 2 seconds/);
	});
});

it("bash budget: tools.bash above the cap runs with the capped timeout", async () => {
	await withWatchdog({ bashDefaultSeconds: 1, bashMaxSeconds: 2 }, async (f) => {
		f.h.respond([
			toolUse([
				{
					name: "codemode",
					args: { code: 'await tools.bash({ command: "sleep 4; echo unexpected", timeout: 100 });' },
				},
			]),
			answer("observed the capped nested timeout"),
		]);
		const settled = await f.h.ask("Run a capped nested command.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "codemode");
		assert.ok(result !== undefined);
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /timed out after 2 seconds/);
		assert.ok(!result.text.includes("unexpected"), result.text);
		const args = nestedCall(f, "sleep 4");
		assert.ok(args !== undefined, "the nested bash call was observed with its final arguments");
		assert.equal(args.timeout, 2);
	});
});

it("bash budget: a command that completes normally is not interrupted", async () => {
	await withWatchdog({ bashDefaultSeconds: 1, bashMaxSeconds: 2 }, async (f) => {
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "echo completed-ok" } }]),
			answer("observed the completed command"),
		]);
		const settled = await f.h.ask("Run a normal command.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "bash");
		assert.ok(result !== undefined);
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /completed-ok/);
	});
});

it("bash budget: invalid timeout values are left to host validation", async () => {
	await withWatchdog({ bashDefaultSeconds: 1, bashMaxSeconds: 2 }, async (f) => {
		assert.equal(boundBashArguments({ command: "x", timeout: -1 }, f.policy), undefined);
		assert.equal(boundBashArguments({ command: "x", timeout: "soon" }, f.policy), undefined);
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "echo should-not-run", timeout: -1 } }]),
			answer("observed the refusal"),
		]);
		const settled = await f.h.ask("Run an invalid command.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "bash");
		assert.ok(result !== undefined);
		assert.equal(result.isError, true, result.text);
		assert.ok(!result.text.includes("should-not-run"), result.text);
		assert.ok(!result.text.includes("Watchdog"), result.text);
	});
});

it("bash budget: a second bound does not extend the effective limit", async () => {
	const policy = { bashDefaultSeconds: 1, bashMaxSeconds: 2 };
	const first = boundBashArguments({ command: "x" }, policy);
	assert.ok(first !== undefined);
	assert.equal(first.effectiveSeconds, 1);
	const second = boundBashArguments(first.arguments, policy);
	assert.ok(second !== undefined);
	assert.equal(second.effectiveSeconds, 1);
	assert.equal(second.arguments.timeout, 1);

	const capped = boundBashArguments({ command: "x", timeout: 100 }, policy);
	assert.ok(capped !== undefined);
	assert.equal(capped.effectiveSeconds, 2);
	const again = boundBashArguments(capped.arguments, policy);
	assert.ok(again !== undefined);
	assert.equal(again.effectiveSeconds, 2);
	assert.equal(again.arguments.timeout, 2);
});

it("active budget: a CPU-only script with a longer explicit host deadline is interrupted by the watchdog", async () => {
	await withWatchdog({ bashDefaultSeconds: 10, bashMaxSeconds: 10, scriptActiveMs: 1500 }, async (f) => {
		f.h.respond([
			toolUse([
				{
					name: "codemode",
					args: { code: '// @options: {"timeout_ms": 8000}\nwhile (true) {}' },
				},
			]),
			answer("observed the watchdog interruption"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Loop forever.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "codemode");
		assert.ok(result !== undefined, "the next provider request received the codemode result");
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /WATCHDOG_ACTIVE_TIME/);
		assert.ok(elapsed < 6000, `the watchdog interrupted before the 8 s host deadline (took ${elapsed} ms)`);
		assert.ok(elapsed >= 1000, `the script was not interrupted before the test budget (took ${elapsed} ms)`);
	});
});

it("active budget accounting: charges only active intervals and resumes with the remaining budget", () => {
	const budget = 1500;
	let result = accountScriptTime(undefined, { present: ["a"], active: ["a"] }, 0, budget);
	assert.equal(result.interrupts.length, 0);
	assert.equal(result.state.a!.chargedMs, 0);
	result = accountScriptTime(result.state, { present: ["a"], active: ["a"] }, 400, budget);
	assert.equal(result.state.a!.chargedMs, 400);
	result = accountScriptTime(result.state, { present: ["a"], active: [] }, 700, budget);
	assert.equal(result.state.a!.chargedMs, 700);
	assert.equal(result.state.a!.activeSinceMs, undefined);
	result = accountScriptTime(result.state, { present: ["a"], active: [] }, 3700, budget);
	assert.equal(result.state.a!.chargedMs, 700, "a parked call is not charged");
	assert.equal(result.interrupts.length, 0);
	result = accountScriptTime(result.state, { present: ["a"], active: ["a"] }, 3700, budget);
	result = accountScriptTime(result.state, { present: ["a"], active: ["a"] }, 4300, budget);
	assert.equal(result.state.a!.chargedMs, 1300);
	assert.equal(result.interrupts.length, 0);
	result = accountScriptTime(result.state, { present: ["a"], active: ["a"] }, 4500, budget);
	assert.equal(result.state.a!.chargedMs, 1500);
	assert.deepEqual(result.interrupts, [{ taskId: "a", elapsedMs: 1500 }]);
});

it("active budget accounting: a parent with an unfinished child is not charged and siblings stay separate", () => {
	const budget = 1000;
	let result = accountScriptTime(undefined, { present: ["parent", "sibling"], active: ["sibling"] }, 0, budget);
	result = accountScriptTime(result.state, { present: ["parent", "sibling"], active: ["sibling"] }, 800, budget);
	assert.equal(result.state.parent!.chargedMs, 0);
	assert.equal(result.state.sibling!.chargedMs, 800);
	result = accountScriptTime(
		result.state,
		{ present: ["parent", "sibling"], active: ["parent", "sibling"] },
		800,
		budget,
	);
	result = accountScriptTime(
		result.state,
		{ present: ["parent", "sibling"], active: ["parent", "sibling"] },
		1000,
		budget,
	);
	assert.equal(result.state.sibling!.chargedMs, 1000);
	assert.equal(result.state.parent!.chargedMs, 200);
	assert.deepEqual(result.interrupts, [{ taskId: "sibling", elapsedMs: 1000 }]);
	result = accountScriptTime(result.state, { present: ["parent"], active: ["parent"] }, 1200, budget);
	assert.equal(result.state.sibling, undefined);
	assert.equal(result.state.parent!.chargedMs, 400);
	assert.deepEqual(result.interrupts, []);
});

it("active budget accounting: natural completion at the budget boundary is not interrupted", () => {
	const budget = 1500;
	let result = accountScriptTime(undefined, { present: ["a"], active: ["a"] }, 0, budget);
	result = accountScriptTime(result.state, { present: ["a"], active: [] }, 1500, budget);
	assert.equal(result.state.a!.chargedMs, 1500);
	assert.equal(result.state.a!.activeSinceMs, undefined);
	assert.deepEqual(result.interrupts, []);
	result = accountScriptTime(result.state, { present: [], active: [] }, 1600, budget);
	assert.deepEqual(result.state, {});
});

it("active budget: a parked approval longer than the budget survives", async () => {
	await withWatchdog({ bashDefaultSeconds: 10, bashMaxSeconds: 10, scriptActiveMs: 1500 }, async (f) => {
		f.h.respond([
			toolUse([
				{
					name: "codemode",
					args: {
						code: '// @options: {"timeout_ms": 15000}\nconst r = await tools.watchdog_test_gate({ ms: 2200 }); text("after-gate " + r);',
					},
				},
			]),
			answer("observed the parked script"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Wait at a gate longer than the budget.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "codemode");
		assert.ok(result !== undefined);
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /after-gate gate-open/);
		assert.ok(!result.text.includes(WATCHDOG_ACTIVE_TIME), result.text);
		assert.ok(elapsed >= 2000, `the gate really waited (${elapsed} ms)`);
	});
});

it("active budget: a parent with an active child survives longer than the script budget", async () => {
	await withWatchdog({ bashDefaultSeconds: 10, bashMaxSeconds: 10, scriptActiveMs: 1500 }, async (f) => {
		f.h.respond([
			toolUse([
				{
					name: "codemode",
					args: {
						code: '// @options: {"timeout_ms": 15000}\nconst r = await tools.bash({ command: "sleep 3; echo child-ok" }); text("parent-saw " + r.output);',
					},
				},
			]),
			answer("observed the parent and child"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Run a child longer than the script budget.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "codemode");
		assert.ok(result !== undefined);
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /parent-saw child-ok/);
		assert.ok(!result.text.includes(WATCHDOG_ACTIVE_TIME), result.text);
		assert.ok(elapsed >= 2700, `the child really ran (${elapsed} ms)`);
	});
});

it("active budget: a script resumes with the remaining budget and is interrupted when it runs out", async () => {
	await withWatchdog({ bashDefaultSeconds: 10, bashMaxSeconds: 10, scriptActiveMs: 1500 }, async (f) => {
		f.h.respond([
			toolUse([
				{
					name: "codemode",
					args: {
						code: '// @options: {"timeout_ms": 15000}\nawait tools.watchdog_test_gate({ ms: 2400 });\nwhile (true) {}',
					},
				},
			]),
			answer("observed the resumed script's interruption"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Park, then run forever.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "codemode");
		assert.ok(result !== undefined);
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /WATCHDOG_ACTIVE_TIME/);
		const active = /after ([0-9.]+) s of active script time/.exec(result.text);
		assert.ok(active !== null, result.text);
		const activeSeconds = Number(active[1]);
		assert.ok(activeSeconds >= 1.4 && activeSeconds <= 2.6, `charged ${activeSeconds} s of active time`);
		assert.ok(elapsed >= 3700, `waited through the gate and then the budget (${elapsed} ms)`);
		assert.ok(elapsed - activeSeconds * 1000 >= 1900, `the wait was not charged as active time (${elapsed} ms wall)`);
	});
});

it("active budget: a slow script's sibling completes normally", async () => {
	await withWatchdog({ bashDefaultSeconds: 10, bashMaxSeconds: 10, scriptActiveMs: 1500 }, async (f) => {
		f.h.respond([
			toolUse([
				{ name: "codemode", args: { code: '// @options: {"timeout_ms": 8000}\nwhile (true) {}' } },
				{ name: "codemode", args: { code: 'text("sibling-script-ok");' } },
			]),
			answer("observed both scripts"),
		]);
		const settled = await f.h.ask("Run two scripts in parallel.", context);
		assert.equal(settled.status, "done");
		const results = f.h.results().filter((entry) => entry.tool === "codemode");
		assert.equal(results.length, 2);
		const slow = results.find((entry) => entry.text.includes("WATCHDOG_ACTIVE_TIME"));
		const sibling = results.find((entry) => entry.text.includes("sibling-script-ok"));
		assert.ok(slow !== undefined && slow.isError, JSON.stringify(results));
		assert.ok(sibling !== undefined && !sibling.isError, JSON.stringify(results));
	});
});

it("active budget: a finite script completes naturally before the budget", async () => {
	await withWatchdog({ bashDefaultSeconds: 10, bashMaxSeconds: 10, scriptActiveMs: 1500 }, async (f) => {
		f.h.respond([
			toolUse([
				{
					name: "codemode",
					args: {
						code: '// @options: {"timeout_ms": 5000}\nlet x = 0; for (let i = 0; i < 2000000; i++) x += i; text("done " + x);',
					},
				},
			]),
			answer("observed the finite script"),
		]);
		const settled = await f.h.ask("Run a finite CPU script.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "codemode");
		assert.ok(result !== undefined);
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /done 1999999000000/);
		assert.ok(!result.text.includes(WATCHDOG_ACTIVE_TIME), result.text);
	});
});

const PROGRESS_LOOP = {
	bashDefaultSeconds: 10,
	bashMaxSeconds: 10,
	scriptActiveMs: 60_000,
	progress: { graceMs: 800 },
} as const;

it("interrupt one: repeated failures in a Node parent and child stop only the offending bash call", async () => {
	await withWatchdog(PROGRESS_LOOP, async (f) => {
		const command = installErrorLoop(f, { lifetimeMs: 6000, intervalMs: 40 });
		f.h.respond([
			toolUse([
				{ name: "bash", args: { command } },
				{ name: "bash", args: { command: "echo sibling-ok" } },
			]),
			toolUse([{ name: "bash", args: { command: "echo next-action-ok" } }]),
			answer("observed the early interruption"),
		]);
		const started = Date.now();
		const asking = f.h.ask("Run the error loop beside a sibling command.", context);
		const pids = await waitForPids(f, ["shell.pid", "parent.pid", "child.pid"], 3000);
		assert.equal(pids.length, 3, "the fixture recorded shell, parent and child Windows PIDs");
		assert.ok(
			pids.every((pid) => pidAlive(pid)),
			`all three processes exist before cancellation: ${pids.join(", ")}`,
		);
		const settled = await asking;
		const settledAt = Date.now();
		assert.equal(settled.status, "done");
		const results = f.h.results();
		const bash = results.filter((entry) => entry.tool === "bash");
		const failing = bash.find((entry) => entry.isError);
		assert.ok(failing !== undefined, JSON.stringify(results));
		assert.match(failing.text, /WATCHDOG_REPEATED_ERROR/);
		assert.match(failing.text, /after [0-9.]+ s/);
		assert.match(failing.text, /Check partial effects, then change strategy/);
		assert.ok(failing.text.includes("loop failure") || !failing.text.includes("sibling-ok"));
		assert.ok(
			bash.some((entry) => !entry.isError && entry.text.includes("sibling-ok")),
			JSON.stringify(results),
		);
		assert.ok(
			bash.some((entry) => !entry.isError && entry.text.includes("next-action-ok")),
			JSON.stringify(results),
		);
		assert.ok(
			settledAt - started < 5000,
			`interrupted before the fixture's natural exit (${settledAt - started} ms)`,
		);
		const gone = await waitForPidsGone(pids, 3000);
		assert.equal(gone, true, `shell, parent and child PIDs are gone within 3 s: ${pids.join(", ")}`);
		assert.ok(Date.now() - started < 6000, "the processes were checked before their natural exit");
	});
});

it("interrupt one: a codemode script sees an interrupted nested bash through Promise.allSettled", async () => {
	await withWatchdog(PROGRESS_LOOP, async (f) => {
		const command = installErrorLoop(f, { lifetimeMs: 6000, intervalMs: 40 });
		const code = [
			`const settled = await Promise.allSettled([tools.bash({ command: ${JSON.stringify(command)} })]);`,
			'text(settled.map((entry) => entry.status === "rejected" ? "rejected: " + String(entry.reason) : "fulfilled").join(" | "));',
		].join("\n");
		f.h.respond([
			toolUse([{ name: "codemode", args: { code } }]),
			toolUse([{ name: "bash", args: { command: "echo next-action-ok" } }]),
			answer("observed the settled nested error"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Handle a nested failure with Promise.allSettled.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done");
		const results = f.h.results();
		const outer = results.find((entry) => entry.tool === "codemode");
		assert.ok(outer !== undefined, JSON.stringify(results));
		assert.equal(outer.isError, false, outer.text);
		assert.match(outer.text, /rejected:/);
		assert.match(outer.text, /WATCHDOG_REPEATED_ERROR/);
		assert.ok(
			results.some((entry) => entry.tool === "bash" && !entry.isError && entry.text.includes("next-action-ok")),
			JSON.stringify(results),
		);
		assert.ok(elapsed < 5000, `the nested call was interrupted early (${elapsed} ms)`);
	});
});

it("interrupt one: an uncaught rejection in a codemode script delivers the error and the next command runs", async () => {
	await withWatchdog(PROGRESS_LOOP, async (f) => {
		const command = installErrorLoop(f, { lifetimeMs: 6000, intervalMs: 40 });
		const code = `await tools.bash({ command: ${JSON.stringify(command)} });`;
		f.h.respond([
			toolUse([{ name: "codemode", args: { code } }]),
			toolUse([{ name: "bash", args: { command: "echo next-action-ok" } }]),
			answer("observed the uncaught nested error"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Fail a nested call uncaught.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done");
		const results = f.h.results();
		const outer = results.find((entry) => entry.tool === "codemode");
		assert.ok(outer !== undefined, JSON.stringify(results));
		assert.equal(outer.isError, true, outer.text);
		assert.match(outer.text, /WATCHDOG_REPEATED_ERROR/);
		assert.ok(
			results.some((entry) => entry.tool === "bash" && !entry.isError && entry.text.includes("next-action-ok")),
			JSON.stringify(results),
		);
		assert.ok(elapsed < 5000, `the nested call was interrupted early (${elapsed} ms)`);
	});
});

it("interrupt one: a timeout at the watchdog default is classified separately from repeated errors", async () => {
	await withWatchdog({ bashDefaultSeconds: 1, bashMaxSeconds: 2, progress: { graceMs: 800 } }, async (f) => {
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "sleep 3; echo unexpected" } }]),
			answer("observed the host timeout classification"),
		]);
		const settled = await f.h.ask("Hit the default timeout.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "bash");
		assert.ok(result !== undefined);
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /WATCHDOG_BASH_TIMEOUT/);
		assert.match(result.text, /after 1.0 s/);
		assert.ok(!result.text.includes("WATCHDOG_REPEATED_ERROR"), result.text);
	});
});

it("interrupt one: a shorter caller-selected timeout is not labeled a watchdog intervention", async () => {
	await withWatchdog({ bashDefaultSeconds: 5, bashMaxSeconds: 5, progress: { graceMs: 800 } }, async (f) => {
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "sleep 3; echo unexpected", timeout: 1 } }]),
			answer("observed the caller timeout"),
		]);
		const settled = await f.h.ask("Run with a caller-selected timeout.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "bash");
		assert.ok(result !== undefined);
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /Command timed out after 1 seconds/);
		assert.ok(!result.text.includes("WATCHDOG_"), result.text);
	});
});

it("interrupt one: ordinary failures are not labeled watchdog interventions", async () => {
	await withWatchdog({ bashDefaultSeconds: 5, bashMaxSeconds: 5, progress: { graceMs: 800 } }, async (f) => {
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "echo ordinary-fail; exit 3" } }]),
			answer("observed the ordinary failure"),
		]);
		const settled = await f.h.ask("Run a command that exits nonzero.", context);
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "bash");
		assert.ok(result !== undefined);
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /ordinary-fail/);
		assert.match(result.text, /Command exited with code 3/);
		assert.ok(!result.text.includes("WATCHDOG_"), result.text);
	});
});

it("interrupt one: an unmarked abort (a user stop) is not labeled a watchdog intervention", async () => {
	await withWatchdog({ bashDefaultSeconds: 10, bashMaxSeconds: 10, progress: { graceMs: 800 } }, async (f) => {
		f.writeModule("sleeper.mjs", "setTimeout(() => process.exit(0), 10000);\n");
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "node sleeper.mjs" } }]),
			answer("observed the user stop"),
		]);
		const asking = f.h.ask("Run a long command and stop it.", context);
		let taskId: number | undefined;
		for (let attempt = 0; attempt < 150 && taskId === undefined; attempt++) {
			const slot = f.live()?.tools?.find((entry) => entry.name === "bash" && entry.status === "running");
			taskId = slot?.taskId;
			if (taskId === undefined) await delay(20);
		}
		assert.ok(taskId !== undefined, "the bash task was observed running");
		const harness = await f.h.harness(context);
		const outcome = await harness.durable.abortTask(taskId! as never, context);
		assert.equal(outcome, "marked");
		const settled = await asking;
		assert.equal(settled.status, "done");
		const result = f.h.results().find((entry) => entry.tool === "bash");
		assert.ok(result !== undefined);
		assert.equal(result.isError, true, result.text);
		assert.match(result.text, /Tool bash was aborted/);
		assert.ok(!result.text.includes("WATCHDOG_"), result.text);
	});
});

async function transcriptToolResults(
	f: WatchdogFixture,
): Promise<readonly { tool: string; isError: boolean; text: string }[]> {
	const harness = await f.h.harness(context);
	const conversation = await harness.durable.conversation(ROOT_CONVERSATION_ID, context);
	assert.ok(conversation !== undefined, "the root conversation exists");
	const view = await conversation.context(context);
	return view.messages.flatMap((message) =>
		message.role === "toolResult"
			? [
					{
						tool: message.toolName,
						isError: message.isError,
						text: message.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
					},
				]
			: [],
	);
}

it("recovery limit: only a later clean round resets the streak, not a sibling or a caught child error", async () => {
	await withWatchdog({ bashDefaultSeconds: 1 }, async (f) => {
		const slow = { name: "bash", args: { command: "sleep 3" } };
		const success = { name: "bash", args: { command: "echo success" } };
		f.h.respond([
			toolUse([slow]),
			toolUse([slow]),
			toolUse([success]),
			toolUse([slow, success]),
			toolUse([{ name: "codemode", args: { code: 'await tools.bash({command:"exit 1"}); text("handled")' } }]),
			toolUse([slow]),
			toolUse([slow]),
			toolUse([{ name: "bash", args: { command: "echo unexpected" } }]),
			answer("unexpected continuation"),
		]);
		await f.h.ask("Recover, then encounter three more interruptions.", context);
		const results = await transcriptToolResults(f);
		const timeouts = results.filter((entry) => entry.text.includes("WATCHDOG_BASH_TIMEOUT"));
		assert.equal(timeouts.length, 5, JSON.stringify(results));
		assert.ok(results.some((entry) => !entry.isError && entry.text.includes("handled")));
		assert.match(timeouts[4]!.text, /WATCHDOG_RECOVERY_LIMIT/);
		assert.ok(!results.some((entry) => entry.text.includes("unexpected")));
	});
});

it("recovery limit: three interrupted rounds stop before a fourth command and a new request works", async () => {
	await withWatchdog(PROGRESS_LOOP, async (f) => {
		const command = installErrorLoop(f, { lifetimeMs: 6000, intervalMs: 40 });
		const marker = join(f.work, "fourth-marker.txt");
		f.h.respond([
			toolUse([{ name: "bash", args: { command } }]),
			toolUse([{ name: "bash", args: { command } }]),
			toolUse([{ name: "bash", args: { command } }]),
			toolUse([{ name: "bash", args: { command: "echo fourth > fourth-marker.txt" } }]),
			answer("the fourth command ran"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Keep retrying the failing command.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done", "termination can settle as done; the transcript decides");
		assert.equal(existsSync(marker), false, "the fourth command did not run");
		const transcript = await transcriptToolResults(f);
		const bash = transcript.filter((entry) => entry.tool === "bash");
		assert.equal(bash.length, 3, JSON.stringify(transcript));
		for (const entry of bash) {
			assert.equal(entry.isError, true, entry.text);
			assert.match(entry.text, /WATCHDOG_REPEATED_ERROR/);
		}
		assert.ok(!bash[0]!.text.includes("WATCHDOG_RECOVERY_LIMIT"), bash[0]!.text);
		assert.ok(!bash[1]!.text.includes("WATCHDOG_RECOVERY_LIMIT"), bash[1]!.text);
		assert.match(bash[2]!.text, /WATCHDOG_RECOVERY_LIMIT/);
		assert.match(bash[2]!.text, /stopped automatic recovery/i);
		assert.match(bash[2]!.text, /not complete/i);
		assert.ok(elapsed < 12000, `the third round ended early (${elapsed} ms)`);

		f.h.respond([toolUse([{ name: "bash", args: { command: "echo fresh-request-ok" } }]), answer("fresh done")]);
		const next = await f.h.ask("Do something new.", context);
		assert.equal(next.status, "done");
		const after = await transcriptToolResults(f);
		assert.ok(
			after.some((entry) => entry.tool === "bash" && !entry.isError && entry.text.includes("fresh-request-ok")),
			JSON.stringify(after),
		);
	});
});

it("recovery limit: a script that catches the interrupted child gets the reason on its outer result and new calls are blocked", async () => {
	await withWatchdog(PROGRESS_LOOP, async (f) => {
		const command = installErrorLoop(f, { lifetimeMs: 6000, intervalMs: 40 });
		const code = [
			'// @options: {"timeout_ms": 25000}',
			`const command = ${JSON.stringify(command)};`,
			"async function attempt(cmd) {",
			"	try {",
			"		await tools.bash({ command: cmd });",
			'		return "ok";',
			"	} catch (error) {",
			"		const reason = String(error);",
			'		return reason.includes("WATCHDOG_REPEATED_ERROR") ? "watchdog" : reason.includes("WATCHDOG_RECOVERY_LIMIT") ? "blocked" : "other";',
			"	}",
			"}",
			"const outcomes = [];",
			"for (let index = 0; index < 3; index++) outcomes.push(await attempt(command));",
			'outcomes.push(await attempt("echo nested > nested-marker.txt"));',
			'text("outcomes:" + outcomes.join(","));',
		].join("\n");
		f.h.respond([
			toolUse([{ name: "codemode", args: { code } }]),
			toolUse([{ name: "bash", args: { command: "echo next > should-not-run.txt" } }]),
			answer("not reached"),
		]);
		const started = Date.now();
		const settled = await f.h.ask("Retry inside one script.", context);
		const elapsed = Date.now() - started;
		assert.equal(settled.status, "done");
		assert.equal(existsSync(join(f.work, "nested-marker.txt")), false, "the blocked nested call did not run");
		assert.equal(existsSync(join(f.work, "should-not-run.txt")), false, "the next round did not run");
		const transcript = await transcriptToolResults(f);
		const codemode = transcript.filter((entry) => entry.tool === "codemode");
		assert.equal(codemode.length, 1, JSON.stringify(transcript));
		const outer = codemode[0]!;
		assert.equal(outer.isError, false, outer.text);
		assert.match(outer.text, /outcomes:watchdog,watchdog,watchdog,blocked/);
		assert.match(outer.text, /WATCHDOG_RECOVERY_LIMIT/);
		assert.match(outer.text, /not complete/i);
		assert.ok(elapsed < 15000, `three nested rounds ended early (${elapsed} ms)`);
	});
});

it("recovery limit: a second conversation in the same session still works after the first stops", async () => {
	await withWatchdog(PROGRESS_LOOP, async (f) => {
		const command = installErrorLoop(f, { lifetimeMs: 6000, intervalMs: 40 });
		f.h.respond([
			toolUse([{ name: "bash", args: { command } }]),
			toolUse([{ name: "bash", args: { command } }]),
			toolUse([{ name: "bash", args: { command } }]),
			toolUse([{ name: "bash", args: { command: "echo fourth > fourth-marker.txt" } }]),
			answer("the fourth command ran"),
		]);
		const first = await f.h.ask("Exhaust recovery in the main conversation.", context);
		assert.equal(first.status, "done");
		assert.equal(existsSync(join(f.work, "fourth-marker.txt")), false);

		const harness = await f.h.harness(context);
		const conversation = await harness.durable.createConversation({ ownership: { kind: "ownerless" } }, context);
		const by = await owner(f.t, context);
		f.h.respond([
			toolUse([{ name: "bash", args: { command: "echo second-conversation-ok" } }]),
			answer("second done"),
		]);
		const id = await harness.submit(
			conversationKey(conversation.id),
			{
				text: "Work in the second conversation.",
				requestId: uuidv7(),
				author: { kind: "person", person: by.person, name: by.name },
			},
			context,
		);
		const receipt = await (await harness.durable.submission(id, context))!.wait(context);
		assert.equal(receipt.status, "done");
		const opened = await harness.durable.conversation(conversation.id, context);
		assert.ok(opened !== undefined);
		const view = await opened.context(context);
		const results = view.messages.flatMap((message) =>
			message.role === "toolResult"
				? [
						{
							tool: message.toolName,
							isError: message.isError,
							text: message.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
						},
					]
				: [],
		);
		assert.ok(
			results.some(
				(entry) => entry.tool === "bash" && !entry.isError && entry.text.includes("second-conversation-ok"),
			),
			JSON.stringify(results),
		);
		assert.ok(!results.some((entry) => entry.text.includes("WATCHDOG_RECOVERY_LIMIT")));
	});
});

it("recovery limit: repeated observer updates deliver one interruption diagnosis without worker errors", async () => {
	await withWatchdog(
		{
			bashDefaultSeconds: 10,
			bashMaxSeconds: 10,
			scriptActiveMs: 60_000,
			progress: { graceMs: 400 },
		},
		async (f) => {
			const command = installErrorLoop(f, { lifetimeMs: 6000, intervalMs: 20 });
			f.h.respond([toolUse([{ name: "bash", args: { command } }]), answer("observed one diagnosis")]);
			const settled = await f.h.ask("Flood observer updates.", context);
			assert.equal(settled.status, "done");
			const result = f.h.results().find((entry) => entry.tool === "bash");
			assert.ok(result !== undefined);
			assert.equal(result.isError, true, result.text);
			const occurrences = result.text.split("Watchdog interrupted this call: WATCHDOG_REPEATED_ERROR").length - 1;
			assert.equal(occurrences, 2, `one model-facing text and one rendered diagnostic: ${result.text}`);
			assert.equal(f.h.errors.length, 0, JSON.stringify(f.h.errors));
		},
	);
});

it("recovery limit: teardown during a pending cancellation releases observers and timers cleanly", async () => {
	const fixture = await watchdogHarness({
		bashDefaultSeconds: 10,
		bashMaxSeconds: 10,
		scriptActiveMs: 60_000,
		progress: { graceMs: 0 },
	});
	const errors: string[] = [];
	const original = console.error;
	console.error = (...args: unknown[]) => {
		errors.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "));
	};
	try {
		const command = installErrorLoop(fixture, { lifetimeMs: 6000, intervalMs: 20 });
		fixture.h.respond([toolUse([{ name: "bash", args: { command } }]), answer("not reached")]);
		const asking = fixture.h.ask("Start a cancellation and tear down.", context).then(
			(value) => ({ ok: true as const, value }),
			(error: unknown) => ({ ok: false as const, error }),
		);
		const pids = await waitForPids(fixture, ["shell.pid", "parent.pid", "child.pid"], 3000);
		assert.equal(pids.length, 3);
		let tracebacks = 0;
		for (let attempt = 0; attempt < 400 && tracebacks < 20; attempt++) {
			const output = fixture.live()?.tools?.[0]?.output ?? "";
			tracebacks = output.split("Traceback (most recent call last):").length - 1;
			if (tracebacks < 20) await delay(5);
		}
		assert.ok(tracebacks >= 20, `the detector saw matching output before teardown (${tracebacks})`);
		const closing = fixture.close();
		const closedAt = Date.now();
		await closing;
		await asking;
		assert.ok(Date.now() - closedAt < 5000, "teardown finished promptly");
		assert.ok(!errors.some((line) => line.includes("WATCHDOG_") || line.includes("watchdog:")), errors.join(" | "));
	} finally {
		console.error = original;
		await fixture.close().catch(() => {});
	}
});

/** A monitor over a fake harness whose one running code-mode call has no active budget and never settles. */
async function raceMonitor(abortOutcome: "terminal" | "marked") {
	let aborts = 0;
	let waits = 0;
	let advance: ((call: unknown) => void) | undefined;
	const view = {
		conversation: { id: 7 },
		entries: [],
		docs: {
			[LiveDoc.definition.kind]: {
				tools: [{ callId: "call-1", name: "codemode", taskId: 5, status: "running" }],
			},
		},
	};
	const fakeHarness = {
		closing: false,
		durable: {
			observeConversation: async (_id: unknown, observer: { advance: (call: unknown) => void }) => {
				advance = observer.advance;
				return { value: view, detach() {} };
			},
			getTask: async (id: unknown) => ({ id, conversationId: 7, state: { status: "running" } }),
			abortTask: async () => {
				aborts++;
				return abortOutcome;
			},
			waitForTask: async (_id: unknown, waitContext: { readonly abortSignal?: AbortSignal }) => {
				waits++;
				await new Promise((_resolve, reject) => {
					if (waitContext.abortSignal?.aborted === true) reject(new Error("aborted"));
					else
						waitContext.abortSignal?.addEventListener("abort", () => reject(new Error("aborted")), {
							once: true,
						});
				});
			},
		},
	} as unknown as OpenHarness;
	const opened = {
		value: fakeHarness,
		watch: async () => ({
			value: fakeHarness,
			start() {},
			stop: async () => ({ kind: "stopped" }),
		}),
	} as unknown as RegistryValue<OpenHarness | undefined>;
	const reports: string[] = [];
	const monitor = new CallMonitor({
		policy: { ...DEFAULT_WATCHDOG_POLICY, scriptActiveMs: 0, tickMs: 10_000, cancelConfirmMs: 60 },
		now: () => 0,
		report: (what) => reports.push(what),
	});
	const controller = new AbortController();
	const running = monitor.run(opened, withAbortSignal(controller.signal, context));
	await monitor.ensureObserved(7 as never, context);
	await delay(160);
	return {
		monitor,
		running,
		controller,
		reports,
		aborts: () => aborts,
		waits: () => waits,
		advance: () => advance?.({ kind: "value", value: view, ops: [], retired: false }),
	};
}

it("active budget: terminal is a race and an unconfirmed cancellation is reported once without repeated kills", async () => {
	const race = await raceMonitor("terminal");
	assert.equal(race.aborts(), 1);
	assert.equal(race.reports.length, 0);
	assert.equal(race.monitor.markFor(7 as never, 5 as never), undefined);
	race.controller.abort();
	await race.running;

	const stuck = await raceMonitor("marked");
	assert.equal(stuck.aborts(), 1);
	assert.equal(stuck.waits(), 1);
	assert.equal(stuck.reports.length, 1, JSON.stringify(stuck.reports));
	assert.ok(stuck.reports[0]!.includes(WATCHDOG_CANCEL_UNCONFIRMED), JSON.stringify(stuck.reports));
	stuck.advance();
	await delay(30);
	assert.equal(stuck.aborts(), 1, "no repeated cancellation after the confirmation bound");
	assert.equal(stuck.reports.length, 1);
	assert.ok(stuck.monitor.markFor(7 as never, 5 as never) !== undefined);
	stuck.controller.abort();
	await stuck.running;
});

function fakeLiveView(live: Record<string, unknown>) {
	return { conversation: { id: 7 }, entries: [], docs: { [LiveDoc.definition.kind]: live } };
}

function fakeOpened(harness: unknown): RegistryValue<OpenHarness | undefined> {
	return {
		value: harness,
		watch: async () => ({
			value: harness,
			start() {},
			stop: async () => ({ kind: "stopped" }),
		}),
	} as unknown as RegistryValue<OpenHarness | undefined>;
}

function beforeToolOf(extension: ReturnType<typeof createWatchdogExtension>) {
	const registration = extension.hooks?.find((entry) => entry.task === ToolTask.definition.name);
	const handlers = registration?.handlers as
		| {
				readonly beforeTool?: (
					call: unknown,
					api: unknown,
					context: unknown,
				) => Promise<{ readonly arguments?: { readonly timeout?: number } } | undefined>;
		  }
		| undefined;
	assert.ok(handlers?.beforeTool !== undefined, "the extension has a beforeTool hook");
	return handlers.beforeTool;
}

it("active budget: an observation attach failure is reported once and Bash keeps its limit", async () => {
	let attempts = 0;
	const reports: string[] = [];
	const fakeHarness = {
		closing: false,
		durable: {
			observeConversation: async () => {
				attempts++;
				throw new Error("view unavailable");
			},
			getTask: async () => undefined,
			abortTask: async () => "terminal",
			waitForTask: async () => ({}),
		},
	} as unknown as OpenHarness;
	const policy = { ...DEFAULT_WATCHDOG_POLICY, bashDefaultSeconds: 1, bashMaxSeconds: 2, tickMs: 100_000 };
	const monitor = new CallMonitor({ policy, report: (what) => reports.push(what) });
	const controller = new AbortController();
	const running = monitor.run(fakeOpened(fakeHarness), withAbortSignal(controller.signal, context));
	await delay(0);
	const extension = createWatchdogExtension(policy, monitor, createRecoveryTracker());
	const beforeTool = beforeToolOf(extension);
	const api = { taskId: 11, conversationId: 7, snapshot: async () => undefined };
	const call = { id: "call-1", name: "bash", arguments: { command: "echo ok" } };
	const first = await beforeTool(call, api, context);
	assert.equal(first?.arguments?.timeout, 1, "bash keeps the watchdog timeout when observation fails");
	const second = await beforeTool({ ...call, id: "call-2" }, { ...api, taskId: 12 }, context);
	assert.equal(second?.arguments?.timeout, 1);
	assert.ok(attempts >= 1);
	assert.equal(
		reports.filter((line) => line.includes("WATCHDOG_OBSERVATION_LOST")).length,
		1,
		JSON.stringify(reports),
	);
	controller.abort();
	await running;
});

it("active budget: a failing monitor in beforeTool does not block Bash and keeps its limit", async () => {
	const policy = { ...DEFAULT_WATCHDOG_POLICY, bashDefaultSeconds: 1, bashMaxSeconds: 2 };
	const failingMonitor = {
		ensureObserved: async () => {
			throw new Error("attach exploded");
		},
		markFor: () => undefined,
	} as unknown as CallMonitor;
	const extension = createWatchdogExtension(policy, failingMonitor, createRecoveryTracker());
	const beforeTool = beforeToolOf(extension);
	const decision = await beforeTool(
		{ id: "c1", name: "bash", arguments: { command: "echo ok" } },
		{ taskId: 21, conversationId: 7, snapshot: async () => undefined },
		context,
	);
	assert.equal(decision?.arguments?.timeout, 1);
});

it("active budget: an abnormal stream break reports once, discards stale evidence, and recovers", async () => {
	let now = 0;
	const reports: string[] = [];
	let aborts = 0;
	let advance: ((call: unknown) => void) | undefined;
	const view = () => fakeLiveView({ tools: [{ callId: "c", name: "codemode", taskId: 5, status: "running" }] });
	const fakeHarness = {
		closing: false,
		durable: {
			observeConversation: async (_id: unknown, observer: { advance: (call: unknown) => void }) => {
				advance = observer.advance;
				return { value: view(), detach() {} };
			},
			getTask: async (id: unknown) => ({ id, conversationId: 7, state: { status: "running" } }),
			abortTask: async () => {
				aborts++;
				return "terminal";
			},
			waitForTask: async () => ({}),
		},
	} as unknown as OpenHarness;
	const monitor = new CallMonitor({
		policy: { ...DEFAULT_WATCHDOG_POLICY, scriptActiveMs: 100, tickMs: 100_000 },
		now: () => now,
		report: (what) => reports.push(what),
	});
	const controller = new AbortController();
	const running = monitor.run(fakeOpened(fakeHarness), withAbortSignal(controller.signal, context));
	await monitor.ensureObserved(7 as never, context);
	await delay(10);
	now = 80;
	advance?.({ kind: "value", value: view(), ops: [], retired: false });
	await delay(10);
	assert.equal(aborts, 0);
	advance?.({ kind: "failed", error: new Error("stream broke") });
	assert.equal(
		reports.filter((line) => line.includes("WATCHDOG_OBSERVATION_LOST")).length,
		1,
		JSON.stringify(reports),
	);
	advance?.({ kind: "failed", error: new Error("still broken") });
	assert.equal(
		reports.filter((line) => line.includes("WATCHDOG_OBSERVATION_LOST")).length,
		1,
		"an outage is reported once",
	);
	now = 90;
	advance?.({ kind: "value", value: view(), ops: [], retired: false });
	await delay(10);
	now = 170;
	advance?.({ kind: "value", value: view(), ops: [], retired: false });
	await delay(10);
	assert.equal(aborts, 0, "the stale pre-break charge was discarded");
	now = 200;
	advance?.({ kind: "value", value: view(), ops: [], retired: false });
	await delay(20);
	assert.equal(aborts, 1, "detection resumes after the stream recovers");
	controller.abort();
	await running;
});

it("active budget: a new child during the getTask check cancels that abort and detection resumes later", async () => {
	let now = 0;
	let aborts = 0;
	let getTaskCalls = 0;
	let release: ((value: unknown) => void) | undefined;
	let advance: ((call: unknown) => void) | undefined;
	const view = (nestedTools: readonly unknown[]) =>
		fakeLiveView({ tools: [{ callId: "c", name: "codemode", taskId: 5, status: "running" }], nestedTools });
	const fakeHarness = {
		closing: false,
		durable: {
			observeConversation: async (_id: unknown, observer: { advance: (call: unknown) => void }) => {
				advance = observer.advance;
				return { value: view([]), detach() {} };
			},
			getTask: async (id: unknown) => {
				getTaskCalls++;
				if (getTaskCalls === 1) {
					return await new Promise((resolve) => {
						release = resolve;
					});
				}
				return { id, conversationId: 7, state: { status: "running" } };
			},
			abortTask: async () => {
				aborts++;
				return "terminal";
			},
			waitForTask: async () => ({}),
		},
	} as unknown as OpenHarness;
	const monitor = new CallMonitor({
		policy: { ...DEFAULT_WATCHDOG_POLICY, scriptActiveMs: 100, tickMs: 100_000 },
		now: () => now,
		report: () => {},
	});
	const controller = new AbortController();
	const running = monitor.run(fakeOpened(fakeHarness), withAbortSignal(controller.signal, context));
	await monitor.ensureObserved(7 as never, context);
	await delay(10);
	now = 150;
	advance?.({ kind: "value", value: view([]), ops: [], retired: false });
	await delay(10);
	assert.equal(getTaskCalls, 1);
	const child = {
		callId: "c/c1",
		name: "bash",
		taskId: 6,
		parentTaskId: 5,
		parentCallId: "c",
		status: "running",
		arguments: { command: "sleep 5" },
	};
	now = 160;
	advance?.({ kind: "value", value: view([child]), ops: [], retired: false });
	await delay(10);
	release?.({ id: 5, conversationId: 7, state: { status: "running" } });
	await delay(20);
	assert.equal(aborts, 0, "the new unfinished child made that codemode cancellation stale");
	now = 200;
	advance?.({ kind: "value", value: view([]), ops: [], retired: false });
	await delay(20);
	assert.equal(aborts, 1, "after the child ends the call is detected again");
	controller.abort();
	await running;
});

it("interrupt one: normal output before the getTask check cancels that abort and later evidence detects again", async () => {
	let aborts = 0;
	let getTaskCalls = 0;
	let release: ((value: unknown) => void) | undefined;
	let advance: ((call: unknown) => void) | undefined;
	const block = (index: number) => {
		const stamp = `2026-12-25 12:00:00,${String(index).padStart(3, "0")}`;
		return [
			`${stamp} Traceback (most recent call last):`,
			`${stamp}   File "job.py", line ${10 + (index % 3)}, in <module>`,
			`${stamp}     main()`,
			`${stamp}   File "job.py", line ${40 + (index % 5)}, in main`,
			`${stamp}     raise ValueError("loop failure")`,
			`${stamp} ValueError: loop failure`,
		]
			.join("\n")
			.concat("\n");
	};
	let output = block(1) + block(2);
	const view = () => fakeLiveView({ tools: [{ callId: "c", name: "bash", taskId: 9, status: "running", output }] });
	const fakeHarness = {
		closing: false,
		durable: {
			observeConversation: async (_id: unknown, observer: { advance: (call: unknown) => void }) => {
				advance = observer.advance;
				return { value: view(), detach() {} };
			},
			getTask: async (id: unknown) => {
				getTaskCalls++;
				if (getTaskCalls === 1) {
					return await new Promise((resolve) => {
						release = resolve;
					});
				}
				return { id, conversationId: 7, state: { status: "running" } };
			},
			abortTask: async () => {
				aborts++;
				return "terminal";
			},
			waitForTask: async () => ({}),
		},
	} as unknown as OpenHarness;
	const policy = {
		...DEFAULT_WATCHDOG_POLICY,
		scriptActiveMs: 60_000,
		tickMs: 100_000,
		progress: { ...DEFAULT_WATCHDOG_POLICY.progress, matches: 2, graceMs: 0 },
	};
	const monitor = new CallMonitor({ policy, now: () => 0, report: () => {} });
	const controller = new AbortController();
	const running = monitor.run(fakeOpened(fakeHarness), withAbortSignal(controller.signal, context));
	await monitor.ensureObserved(7 as never, context);
	await delay(10);
	assert.equal(getTaskCalls, 1);
	output += "normal progress: step 2\n";
	advance?.({ kind: "value", value: view(), ops: [], retired: false });
	await delay(10);
	release?.({ id: 9, conversationId: 7, state: { status: "running" } });
	await delay(20);
	assert.equal(aborts, 0, "normal output invalidated the repeated-error evidence");
	output += block(3) + block(4);
	advance?.({ kind: "value", value: view(), ops: [], retired: false });
	await delay(20);
	assert.equal(aborts, 1, "later repeated evidence is detected again");
	controller.abort();
	await running;
});

it("active budget: a hanging abortTask is bounded by the cancellation deadline and reported once", async () => {
	let aborts = 0;
	let advance: ((call: unknown) => void) | undefined;
	const reports: string[] = [];
	const view = fakeLiveView({ tools: [{ callId: "c", name: "codemode", taskId: 5, status: "running" }] });
	const fakeHarness = {
		closing: false,
		durable: {
			observeConversation: async (_id: unknown, observer: { advance: (call: unknown) => void }) => {
				advance = observer.advance;
				return { value: view, detach() {} };
			},
			getTask: async (id: unknown) => ({ id, conversationId: 7, state: { status: "running" } }),
			abortTask: () => {
				aborts++;
				return new Promise(() => {});
			},
			waitForTask: async () => {
				throw new Error("waitForTask must not be called while abortTask hangs");
			},
		},
	} as unknown as OpenHarness;
	const monitor = new CallMonitor({
		policy: { ...DEFAULT_WATCHDOG_POLICY, scriptActiveMs: 0, tickMs: 100_000, cancelConfirmMs: 80 },
		now: () => 0,
		report: (what) => reports.push(what),
	});
	const controller = new AbortController();
	const running = monitor.run(fakeOpened(fakeHarness), withAbortSignal(controller.signal, context));
	await monitor.ensureObserved(7 as never, context);
	await delay(150);
	assert.equal(aborts, 1);
	assert.equal(
		reports.filter((line) => line.includes(WATCHDOG_CANCEL_UNCONFIRMED)).length,
		1,
		JSON.stringify(reports),
	);
	advance?.({ kind: "value", value: view, ops: [], retired: false });
	await delay(20);
	assert.equal(aborts, 1, "no repeated cancellation after the deadline");
	assert.equal(reports.filter((line) => line.includes(WATCHDOG_CANCEL_UNCONFIRMED)).length, 1);
	controller.abort();
	await running;
});

it("active budget: abortTask and waitForTask share one cancellation deadline", async () => {
	let aborts = 0;
	let advance: ((call: unknown) => void) | undefined;
	let abortSignal: AbortSignal | undefined;
	let waitSignal: AbortSignal | undefined;
	const reports: string[] = [];
	const view = fakeLiveView({ tools: [{ callId: "c", name: "codemode", taskId: 5, status: "running" }] });
	const fakeHarness = {
		closing: false,
		durable: {
			observeConversation: async (_id: unknown, observer: { advance: (call: unknown) => void }) => {
				advance = observer.advance;
				return { value: view, detach() {} };
			},
			getTask: async (id: unknown) => ({ id, conversationId: 7, state: { status: "running" } }),
			abortTask: async (_id: unknown, apiContext: { readonly abortSignal?: AbortSignal }) => {
				aborts++;
				abortSignal = apiContext.abortSignal;
				await delay(30);
				return "marked";
			},
			waitForTask: async (_id: unknown, waitContext: { readonly abortSignal?: AbortSignal }) => {
				waitSignal = waitContext.abortSignal;
				await new Promise((_resolve, reject) => {
					if (waitContext.abortSignal?.aborted === true) reject(new Error("deadline"));
					else
						waitContext.abortSignal?.addEventListener("abort", () => reject(new Error("deadline")), {
							once: true,
						});
				});
			},
		},
	} as unknown as OpenHarness;
	const monitor = new CallMonitor({
		policy: { ...DEFAULT_WATCHDOG_POLICY, scriptActiveMs: 0, tickMs: 100_000, cancelConfirmMs: 100 },
		now: () => 0,
		report: (what) => reports.push(what),
	});
	const controller = new AbortController();
	const running = monitor.run(fakeOpened(fakeHarness), withAbortSignal(controller.signal, context));
	await monitor.ensureObserved(7 as never, context);
	await delay(200);
	assert.equal(aborts, 1);
	assert.ok(abortSignal !== undefined && waitSignal !== undefined, "both calls received a deadline context");
	assert.equal(abortSignal, waitSignal, "abortTask and waitForTask share the one deadline signal");
	assert.equal(abortSignal?.aborted, true);
	assert.equal(
		reports.filter((line) => line.includes(WATCHDOG_CANCEL_UNCONFIRMED)).length,
		1,
		JSON.stringify(reports),
	);
	advance?.({ kind: "value", value: view, ops: [], retired: false });
	await delay(20);
	assert.equal(aborts, 1);
	assert.equal(reports.filter((line) => line.includes(WATCHDOG_CANCEL_UNCONFIRMED)).length, 1);
	controller.abort();
	await running;
});

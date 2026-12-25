// An isolated Pi Roam server, session worker and temporary working directory for the watchdog's tests. The mirror's
// worker entry calls the same watchdog factory with short test limits and adds the test gate tool.

import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type FolderPath, until } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { LiveDoc, ROOT_CONVERSATION_ID, type LiveState } from "@earendil-works/pi-roam/v1/worker";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { DEFAULT_WATCHDOG_POLICY, type ProgressLimits, type WatchdogPolicy } from "../policy.ts";

const BUILT_INS = fileURLToPath(
	new URL("../plugins/", import.meta.resolve("@earendil-works/pi-roam/tsconfig.plugin.json")),
);

/** Limits a test overrides; the rest stay the first release's defaults. */
export type TestWatchdogPolicy = Partial<Omit<WatchdogPolicy, "progress">> & {
	readonly progress?: Partial<ProgressLimits>;
};

/** A started test server, session worker and temporary working directory. */
export type WatchdogFixture = {
	readonly t: TestServer;
	readonly h: TestHarness;
	readonly work: string;
	readonly policy: WatchdogPolicy;
	/** The final arguments each nested tool call ran with, as the root conversation's live state showed them. */
	nestedArguments(): ReadonlyMap<string, Readonly<Record<string, unknown>>>;
	/** The latest live state observed for the root conversation. */
	live(): LiveState | undefined;
	/** Writes a Node ES module in the working directory and answers its file name. */
	writeModule(name: string, source: string): string;
	/** Stops the worker, server and mirror and removes the working directory; once. */
	close(): Promise<void>;
};

/** Starts the isolated fixtures with `overrides` on the default policy. */
export async function watchdogHarness(overrides: TestWatchdogPolicy = {}): Promise<WatchdogFixture> {
	const policy: WatchdogPolicy = {
		...DEFAULT_WATCHDOG_POLICY,
		...overrides,
		progress: { ...DEFAULT_WATCHDOG_POLICY.progress, ...overrides.progress },
	};
	const repository = mirroredRoamRepository(["watchdog"]);
	const plugin = repository.plugin("watchdog");
	if (Object.keys(overrides).length > 0) {
		renameSync(join(plugin, "worker.ts"), join(plugin, "worker-real.ts"));
		writeFileSync(
			join(plugin, "worker.ts"),
			[
				'import { defineFacet } from "@earendil-works/pi-roam/v1";',
				'import { gateExtension } from "./test/gate.ts";',
				'import { setupWatchdog } from "./worker-real.ts";',
				`const policy = ${JSON.stringify(policy)};`,
				"export default defineFacet((host, self) => {",
				"\tsetupWatchdog(host, self, policy, [gateExtension()]);",
				"});",
				"",
			].join("\n"),
		);
	}
	const work = mkdtempSync(join(tmpdir(), "pi-roam-watchdog-"));
	let t: TestServer | undefined;
	let h: TestHarness | undefined;
	let detach: (() => void) | undefined;
	const nested = new Map<string, Readonly<Record<string, unknown>>>();
	let latestLive: LiveState | undefined;
	let closing: Promise<void> | undefined;
	try {
		t = await testServer({ plugins: [repository.root, TEST_MODEL_PROVIDER] }, context);
		const device = await t.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: ThisDevice.name });
			await until(one.thing, (id) => id !== "", within("This device", ctx));
			return one.thing.value as MachineId;
		}, context);
		const server = t;
		h = await testHarness(
			server,
			{
				plugins: [plugin, `${BUILT_INS}tools`, `${BUILT_INS}environments`],
				location: { machine: device, folder: work as FolderPath },
			},
			context,
		);
		const harness = await h.harness(context);
		const record = (live: LiveState | undefined) => {
			latestLive = live;
			for (const slot of live?.nestedTools ?? []) {
				if (slot.arguments !== undefined && typeof slot.arguments === "object") {
					nested.set(slot.callId, slot.arguments as Readonly<Record<string, unknown>>);
				}
			}
		};
		const observation = await harness.durable.observeConversation(
			ROOT_CONVERSATION_ID,
			{
				advance: (call) => {
					if (call.kind === "value") record(call.value.docs[LiveDoc.definition.kind] as LiveState | undefined);
				},
				end: () => {},
			},
			context,
		);
		record(observation.value.docs[LiveDoc.definition.kind] as LiveState | undefined);
		detach = () => observation.detach();
	} catch (error) {
		try {
			await h?.close(context);
		} catch {
			// The setup error is the one reported.
		}
		try {
			await t?.close(context);
		} catch {
			// The setup error is the one reported.
		}
		repository.close();
		rmSync(work, { recursive: true, force: true });
		throw error;
	}
	const worker = h;
	const server = t;
	const close = (): Promise<void> => {
		closing ??= (async () => {
			try {
				detach?.();
				try {
					await worker.close(context);
				} finally {
					try {
						await server.close(context);
					} finally {
						repository.close();
						rmSync(work, { recursive: true, force: true });
					}
				}
			} finally {
				detach = undefined;
			}
		})();
		return closing;
	};
	return {
		t: server,
		h: worker,
		work,
		policy,
		nestedArguments: () => nested,
		live: () => latestLive,
		writeModule: (name, source) => {
			writeFileSync(join(work, name), source);
			return name;
		},
		close,
	};
}

/** Starts the fixtures, runs `body`, and closes the harness, server and mirror in `finally`. */
export async function withWatchdog<T>(
	overrides: TestWatchdogPolicy,
	body: (fixture: WatchdogFixture) => Promise<T>,
): Promise<T> {
	const fixture = await watchdogHarness(overrides);
	try {
		return await body(fixture);
	} finally {
		await fixture.close();
	}
}

/** Reads a PID the fixture wrote into the working directory. */
export function readPid(fixture: WatchdogFixture, name: string): number {
	return Number(readFileSync(join(fixture.work, name), "utf8").trim());
}

/** Whether `pid` exists now (signal 0 only; never sends a terminating signal). */
export function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Waits for the named PID files to appear; answers the PIDs, or none when they did not appear in time. */
export async function waitForPids(
	fixture: WatchdogFixture,
	names: readonly string[],
	timeoutMs: number,
): Promise<number[]> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			const pids = names.map((name) => readPid(fixture, name));
			if (pids.every((pid) => Number.isInteger(pid) && pid > 0)) return pids;
		} catch {
			// A file is not written yet.
		}
		if (Date.now() >= deadline) return [];
		await delay(20);
	}
}

/** Waits until no PID is alive; answers whether all were gone within `timeoutMs`. */
export async function waitForPidsGone(pids: readonly number[], timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (pids.every((pid) => !pidAlive(pid))) return true;
		if (Date.now() >= deadline) return false;
		await delay(50);
	}
}

/**
 * Writes a finite Node parent-and-child error loop into the working directory and answers the bash command that starts
 * it. Both processes write their PID (and bash its Windows PID) and print the same traceback block with changing
 * timestamps and frame line numbers, then exit after `lifetimeMs`.
 */
export function installErrorLoop(
	fixture: WatchdogFixture,
	options: { readonly lifetimeMs: number; readonly intervalMs: number },
): string {
	fixture.writeModule(
		"errors-emitter.mjs",
		[
			'import { writeSync } from "node:fs";',
			"export function startEmit(intervalMs) {",
			"	let count = 0;",
			"	setInterval(() => {",
			"		const stamp = new Date().toISOString();",
			"		const line = 10 + (count % 3);",
			"		count += 1;",
			"		const text = [",
			"			`${stamp} Traceback (most recent call last):`,",
			'			`${stamp}   File "job.py", line ${line}, in <module>`,',
			"			`${stamp}     main()`,",
			'			`${stamp}   File "job.py", line ${line + 30}, in main`,',
			'			`${stamp}     raise ValueError("loop failure")`,',
			"			`${stamp} ValueError: loop failure`,",
			'		].join("\\n") + "\\n";',
			"		writeSync(2, text);",
			"	}, intervalMs);",
			"}",
			"",
		].join("\n"),
	);
	fixture.writeModule(
		"errors-child.mjs",
		[
			'import { writeFileSync } from "node:fs";',
			'import { startEmit } from "./errors-emitter.mjs";',
			"const [pidFile, lifetimeMs, intervalMs] = process.argv.slice(2);",
			"writeFileSync(pidFile, String(process.pid));",
			"startEmit(Number(intervalMs));",
			"setTimeout(() => process.exit(0), Number(lifetimeMs));",
			"",
		].join("\n"),
	);
	fixture.writeModule(
		"errors-parent.mjs",
		[
			'import { writeFileSync } from "node:fs";',
			'import { spawn } from "node:child_process";',
			'import { startEmit } from "./errors-emitter.mjs";',
			"const [pidFile, childPidFile, lifetimeMs, intervalMs, childFile] = process.argv.slice(2);",
			"writeFileSync(pidFile, String(process.pid));",
			'const child = spawn(process.execPath, [childFile, childPidFile, lifetimeMs, intervalMs], { stdio: "inherit" });',
			"startEmit(Number(intervalMs));",
			"setTimeout(() => {",
			"	try { child.kill(); } catch {}",
			"	process.exit(0);",
			"}, Number(lifetimeMs));",
			"",
		].join("\n"),
	);
	return `cat /proc/$$/winpid > shell.pid 2>/dev/null || echo $$ > shell.pid; node errors-parent.mjs parent.pid child.pid ${options.lifetimeMs} ${options.intervalMs} errors-child.mjs`;
}

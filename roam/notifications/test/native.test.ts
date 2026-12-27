import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { it } from "node:test";
import type { SpawnOptions } from "node:child_process";
import { deliverNative, type NativeNotice, windowsToastScript } from "../native.ts";
import { isCodingSessionUrl, sessionCodingUrl } from "../navigation.ts";

const SAMPLE: NativeNotice = {
	sessionUrl: "http://127.0.0.1:49321/at/w/01a2d3e4-1111-7000-8000-abcdef123456?app=pi.coding.app",
	title: 'Pi Roam <"probe"> & 中文',
	body: "Session abc123: Run finished — 'quotes' & <xml> 日本語",
};

type Captured = { command: string; args: readonly string[]; options: SpawnOptions };

function fakeSpawn(outcome: { code?: number; error?: Error }) {
	const calls: Captured[] = [];
	const children: Array<EventEmitter & { unref(): void }> = [];
	const spawn = ((command: string, args: readonly string[], options: SpawnOptions) => {
		calls.push({ command, args, options });
		const child = Object.assign(new EventEmitter(), { unref() {} });
		children.push(child);
		queueMicrotask(() => {
			if (outcome.error !== undefined) child.emit("error", outcome.error);
			else child.emit("close", outcome.code ?? 0);
		});
		return child;
	}) as unknown as typeof import("node:child_process").spawn;
	return { spawn, calls };
}

it("starts hidden Windows PowerShell with an escaped WinRT ToastText02 and the Start app AUMID", async () => {
	const fake = fakeSpawn({ code: 0 });
	const delivered = await deliverNative(SAMPLE, { platform: "win32", spawn: fake.spawn });
	assert.equal(delivered, true);
	const [{ command, args, options }] = fake.calls;
	assert.equal(command, "powershell.exe");
	assert.deepEqual(args.slice(0, 5), ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand"]);
	assert.equal(options.windowsHide, true);
	assert.equal(options.shell, undefined);
	assert.equal(options.stdio, "ignore");
	const script = Buffer.from(args[5]!, "base64").toString("utf16le");
	assert.match(script, /ToastText02/);
	assert.ok(script.includes(`<toast activationType="protocol" launch="${SAMPLE.sessionUrl}">`));
	assert.match(script, /Get-StartApps/);
	assert.match(script, /WindowsPowerShell/);
	assert.match(script, /CreateToastNotifier\(\$app\.AppID\)/);
	assert.match(script, /Pi Roam &lt;&quot;probe&quot;&gt; &amp; 中文/);
	assert.match(script, /Session abc123: Run finished — &apos;quotes&apos; &amp; &lt;xml&gt; 日本語/);
	assert.equal(script.includes('<"probe">'), false, "special characters are XML text, never markup");
});

it("starts osascript with a fixed AppleScript and argv literals on macOS", async () => {
	const fake = fakeSpawn({ code: 0 });
	assert.equal(await deliverNative(SAMPLE, { platform: "darwin", spawn: fake.spawn }), true);
	const [{ command, args, options }] = fake.calls;
	assert.equal(command, "osascript");
	assert.equal(args[0], "-e");
	assert.equal(args[1], "on run argv\n  display notification (item 2 of argv) with title (item 1 of argv)\nend run");
	assert.deepEqual(args.slice(2), ["--", SAMPLE.title, SAMPLE.body]);
	assert.equal(options.shell, undefined);
	assert.equal(options.stdio, "ignore");
});

it("starts notify-send with -- before literal title and body on Linux", async () => {
	const fake = fakeSpawn({ code: 0 });
	assert.equal(await deliverNative(SAMPLE, { platform: "linux", spawn: fake.spawn }), true);
	const [{ command, args, options }] = fake.calls;
	assert.equal(command, "notify-send");
	assert.deepEqual(args, ["--", SAMPLE.title, SAMPLE.body]);
	assert.equal(options.shell, undefined);
	assert.equal(options.stdio, "ignore");
});

it("keeps delivery best effort on missing commands, spawn failures and non-zero exits", async () => {
	const missing = fakeSpawn({ error: Object.assign(new Error("ENOENT"), { code: "ENOENT" }) });
	assert.equal(await deliverNative(SAMPLE, { platform: "linux", spawn: missing.spawn }), false);
	const failed = fakeSpawn({ code: 1 });
	assert.equal(await deliverNative(SAMPLE, { platform: "linux", spawn: failed.spawn }), false);
	const throwing = (() => {
		throw new Error("spawn failed");
	}) as unknown as typeof import("node:child_process").spawn;
	assert.equal(await deliverNative(SAMPLE, { platform: "linux", spawn: throwing }), false);
	let called = false;
	const unsupported = (() => {
		called = true;
		throw new Error("must not spawn");
	}) as unknown as typeof import("node:child_process").spawn;
	assert.equal(await deliverNative(SAMPLE, { platform: "aix", spawn: unsupported }), false);
	assert.equal(called, false);
});

it("builds the local Coding fallback URL from the trusted session id and actual port, and keeps a plain alert otherwise", () => {
	const first = "01a2d3e4-1111-7000-8000-abcdef123456" as never;
	const second = "01a2d3e4-2222-7000-8000-abcdef123456" as never;
	assert.equal(
		sessionCodingUrl(first, 49321),
		"http://127.0.0.1:49321/at/w/01a2d3e4-1111-7000-8000-abcdef123456?app=pi.coding.app",
	);
	assert.notEqual(sessionCodingUrl(first, 49321), sessionCodingUrl(second, 49321));
	for (const port of [0, -1, 1.5, Number.NaN]) assert.equal(sessionCodingUrl(first, port), undefined);
	assert.equal(isCodingSessionUrl(sessionCodingUrl(first, 49321)!), true);

	const plain = windowsToastScript({ title: "Pi Roam - Session", body: "Run finished." });
	assert.match(plain, /ToastText02/);
	assert.equal(plain.includes("activationType"), false, "no port or session URL keeps a plain alert");
	const hostile = windowsToastScript({ ...SAMPLE, sessionUrl: "https://example.invalid/not-pi-roam" });
	assert.equal(hostile.includes("activationType"), false, "a URL not made from trusted Pi Roam navigation is plain");
	assert.equal(hostile.includes("example.invalid"), false);
});

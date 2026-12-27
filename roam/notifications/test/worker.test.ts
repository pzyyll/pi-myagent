import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, uuidv7, Workspace } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	type TestServer,
	type PagePerson,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	GenerationTask,
	type RunEnd,
} from "@earendil-works/pi-roam/v1/worker";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { compareNoticeOffers, isLocalNotificationOrigin } from "../server.ts";
import { notificationExtension, noticeForRunEnd, summarizeMessage } from "../worker.ts";

const SESSION = "01a2d3e4-1111-7000-8000-abcdef123456" as SessionId;

function end(value: Partial<RunEnd> & Pick<RunEnd, "kind">): RunEnd {
	return { taskId: 1 as never, ...(value as object) } as unknown as RunEnd;
}

it("uses the session name as title and the last message summary as body", () => {
	assert.deepEqual(
		noticeForRunEnd(SESSION, end({ kind: "answered", reason: "answer" }), {
			sessionName: "开启 SQLite 存储",
			summary: "已完成迁移并验证数据。",
		}),
		{ title: "Pi Roam - 开启 SQLite 存储", body: "已完成迁移并验证数据。" },
	);
});

it("collapses whitespace and bounds the summary to 120 code points", () => {
	assert.equal(summarizeMessage("  First line\n\nsecond   line  "), "First line second line");
	const long = "开".repeat(130);
	const bounded = summarizeMessage(long);
	assert.equal(Array.from(bounded).length, 121);
	assert.equal(bounded.endsWith("…"), true);
});

it("falls back to a neutral status when a final answer has no text", () => {
	assert.deepEqual(noticeForRunEnd(SESSION, end({ kind: "answered", reason: "answer" })), {
		title: "Pi Roam",
		body: "Run finished.",
	});
});

it("uses neutral wording for a terminated run, never claiming success", () => {
	const terminated = noticeForRunEnd(SESSION, end({ kind: "answered", reason: "terminate" }));
	assert.equal(terminated?.body, "Run ended.");
	assert.doesNotMatch(terminated?.body ?? "", /finished/i);
});

it("reports interrupted after-answer work separately from a final answer", () => {
	assert.deepEqual(
		noticeForRunEnd(
			SESSION,
			end({
				kind: "answered",
				reason: "answer",
				cut: "faulted",
				answer: 1 as never,
				first: 1 as never,
				last: 1 as never,
			}),
		),
		{ title: "Pi Roam", body: "Run interrupted." },
	);
	assert.equal(noticeForRunEnd(SESSION, end({ kind: "unanswered", reason: "interrupted" }))?.body, "Run interrupted.");
});

it("reports failure wording for a failed run", () => {
	assert.deepEqual(noticeForRunEnd(SESSION, end({ kind: "unanswered", reason: "model_error" })), {
		title: "Pi Roam",
		body: "Run failed.",
	});
});

it("stays silent for manual stops, resets and nothing-to-answer runs", () => {
	for (const reason of ["aborted", "reset", "nothing_to_answer"] as const)
		assert.equal(noticeForRunEnd(SESSION, end({ kind: "unanswered", reason })), undefined, reason);
});

let repository: ReturnType<typeof mirroredRoamRepository>;
let toolDir: string;
let notices: Array<{ title: string; body: string; sessionUrl?: string }>;
let server: TestServer;
let owner: PagePerson;
let harness: Awaited<ReturnType<typeof testHarness>>;

before(async () => {
	repository = mirroredRoamRepository(["notifications"]);
	// The harness worker runs in this process: replace the OS process boundary in the mirrored copy so tests never
	// send a real desktop banner while giving the still-real hook a captured notifier.
	writeFileSync(
		join(repository.plugin("notifications"), "native.ts"),
		`export function deliverNative(notice) { const g = globalThis; (g.__myroamNotifications ??= []).push(notice); return Promise.resolve(true); }\n`,
	);
	notices = [];
	(globalThis as Record<string, unknown>).__myroamNotifications = notices;
	toolDir = mkdtempSync(join(tmpdir(), "myroam-notifications-tool-"));
	writeFileSync(
		join(toolDir, "plugin.json"),
		JSON.stringify({
			name: "test.notify-probe",
			version: "0.1.0",
			title: "Probe",
			description: "A tool step for run-end tests.",
		}),
	);
	writeFileSync(
		join(toolDir, "plugin.ts"),
		`import { plugin } from "@earendil-works/pi-roam/v1";\nexport const probe = plugin("test.notify-probe");\n`,
	);
	writeFileSync(
		join(toolDir, "worker.ts"),
		`import { bool, defineFacet, obj } from "@earendil-works/pi-roam/v1";\n` +
			`import { defineExtension } from "@earendil-works/pi-roam/v1/worker";\n` +
			`import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";\n` +
			`export default defineFacet((_host, self) => { self.contribute(HarnessPlugins, [defineExtension({ name: "test.notify-probe.agent", tools: [defineTool({ name: "probe_tool", direct: true, description: "A probe tool step.", parameters: obj({}), structuredOutputSchema: obj({ ok: bool() }), execute: async () => answered({ ok: true }) })] })]); });\n`,
	);
	server = await testServer({ plugins: [repository.root, toolDir, TEST_MODEL_PROVIDER] }, context);
	harness = await testHarness(server, { plugins: [repository.plugin("notifications"), toolDir] }, context);
	owner = await machineOwner(server, context);
});

after(async () => {
	try {
		await harness?.close(context);
	} finally {
		try {
			await server?.close(context);
		} finally {
			repository?.close();
			rmSync(toolDir, { recursive: true, force: true });
			delete (globalThis as Record<string, unknown>).__myroamNotifications;
		}
	}
});

it("emits one main-run alert after tool steps with the session name and final-answer summary", async () => {
	harness.respond([
		fauxAssistantMessage([fauxToolCall("probe_tool", {})], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Private answer text.")]),
	]);
	const settled = await harness.ask("Confidential prompt: launch the secret.", context);
	assert.equal(settled.status, "done");
	for (let i = 0; i < 200 && notices.length === 0; i++) await delay(25);
	await delay(50);
	assert.equal(notices.length, 1, "one alert for the main run, none for the tool step");
	const [notice] = notices;
	assert.equal(notice.sessionUrl, `http://127.0.0.1:${server.port}/at/w/${harness.session}?app=pi.coding.app`);
	const name = await server.host.root(async (ctx) => {
		const ref = await ctx.get(Workspace, { workspace: harness.session });
		try {
			return ref.info.value.name;
		} finally {
			ref.release();
		}
	}, context);
	assert.equal(notice.title, `Pi Roam - ${name}`, "the title names Pi Roam and the session, not an internal id");
	assert.equal(notice.body, "Private answer text.", "the body is the last assistant message summary");
	assert.equal(notice.body.includes("Confidential"), false, "prompt text is not the summary");
	assert.equal(notice.body.includes("probe"), false, "tool or command text is not the summary");
});

it("stays silent for another conversation's run in the same session", async () => {
	notices.length = 0;
	const open = await harness.harness(context);
	const root = await open.durable.root(context);
	const rootAgent = await root.agent(context);
	const child = await open.durable.createConversation(
		{
			ownership: { kind: "ownerless" },
			agent: { model: rootAgent.model ?? null, thinkingLevel: rootAgent.thinkingLevel },
		},
		context,
	);
	harness.respond([fauxAssistantMessage([fauxText("Child finished.")])]);
	const submission = await open.submit(
		conversationKey(child.id),
		{
			text: "Child conversation input.",
			requestId: uuidv7(),
			author: { kind: "person", person: owner.person, name: owner.name },
		},
		context,
	);
	const settled = await (await open.durable.submission(submission, context))!.wait(context);
	assert.equal(settled.status, "done");
	await delay(100);
	assert.equal(notices.length, 0, "a non-main conversation never emits a session alert");
});

it("derives each session's fallback URL from its own trusted session id and the actual port", async () => {
	notices.length = 0;
	harness.respond([fauxAssistantMessage([fauxText("First session answer.")])]);
	const first = await harness.ask("Confidential prompt for the first session.", context);
	assert.equal(first.status, "done");
	for (let i = 0; i < 240 && notices.length === 0; i++) await delay(25);
	assert.equal(notices.length, 1, "the first session's native fallback arrived");
	assert.equal(notices[0]!.sessionUrl, `http://127.0.0.1:${server.port}/at/w/${harness.session}?app=pi.coding.app`);
	assert.equal(notices[0]!.sessionUrl?.includes("Confidential"), false, "message text never becomes a URL");

	const second = await testHarness(server, { plugins: [repository.plugin("notifications"), toolDir] }, context);
	try {
		assert.notEqual(second.session, harness.session, "a second session has its own trusted id");
		notices.length = 0;
		second.respond([fauxAssistantMessage([fauxText("Second session answer.")])]);
		const settled = await second.ask("Another confidential prompt.", context);
		assert.equal(settled.status, "done");
		for (let i = 0; i < 240 && notices.length === 0; i++) await delay(25);
		assert.equal(notices.length, 1, "the second session's native fallback arrived");
		assert.equal(notices[0]!.sessionUrl, `http://127.0.0.1:${server.port}/at/w/${second.session}?app=pi.coding.app`);
		assert.notEqual(
			notices[0]!.sessionUrl,
			`http://127.0.0.1:${server.port}/at/w/${harness.session}?app=pi.coding.app`,
		);
	} finally {
		await second.close(context);
	}
});

it("orders tab offers by target match, latest activity, then stable tab ID", () => {
	const offers = [
		{ target: false, active: 300, tab: "b", person: "p" },
		{ target: false, active: 200, tab: "a", person: "p" },
		{ target: false, active: 300, tab: "a", person: "p" },
		{ target: true, active: 100, tab: "z", person: "p" },
	];
	const sorted = [...offers].sort(compareNoticeOffers);
	assert.deepEqual(
		sorted.map((offer) => [offer.target, offer.active, offer.tab]),
		[
			[true, 100, "z"],
			[false, 300, "a"],
			[false, 300, "b"],
			[false, 200, "a"],
		],
	);
});

it("accepts only loopback page origins with the server's actual port as local recipients", () => {
	assert.equal(isLocalNotificationOrigin("http://127.0.0.1:49321", 49321), true);
	assert.equal(isLocalNotificationOrigin("http://localhost:49321", 49321), true);
	assert.equal(isLocalNotificationOrigin("http://[::1]:49321", 49321), true);
	for (const [origin, port] of [
		["http://127.0.0.1:49322", 49321],
		["http://127.0.0.1", 49321],
		["https://127.0.0.1:49321", 49321],
		["https://pi.example.test", 49321],
		["http://192.168.1.5:49321", 49321],
		[undefined, 49321],
		["http://127.0.0.1:49321", 0],
		["http://127.0.0.1:49321", undefined],
	] as const) {
		assert.equal(isLocalNotificationOrigin(origin, port), false, `${origin} on ${port}`);
	}
});

function onRunEndOf(deliverPage: (notice: unknown) => Promise<boolean>, platform: NodeJS.Platform) {
	const delivered: unknown[] = [];
	const extension = notificationExtension({
		session: SESSION,
		isMain: () => true,
		deliver: (notice) => delivered.push(notice),
		deliverPage,
		platform,
	});
	const hook = extension.hooks?.find((entry) => entry.task === GenerationTask.definition.name)?.handlers as
		| { onRunEnd?: (end: RunEnd, api: never, context: never) => Promise<void> | void }
		| undefined;
	assert.ok(hook?.onRunEnd !== undefined);
	return { run: async (end: RunEnd) => hook.onRunEnd!(end, {} as never, context as never), delivered };
}

it("suppresses native delivery when the page accepted and keeps it when the page did not", async () => {
	const finished = end({ kind: "answered", reason: "answer" });
	let attempts = 0;
	const accepted = onRunEndOf(async () => {
		attempts++;
		return true;
	}, "win32");
	await accepted.run(finished);
	assert.equal(attempts, 1);
	assert.equal(accepted.delivered.length, 0, "an accepted browser delivery suppresses native delivery");

	const refused = onRunEndOf(async () => false, "win32");
	await refused.run(finished);
	assert.equal(refused.delivered.length, 1, "a refused browser delivery keeps the native fallback");
});

it("keeps macOS and Linux native behavior without asking a page", async () => {
	const finished = end({ kind: "answered", reason: "answer" });
	for (const platform of ["darwin", "linux"] as const) {
		let asked = 0;
		const native = onRunEndOf(async () => {
			asked++;
			return true;
		}, platform);
		await native.run(finished);
		assert.equal(asked, 0, `${platform} never asks a browser page`);
		assert.equal(native.delivered.length, 1, `${platform} keeps native delivery`);
	}
});

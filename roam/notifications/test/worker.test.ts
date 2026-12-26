import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	type TestServer,
	type PagePerson,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, type RunEnd } from "@earendil-works/pi-roam/v1/worker";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { noticeForRunEnd, shortSessionId } from "../worker.ts";

const SESSION = "01a2d3e4-1111-7000-8000-abcdef123456" as SessionId;

function end(value: Partial<RunEnd> & Pick<RunEnd, "kind">): RunEnd {
	return { taskId: 1 as never, ...(value as object) } as unknown as RunEnd;
}

it("words a final answer as finished", () => {
	assert.deepEqual(noticeForRunEnd(SESSION, end({ kind: "answered", reason: "answer" })), {
		title: "Pi Roam",
		body: `Session ${shortSessionId(SESSION)}: Run finished.`,
	});
});

it("uses neutral wording for a terminated run, never claiming success", () => {
	const terminated = noticeForRunEnd(SESSION, end({ kind: "answered", reason: "terminate" }));
	assert.equal(terminated?.body, `Session ${shortSessionId(SESSION)}: Run ended.`);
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
		{ title: "Pi Roam", body: `Session ${shortSessionId(SESSION)}: Run interrupted.` },
	);
	assert.equal(
		noticeForRunEnd(SESSION, end({ kind: "unanswered", reason: "interrupted" }))?.body,
		`Session ${shortSessionId(SESSION)}: Run interrupted.`,
	);
});

it("reports failure wording for a failed run", () => {
	assert.deepEqual(noticeForRunEnd(SESSION, end({ kind: "unanswered", reason: "model_error" })), {
		title: "Pi Roam",
		body: `Session ${shortSessionId(SESSION)}: Run failed.`,
	});
});

it("stays silent for manual stops, resets and nothing-to-answer runs", () => {
	for (const reason of ["aborted", "reset", "nothing_to_answer"] as const)
		assert.equal(noticeForRunEnd(SESSION, end({ kind: "unanswered", reason })), undefined, reason);
});

let repository: ReturnType<typeof mirroredRoamRepository>;
let toolDir: string;
let notices: Array<{ title: string; body: string }>;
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

it("emits one main-run alert after tool steps without a web client, naming only the short session ID", async () => {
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
	assert.equal(notice.title, "Pi Roam");
	assert.equal(notice.body, `Session ${shortSessionId(harness.session)}: Run finished.`);
	assert.equal(notice.body.includes("Confidential"), false, "prompt text never leaves the session");
	assert.equal(notice.body.includes("Private"), false, "answer text never leaves the session");
	assert.equal(notice.body.includes("probe"), false, "tool or command text never leaves the session");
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

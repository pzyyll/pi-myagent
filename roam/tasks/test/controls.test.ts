// Discussions, execution control and reminders: reminder counting and planning modes (pure and through the worker's
// beforeRequest hook), a board-only comment sending nothing, an explicit send checking access and keeping the saved
// comment on failure, replies stored under the same task, pause/resume requests acknowledged at a safe boundary,
// rejection, duplicates and an active command that is never interrupted, and the reminder never starting a model run.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	forbidden,
	invalid,
	PI_WORKSPACE,
	type SessionId,
	type ThingId,
	until,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner as machineOwner,
	person,
	TEST_MODEL_PROVIDER,
	testHarness,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { contentText, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import {
	type Command,
	type CommandId,
	type CommandOutcome,
	defaultSettings,
	type PlanningMode,
	type TaskId,
	TaskCommentEntry,
	type TaskSettings,
	TasksBoard,
	TasksSettingsKind,
	type TasksSettingsChange,
	type TasksSnapshot,
	type TaskTree,
	type TreeId,
	emptyTree,
} from "../contract.ts";
import { hasActiveWork } from "../domain/progress.ts";
import { TaskError } from "../domain/task.ts";
import { applyCommand } from "../domain/transitions.ts";
import { errorMessage, type TaskErrorKey } from "../messages.ts";
import {
	createTaskWorker,
	planningGuidance,
	reminderStep,
	ReminderTracker,
	type ReminderKey,
	type TaskWorkerDeps,
} from "../worker.ts";

// ---------------------------------------------------------------------------
// Pure reminder counting, planning modes and the worker hook over fake deps.
// ---------------------------------------------------------------------------

const PERSON = { kind: "person", name: "Ann" } as const;
const AGENT = { kind: "agent", name: "Agent" } as const;
const TREE = "main" as TreeId;
const SESSION = "session-1" as SessionId;

let idSeq = 0;
function nextId(): string {
	return `id-${++idSeq}`;
}

function command(input: Record<string, unknown> & Pick<Command, "kind">, tree: TaskTree): Command {
	return { ...input, commandId: nextId() as CommandId, tree: tree.id, expectedRevision: tree.revision } as Command;
}

function buildTree(inputs: Array<Record<string, unknown> & Pick<Command, "kind">>, tree = emptyTree(TREE)): TaskTree {
	for (const input of inputs) {
		tree = applyCommand(tree, command(input, tree), {
			actor: PERSON,
			now: 1000 as never,
			newId: () => nextId(),
		}).tree;
	}
	return tree;
}

function snapshotFrom(tree: TaskTree): TasksSnapshot {
	return {
		session: SESSION,
		active: tree.id,
		trees: [{ id: tree.id, title: tree.title }],
		tree,
		revision: tree.revision,
	};
}

function fakeDeps(
	initial: TaskTree,
	mainConversation: ReminderKey = 7,
	settings: TaskSettings = defaultSettings(),
): {
	readonly deps: TaskWorkerDeps;
	readonly tree: () => TaskTree;
	readonly commands: () => readonly Command[];
	readonly setTree: (tree: TaskTree) => void;
} {
	let tree = initial;
	const commands: Command[] = [];
	let now = 1000;
	const deps: TaskWorkerDeps = {
		session: SESSION,
		readSettings: () => settings,
		isMainConversation: (conversationId) => conversationId === mainConversation,
		readSnapshot: async () => snapshotFrom(tree),
		execute: async (cmd: Command): Promise<CommandOutcome> => {
			try {
				const outcome = applyCommand(
					tree,
					{ ...cmd, expectedRevision: cmd.expectedRevision },
					{
						actor: AGENT,
						now: now++ as never,
						newId: () => nextId(),
					},
				);
				tree = outcome.tree;
				commands.push(cmd);
				return {
					tree: tree.id,
					revision: tree.revision,
					result: outcome.result,
					...(outcome.duplicate ? { duplicate: true } : {}),
				};
			} catch (error) {
				if (error instanceof TaskError) {
					const message = errorMessage(error.key as TaskErrorKey);
					throw error.reason === "forbidden"
						? forbidden(error.message, { message })
						: invalid("args", error.message, { message });
				}
				throw error;
			}
		},
	};
	return {
		deps,
		tree: () => tree,
		commands: () => commands,
		setTree: (next) => {
			tree = next;
		},
	};
}

describe("reminders: counting active iterations", () => {
	it("counts to 23 with nothing, queues one at 24 for the next eligible request, and resets after delivery", () => {
		let state = { iterations: 0, queued: false };
		for (let i = 1; i <= 23; i++) {
			const decision = reminderStep(state, { active: true, interval: 24 });
			assert.equal(decision.deliver, false, `iteration ${i} sends nothing`);
			assert.equal(decision.next.queued, false);
			state = decision.next;
		}
		const at24 = reminderStep(state, { active: true, interval: 24 });
		assert.equal(at24.deliver, false, "at 24 it queues, not delivers");
		assert.equal(at24.next.queued, true);
		assert.equal(at24.count, 24);
		const next = reminderStep(at24.next, { active: true, interval: 24 });
		assert.equal(next.deliver, true, "the next eligible request delivers it");
		assert.equal(next.count, 24);
		assert.deepEqual(next.next, { iterations: 0, queued: false });
	});

	it("uses a configurable interval", () => {
		let state = { iterations: 0, queued: false };
		state = reminderStep(state, { active: true, interval: 3 }).next;
		assert.equal(state.iterations, 1);
		state = reminderStep(state, { active: true, interval: 3 }).next;
		assert.equal(state.iterations, 2);
		const queued = reminderStep(state, { active: true, interval: 3 });
		assert.equal(queued.next.queued, true);
		assert.equal(queued.deliver, false);
		assert.equal(reminderStep(queued.next, { active: true, interval: 3 }).deliver, true);
	});

	it("skips idle, paused and empty work and keeps a queued reminder for the next eligible request", () => {
		for (const tasks of [
			[],
			buildTree([{ kind: "create", tasks: [{ title: "Todo only" }] }]).tasks,
			buildTree([{ kind: "create", tasks: [{ title: "Done", stage: "done", evidence: ["ok"] }] }]).tasks,
		])
			assert.equal(hasActiveWork(tasks), false);

		const active = buildTree([{ kind: "create", tasks: [{ title: "Working", stage: "in_progress" }] }]);
		assert.equal(hasActiveWork(active.tasks), true);
		const paused = structuredClone(active);
		paused.tasks[0]!.execution = "paused";
		assert.equal(hasActiveWork(paused.tasks), false);
		const blocked = structuredClone(active);
		blocked.tasks[0]!.execution = "blocked";
		blocked.tasks[0]!.blockReason = "wait";
		assert.equal(hasActiveWork(blocked.tasks), false);

		// Idle iterations never count or deliver.
		let state = { iterations: 0, queued: false };
		for (let i = 0; i < 30; i++) {
			const decision = reminderStep(state, { active: false, interval: 2 });
			assert.equal(decision.deliver, false);
			assert.equal(decision.next.queued, false);
			state = decision.next;
		}
		// A queued reminder is skipped on an ineligible request and delivered on the next eligible one.
		const queued = reminderStep({ iterations: 1, queued: false }, { active: true, interval: 2 });
		assert.equal(queued.next.queued, true);
		const skipped = reminderStep(queued.next, { active: false, interval: 2 });
		assert.equal(skipped.deliver, false);
		assert.equal(skipped.next.queued, true);
		const delivered = reminderStep(skipped.next, { active: true, interval: 2 });
		assert.equal(delivered.deliver, true);
		assert.equal(delivered.count, 2);
	});

	it("resets after delivery, after a successful task update and on a new turn", () => {
		const tracker = new ReminderTracker();
		for (let i = 0; i < 23; i++) tracker.step(1, true, 24);
		assert.equal(tracker.stateOf(1).iterations, 23);
		// A successful update clears the counter.
		tracker.reset(1);
		assert.deepEqual(tracker.stateOf(1), { iterations: 0, queued: false });
		for (let i = 0; i < 24; i++) tracker.step(1, true, 24);
		assert.equal(tracker.stateOf(1).queued, true);
		// A new turn clears the counter and the queued reminder.
		tracker.turnEnded(1);
		assert.deepEqual(tracker.stateOf(1), { iterations: 0, queued: false });
		// The next eligible request after queueing delivers and resets.
		tracker.turnEnded(1);
		for (let i = 0; i < 23; i++) {
			const decision = tracker.step(1, true, 24);
			assert.equal(decision.deliver, false, `iteration ${i + 1} sends nothing`);
		}
		assert.equal(tracker.step(1, true, 24).deliver, false, "the 24th queues");
		const delivered = tracker.step(1, true, 24);
		assert.equal(delivered.deliver, true);
		assert.deepEqual(tracker.stateOf(1), { iterations: 0, queued: false });
	});
});

describe("planning modes and the prompt section", () => {
	it("skips simple requests only in auto mode", () => {
		const auto = planningGuidance("auto");
		const always = planningGuidance("always");
		assert.match(auto, /multiple distinct steps.*before starting substantive work/);
		assert.match(auto, /implementation with verification/);
		assert.match(auto, /Skip planning only for simple, single-step requests/);
		assert.match(always, /before starting every request/);
		assert.doesNotMatch(always, /Skip planning/);
		for (const guidance of [auto, always]) {
			assert.match(guidance, /create or reuse a task plan/i);
			assert.match(guidance, /Mark work in progress.*update the plan.*complete tasks with evidence/);
		}
	});

	it("keeps ongoing work visible behind a long backlog and lists paused titles once", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					...Array.from({ length: 50 }, (_, i) => ({ title: "Later " + i })),
					{ title: "Working", stage: "in_progress" },
					{ title: "Waiting", stage: "review", requiresReview: true },
					{ title: "Paused", stage: "in_progress" },
					{ title: "Blocked" },
				],
			},
		]);
		tree.tasks[52]!.execution = "paused";
		tree.tasks[53]!.execution = "blocked";
		tree.tasks[53]!.blockReason = "Dependency";
		const worker = createTaskWorker(fakeDeps(tree, 7).deps);
		const text = await worker.extension.sections
			?.find((s) => s.key === "task-progress")
			?.render({ conversationId: 7 } as never, {} as never);
		assert.ok(typeof text === "string");
		assert.match(text, /#51 .*"Working"/);
		assert.match(text, /"Waiting"/);
		assert.match(text, /"Blocked"/);
		assert.equal(text.split('"Paused"').length, 2);
		assert.match(text, /42 more open tasks.*task_list/);
	});

	it("keeps plan state separate from each planning mode", async () => {
		const tree = buildTree([
			{ kind: "create", tasks: [{ title: "Task text <data>", weight: 3, stage: "done", evidence: ["ok"] }] },
			{ kind: "create", tasks: [{ title: "Second", stage: "in_progress" }] },
		]);
		for (const mode of ["auto", "always"] as const satisfies readonly PlanningMode[]) {
			const fake = fakeDeps(tree, 7, { ...defaultSettings(), planning: mode });
			const worker = createTaskWorker(fake.deps);
			const render = worker.extension.sections?.[0]?.render;
			assert.ok(render !== undefined, "the extension has a section");
			const text = await render({ conversationId: 7 } as never, {} as never);
			assert.ok(typeof text === "string");
			assert.ok(text.includes(planningGuidance(mode)));
			assert.doesNotMatch(text, /75%|Second/);
			const progress = await worker.extension.sections
				?.find((s) => s.key === "task-progress")
				?.render({ conversationId: 7 } as never, {} as never);
			assert.ok(typeof progress === "string");
			assert.match(progress, /75%/);
			assert.doesNotMatch(progress, /"Task text <data>"/);
			assert.match(progress, /"Second"/);
			assert.match(progress, /1\/2 top-level/);
		}
	});
});

describe("the worker hook: acknowledgement and reminders over fake deps", () => {
	it("keeps other sections and tool changes in place when progress shares a system entry", async () => {
		const worker = createTaskWorker(fakeDeps(emptyTree(TREE)).deps);
		const system = {
			role: "system" as const,
			content: "",
			timestamp: 1,
			sections: { tasks: "Instructions" },
			toolsRemoved: [{ name: "task_list" }],
		};
		const progress = "<task-progress>Done</task-progress>";
		const next = { role: "user" as const, content: "Next", timestamp: 2 };
		const result = await worker.beforeRequest(
			{ messages: [{ ...system, sections: { ...system.sections, "task-progress": progress } }, next] },
			{ conversationId: 7, now: () => 3 },
			{} as never,
		);
		assert.deepEqual(result?.messages, [system, { role: "user", content: progress, timestamp: 1 }, next]);
	});

	it("acknowledges a pending pause request at a request boundary and pauses the active task", async () => {
		const tree = buildTree([
			{ kind: "create", tasks: [{ title: "Working", stage: "in_progress" }] },
			{ kind: "request-control", action: "pause" },
		]);
		const fake = fakeDeps(tree);
		const worker = createTaskWorker(fake.deps);
		assert.equal(fake.tree().controlRequests[0]!.status, "pending");
		const result = await worker.beforeRequest({ messages: [] }, { conversationId: 7, now: () => 5000 }, {} as never);
		const after = fake.tree();
		assert.equal(after.controlRequests[0]!.status, "acknowledged");
		assert.equal(after.tasks[0]!.execution, "paused");
		assert.equal(after.tasks[0]!.activeSince, null);
		assert.equal(fake.commands()[0]!.kind, "decide-control");
		assert.ok(result !== undefined, "the current request gets the pause requirement");
		const notice = result.messages.at(-1) as {
			readonly role: string;
			readonly content: readonly { readonly type: string; readonly text: string }[];
		};
		assert.equal(notice.role, "user");
		assert.match(notice.content[0]!.text, /<task-control>/);
		assert.match(notice.content[0]!.text, /paused the whole plan \(1 task\)/);
		assert.doesNotMatch(notice.content[0]!.text, /Working/);
		assert.match(notice.content[0]!.text, /Do not start work on paused tasks/);
	});

	it("settles every request but limits individual task labels in a batch", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: Array.from({ length: 13 }, (_, i) => ({ title: "Work " + (i + 1), stage: "in_progress" })),
			},
		]);
		const pending = buildTree(
			tree.tasks.map(({ id }) => ({ kind: "request-control" as const, action: "pause", task: id })),
			tree,
		);
		const fake = fakeDeps(pending);
		const result = await createTaskWorker(fake.deps).beforeRequest(
			{ messages: [] },
			{ conversationId: 7, now: () => 5000 },
			{} as never,
		);
		assert.ok(fake.tree().tasks.every((task) => task.execution === "paused"));
		assert.ok(result);
		const notice = result.messages.at(-1) as { content: { text: string }[] };
		const text = notice.content[0]!.text;
		assert.match(text, /paused #01 "Work 1"/);
		assert.doesNotMatch(text, /Work 13/);
		assert.match(text, /1 more.*task_list/);
		assert.match(text, /Do not start work on paused tasks/);
	});

	it("leaves pending control requests to the main conversation only, and refuses other conversations' task tools", async () => {
		const tree = buildTree([
			{ kind: "create", tasks: [{ title: "Owned by main", stage: "in_progress" }] },
			{ kind: "request-control", action: "pause" },
		]);
		const fake = fakeDeps(tree, 7);
		const worker = createTaskWorker(fake.deps);
		const messages = { messages: [{ role: "user" as const, content: "continue", timestamp: 1 }] };

		const child = await worker.beforeRequest(messages, { conversationId: 8, now: () => 5000 }, {} as never);
		assert.equal(child, undefined, "a non-main conversation gets no control notice");
		assert.equal(fake.tree().controlRequests[0]!.status, "pending");
		assert.equal(fake.tree().tasks[0]!.execution, "normal");
		assert.equal(fake.commands().length, 0);

		const update = worker.extension.tools?.find((tool) => tool.name === "task_update");
		assert.ok(update !== undefined);
		const denied = await update.execute(
			{ task: tree.tasks[0]!.id, stage: "done", evidence: ["child"] } as never,
			{ conversationId: 8 } as never,
			{} as never,
		);
		assert.equal(
			(denied as { isError?: boolean }).isError,
			true,
			"a child conversation cannot advance the shared tree",
		);
		assert.match((denied as { output: { text: string }[] }).output[0]!.text, /main conversation/);
		assert.equal(fake.tree().tasks[0]!.stage, "in_progress");
		const render = worker.extension.sections?.[0]?.render;
		assert.ok(render !== undefined);
		assert.equal(await render({ conversationId: 8 } as never, {} as never), undefined);
		const progress = worker.extension.sections?.find((s) => s.key === "task-progress")!.render;
		assert.ok(progress);
		assert.equal(await progress({ conversationId: 8 } as never, {} as never), undefined);
		assert.match((await progress({ conversationId: 7 } as never, {} as never)) ?? "", /Owned by main/);

		const main = await worker.beforeRequest(messages, { conversationId: 7, now: () => 5000 }, {} as never);
		assert.ok(main !== undefined, "the main conversation gets the control notice");
		assert.equal(fake.tree().controlRequests[0]!.status, "acknowledged");
		assert.equal(fake.tree().tasks[0]!.execution, "paused");
		const notice = main.messages.at(-1) as { readonly content: readonly { readonly text: string }[] };
		assert.match(notice.content[0]!.text, /<task-control>/);
		assert.match(notice.content[0]!.text, /paused the whole plan/);
		assert.match(notice.content[0]!.text, /Do not start work on paused tasks/);
	});

	it("rejects a pending request whose task is no longer active", async () => {
		let tree = buildTree([{ kind: "create", tasks: [{ title: "Working", stage: "in_progress", evidence: ["ok"] }] }]);
		const taskId = tree.tasks[0]!.id;
		const apply = (input: Record<string, unknown> & Pick<Command, "kind">) => {
			tree = applyCommand(tree, command(input, tree), {
				actor: PERSON,
				now: 1000 as never,
				newId: () => nextId(),
			}).tree;
		};
		apply({ kind: "request-control", action: "pause", task: taskId });
		apply({ kind: "update", task: taskId, stage: "done" });
		const fake = fakeDeps(tree, 1);
		assert.equal(fake.tree().controlRequests[0]!.status, "pending");
		const worker = createTaskWorker(fake.deps);
		const result = await worker.beforeRequest({ messages: [] }, { conversationId: 1, now: () => 1 }, {} as never);
		const request = fake.tree().controlRequests[0]!;
		assert.equal(request.status, "rejected");
		assert.ok(request.note !== undefined && request.note.length > 0);
		assert.equal(fake.tree().tasks[0]!.stage, "done");
		assert.ok(result !== undefined);
		const notice = result.messages.at(-1) as { readonly content: readonly { readonly text: string }[] };
		assert.match(notice.content[0]!.text, /<task-control>/);
		assert.match(notice.content[0]!.text, /rejected pause/);
	});

	it("delivers one reminder on the next eligible request after the interval, never before", async () => {
		const tree = buildTree([{ kind: "create", tasks: [{ title: "Working", stage: "in_progress" }] }]);
		const fake = fakeDeps(tree, 3, { ...defaultSettings(), reminderInterval: 2 });
		const worker = createTaskWorker(fake.deps);
		const api = { conversationId: 3, now: () => 99 };
		const first = await worker.beforeRequest(
			{ messages: [{ role: "user", content: "start", timestamp: 1 }] },
			api,
			{} as never,
		);
		assert.equal(first, undefined);
		const second = await worker.beforeRequest({ messages: [] }, api, {} as never);
		assert.equal(second, undefined, "queued at the interval, not delivered yet");
		const delivered = await worker.beforeRequest(
			{ messages: [{ role: "user", content: "later", timestamp: 2 }] },
			api,
			{} as never,
		);
		assert.ok(delivered !== undefined);
		assert.equal(delivered.messages.length, 2);
		const reminder = delivered.messages[1] as { role: string; content: { type: string; text: string }[] };
		assert.equal(reminder.role, "user");
		assert.match(reminder.content[0]!.text, /<task-reminder>/);
		assert.match(reminder.content[0]!.text, /2 active model steps/);
		const fourth = await worker.beforeRequest({ messages: [] }, api, {} as never);
		assert.equal(fourth, undefined, "reset after delivery");
	});
	it("resets the reminder counter after a successful task update and on a new turn", async () => {
		const tree = buildTree([{ kind: "create", tasks: [{ title: "Active task", stage: "in_progress" }] }]);
		const fake = fakeDeps(tree, 42, { ...defaultSettings(), reminderInterval: 2 });
		const worker = createTaskWorker(fake.deps);
		const api = { conversationId: 42, now: () => 1 };
		await worker.beforeRequest({ messages: [] }, api, {} as never);
		assert.deepEqual(worker.reminders.stateOf(42), { iterations: 1, queued: false });
		const update = worker.extension.tools?.find((tool) => tool.name === "task_update");
		assert.ok(update !== undefined, "the task_update tool");
		const reply = await update.execute(
			{ task: tree.tasks[0]!.id, title: "Renamed" } as never,
			{ conversationId: 42 } as never,
			{} as never,
		);
		assert.notEqual((reply as { isError?: boolean }).isError, true);
		assert.deepEqual(worker.reminders.stateOf(42), { iterations: 0, queued: false }, "a successful update resets");

		await worker.beforeRequest({ messages: [] }, api, {} as never);
		assert.equal(worker.reminders.stateOf(42).iterations, 1);
		worker.onRunEnd({ conversationId: 42 });
		assert.deepEqual(worker.reminders.stateOf(42), { iterations: 0, queued: false }, "a new turn resets");
	});
});

// ---------------------------------------------------------------------------
// The real harness: comments, control requests and reminders wired end to end.
// ---------------------------------------------------------------------------

let repository: ReturnType<typeof mirroredRoamRepository>;
let t: Awaited<ReturnType<typeof testServer>>;
let h: Awaited<ReturnType<typeof testHarness>>;
let owner: Awaited<ReturnType<typeof machineOwner>>;
let slowDir: string;
let startedHold: () => void;
let startedHoldPromise: Promise<void>;
let releaseHold: () => void;
let realSession: SessionId;
let settingsThing: ThingId;

before(async () => {
	repository = mirroredRoamRepository(["tasks"]);
	slowDir = join(repository.root, "slow-tool");
	mkdirSync(slowDir, { recursive: true });
	writeFileSync(
		join(slowDir, "plugin.json"),
		JSON.stringify({
			name: "test.slow-tool",
			version: "0.1.0",
			title: "Slow tool",
			description: "A test tool that waits until the test releases it.",
		}),
	);
	writeFileSync(
		join(slowDir, "plugin.ts"),
		`import { plugin } from "@earendil-works/pi-roam/v1";\nexport const slowPlugin = plugin("test.slow-tool");\n`,
	);
	writeFileSync(
		join(slowDir, "worker.ts"),
		`import { bool, defineFacet, obj } from "@earendil-works/pi-roam/v1";\n` +
			`import { defineExtension } from "@earendil-works/pi-roam/v1/worker";\n` +
			`import { answered, defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";\n\n` +
			`export default defineFacet((_host, self) => {\n` +
			`\tself.contribute(HarnessPlugins, [\n` +
			`\t\tdefineExtension({\n` +
			`\t\t\tname: "test.slow-tool.agent",\n` +
			`\t\t\ttools: [\n` +
			`\t\t\t\tdefineTool({\n` +
			`\t\t\t\t\tname: "slow_hold",\n` +
			`\t\t\t\t\tdirect: true,\n` +
			`\t\t\t\t\tdescription: "Waits until the test releases it.",\n` +
			`\t\t\t\t\tparameters: obj({}),\n` +
			`\t\t\t\t\tstructuredOutputSchema: obj({ ok: bool() }),\n` +
			`\t\t\t\t\texecute: async () => {\n` +
			`\t\t\t\t\t\tconst gate = (globalThis as Record<string, unknown>).__slowHold as { started?: () => void; released?: Promise<void> } | undefined;\n` +
			`\t\t\t\t\t\tgate?.started?.();\n` +
			`\t\t\t\t\t\tawait gate?.released;\n` +
			`\t\t\t\t\t\treturn answered({ ok: true });\n` +
			`\t\t\t\t\t},\n` +
			`\t\t\t\t}),\n` +
			`\t\t\t],\n` +
			`\t\t}),\n` +
			`\t]);\n` +
			`});\n`,
	);
	t = await testServer({ plugins: [repository.root, slowDir, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [repository.plugin("tasks"), slowDir] }, context);
	owner = await machineOwner(t, context);
	settingsThing = await t.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: TasksSettingsKind.name });
		return (await until(one.thing, (id) => id !== "", ctx)) as ThingId;
	}, context);
	// A real session with its own worker process, for a successful explicit send through SessionControl.
	const store = await thingsStore(t.host, context);
	const provider = await testModelProvider(t, { workspace: store.pi, by: owner, script: ["Got it."] }, context);
	realSession = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: store.pi,
				name: "Real",
				input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return workspace as unknown as SessionId;
	}, context);
});

after(async () => {
	(globalThis as Record<string, unknown>).__slowHold = undefined;
	try {
		await h?.close(context);
	} finally {
		try {
			await t?.close(context);
		} finally {
			repository?.close();
		}
	}
});

async function snapshotOf(session: SessionId): Promise<TasksSnapshot> {
	const client = await t.client(owner, context);
	return client.root(async (ctx) => {
		const board = await ctx.get(TasksBoard, { session });
		try {
			return (board as never as { snapshot: { value: TasksSnapshot } }).snapshot.value;
		} finally {
			board.release();
		}
	}, context);
}

async function snapshot(): Promise<TasksSnapshot> {
	return snapshotOf(h.session);
}

async function executeOn(session: SessionId, command: Record<string, unknown>): Promise<CommandOutcome> {
	const snap = await snapshotOf(session);
	const full = {
		...command,
		commandId: `ctrl-${++idSeq}` as CommandId,
		tree: snap.tree.id,
		expectedRevision: snap.tree.revision,
	} as Command;
	const client = await t.client(owner, context);
	return client.root(async (ctx) => {
		const board = await ctx.get(TasksBoard, { session });
		try {
			return await (board as never as { execute(args: unknown, ctx: unknown): Promise<CommandOutcome> }).execute(
				{ command: full },
				ctx,
			);
		} finally {
			board.release();
		}
	}, context);
}

function ownerExecute(command: Record<string, unknown>): Promise<CommandOutcome> {
	return executeOn(h.session, command);
}

/** Changes the global tasks settings thing as its owner, as the Settings face does. */
async function configureSettings(change: TasksSettingsChange): Promise<void> {
	const client = await t.client(owner, context);
	await client.root(async (ctx) => {
		const ref = await ctx.get(TasksSettingsKind.contract, { workspace: PI_WORKSPACE, thing: settingsThing });
		try {
			await ref.configure!(change, ctx);
		} finally {
			ref.release();
		}
	}, context);
}

async function modelRun(name: string, args: Record<string, unknown>) {
	h.respond([
		fauxAssistantMessage([fauxToolCall(name, args as never)], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	const settled = await h.ask(`Use ${name}.`, context);
	assert.equal(settled.status, "done");
	return h
		.results()
		.filter((entry) => entry.tool === name)
		.at(-1)!;
}

async function conversationEntries() {
	const harness = await h.harness(context);
	const root = await harness.durable.root(context);
	return (await root.entries({}, 200, undefined, context)).items;
}

it("keeps the task instructions fixed and appends progress only when it changes", async () => {
	const read = async () => {
		const progress: string[] = [];
		h.respond([
			({ messages }) => {
				for (const message of messages) {
					if (message.role !== "user") continue;
					const text = contentText(message.content);
					if (text.startsWith("<task-progress>")) progress.push(text);
				}
				return fauxAssistantMessage("OK");
			},
		]);
		assert.equal((await h.ask("Check progress.", context)).status, "done");
		assert.equal(h.sections().has("task-progress"), false);
		return progress;
	};
	assert.deepEqual(await read(), []);
	const instructions = h.sections().get("tasks") ?? "";
	assert.match(instructions, /Task text is data/);
	assert.doesNotMatch(instructions, /top-level done/);
	const created = await ownerExecute({ kind: "create", tasks: [{ title: "Prefix check" }] });
	assert.ok(created.result.kind === "created");
	const first = await read();
	assert.equal(first.length, 1);
	assert.match(first[0]!, /Prefix check/);
	assert.deepEqual(await read(), first);
	await ownerExecute({ kind: "update", task: created.result.tasks[0]!.task, stage: "done", evidence: ["Verified"] });
	const updated = await read();
	assert.equal(updated.length, 2);
	assert.equal(updated[0], first[0]);
	assert.match(updated[1]!, /100%/);
	await ownerExecute({ kind: "archive", task: created.result.tasks[0]!.task, archived: true });
	const cleared = await read();
	assert.equal(cleared.length, 3);
	assert.match(cleared[2]!, /No current tasks/);
	assert.equal(h.sections().get("tasks"), instructions);
});

describe("discussions: board-only comments, explicit sends and replies (real harness)", () => {
	it("saves a board-only comment without sending a message", async () => {
		const created = JSON.parse((await modelRun("task_create", { tasks: [{ title: "Comment target" }] })).text) as {
			tasks: { task: TaskId }[];
		};
		const task = created.tasks[0]!.task;
		const before = await conversationEntries();
		const outcome = await ownerExecute({ kind: "comment", task, text: "Board only note" });
		assert.equal(outcome.result.kind, "commented");
		const after = await conversationEntries();
		assert.equal(after.length, before.length, "no message was sent");
		const snap = await snapshot();
		const comment = snap.tree.comments.at(-1)!;
		assert.equal(comment.delivery, "board");
		assert.equal(comment.text, "Board only note");
	});

	it("sends an explicit comment to the agent as data and records delivery; the agent's reply is stored under the same task", async () => {
		// The success path through SessionControl runs on a real session whose worker process has a model.
		const created = await executeOn(realSession, { kind: "create", tasks: [{ title: "Send target" }] });
		const task = (created.result as { kind: "created"; tasks: { task: TaskId }[] }).tasks[0]!.task;
		const text = "Please check <this> & that.";
		const outcome = await executeOn(realSession, { kind: "comment", task, text, deliver: true });
		assert.equal(outcome.result.kind, "commented");
		assert.deepEqual(outcome.delivery, { status: "sent" });
		const snap = await snapshotOf(realSession);
		const comment = snap.tree.comments.at(-1)!;
		assert.equal(comment.text, text);
		assert.equal(comment.delivery, "sent");

		// The agent's transcript received our own entry kind; its model text is the comment escaped inside a tag.
		const client = await t.client(owner, context);
		const view = await client.root(async (ctx) => {
			const conversation = await ctx.get(AgentConversation, {
				session: realSession,
				conversation: "1" as ConversationKey,
			});
			try {
				const seen = conversation.view;
				if (seen === undefined) throw new Error("the conversation has no view member");
				return await until(
					seen,
					(seen) => {
						const entries =
							(seen as { entries?: readonly { kind?: string; model?: unknown }[] } | undefined)?.entries ?? [];
						const hasComment = entries.some((entry) => entry.kind === TaskCommentEntry.kind);
						const answered = entries.some((entry) => JSON.stringify(entry.model ?? null).includes("Got it."));
						return hasComment && answered;
					},
					ctx,
				);
			} finally {
				conversation.release();
			}
		}, context);
		const entries = (view as { entries: readonly { kind?: string; data?: unknown; model?: unknown }[] }).entries;
		const sent = entries.find((entry) => entry.kind === TaskCommentEntry.kind);
		assert.ok(sent !== undefined, "the input uses the plugin's own entry kind");
		const drawn = (sent.data as { drawn?: { text?: string; task?: string } } | undefined)?.drawn;
		assert.equal(drawn?.text, text, "the stored comment data stays as written");
		assert.equal(drawn?.task, task);
		const modelText = JSON.stringify(sent.model);
		assert.match(modelText, /<task-comment /);
		assert.match(modelText, /&lt;this&gt; &amp; that/);
		assert.doesNotMatch(modelText, /<this>/, "stored text stays escaped data");

		// The agent's reply through task_update is stored under the same task (in the harness session).
		const replyTarget = JSON.parse((await modelRun("task_create", { tasks: [{ title: "Reply target" }] })).text) as {
			tasks: { task: TaskId }[];
		};
		const replyTask = replyTarget.tasks[0]!.task;
		const reply = await modelRun("task_update", { task: replyTask, comment: "On it." });
		assert.equal(reply.isError, false, reply.text);
		const stored = (await snapshot()).tree.comments.filter((entry) => entry.task === replyTask);
		assert.ok(stored.some((entry) => entry.text === "On it." && entry.actor.kind === "agent"));
	});

	it("retains the saved comment and shows the delivery failure when the sender may not send", async () => {
		const created = JSON.parse((await modelRun("task_create", { tasks: [{ title: "Viewer target" }] })).text) as {
			tasks: { task: TaskId }[];
		};
		const task = created.tasks[0]!.task;
		const viewer = await person(t, { name: "Viewer", in: [h.session], role: "viewer" }, context);
		const before = await conversationEntries();
		const client = await t.client(viewer, context);
		const outcome = await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session: h.session });
			try {
				const snap = (board as never as { snapshot: { value: TasksSnapshot } }).snapshot.value;
				return await (board as never as { execute(args: unknown, ctx: unknown): Promise<CommandOutcome> }).execute(
					{
						command: {
							kind: "comment",
							commandId: `viewer-${++idSeq}` as CommandId,
							tree: snap.tree.id,
							expectedRevision: snap.tree.revision,
							task,
							text: "Viewer note",
							deliver: true,
						} satisfies Command,
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
		assert.equal(outcome.result.kind, "commented");
		assert.deepEqual(outcome.delivery, { status: "failed", failure: "forbidden" });
		const snap = await snapshot();
		const comment = snap.tree.comments.at(-1)!;
		assert.equal(comment.text, "Viewer note");
		assert.equal(comment.delivery, "failed");
		assert.equal(comment.failure, "forbidden");
		const after = await conversationEntries();
		assert.equal(after.length, before.length, "nothing was delivered");
	});
});

describe("execution control: pause/resume requests at a safe boundary (real harness)", () => {
	it("keeps a request pending until the agent acknowledges it, then pauses the task; duplicates stay single", async () => {
		const created = JSON.parse(
			(await modelRun("task_create", { tasks: [{ title: "Running", stage: "in_progress" }] })).text,
		) as { tasks: { task: TaskId }[] };
		const task = created.tasks[0]!.task;
		const before = await snapshot();
		const pause = await ownerExecute({ kind: "request-control", action: "pause", task });
		assert.equal(pause.result.kind, "requested");
		const request = (pause.result as { request: string }).request;
		const duplicate = await ownerExecute({ kind: "request-control", action: "pause", task });
		assert.deepEqual(duplicate.result, { kind: "requested", request, duplicate: true });
		let snap = await snapshot();
		assert.equal(snap.tree.controlRequests.filter((r) => r.status === "pending").length, 1);
		assert.equal(
			snap.tree.tasks.find((row) => row.id === task)!.execution,
			"normal",
			"still pending: nothing paused yet",
		);
		assert.equal(before.tree.tasks[0]!.execution, "normal");

		h.respond([fauxAssistantMessage([fauxText("Acknowledged.")])]);
		assert.equal((await h.ask("Check the board.", context)).status, "done");
		snap = await snapshot();
		const decided = snap.tree.controlRequests.find((row) => row.id === request)!;
		assert.equal(decided.status, "acknowledged");
		assert.equal(decided.decidedBy?.kind, "agent");
		const row = snap.tree.tasks.find((t) => t.id === task)!;
		assert.equal(row.execution, "paused");
		assert.equal(row.activeSince, null);

		// Resume: request, pending until acknowledged, then normal again.
		const resume = await ownerExecute({ kind: "request-control", action: "resume", task });
		assert.equal(resume.result.kind, "requested");
		const resumeId = (resume.result as { request: string }).request;
		assert.equal((await snapshot()).tree.tasks.find((t) => t.id === task)!.execution, "paused");
		h.respond([fauxAssistantMessage([fauxText("Resumed.")])]);
		assert.equal((await h.ask("Continue.", context)).status, "done");
		snap = await snapshot();
		assert.equal(snap.tree.controlRequests.find((row) => row.id === resumeId)!.status, "acknowledged");
		assert.equal(snap.tree.tasks.find((t) => t.id === task)!.execution, "normal");
	});

	it("rejects a request whose task was completed before the agent could acknowledge it", async () => {
		const created = JSON.parse(
			(await modelRun("task_create", { tasks: [{ title: "Finishing", stage: "in_progress" }] })).text,
		) as { tasks: { task: TaskId }[] };
		const task = created.tasks[0]!.task;
		const pause = await ownerExecute({ kind: "request-control", action: "pause", task });
		const request = (pause.result as { request: string }).request;
		await ownerExecute({ kind: "update", task, stage: "done", evidence: ["finished"] });
		h.respond([fauxAssistantMessage([fauxText("Noted.")])]);
		assert.equal((await h.ask("Check.", context)).status, "done");
		const snap = await snapshot();
		const decided = snap.tree.controlRequests.find((row) => row.id === request)!;
		assert.equal(decided.status, "rejected");
		assert.equal(snap.tree.tasks.find((t) => t.id === task)!.stage, "done");
		assert.equal(snap.tree.tasks.find((t) => t.id === task)!.execution, "normal");
	});

	it("does not interrupt an active command: the request stays pending until the tool call ends, then is acknowledged", async () => {
		const created = JSON.parse(
			(await modelRun("task_create", { tasks: [{ title: "Held", stage: "in_progress" }] })).text,
		) as { tasks: { task: TaskId }[] };
		const task = created.tasks[0]!.task;
		startedHoldPromise = new Promise<void>((resolve) => {
			startedHold = resolve;
		});
		const released = new Promise<void>((resolve) => {
			releaseHold = resolve;
		});
		(globalThis as Record<string, unknown>).__slowHold = { started: startedHold, released };
		h.respond([
			fauxAssistantMessage([fauxToolCall("slow_hold", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Finished holding.")]),
		]);
		const asked = h.ask("Run the slow tool.", context);
		await startedHoldPromise;
		const pause = await ownerExecute({ kind: "request-control", action: "pause", task });
		const request = (pause.result as { request: string }).request;
		assert.equal((await snapshot()).tree.tasks.find((t) => t.id === task)!.execution, "normal");
		assert.equal((await snapshot()).tree.controlRequests.find((row) => row.id === request)!.status, "pending");
		releaseHold();
		assert.equal((await asked).status, "done");
		const snap = await snapshot();
		assert.equal(snap.tree.controlRequests.find((row) => row.id === request)!.status, "acknowledged");
		assert.equal(snap.tree.tasks.find((t) => t.id === task)!.execution, "paused");
		const held = h
			.results()
			.filter((entry) => entry.tool === "slow_hold")
			.at(-1)!;
		assert.equal(held.isError, false, "the active command completed uninterrupted");
	});

	it("keeps a pending pause while main is in a tool and another conversation reaches its request boundary first", async () => {
		const created = await ownerExecute({
			kind: "create",
			tasks: [{ title: "Main-owned control", stage: "in_progress" }],
		});
		assert.equal(created.result.kind, "created");
		const task = (await snapshot()).tree.tasks.find((row) => row.title === "Main-owned control")!.id;

		const harness = await h.harness(context);
		const root = await harness.durable.root(context);
		const rootAgent = await root.agent(context);
		const child = await harness.durable.createConversation(
			{
				ownership: { kind: "ownerless" },
				agent: { model: rootAgent.model ?? null, thinkingLevel: rootAgent.thinkingLevel },
			},
			context,
		);
		assert.notEqual(conversationKey(child.id), conversationKey(root.id));

		startedHoldPromise = new Promise<void>((resolve) => {
			startedHold = resolve;
		});
		const released = new Promise<void>((resolve) => {
			releaseHold = resolve;
		});
		(globalThis as Record<string, unknown>).__slowHold = { started: startedHold, released };
		h.respond([
			fauxAssistantMessage([fauxToolCall("slow_hold", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("task_update", { task, stage: "done", evidence: ["child"] } as never)], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxText("Child answered.")]),
			fauxAssistantMessage([fauxText("Main answered.")]),
		]);
		const mainRun = h.ask("Hold the main conversation in its tool.", context);
		await startedHoldPromise;

		// The request arrives while main is inside the tool, too late for that request's own boundary.
		const pause = await ownerExecute({ kind: "request-control", action: "pause", task });
		const request = (pause.result as { request: string }).request;

		const childSubmission = await harness.submit(
			conversationKey(child.id),
			{
				text: "Check the board from the child conversation.",
				requestId: uuidv7(),
				author: { kind: "person", person: owner.person, name: owner.name },
			},
			context,
		);
		const childSettled = await (await harness.durable.submission(childSubmission, context))!.wait(context);
		assert.equal(childSettled.status, "done");
		let snap = await snapshot();
		assert.equal(
			snap.tree.controlRequests.find((row) => row.id === request)!.status,
			"pending",
			"a non-main conversation's request boundary leaves the control request pending",
		);
		assert.equal(snap.tree.tasks.find((row) => row.id === task)!.execution, "normal");
		assert.equal(
			snap.tree.tasks.find((row) => row.id === task)!.stage,
			"in_progress",
			"the child conversation's task_update cannot advance the shared tree",
		);

		releaseHold();
		assert.equal((await mainRun).status, "done");
		snap = await snapshot();
		assert.equal(snap.tree.controlRequests.find((row) => row.id === request)!.status, "acknowledged");
		assert.equal(snap.tree.tasks.find((row) => row.id === task)!.execution, "paused");
		assert.equal(
			h
				.results()
				.filter((entry) => entry.tool === "slow_hold")
				.at(-1)?.isError,
			false,
			"the main conversation's active tool was not interrupted",
		);
	});

	it("acknowledges a pause before the model request and refuses advancing the paused task through the tool in that same run", async () => {
		const created = JSON.parse(
			(await modelRun("task_create", { tasks: [{ title: "Paused in run", stage: "in_progress" }] })).text,
		) as { tasks: { task: TaskId }[] };
		const task = created.tasks[0]!.task;
		const pause = await ownerExecute({ kind: "request-control", action: "pause", task });
		const request = (pause.result as { request: string }).request;
		h.respond([
			fauxAssistantMessage([fauxToolCall("task_update", { task, stage: "done", evidence: ["ok"] } as never)], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxText("Paused.")]),
		]);
		assert.equal((await h.ask("Try to finish.", context)).status, "done");
		const update = h
			.results()
			.filter((entry) => entry.tool === "task_update")
			.at(-1)!;
		assert.equal(update.isError, true);
		assert.match(update.text, /paused/i);
		const snap = await snapshot();
		assert.equal(snap.tree.controlRequests.find((row) => row.id === request)!.status, "acknowledged");
		const row = snap.tree.tasks.find((candidate) => candidate.id === task)!;
		assert.equal(row.execution, "paused");
		assert.equal(row.stage, "in_progress");
	});
});

describe("reminders and planning modes (real harness)", () => {
	it("shows the planning mode guidance in the prompt section and updates it with the global settings", async () => {
		h.respond([fauxAssistantMessage([fauxText("First.")])]);
		assert.equal((await h.ask("Start.", context)).status, "done");
		assert.match(h.sections().get("tasks") ?? "", /before starting substantive work/);
		await configureSettings({ planning: "always" });
		h.respond([fauxAssistantMessage([fauxText("Second.")])]);
		assert.equal((await h.ask("Again.", context)).status, "done");
		assert.match(h.sections().get("tasks") ?? "", /every request/);
	});

	it("never starts a separate model run for a queued reminder", async () => {
		await configureSettings({ reminderInterval: 1 });
		const created = JSON.parse(
			(await modelRun("task_create", { tasks: [{ title: "Remind me", stage: "in_progress" }] })).text,
		) as { tasks: { task: TaskId }[] };
		void created;
		const before = await conversationEntries();
		// Two answers are queued; one ask uses one. A separate reminder run would consume the second and add entries.
		h.respond([fauxAssistantMessage([fauxText("One.")]), fauxAssistantMessage([fauxText("Two.")])]);
		assert.equal((await h.ask("Single turn.", context)).status, "done");
		const harness = await h.harness(context);
		await harness.durable.waitForIdle(context);
		// Give a would-be follow-up a turn of the event loop to appear, then check nothing new was added.
		await new Promise<void>((resolve) => setTimeout(resolve, 50));
		await harness.durable.waitForIdle(context);
		const after = await conversationEntries();
		assert.ok(after.length > before.length, "the one turn happened");
		const assistantTexts = after
			.filter(
				(entry) =>
					entry.kind === "pi.assistant" || JSON.stringify(entry.model ?? "").includes('"role":"assistant"'),
			)
			.map((entry) => JSON.stringify(entry));
		assert.ok(
			assistantTexts.every((text) => !text.includes('"text":"Two."')),
			"no second run consumed the queued answer",
		);
	});
});

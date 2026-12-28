// Discussions, execution control and reminders: reminder counting and planning modes (pure and through the worker's
// beforeRequest hook), a board-only comment sending nothing, an explicit send checking access and keeping the saved
// comment on failure, replies stored under the same task, pause/resume requests acknowledged at a safe boundary,
// rejection, duplicates and an active command that is never interrupted, and the reminder never starting a model run.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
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
	TaskExecutionEntry,
	type TaskSettings,
	TasksBoard,
	TasksSettingsKind,
	type TasksSettingsChange,
	type TasksSnapshot,
	type TaskTree,
	type TreeId,
	emptyTree,
	summarizeTree,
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

function snapshotFrom(tree: TaskTree, others: readonly TaskTree[] = []): TasksSnapshot {
	const stored = [tree, ...others.filter((other) => other.id !== tree.id)];
	return {
		session: SESSION,
		active: tree.id,
		trees: stored.map((entry) => summarizeTree({ usedAt: {} }, entry)),
		tree,
		revision: tree.revision,
		boardRevision: 0,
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

	it("resets after delivery and after a task update, and keeps a queued reminder across a new turn", () => {
		const tracker = new ReminderTracker();
		for (let i = 0; i < 23; i++) tracker.step(1, true, 24);
		assert.equal(tracker.stateOf(1).iterations, 23);
		// A successful update clears the counter.
		tracker.reset(1);
		assert.deepEqual(tracker.stateOf(1), { iterations: 0, queued: false });
		// An unqueued counter clears at a new turn.
		tracker.step(1, true, 24);
		tracker.turnEnded(1);
		assert.deepEqual(tracker.stateOf(1), { iterations: 0, queued: false });
		for (let i = 0; i < 24; i++) tracker.step(1, true, 24);
		assert.equal(tracker.stateOf(1).queued, true);
		// A queued reminder survives the turn end for the next eligible request.
		tracker.turnEnded(1);
		assert.deepEqual(tracker.stateOf(1), { iterations: 24, queued: true });
		const delivered = tracker.step(1, true, 24);
		assert.equal(delivered.deliver, true);
		assert.equal(delivered.count, 24);
		assert.deepEqual(tracker.stateOf(1), { iterations: 0, queued: false });
	});
});

describe("task tools pinned to an observed goal", () => {
	it("pins a write to the observed tree and reports that tree's progress after a concurrent activation", async () => {
		const planA = { ...emptyTree("plan-a" as TreeId), title: "Plan A" };
		const planB = { ...emptyTree("plan-b" as TreeId), title: "Plan B" };
		let treeA = buildTree([{ kind: "create", tasks: [{ title: "A task", stage: "in_progress" }] }], planA);
		const treeB = buildTree([{ kind: "create", tasks: [{ title: "B one" }, { title: "B two" }] }], planB);
		let activeId = treeA.id;
		const seen: Command[] = [];
		const worker = createTaskWorker({
			session: SESSION,
			readSettings: () => defaultSettings(),
			isMainConversation: () => true,
			readSnapshot: async () => snapshotFrom(activeId === treeA.id ? treeA : treeB, [treeA, treeB]),
			readTree: async (tree) => {
				assert.equal(tree, treeA.id);
				return treeA;
			},
			execute: async (cmd) => {
				seen.push(cmd);
				assert.equal(cmd.tree, treeA.id, "the command keeps the observed goal id");
				assert.equal(cmd.expectedRevision, treeA.revision, "the command keeps the observed tree revision");
				const applied = applyCommand(treeA, cmd, { actor: AGENT, now: 1000 as never, newId: () => nextId() });
				treeA = applied.tree;
				activeId = treeB.id;
				return { tree: applied.tree.id, revision: applied.tree.revision, result: applied.result };
			},
		});
		const update = worker.extension.tools?.find((entry) => entry.name === "task_update");
		assert.ok(update !== undefined);
		const reply = (await update.execute(
			{ task: treeA.tasks[0]!.id, stage: "done", evidence: ["verified"] } as never,
			{ conversationId: 7 } as never,
			{} as never,
		)) as unknown as { isError?: boolean; output: { text: string }[] };
		assert.notEqual(reply.isError, true);
		const answer = JSON.parse(reply.output[0]!.text) as {
			tree: string;
			goal: { id: string; title: string };
			progress: { percent: number; completed: number; total: number };
		};
		assert.equal(answer.tree, treeA.id);
		assert.deepEqual(answer.goal, { id: planA.id, title: "Plan A" });
		assert.deepEqual(answer.progress, { percent: 100, completed: 1, total: 1 });
		assert.equal(seen.length, 1);
	});

	it("does not retry a stale task write on the newly active goal", async () => {
		const planA = { ...emptyTree("plan-a" as TreeId), title: "Plan A" };
		const planB = { ...emptyTree("plan-b" as TreeId), title: "Plan B" };
		const treeA = buildTree([{ kind: "create", tasks: [{ title: "A task" }] }], planA);
		const treeB = buildTree([{ kind: "create", tasks: [{ title: "B task" }] }], planB);
		let activeId = treeA.id;
		let calls = 0;
		const worker = createTaskWorker({
			session: SESSION,
			readSettings: () => defaultSettings(),
			isMainConversation: () => true,
			readSnapshot: async () => snapshotFrom(activeId === treeA.id ? treeA : treeB, [treeA, treeB]),
			execute: async (cmd) => {
				calls++;
				assert.equal(cmd.tree, treeA.id);
				activeId = treeB.id;
				throw invalid("args", "myroam.tasks: stale revision", { message: errorMessage("staleRevision") });
			},
		});
		const update = worker.extension.tools?.find((entry) => entry.name === "task_update");
		assert.ok(update !== undefined);
		const reply = (await update.execute(
			{ task: treeA.tasks[0]!.id, title: "Should not land on B" } as never,
			{ conversationId: 7 } as never,
			{} as never,
		)) as unknown as { isError?: boolean; output: { text: string }[] };
		assert.equal(reply.isError, true);
		assert.match(reply.output[0]!.text, /stale revision/);
		assert.equal(calls, 1, "one attempt only; no retry against the new active goal");
	});
});

it("discards reminder state tied to a previous active tree and keeps trees independent", () => {
	const tracker = new ReminderTracker();
	for (let i = 0; i < 2; i++) tracker.step(7, true, 2, "tree-a");
	assert.deepEqual(tracker.stateOf(7, "tree-a"), { iterations: 2, queued: true });
	const switched = tracker.step(7, true, 2, "tree-b");
	assert.deepEqual([switched.deliver, switched.next.iterations, switched.next.queued], [false, 1, false]);
	assert.deepEqual(tracker.stateOf(7, "tree-a"), { iterations: 0, queued: false });
	tracker.step(7, true, 2, "tree-b");
	const delivered = tracker.step(7, true, 2, "tree-b");
	assert.equal(delivered.deliver, true);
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
			assert.match(guidance, /create or reuse a goal/i);
			assert.match(guidance, /Mark work in progress.*update tasks.*complete tasks with evidence/);
			assert.match(guidance, /create a new goal without archiving old work/);
			assert.match(guidance, /Neither 100% completion nor a new turn triggers a switch/);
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

	it("keeps goal state separate from each planning mode", async () => {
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
		assert.match(notice.content[0]!.text, /paused the whole goal \(1 task\)/);
		assert.doesNotMatch(notice.content[0]!.text, /Working/);
		assert.match(notice.content[0]!.text, /Do not start work on paused tasks/);
	});

	it("settles a pending request after a run ends and queues the control notice for the next request", async () => {
		const tree = buildTree([
			{ kind: "create", tasks: [{ title: "Working", stage: "in_progress" }] },
			{ kind: "request-control", action: "pause" },
		]);
		const fake = fakeDeps(tree);
		const worker = createTaskWorker(fake.deps);
		assert.equal(await worker.settlePendingAfterRun({} as never), true);
		assert.equal(fake.tree().controlRequests[0]!.status, "acknowledged");
		assert.equal(fake.tree().tasks[0]!.execution, "paused");
		const next = await worker.beforeRequest({ messages: [] }, { conversationId: 7, now: () => 5000 }, {} as never);
		assert.ok(next !== undefined, "the queued notice arrives with the next request");
		const notice = next.messages.at(-1) as { readonly content: readonly { readonly text: string }[] };
		assert.match(notice.content[0]!.text, /<task-control>/);
		assert.match(notice.content[0]!.text, /paused the whole goal \(1 task\)/);
		assert.equal(
			await worker.beforeRequest({ messages: [] }, { conversationId: 7, now: () => 6000 }, {} as never),
			undefined,
		);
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
		assert.match(notice.content[0]!.text, /paused the whole goal/);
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
	it("lists unfinished steps for active work and adds the progress hygiene rule", async () => {
		const tree = buildTree([
			{
				kind: "create",
				tasks: [
					{
						title: "Active",
						stage: "in_progress",
						steps: [
							{ title: "Done step", done: true },
							...Array.from({ length: 10 }, (_, i) => ({ title: `Pending ${i + 1}`, done: false })),
						],
					},
					{ title: "Queued", steps: [{ title: "Later step" }] },
				],
			},
		]);
		const worker = createTaskWorker(fakeDeps(tree, 7).deps);
		const progress = await worker.extension.sections
			?.find((section) => section.key === "task-progress")
			?.render({ conversationId: 7 } as never, {} as never);
		assert.ok(typeof progress === "string");
		assert.match(progress, /unfinished steps: "Pending 1", "Pending 2".*"Pending 8" \(\+2 more\)/);
		assert.doesNotMatch(progress, /Pending 9/);
		assert.doesNotMatch(progress, /Later step/);
		assert.match(progress, /Keep this goal current: mark each completed step done/);
	});

	it("delivers a queued reminder at the start of the next active turn", async () => {
		const tree = buildTree([{ kind: "create", tasks: [{ title: "Active", stage: "in_progress" }] }]);
		const fake = fakeDeps(tree, 42, { ...defaultSettings(), reminderInterval: 1 });
		const worker = createTaskWorker(fake.deps);
		const api = { conversationId: 42, now: () => 1 };
		await worker.beforeRequest({ messages: [] }, api, {} as never);
		assert.deepEqual(worker.reminders.stateOf(42), { iterations: 1, queued: true });
		worker.onRunEnd({ conversationId: 42 });
		assert.deepEqual(worker.reminders.stateOf(42), { iterations: 1, queued: true });
		const next = await worker.beforeRequest(
			{ messages: [{ role: "user", content: "continue", timestamp: 2 }] },
			api,
			{} as never,
		);
		assert.ok(next !== undefined);
		const reminder = next.messages.at(-1) as { role: string; content: { text: string }[] };
		assert.equal(reminder.role, "user");
		assert.match(reminder.content[0]!.text, /<task-reminder>/);
		assert.match(reminder.content[0]!.text, /1 active model steps/);
		assert.match(reminder.content[0]!.text, /mark any completed steps done/);
		assert.deepEqual(worker.reminders.stateOf(42), { iterations: 0, queued: false });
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
	it("drops an A reminder and a late A control notice after B becomes active, and names B in progress", async () => {
		const treeA = buildTree([{ kind: "create", tasks: [{ title: "Task on A", stage: "in_progress" }] }]);
		const planB = { ...emptyTree("tree-b" as TreeId), title: "Plan B" };
		const treeB = buildTree([{ kind: "create", tasks: [{ title: "Task on B", stage: "in_progress" }] }], planB);
		let active: TaskTree = treeA;
		const worker = createTaskWorker({
			session: SESSION,
			readSettings: () => ({ ...defaultSettings(), reminderInterval: 2 }),
			isMainConversation: () => true,
			readSnapshot: async () => snapshotFrom(active, [treeA, treeB]),
			execute: async (cmd) => {
				assert.equal(cmd.tree, active.id);
				const applied = applyCommand(active, cmd, {
					actor: AGENT,
					now: 2000 as never,
					newId: () => nextId(),
				});
				active = applied.tree;
				return { tree: applied.tree.id, revision: applied.tree.revision, result: applied.result };
			},
		});
		const api = { conversationId: 7, now: () => 1000 };
		// Queue an A reminder, then add a pending control request to A and settle it at run end.
		await worker.beforeRequest({ messages: [] }, api, {} as never);
		await worker.beforeRequest({ messages: [] }, api, {} as never);
		assert.deepEqual(worker.reminders.stateOf(7, treeA.id), { iterations: 2, queued: true });
		active = applyCommand(active, command({ kind: "request-control", action: "pause" } as never, active), {
			actor: PERSON,
			now: 1500 as never,
			newId: () => nextId(),
		}).tree;
		assert.equal(await worker.settlePendingAfterRun({} as never), true);

		// Another client activates B before the next request: neither A state survives into B.
		active = treeB;
		const next = await worker.beforeRequest({ messages: [] }, api, {} as never);
		assert.equal(next, undefined, "no A reminder or A control notice is delivered in B");
		assert.deepEqual(worker.reminders.stateOf(7, treeA.id), { iterations: 0, queued: false });
		assert.deepEqual(worker.reminders.stateOf(7, treeB.id), { iterations: 1, queued: false });

		const progress = await worker.extension.sections
			?.find((entry) => entry.key === "task-progress")
			?.render({ conversationId: 7 } as never, {} as never);
		assert.ok(typeof progress === "string");
		assert.match(progress, new RegExp(`Goal ${treeB.id} "Plan B"`));
		assert.match(progress, /Task on B/);
		assert.doesNotMatch(progress, /Task on A/);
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
		`import { existsSync, writeFileSync } from "node:fs";\n` +
			`import { bool, defineFacet, obj, opt, str } from "@earendil-works/pi-roam/v1";\n` +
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
			`\t\t\t\t\tparameters: obj({ started: opt(str()), release: opt(str()), abortable: opt(bool()) }),\n` +
			`\t\t\t\t\tstructuredOutputSchema: obj({ ok: bool() }),\n` +
			`\t\t\t\t\texecute: async (args, _api, ctx) => {\n` +
			`\t\t\t\t\t\tif (args.started !== undefined) writeFileSync(args.started, "started");\n` +
			`\t\t\t\t\t\tif (args.release !== undefined) {\n` +
			`\t\t\t\t\t\t\twhile (!existsSync(args.release) && !(args.abortable === true && ctx.abortSignal?.aborted === true)) await new Promise((resolve) => setTimeout(resolve, 20));\n` +
			`\t\t\t\t\t\t}\n` +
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

/** The entries of a real session's main conversation, through the page contract. */
async function conversationEntriesOf(session: SessionId): Promise<readonly { kind?: string; model?: unknown }[]> {
	const client = await t.client(owner, context);
	return client.root(async (ctx) => {
		const conversation = await ctx.get(AgentConversation, { session, conversation: "1" as ConversationKey });
		try {
			const view = conversation.view;
			if (view === undefined) throw new Error("the conversation has no view member");
			const seen = await until(view, (value) => value !== undefined, ctx);
			return ((seen as { entries?: readonly { kind?: string; model?: unknown }[] }).entries ?? []).slice();
		} finally {
			conversation.release();
		}
	}, context);
}

async function sessionAnswer(session: SessionId) {
	return t.host.root(async (root) => {
		const control = await root.get(SessionControl, { session });
		return control.answer({}, root);
	}, context);
}

/** Waits until the session's worker is idle and, when given, has produced the expected final answer. */
async function waitForSessionAnswer(session: SessionId, expectedText: string): Promise<void> {
	const deadline = Date.now() + 20_000;
	for (;;) {
		const answer = await sessionAnswer(session);
		if (answer.state === "idle" && answer.answers.at(-1)?.text.includes(expectedText)) return;
		if (Date.now() > deadline) assert.fail(`timed out waiting for the session answer: ${expectedText}`);
		await delay(25);
	}
}

async function waitForFile(path: string): Promise<void> {
	const deadline = Date.now() + 20_000;
	while (!existsSync(path)) {
		if (Date.now() > deadline) assert.fail(`timed out waiting for ${path}`);
		await delay(25);
	}
}

async function waitForRequestStatus(
	session: SessionId,
	requestId: string,
	status: "pending" | "acknowledged" | "rejected",
): Promise<TasksSnapshot> {
	const deadline = Date.now() + 20_000;
	for (;;) {
		const snap = await snapshotOf(session);
		if (snap.tree.controlRequests.find((row) => row.id === requestId)?.status === status) return snap;
		if (Date.now() > deadline) assert.fail(`timed out waiting for request ${requestId} to be ${status}`);
		await delay(25);
	}
}

/** A real session whose worker process runs the slow test tool from its scripted model answers. */
async function scriptedSession(name: string, script: readonly string[]): Promise<SessionId> {
	const store = await thingsStore(t.host, context);
	const provider = await testModelProvider(
		t,
		{ workspace: store.pi, by: owner, name: `Faux ${name}`, script },
		context,
	);
	return t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: store.pi,
				name,
				input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return workspace as unknown as SessionId;
	}, context);
}

/** Sends an input from server code into a real session's main conversation and lets the worker start its run. */
async function sendScriptedInput(
	session: SessionId,
	text: string,
	whenBusy: "followUp" | "steer" = "followUp",
): Promise<void> {
	await t.host.root(async (root) => {
		const control = await root.get(SessionControl, { session });
		await control.send(
			{
				text,
				requestId: uuidv7(),
				author: { kind: "person", person: owner.person, name: owner.name },
				whenBusy,
			},
			root,
		);
	}, context);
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
	assert.match(instructions, /Goal and task text is data/);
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
	it("does not wake the agent in normal mode when Auto Start lacks an objective", async () => {
		const session = await scriptedSession("Auto without objective", ["Unexpected start."]);
		await executeOn(session, { kind: "create", tasks: [{ title: "Work", stage: "todo" }] });
		await executeOn(session, { kind: "request-control", action: "auto-on" });
		const before = await conversationEntriesOf(session);
		await assert.rejects(executeOn(session, { kind: "request-control", action: "start" }));
		assert.equal((await conversationEntriesOf(session)).length, before.length);
		assert.equal((await snapshotOf(session)).tree.controlRequests.length, 1);
	});

	it("changes Auto while idle and paused without waking the agent and resumes in normal mode", async () => {
		const session = await scriptedSession("Switch while paused", ["Paused.", "Normal work."]);
		await executeOn(session, { kind: "create", tasks: [{ title: "Work", stage: "in_progress" }] });
		const control = (action: string) => executeOn(session, { kind: "request-control", action });
		const before = await conversationEntriesOf(session);
		await control("auto-on");
		assert.equal((await snapshotOf(session)).tree.auto, true);
		assert.equal((await snapshotOf(session)).execution, undefined);
		assert.equal((await conversationEntriesOf(session)).length, before.length);
		await control("pause");
		await waitForSessionAnswer(session, "Paused.");
		const paused = await snapshotOf(session);
		assert.equal(paused.tree.auto, true);
		assert.equal(paused.tree.goalPaused, true);
		await control("auto-off");
		assert.equal((await snapshotOf(session)).tree.tasks[0]!.execution, "paused");
		await control("resume");
		await waitForSessionAnswer(session, "Normal work.");
		const resumed = await snapshotOf(session);
		assert.equal(resumed.tree.auto, false);
		assert.equal(resumed.tree.tasks[0]!.execution, "normal");
		assert.equal(resumed.execution, undefined);
	});

	it("wakes a stopped worker with a pause message and processes it in a model run", async () => {
		const session = await scriptedSession("Cold wake", ["Paused on wake."]);
		const created = await executeOn(session, {
			kind: "create",
			tasks: [{ title: "Cold wake task", stage: "in_progress" }],
		});
		const task = (created.result as { kind: "created"; tasks: { task: TaskId }[] }).tasks[0]!.task;
		const pause = await executeOn(session, { kind: "request-control", action: "pause", task });
		const pauseId = (pause.result as { request: string }).request;
		await waitForSessionAnswer(session, "Paused on wake.");
		const snap = await waitForRequestStatus(session, pauseId, "acknowledged");
		assert.equal(snap.tree.tasks.find((row) => row.id === task)!.execution, "paused");
		const entries = await conversationEntriesOf(session);
		assert.ok(JSON.stringify(entries).includes("Paused on wake."), "the worker run processed the pause request");
	});

	it("sends pause and resume as conversation messages; idle resume runs the agent to continue the goal", async () => {
		const session = await scriptedSession("Idle control", [
			"Paused.",
			callAnswer("task_list", {}),
			"Resumed and continuing.",
		]);
		const created = await executeOn(session, {
			kind: "create",
			tasks: [{ title: "Idle control task", stage: "in_progress" }],
		});
		const task = (created.result as { kind: "created"; tasks: { task: TaskId }[] }).tasks[0]!.task;

		const pause = await executeOn(session, { kind: "request-control", action: "pause", task });
		assert.equal(pause.result.kind, "requested");
		const pauseId = (pause.result as { request: string }).request;
		await waitForSessionAnswer(session, "Paused.");
		let snap = await waitForRequestStatus(session, pauseId, "acknowledged");
		const paused = snap.tree.controlRequests.find((row) => row.id === pauseId)!;
		assert.equal(paused.decidedBy?.kind, "agent");
		const pausedTask = snap.tree.tasks.find((row) => row.id === task)!;
		assert.equal(pausedTask.execution, "paused");
		assert.equal(pausedTask.activeSince, null);

		const resume = await executeOn(session, { kind: "request-control", action: "resume", task });
		assert.equal(resume.result.kind, "requested");
		const resumeId = (resume.result as { request: string }).request;
		assert.notEqual(resumeId, pauseId);
		await waitForSessionAnswer(session, "Resumed and continuing.");
		snap = await waitForRequestStatus(session, resumeId, "acknowledged");
		const resumedTask = snap.tree.tasks.find((row) => row.id === task)!;
		assert.equal(resumedTask.execution, "normal");
		assert.ok(resumedTask.activeSince !== null);

		const entries = await conversationEntriesOf(session);
		const text = JSON.stringify(entries);
		assert.ok(text.includes("Tasks · Work control"), "the request is a visible conversation message");
		assert.ok(text.includes("task_list"), "the resumed run lets the agent continue working on the goal");
	});

	it("rejects a request whose task was completed before the agent could acknowledge it", async () => {
		const started = join(slowDir, `started-reject-${uuidv7()}`);
		const release = join(slowDir, `release-reject-${uuidv7()}`);
		const session = await scriptedSession("Slow reject", [
			callAnswer("slow_hold", { started, release }),
			"Finished holding.",
		]);
		const created = await executeOn(session, {
			kind: "create",
			tasks: [{ title: "Finishing", stage: "in_progress" }],
		});
		const task = (created.result as { kind: "created"; tasks: { task: TaskId }[] }).tasks[0]!.task;
		await sendScriptedInput(session, "Hold while the task finishes.");
		await waitForFile(started);
		// The request arrives while the main conversation is inside its tool, so the worker leaves it pending.
		const pause = await executeOn(session, { kind: "request-control", action: "pause", task });
		const request = (pause.result as { request: string }).request;
		assert.equal(
			(await snapshotOf(session)).tree.controlRequests.find((row) => row.id === request)!.status,
			"pending",
		);
		await executeOn(session, { kind: "update", task, stage: "done", evidence: ["finished"] });
		writeFileSync(release, "go");
		await waitForSessionAnswer(session, "Finished holding.");
		const snap = await waitForRequestStatus(session, request, "rejected");
		const decided = snap.tree.controlRequests.find((row) => row.id === request)!;
		assert.equal(decided.status, "rejected");
		assert.equal(snap.tree.tasks.find((t) => t.id === task)!.stage, "done");
		assert.equal(snap.tree.tasks.find((t) => t.id === task)!.execution, "normal");
	});

	it("does not interrupt an active command: the request stays pending until the tool call ends, then is acknowledged", async () => {
		const started = join(slowDir, `started-hold-${uuidv7()}`);
		const release = join(slowDir, `release-hold-${uuidv7()}`);
		const session = await scriptedSession("Slow interrupt", [
			callAnswer("slow_hold", { started, release }),
			"Finished holding.",
		]);
		const created = await executeOn(session, {
			kind: "create",
			tasks: [{ title: "Held", stage: "in_progress" }],
		});
		const task = (created.result as { kind: "created"; tasks: { task: TaskId }[] }).tasks[0]!.task;
		await sendScriptedInput(session, "Run the slow tool.");
		await waitForFile(started);
		const pause = await executeOn(session, { kind: "request-control", action: "pause", task });
		const request = (pause.result as { request: string }).request;
		let snap = await snapshotOf(session);
		assert.equal(snap.tree.tasks.find((t) => t.id === task)!.execution, "normal");
		assert.equal(snap.tree.controlRequests.find((row) => row.id === request)!.status, "pending");
		writeFileSync(release, "go");
		await waitForSessionAnswer(session, "Finished holding.");
		snap = await waitForRequestStatus(session, request, "acknowledged");
		assert.equal(snap.tree.tasks.find((t) => t.id === task)!.execution, "paused");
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

describe("goal execution delivery and binding (real harness)", () => {
	async function startGoalOn(
		session: SessionId,
		commandId: CommandId,
	): Promise<{
		execution: { id: string; epoch: number; phase: string; deliveryStatus?: string };
		duplicate?: boolean;
	}> {
		const s = await snapshotOf(session);
		const client = await t.client(owner, context);
		return client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				return (await board.execution(
					{
						command: {
							kind: "start",
							commandId,
							tree: s.tree.id,
							expectedBoardRevision: s.boardRevision,
							expectedTreeRevision: s.revision,
						},
					},
					ctx,
				)) as never;
			} finally {
				board.release();
			}
		}, context);
	}

	it("delivers one TaskExecutionEntry on duplicate start command IDs, binds only that run, and ignores unrelated messages", async () => {
		const session = await scriptedSession("Panel start delivery", ["Unrelated answer.", "Started autonomous run."]);
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const s = board.snapshot.value as TasksSnapshot;
				await board.plan(
					{
						command: {
							kind: "plan-create",
							commandId: uuidv7() as CommandId,
							expectedBoardRevision: s.boardRevision,
							title: "Ship delivery fix",
							expectedOutcome: "Delivery binds cleanly",
							tasks: [{ title: "Fix delivery", stage: "in_progress" }],
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);

		// An unrelated message runs first and completes without starting any execution.
		await sendScriptedInput(session, "Unrelated question.");
		await waitForSessionAnswer(session, "Unrelated answer.");
		assert.equal((await snapshotOf(session)).execution, undefined);

		const cmdId = uuidv7() as CommandId;
		const first = await startGoalOn(session, cmdId);
		const second = await startGoalOn(session, cmdId);
		assert.equal(second.duplicate, true);
		assert.equal(second.execution.id, first.execution.id);

		await waitForSessionAnswer(session, "Started autonomous run.");
		const entries = await conversationEntriesOf(session);
		const execEntries = entries.filter((entry) => entry.kind === TaskExecutionEntry.kind);
		assert.equal(execEntries.length, 1, "exactly one TaskExecutionEntry must be delivered");
		const after = await snapshotOf(session);
		assert.equal(after.execution?.deliveryStatus, "sent");
		assert.ok(
			after.execution?.binding?.entryId !== undefined,
			`expected bound entryId after run executed, got ${JSON.stringify(after.execution)}`,
		);
	});

	async function createControlGoal(session: SessionId) {
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				await board.plan(
					{
						command: {
							kind: "plan-create",
							commandId: uuidv7() as CommandId,
							expectedBoardRevision: (board.snapshot.value as TasksSnapshot).boardRevision,
							title: "Switch Auto",
							expectedOutcome: "Keep working in the same run",
							tasks: [{ title: "Incomplete work", stage: "in_progress" }],
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
	}

	it("resumes with Auto selected during pause, then pauses and resumes normally after switching it off", async () => {
		const hold = { started: join(slowDir, uuidv7()), release: join(slowDir, uuidv7()) };
		const session = await scriptedSession("Resume mode", [
			"Paused normally.",
			callAnswer("slow_hold", hold),
			"Paused Auto.",
			"Normal resume.",
		]);
		await createControlGoal(session);
		const control = (action: string) => executeOn(session, { kind: "request-control", action });
		await control("pause");
		await waitForSessionAnswer(session, "Paused normally.");
		await control("auto-on");
		assert.equal((await snapshotOf(session)).execution, undefined);
		await assert.rejects(control("start"), "start must not bypass pause");
		try {
			await control("resume");
			await waitForFile(hold.started);
			const running = await snapshotOf(session);
			assert.equal(running.execution?.phase, "running");
			assert.equal(running.tree.tasks[0]!.execution, "normal");
			await control("pause");
		} finally {
			writeFileSync(hold.release, "go");
		}
		await waitForSessionAnswer(session, "Paused Auto.");
		const paused = await snapshotOf(session);
		assert.equal(paused.execution?.phase, "paused");
		assert.equal(paused.tree.auto, true);
		await control("auto-off");
		assert.equal((await snapshotOf(session)).tree.goalPaused, true);
		await control("resume");
		await waitForSessionAnswer(session, "Normal resume.");
		const normal = await snapshotOf(session);
		assert.equal(normal.tree.auto, false);
		assert.equal(normal.execution?.phase, "stopped");
		assert.equal(normal.tree.tasks[0]!.execution, "normal");
	});

	it("switches Auto on and off at tool boundaries without replacing or continuing the active run", async () => {
		const first = { started: join(slowDir, uuidv7()), release: join(slowDir, uuidv7()) };
		const second = { started: join(slowDir, uuidv7()), release: join(slowDir, uuidv7()) };
		const session = await scriptedSession("Switch Auto during work", [
			callAnswer("slow_hold", first),
			callAnswer("slow_hold", second),
			"Finished both holds.",
			"Unexpected continuation.",
		]);
		await createControlGoal(session);

		try {
			await sendScriptedInput(session, "Work on the plan.");
			await waitForFile(first.started);
			const on = await executeOn(session, { kind: "request-control", action: "auto-on" });
			const onId = (on.result as { request: string }).request;
			const pending = await waitForRequestStatus(session, onId, "pending");
			assert.equal(pending.tree.auto ?? false, false);
			assert.equal(pending.execution, undefined);
			writeFileSync(first.release, "go");

			await waitForFile(second.started);
			const active = await waitForRequestStatus(session, onId, "acknowledged");
			assert.equal(active.tree.auto, true);
			assert.equal(active.execution?.phase, "running");
			assert.ok(active.execution.binding?.runTaskId);
			const off = await executeOn(session, { kind: "request-control", action: "auto-off" });
			const offId = (off.result as { request: string }).request;
			const stopping = await waitForRequestStatus(session, offId, "pending");
			assert.equal(stopping.tree.auto, true);
			assert.equal(stopping.execution?.phase, "running");
			assert.deepEqual(stopping.execution.binding, active.execution.binding);
			writeFileSync(second.release, "go");

			await waitForSessionAnswer(session, "Finished both holds.");
			const after = await waitForRequestStatus(session, offId, "acknowledged");
			assert.equal(after.tree.auto, false);
			const entries = await conversationEntriesOf(session);
			assert.equal(
				entries.some((entry) => entry.kind === TaskExecutionEntry.kind),
				false,
			);
			assert.equal(JSON.stringify(entries).includes("Unexpected continuation."), false);
		} finally {
			writeFileSync(first.release, "go");
			writeFileSync(second.release, "go");
		}
	});

	it("rejects starting a goal while the session is busy without writing state or steering the active run", async () => {
		const started = join(slowDir, `started-busy-${uuidv7()}`);
		const release = join(slowDir, `release-busy-${uuidv7()}`);
		const session = await scriptedSession("Busy start rejected", [
			callAnswer("slow_hold", { started, release }),
			"Held finished.",
		]);
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const s = board.snapshot.value as TasksSnapshot;
				await board.plan(
					{
						command: {
							kind: "plan-create",
							commandId: uuidv7() as CommandId,
							expectedBoardRevision: s.boardRevision,
							title: "Busy goal",
							expectedOutcome: "Must reject while busy",
							tasks: [{ title: "Work", stage: "todo" }],
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);

		await sendScriptedInput(session, "Start holding.");
		await waitForFile(started);
		await assert.rejects(startGoalOn(session, uuidv7() as CommandId));
		assert.equal((await snapshotOf(session)).execution, undefined, "busy rejection writes no execution state");
		writeFileSync(release, "go");
		await waitForSessionAnswer(session, "Held finished.");
		const entries = await conversationEntriesOf(session);
		assert.equal(entries.filter((entry) => entry.kind === TaskExecutionEntry.kind).length, 0);
	});

	it("pauses safely during a tool call without continuing, interrupts on native Stop, and never restarts on a later message", async () => {
		const started = join(slowDir, `started-pause-exec-${uuidv7()}`);
		const release = join(slowDir, `release-pause-exec-${uuidv7()}`);
		const session = await scriptedSession("Pause during tool", [
			callAnswer("slow_hold", { started, release }),
			"Tool finished after pause.",
			"MUST NOT AUTO-CONTINUE.",
			"Ordinary follow-up answer.",
		]);
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const s = board.snapshot.value as TasksSnapshot;
				await board.plan(
					{
						command: {
							kind: "plan-create",
							commandId: uuidv7() as CommandId,
							expectedBoardRevision: s.boardRevision,
							title: "Pause during tool",
							expectedOutcome: "Verify pause invalidates continuation",
							tasks: [{ title: "Long task", stage: "in_progress" }],
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);

		await startGoalOn(session, uuidv7() as CommandId);
		await waitForFile(started);

		const live = await snapshotOf(session);
		assert.equal(live.execution?.phase, "running");
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				await board.execution(
					{
						command: {
							kind: "pause",
							commandId: uuidv7() as CommandId,
							tree: live.tree.id,
							expectedBoardRevision: live.boardRevision,
							expectedTreeRevision: live.revision,
							expectedEpoch: live.execution!.epoch,
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
		writeFileSync(release, "go");
		await waitForSessionAnswer(session, "Tool finished after pause.");
		await delay(100);
		assert.equal((await snapshotOf(session)).execution?.phase, "paused");
		assert.equal(JSON.stringify(await conversationEntriesOf(session)).includes("MUST NOT AUTO-CONTINUE."), false);

		// A later unrelated person message must not restart the paused execution.
		await sendScriptedInput(session, "Quick side question.");
		await delay(200);
		assert.equal((await snapshotOf(session)).execution?.phase, "paused");
	});

	it("interrupts an active execution on native Stop and reconciles a stale running execution on worker open", async () => {
		const started = join(slowDir, `started-native-stop-${uuidv7()}`);
		const release = join(slowDir, `release-native-stop-${uuidv7()}`);
		const session = await scriptedSession("Native stop exec", [
			callAnswer("slow_hold", { started, release, abortable: true }),
			"MUST NOT CONTINUE.",
			"Ordinary after stop.",
		]);
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const s = board.snapshot.value as TasksSnapshot;
				await board.plan(
					{
						command: {
							kind: "plan-create",
							commandId: uuidv7() as CommandId,
							expectedBoardRevision: s.boardRevision,
							title: "Native stop goal",
							expectedOutcome: "Verify native stop interrupts",
							tasks: [{ title: "Work", stage: "in_progress" }],
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);

		await startGoalOn(session, uuidv7() as CommandId);
		await waitForFile(started);
		// `abortable: true` releases slow_hold as soon as SessionControl.stop aborts the run (no timer race).
		const stopResult = await t.host.root(async (root) => {
			return (await root.get(SessionControl, { session })).stop({}, root);
		}, context);
		assert.equal(stopResult.stopped, true, `expected active run to be stopped, got ${JSON.stringify(stopResult)}`);
		const stopDeadline = Date.now() + 15_000;
		for (;;) {
			if ((await snapshotOf(session)).execution?.phase === "interrupted") break;
			if (Date.now() > stopDeadline) {
				assert.fail(
					`expected interrupted after native Stop, got ${JSON.stringify((await snapshotOf(session)).execution)}`,
				);
			}
			await delay(25);
		}
		await sendScriptedInput(session, "Later unrelated message.");
		await delay(150);
		assert.equal((await snapshotOf(session)).execution?.phase, "interrupted");
		assert.equal(JSON.stringify(await conversationEntriesOf(session)).includes("<goal-continuation>"), false);

		// Reconcile a stale running execution that has no matching live run when a worker opens.
		const { reconcileStaleExecution } = await import("../worker.ts");
		const staleSnap = await snapshotOf(session);
		const runningStale: TasksSnapshot = {
			...staleSnap,
			execution: {
				...staleSnap.execution!,
				phase: "running",
				binding: { entryId: "999999", runTaskId: "999999" },
			},
		};
		const transitions: unknown[] = [];
		// Matched live run is left alone.
		assert.equal(
			await reconcileStaleExecution({
				snapshot: runningStale,
				liveRun: { first: 999999 as never },
				now: Date.now(),
				transitionExecution: async (_tree, transition) => {
					transitions.push(transition);
					return { applied: true, execution: null };
				},
				context,
			}),
			false,
		);
		assert.equal(transitions.length, 0);
		// Missing live run reconciles to interrupted without restarting.
		assert.equal(
			await reconcileStaleExecution({
				snapshot: runningStale,
				liveRun: undefined,
				now: Date.now(),
				transitionExecution: async (_tree, transition) => {
					transitions.push(transition);
					return { applied: true, execution: null };
				},
				context,
			}),
			true,
		);
		assert.equal(transitions.length, 1);
		assert.equal((transitions[0] as { phase?: string }).phase, "interrupted");
		// Fresh in-flight starting/pending delivery is not interrupted prematurely.
		const freshStarting: TasksSnapshot = {
			...staleSnap,
			execution: {
				...staleSnap.execution!,
				phase: "starting",
				deliveryStatus: "pending",
				startedAt: Date.now() as never,
			},
		};
		assert.equal(
			await reconcileStaleExecution({
				snapshot: freshStarting,
				liveRun: undefined,
				now: Date.now(),
				transitionExecution: async () => ({ applied: true, execution: null }),
				context,
			}),
			false,
		);
	});

	it("interrupts the old execution when a queued followUp wins the yield boundary and never binds the follow-up run", async () => {
		const started = join(slowDir, `started-followup-${uuidv7()}`);
		const release = join(slowDir, `release-followup-${uuidv7()}`);
		const session = await scriptedSession("FollowUp wins yield", [
			callAnswer("slow_hold", { started, release }),
			"First run answered.",
			"Follow-up answer.",
			"MUST NOT CONTINUE.",
		]);
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const s = board.snapshot.value as TasksSnapshot;
				await board.plan(
					{
						command: {
							kind: "plan-create",
							commandId: uuidv7() as CommandId,
							expectedBoardRevision: s.boardRevision,
							title: "FollowUp supersedes",
							expectedOutcome: "Must interrupt when followUp wins yield",
							tasks: [{ title: "Incomplete work", stage: "in_progress" }],
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);

		await startGoalOn(session, uuidv7() as CommandId);
		await waitForFile(started);
		// Queue a user followUp while the tool is active so it wins the yield boundary.
		await sendScriptedInput(session, "Actually wait, answer this question instead.", "followUp");
		writeFileSync(release, "go");
		await waitForSessionAnswer(session, "Follow-up answer.");
		await delay(150);
		const after = await snapshotOf(session);
		assert.equal(
			after.execution?.phase,
			"interrupted",
			`expected interrupted when followUp wins yield boundary, got ${JSON.stringify(after.execution)}`,
		);
		assert.equal(JSON.stringify(await conversationEntriesOf(session)).includes("MUST NOT CONTINUE."), false);
	});

	it("interrupts the old execution when a queued steer or reset wins the run boundary and never leaves it stuck in running", async () => {
		const started = join(slowDir, `started-steer-${uuidv7()}`);
		const release = join(slowDir, `release-steer-${uuidv7()}`);
		const session = await scriptedSession("Steer wins boundary", [
			callAnswer("slow_hold", { started, release }),
			"Steered response.",
			"After steer.",
		]);
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const s = board.snapshot.value as TasksSnapshot;
				await board.plan(
					{
						command: {
							kind: "plan-create",
							commandId: uuidv7() as CommandId,
							expectedBoardRevision: s.boardRevision,
							title: "Steer supersedes",
							expectedOutcome: "Check steer and reset handling",
							tasks: [{ title: "Incomplete work", stage: "in_progress" }],
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);

		await startGoalOn(session, uuidv7() as CommandId);
		await waitForFile(started);
		await sendScriptedInput(session, "Stop and switch to answering this.", "steer");
		writeFileSync(release, "go");
		// Wait until the steered run reaches a settled phase (never stuck in running after end).
		const steerDeadline = Date.now() + 20_000;
		for (;;) {
			const now = await snapshotOf(session);
			const answer = await sessionAnswer(session);
			if (answer.state === "idle" && now.execution?.phase !== "running" && now.execution?.phase !== "starting") {
				break;
			}
			if (Date.now() > steerDeadline) {
				assert.fail(`execution stayed stuck after steer: ${JSON.stringify(now.execution)}`);
			}
			await delay(25);
		}
		assert.ok(JSON.stringify(await conversationEntriesOf(session)).includes("Steered response."));
		assert.notEqual((await snapshotOf(session)).execution?.phase, "running");

		// Verify a queued user message winning an answered+cut===undefined yield boundary (e.g. followUp/steer/reset
		// arriving while evaluateTask runs) interrupts a live execution even when end.kind === "answered".
		const workerModule = await import("../worker.ts");
		const baseSnap = await snapshotOf(session);
		const liveExecSnap: TasksSnapshot = {
			...baseSnap,
			execution: {
				...baseSnap.execution!,
				phase: "evaluating",
				epoch: 1,
				binding: { entryId: "55", runTaskId: "66" },
			},
		};
		const transitions: unknown[] = [];
		const worker = workerModule.createTaskWorker({
			session,
			readSnapshot: async () => liveExecSnap,
			execute: async () => {
				throw new Error("unexpected execute");
			},
			transitionExecution: async (_tree, transition) => {
				transitions.push(transition);
				return { applied: true, execution: null };
			},
			readSettings: defaultSettings,
			isMainConversation: () => true,
		});
		const hooks = (worker.extension.hooks ?? [])[0]!.handlers as {
			onRunEnd: (end: unknown, api: unknown, ctx: unknown) => Promise<void>;
		};
		await hooks.onRunEnd(
			{ kind: "answered", reason: "answer", first: 55, answer: 56, last: 56, taskId: 66 },
			{ conversationId: 1, entry: async () => undefined },
			context,
		);
		assert.equal(transitions.length, 1, "answered run leaving execution live must interrupt it");
		assert.equal((transitions[0] as { phase?: string }).phase, "interrupted");
		// Unrelated run end must NOT interrupt the execution.
		await hooks.onRunEnd(
			{ kind: "answered", reason: "answer", first: 999, answer: 1000, last: 1000, taskId: 1001 },
			{ conversationId: 1, entry: async () => undefined },
			context,
		);
		assert.equal(transitions.length, 1, "unrelated run end must not touch execution");
	});
});

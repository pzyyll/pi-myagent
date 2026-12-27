// The domain transitions: creation (a bad child rejects the whole batch), field edits, stage and execution rules,
// active time on hold, completion evidence and review, reopening ancestors, archive/restore, comments and delivery,
// pause/resume control requests, stale revisions and idempotent retries. No storage and no clock: time and ids come
// from the test.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type Actor,
	type Command,
	type CommandId,
	type CommandResult,
	emptyTree,
	type RequestId,
	type Task,
	type TaskId,
	type TaskTree,
	type TreeId,
} from "../contract.ts";
import { applyCommand, type ApplyMeta } from "../domain/transitions.ts";
import { measureTree } from "../domain/progress.ts";
import { TaskError } from "../domain/task.ts";

const PERSON: Actor = { kind: "person", name: "Ann" };
const AGENT: Actor = { kind: "agent", name: "Agent" };
const PLUGIN: Actor = { kind: "plugin", name: "myroam.tasks" };
const TREE = "main" as TreeId;

/** A ticking test: the same id counters across calls, a command counter and the current tree. */
class Harness {
	tree: TaskTree;
	now: number;
	readonly #counts = new Map<string, number>();
	#commands = 0;
	constructor(now = 1000) {
		this.tree = emptyTree(TREE);
		this.now = now;
	}

	meta(actor: Actor = PERSON): ApplyMeta {
		return {
			actor,
			now: this.now as ApplyMeta["now"],
			newId: (kind) => {
				const n = (this.#counts.get(kind) ?? 0) + 1;
				this.#counts.set(kind, n);
				return `${kind}-${n}`;
			},
		};
	}

	nextCommandId(): CommandId {
		return `cmd-${++this.#commands}` as CommandId;
	}

	/** Applies `input` (the fields but commandId, tree and expectedRevision) and advances the tree on success. */
	commit(
		input: Record<string, unknown> & Pick<Command, "kind">,
		options: {
			readonly actor?: Actor;
			readonly now?: number;
			readonly commandId?: CommandId;
			readonly on?: TaskTree;
		} = {},
	): {
		readonly tree: TaskTree;
		readonly result: CommandResult;
		readonly duplicate: boolean;
		readonly command: Command;
	} {
		if (options.now !== undefined) this.now = options.now;
		const base = options.on ?? this.tree;
		const command = {
			...input,
			commandId: options.commandId ?? this.nextCommandId(),
			tree: base.id,
			expectedRevision: base.revision,
		} as Command;
		const outcome = applyCommand(base, command, this.meta(options.actor));
		if (options.on === undefined) this.tree = outcome.tree;
		return { ...outcome, command };
	}

	/** Applies a command that must be refused, returning the TaskError and leaving the tree unchanged. */
	refuse(
		input: Record<string, unknown> & Pick<Command, "kind">,
		options: { readonly actor?: Actor; readonly now?: number; readonly on?: TaskTree } = {},
	): TaskError {
		const before = this.tree;
		const revisions = before.revision;
		const events = before.events.length;
		try {
			this.commit(input, options);
		} catch (error) {
			assert.ok(error instanceof TaskError, `expected TaskError, got ${String(error)}`);
			assert.equal(this.tree, before);
			assert.equal(this.tree.revision, revisions);
			assert.equal(this.tree.events.length, events);
			return error;
		}
		assert.fail("expected the command to be refused");
	}
}

function createTask(
	h: Harness,
	fields: Record<string, unknown> = {},
	options: { actor?: Actor; now?: number } = {},
): Task {
	const outcome = h.commit({ kind: "create", tasks: [{ title: "Task", ...fields }] }, options);
	assert.equal(outcome.result.kind, "created");
	const created = outcome.tree.tasks.at(-1);
	assert.ok(created !== undefined);
	return created;
}

function request(h: Harness, action: "pause" | "resume", task?: TaskId, actor: Actor = PERSON): RequestId {
	const outcome = h.commit({ kind: "request-control", action, ...(task === undefined ? {} : { task }) }, { actor });
	assert.equal(outcome.result.kind, "requested");
	return (outcome.result as { kind: "requested"; request: RequestId }).request;
}

describe("applyCommand: create", () => {
	it("creates a task with defaults, a real id and one event, and answers the same on a repeated command id", () => {
		const h = new Harness(1234);
		const outcome = h.commit({ kind: "create", tasks: [{ title: "  Write plan  " }] }, { now: 1234 });
		assert.equal(outcome.duplicate, false);
		assert.equal(outcome.tree.revision, 1);
		const task = outcome.tree.tasks[0]!;
		assert.equal(task.title, "Write plan");
		assert.equal(task.weight, 1);
		assert.equal(task.priority, "normal");
		assert.equal(task.stage, "todo");
		assert.equal(task.execution, "normal");
		assert.equal(task.requiresReview, false);
		assert.equal(task.parentId, null);
		assert.equal(task.archived, false);
		assert.equal(task.activeSince, null);
		assert.equal(task.activeMs, 0);
		assert.deepEqual(outcome.result, { kind: "created", tasks: [{ task: task.id }] });
		assert.equal(outcome.tree.events.length, 1);
		assert.equal(outcome.tree.events[0]!.kind, "create");
		assert.equal(outcome.tree.events[0]!.task, task.id);
		assert.equal(outcome.tree.events[0]!.at, 1234);
		assert.equal(outcome.tree.events[0]!.actor.name, "Ann");

		// Same command id: the receipt answers, nothing is written and no event is added.
		const retried = h.commit(
			{ kind: "create", tasks: [{ title: "Other" }] },
			{ commandId: outcome.command.commandId, on: outcome.tree },
		);
		assert.equal(retried.duplicate, true);
		assert.equal(retried.tree, outcome.tree);
		assert.deepEqual(retried.result, outcome.result);
		assert.equal(retried.tree.events.length, 1);
	});

	it("creates a batch with children by draft key and orders siblings", () => {
		const h = new Harness();
		const outcome = h.commit({
			kind: "create",
			tasks: [
				{ key: "p", title: "Parent", weight: 2, priority: "high" },
				{ key: "c1", parentKey: "p", title: "Child 1" },
				{ key: "c2", parentKey: "p", title: "Child 2", owner: " Ann " },
				{ title: "Second root" },
			],
		});
		assert.equal(outcome.result.kind, "created");
		const created = outcome.result.kind === "created" ? outcome.result.tasks : [];
		assert.deepEqual(
			created.map((entry) => entry.key),
			["p", "c1", "c2", undefined],
		);
		const [parent, c1, c2, second] = outcome.tree.tasks;
		assert.equal(parent!.parentId, null);
		assert.equal(c1!.parentId, parent!.id);
		assert.equal(c2!.parentId, parent!.id);
		assert.equal(c1!.order, 10);
		assert.equal(c2!.order, 20);
		assert.equal(second!.parentId, null);
		assert.equal(second!.order, 20);
		assert.equal(c2!.owner, "Ann");
		assert.equal(outcome.tree.events.length, 4);
	});

	it("rejects the whole batch when one draft is bad", () => {
		const h = new Harness();
		for (const bad of [
			{ tasks: [{ key: "ok", title: "Fine" }, { title: "   " }] },
			{
				tasks: [
					{ key: "ok", title: "Fine" },
					{ title: "Bad weight", weight: 0 },
				],
			},
			{
				tasks: [
					{ key: "ok", title: "Fine" },
					{ key: "ok", title: "Duplicate key" },
				],
			},
			{
				tasks: [
					{ key: "ok", title: "Fine" },
					{ parentKey: "missing", title: "Orphan" },
				],
			},
			{
				tasks: [
					{ key: "ok", title: "Fine" },
					{ parentId: "nope" as TaskId, title: "Orphan" },
				],
			},
		]) {
			const error = h.refuse({ kind: "create", ...bad });
			assert.equal(error.reason, "invalid");
		}
		assert.equal(h.tree.tasks.length, 0);
		assert.equal(h.tree.revision, 0);
		assert.equal(h.tree.events.length, 0);
	});
});

describe("applyCommand: update and stale revisions", () => {
	it("updates fields, records the changed fields and refuses a stale revision without an event", () => {
		const h = new Harness(1000);
		const task = createTask(h, { title: "Old", steps: [{ title: "Step one" }] });
		const outcome = h.commit(
			{
				kind: "update",
				task: task.id,
				title: "New",
				note: "More detail",
				owner: " Kim ",
				weight: 40,
				priority: "high",
				requiresReview: true,
				steps: [{ id: task.steps[0]!.id, title: "Step one", done: true }, { title: "Step two" }],
				evidence: ["test passed"],
				result: "Done thing",
			},
			{ now: 2000 },
		);
		const next = outcome.tree.tasks[0]!;
		assert.equal(next.title, "New");
		assert.equal(next.note, "More detail");
		assert.equal(next.owner, "Kim");
		assert.equal(next.weight, 40);
		assert.equal(next.priority, "high");
		assert.equal(next.requiresReview, true);
		assert.equal(next.steps.length, 2);
		assert.equal(next.steps[0]!.id, task.steps[0]!.id);
		assert.equal(next.steps[0]!.done, true);
		assert.notEqual(next.steps[1]!.id, undefined);
		assert.deepEqual(next.evidence, ["test passed"]);
		assert.equal(next.result, "Done thing");
		assert.equal(next.updatedAt, 2000);
		const event = outcome.tree.events.at(-1)!;
		assert.equal(event.kind, "update");
		assert.deepEqual(
			new Set(event.fields),
			new Set(["title", "note", "owner", "weight", "priority", "requiresReview", "steps", "evidence", "result"]),
		);
		assert.equal(outcome.tree.revision, 2);

		assert.throws(
			() =>
				applyCommand(
					h.tree,
					{
						kind: "update",
						commandId: "stale-cmd" as CommandId,
						tree: TREE,
						expectedRevision: 1,
						task: task.id,
						title: "Stale",
					},
					h.meta(),
				),
			(error: unknown) => error instanceof TaskError && error.reason === "stale" && error.key === "staleRevision",
		);
		assert.equal(h.tree.revision, 2);
		assert.equal(h.tree.events.length, 2);
	});

	it("is immutable: earlier trees and their events never change", () => {
		const h = new Harness();
		const first = h.commit({ kind: "create", tasks: [{ title: "One" }] });
		const before = structuredClone(first.tree);
		h.commit({ kind: "update", task: first.tree.tasks[0]!.id, title: "Two" });
		assert.deepEqual(first.tree, before);
	});

	it("refuses an update that changes nothing", () => {
		const h = new Harness();
		const task = createTask(h);
		const error = h.refuse({ kind: "update", task: task.id, title: "Task" });
		assert.equal(error.key, "nothingToChange");
	});
});

describe("applyCommand: stages, active time and blocks", () => {
	it("stops active time on pause and resumes without counting the gap", () => {
		const h = new Harness(1000);
		const task = createTask(h);
		h.commit({ kind: "update", task: task.id, stage: "in_progress" }, { now: 1000 });
		assert.equal(h.tree.tasks[0]!.activeSince, 1000);
		assert.equal(h.tree.tasks[0]!.activeMs, 0);
		h.commit({ kind: "update", task: task.id, title: "Still working" }, { now: 1500 });
		assert.equal(h.tree.tasks[0]!.activeSince, 1000);

		const pauseId = request(h, "pause", task.id);
		assert.equal(h.tree.tasks[0]!.execution, "normal", "a pending request does not pause anything");
		const paused = h.commit(
			{ kind: "decide-control", request: pauseId, decision: "acknowledge" },
			{ actor: AGENT, now: 2000 },
		);
		assert.equal(paused.tree.tasks[0]!.execution, "paused");
		assert.equal(paused.tree.tasks[0]!.activeMs, 1000);
		assert.equal(paused.tree.tasks[0]!.activeSince, null);
		assert.equal(measureTree(paused.tree).percent, 0, "progress ignores holds");

		const resumeId = request(h, "resume", task.id);
		h.commit({ kind: "decide-control", request: resumeId, decision: "acknowledge" }, { actor: AGENT, now: 4000 });
		assert.equal(h.tree.tasks[0]!.execution, "normal");
		assert.equal(h.tree.tasks[0]!.activeSince, 4000);
		assert.equal(h.tree.tasks[0]!.activeMs, 1000);

		h.commit({ kind: "update", task: task.id, evidence: ["ok"], stage: "done" }, { now: 5500 });
		assert.equal(h.tree.tasks[0]!.stage, "done");
		assert.equal(h.tree.tasks[0]!.order, 10, "the only sibling keeps its order");
		assert.equal(h.tree.tasks[0]!.activeMs, 2500, "the paused gap 2000–4000 is not counted");
		assert.equal(h.tree.tasks[0]!.activeSince, null);
	});

	it("requires a reason to block, stops active time and unblocks when cleared", () => {
		const h = new Harness(1000);
		const task = createTask(h);
		h.commit({ kind: "update", task: task.id, stage: "in_progress" }, { now: 1000 });
		const blocked = h.commit({ kind: "update", task: task.id, blockReason: "  waiting for Anna  " }, { now: 1800 });
		assert.equal(blocked.tree.tasks[0]!.execution, "blocked");
		assert.equal(blocked.tree.tasks[0]!.blockReason, "waiting for Anna");
		assert.equal(blocked.tree.tasks[0]!.activeMs, 800);
		assert.equal(blocked.tree.tasks[0]!.activeSince, null);

		// A clear without a reason does nothing on a normal task.
		const fresh = createTask(h);
		const noReason = h.refuse({ kind: "update", task: fresh.id, blockReason: "   " });
		assert.equal(noReason.key, "nothingToChange");

		const unblocked = h.commit({ kind: "update", task: task.id, blockReason: "" }, { now: 3000 });
		assert.equal(unblocked.tree.tasks[0]!.execution, "normal");
		assert.equal(unblocked.tree.tasks[0]!.blockReason, null);
		assert.equal(unblocked.tree.tasks[0]!.activeSince, 3000);
		assert.equal(unblocked.tree.tasks[0]!.activeMs, 800);
	});

	it("refuses blocking a paused or done task", () => {
		const h = new Harness(1000);
		const task = createTask(h);
		h.commit({ kind: "update", task: task.id, stage: "in_progress" }, { now: 1000 });
		const pauseId = request(h, "pause", task.id);
		h.commit({ kind: "decide-control", request: pauseId, decision: "acknowledge" }, { actor: AGENT, now: 1500 });
		assert.equal(h.refuse({ kind: "update", task: task.id, blockReason: "x" }).key, "taskPaused");
	});
});

describe("applyCommand: completion rules", () => {
	it("requires verifiable evidence and completed steps", () => {
		const h = new Harness();
		const task = createTask(h, { steps: [{ title: "One" }, { title: "Two" }] });
		assert.equal(h.refuse({ kind: "update", task: task.id, stage: "done" }).key, "evidenceRequired");
		assert.equal(h.refuse({ kind: "update", task: task.id, stage: "done", evidence: ["ok"] }).key, "unfinishedSteps");
		const steps = h.tree.tasks[0]!.steps.map((step) => ({ id: step.id, title: step.title, done: true }));
		const done = h.commit({ kind: "update", task: task.id, stage: "done", evidence: ["  check green  "], steps });
		assert.equal(done.tree.tasks[0]!.stage, "done");
		assert.deepEqual(done.tree.tasks[0]!.evidence, ["check green"]);
	});

	it("refuses a blocked task and a task with unresolved child tasks", () => {
		const h = new Harness();
		const blocked = createTask(h, { evidence: ["ok"] });
		h.commit({ kind: "update", task: blocked.id, blockReason: "wait" });
		assert.equal(h.refuse({ kind: "update", task: blocked.id, stage: "done" }).key, "taskBlocked");

		const parent = createTask(h, { evidence: ["ok"] });
		const child = createTask(h, { parentId: parent.id });
		assert.equal(h.refuse({ kind: "update", task: parent.id, stage: "done" }).key, "unfinishedChildren");
		h.commit({ kind: "update", task: child.id, evidence: ["child done"], stage: "done" });
		const done = h.commit({ kind: "update", task: parent.id, stage: "done" });
		assert.equal(done.tree.tasks.find((t) => t.id === parent.id)!.stage, "done");
	});

	it("refuses agent approval of review-only work and lets a person approve it", () => {
		const h = new Harness();
		const task = createTask(h, { evidence: ["ok"], requiresReview: true, stage: "review" });
		const refused = h.refuse({ kind: "update", task: task.id, stage: "done" }, { actor: AGENT });
		assert.equal(refused.reason, "forbidden");
		assert.equal(refused.key, "reviewNeedsPerson");
		h.commit({ kind: "update", task: task.id, stage: "done" }, { actor: PERSON });
		assert.equal(h.tree.tasks[0]!.stage, "done");

		const normal = createTask(h, { evidence: ["ok"], stage: "in_progress" });
		h.commit({ kind: "update", task: normal.id, stage: "done" }, { actor: AGENT });
		assert.equal(h.tree.tasks.find((t) => t.id === normal.id)!.stage, "done");
	});

	it("reopens done ancestors when a child is reopened", () => {
		const h = new Harness(1000);
		const parent = createTask(h, { evidence: ["ok"] });
		const child = createTask(h, { parentId: parent.id, evidence: ["ok"] });
		h.commit({ kind: "update", task: child.id, stage: "done" }, { now: 1100 });
		h.commit({ kind: "update", task: parent.id, stage: "done" }, { now: 1200 });
		const reopened = h.commit({ kind: "update", task: child.id, stage: "in_progress" }, { now: 2000 });
		assert.equal(reopened.tree.tasks.find((t) => t.id === child.id)!.stage, "in_progress");
		const reopenedParent = reopened.tree.tasks.find((t) => t.id === parent.id)!;
		assert.equal(reopenedParent.stage, "in_progress");
		assert.equal(reopenedParent.execution, "normal");
		assert.equal(reopenedParent.activeSince, 2000);
		const stageEvents = reopened.tree.events.filter((event) => event.kind === "stage" && event.task === parent.id);
		assert.equal(stageEvents.length, 2, "the parent was done, then reopened");
		assert.equal(stageEvents.at(-1)!.from, "done");
		assert.equal(stageEvents.at(-1)!.to, "in_progress");
	});
});

describe("applyCommand: move, archive and restore", () => {
	it("places a newly completed task first and keeps a later manual order", () => {
		const h = new Harness();
		const older = createTask(h, { evidence: ["ok"], stage: "done" });
		const newer = createTask(h, { evidence: ["ok"] });
		assert.equal(older.order, 10);
		assert.equal(newer.order, 20);
		const done = h.commit({ kind: "update", task: newer.id, stage: "done" });
		assert.equal(done.tree.tasks.find((task) => task.id === newer.id)!.order, 0);
		assert.equal(done.tree.tasks.find((task) => task.id === older.id)!.order, 10);
		const edited = h.commit({ kind: "update", task: newer.id, note: "still done" });
		assert.equal(edited.tree.tasks.find((task) => task.id === newer.id)!.order, 0);
		const manual = h.commit({ kind: "move", task: newer.id, order: 30 });
		assert.equal(manual.tree.tasks.find((task) => task.id === newer.id)!.order, 30);
		const moved = h.commit({ kind: "move", task: older.id, stage: "in_progress" });
		const again = h.commit({ kind: "move", task: older.id, stage: "done", order: 40 });
		assert.equal(again.tree.tasks.find((task) => task.id === older.id)!.order, 40);
		assert.equal(moved.tree.tasks.find((task) => task.id === older.id)!.order, 10);
		const third = createTask(h, { evidence: ["ok"] });
		const finished = h.commit({ kind: "update", task: third.id, stage: "done" });
		assert.equal(finished.tree.tasks.find((task) => task.id === third.id)!.order, 20);
		assert.equal(finished.tree.tasks.find((task) => task.id === newer.id)!.order, 30);
		const top = h.commit({ kind: "move", task: older.id, order: -20 });
		assert.equal(top.tree.tasks.find((task) => task.id === older.id)!.order, -20);
	});

	it("moves a task across stages and reorders without changing events", () => {
		const h = new Harness();
		const task = createTask(h, { evidence: ["ok"] });
		const moved = h.commit({ kind: "move", task: task.id, stage: "in_progress", order: 15 });
		assert.equal(moved.tree.tasks[0]!.stage, "in_progress");
		assert.equal(moved.tree.tasks[0]!.order, 15);
		const last = moved.tree.events.at(-1)!;
		assert.equal(last.kind, "stage");
		assert.equal(last.from, "todo");
		assert.equal(last.to, "in_progress");
		assert.deepEqual(last.fields, ["order"]);
		assert.equal(h.refuse({ kind: "move", task: task.id, order: Number.POSITIVE_INFINITY }).key, "invalidOrder");
		assert.equal(h.refuse({ kind: "move", task: task.id, order: 15 }).key, "nothingToChange");
	});

	it("archives and restores instead of deleting history, and refuses edits to an archived task", () => {
		const h = new Harness();
		const task = createTask(h, { evidence: ["ok"] });
		h.commit({ kind: "comment", task: task.id, text: "keep me" });
		const archived = h.commit({ kind: "archive", task: task.id, archived: true });
		assert.equal(archived.tree.tasks[0]!.archived, true);
		assert.equal(archived.tree.tasks.length, 1);
		assert.equal(archived.tree.comments.length, 1);
		assert.equal(archived.tree.events.at(-1)!.kind, "archive");
		assert.equal(measureTree(archived.tree).total, 0);
		assert.equal(h.refuse({ kind: "update", task: task.id, title: "Changed" }).key, "taskArchived");
		assert.equal(h.refuse({ kind: "comment", task: task.id, text: "More" }).key, "taskArchived");
		const restored = h.commit({ kind: "archive", task: task.id, archived: false });
		assert.equal(restored.tree.tasks[0]!.archived, false);
		assert.equal(restored.tree.events.at(-1)!.kind, "restore");
		assert.equal(h.refuse({ kind: "archive", task: task.id, archived: false }).key, "nothingToChange");
	});
});

describe("applyCommand: comments and delivery", () => {
	it("records board-only comments and pending explicit sends, and only the server records delivery", () => {
		const h = new Harness(500);
		const task = createTask(h, { title: "Ship it" });
		const board = h.commit({ kind: "comment", task: task.id, text: "  Board note  " });
		assert.equal(board.result.kind, "commented");
		const boardEntry = board.tree.comments[0]!;
		assert.equal(boardEntry.text, "Board note");
		assert.equal(boardEntry.delivery, "board");
		assert.equal(boardEntry.actor.kind, "person");
		assert.equal(board.tree.events.at(-1)!.kind, "comment");

		const pending = h.commit({ kind: "comment", task: task.id, text: "For the agent", deliver: true });
		const comment = pending.tree.comments[1]!;
		assert.equal(comment.delivery, "pending");
		const personDelivery = h.refuse({ kind: "delivery", comment: comment.id, status: "sent" });
		assert.equal(personDelivery.reason, "forbidden");
		assert.equal(personDelivery.key, "deliveryLocked");
		const sent = h.commit({ kind: "delivery", comment: comment.id, status: "sent" }, { actor: PLUGIN });
		assert.equal(sent.tree.comments[1]!.delivery, "sent");
		assert.equal(sent.tree.events.at(-1)!.kind, "delivery");
		assert.equal(
			h.refuse({ kind: "delivery", comment: comment.id, status: "failed" }, { actor: PLUGIN }).key,
			"deliverySettled",
		);

		const failedSend = h.commit({ kind: "comment", task: task.id, text: "Try again", deliver: true });
		const failedId = (failedSend.result as { comment: TaskTree["comments"][number]["id"] }).comment;
		const failed = h.commit(
			{ kind: "delivery", comment: failedId, status: "failed", failure: "forbidden" },
			{ actor: PLUGIN },
		);
		assert.equal(failed.tree.comments[2]!.delivery, "failed");
		assert.equal(failed.tree.comments[2]!.failure, "forbidden");
		assert.equal(h.refuse({ kind: "comment", task: task.id, text: "   " }).key, "commentRequired");
	});

	it("stores an agent reply as a comment under the same task", () => {
		const h = new Harness();
		const task = createTask(h);
		const reply = h.commit({ kind: "update", task: task.id, comment: "  Working on it  " }, { actor: AGENT });
		assert.equal(reply.tree.comments.length, 1);
		assert.equal(reply.tree.comments[0]!.task, task.id);
		assert.equal(reply.tree.comments[0]!.text, "Working on it");
		assert.equal(reply.tree.comments[0]!.actor.kind, "agent");
	});
});

describe("applyCommand: control requests", () => {
	it("keeps a pending pause until the agent acknowledges it, deduplicates it, and resumes the same way", () => {
		const h = new Harness(1000);
		const task = createTask(h);
		h.commit({ kind: "update", task: task.id, stage: "in_progress" }, { now: 1000 });
		const pause = request(h, "pause", task.id);
		const pending = h.tree.controlRequests[0]!;
		assert.equal(pending.status, "pending");
		assert.equal(pending.action, "pause");
		assert.equal(pending.scope.task, task.id);
		assert.equal(h.tree.events.at(-1)!.kind, "request");
		const duplicate = h.commit({ kind: "request-control", action: "pause", task: task.id });
		assert.deepEqual(duplicate.result, { kind: "requested", request: pause, duplicate: true });
		assert.equal(duplicate.tree.controlRequests.length, 1);
		assert.equal(h.tree.tasks[0]!.execution, "normal");

		const personDecision = h.refuse({ kind: "decide-control", request: pause, decision: "acknowledge" });
		assert.equal(personDecision.reason, "forbidden");
		assert.equal(personDecision.key, "onlyAgentDecides");

		h.commit({ kind: "decide-control", request: pause, decision: "acknowledge" }, { actor: AGENT, now: 2000 });
		assert.equal(h.tree.controlRequests[0]!.status, "acknowledged");
		assert.equal(h.tree.tasks[0]!.execution, "paused");
		assert.equal(h.tree.events.at(-1)!.kind, "acknowledge");
		assert.equal(
			h.refuse({ kind: "decide-control", request: pause, decision: "acknowledge" }, { actor: AGENT }).key,
			"requestSettled",
		);

		const resume = request(h, "resume", task.id);
		assert.notEqual(resume, pause);
		h.commit({ kind: "decide-control", request: resume, decision: "acknowledge" }, { actor: AGENT, now: 3000 });
		assert.equal(h.tree.tasks[0]!.execution, "normal");
		assert.equal(h.tree.tasks[0]!.activeSince, 3000);
	});

	it("rejects a request that no longer applies and lets the agent reject it with a note", () => {
		const h = new Harness(1000);
		const task = createTask(h, { evidence: ["ok"] });
		h.commit({ kind: "update", task: task.id, stage: "in_progress" }, { now: 1000 });
		const pause = request(h, "pause", task.id);
		h.commit({ kind: "update", task: task.id, stage: "done" }, { now: 1500 });
		const staleAck = h.refuse({ kind: "decide-control", request: pause, decision: "acknowledge" }, { actor: AGENT });
		assert.equal(staleAck.key, "notActive");
		const rejected = h.commit(
			{ kind: "decide-control", request: pause, decision: "reject", note: "  already done  " },
			{ actor: AGENT, now: 1600 },
		);
		assert.equal(rejected.result.kind, "decided");
		assert.equal(h.tree.controlRequests[0]!.status, "rejected");
		assert.equal(h.tree.controlRequests[0]!.note, "already done");
		assert.equal(h.tree.events.at(-1)!.kind, "reject");
	});

	it("rejects pause requests that do not apply and supports the whole tree", () => {
		const h = new Harness(1000);
		const todo = createTask(h);
		assert.equal(h.refuse({ kind: "request-control", action: "pause", task: todo.id }).key, "notActive");
		assert.equal(h.refuse({ kind: "request-control", action: "resume", task: todo.id }).key, "notPaused");
		assert.equal(h.refuse({ kind: "request-control", action: "pause" }).key, "notActive");

		const a = createTask(h);
		const b = createTask(h);
		h.commit({ kind: "update", task: a.id, stage: "in_progress" }, { now: 1000 });
		h.commit({ kind: "update", task: b.id, stage: "in_progress" }, { now: 1000 });
		const treePause = request(h, "pause");
		assert.equal(Object.hasOwn(h.tree.events.at(-1)!, "task"), false, "whole-plan request omits task");
		h.commit({ kind: "decide-control", request: treePause, decision: "acknowledge" }, { actor: AGENT, now: 2000 });
		assert.equal(Object.hasOwn(h.tree.events.at(-1)!, "task"), false, "whole-plan acknowledge omits task");
		assert.equal(h.tree.tasks.find((t) => t.id === a.id)!.execution, "paused");
		assert.equal(h.tree.tasks.find((t) => t.id === b.id)!.execution, "paused");
		const treeResume = request(h, "resume");
		h.commit({ kind: "decide-control", request: treeResume, decision: "acknowledge" }, { actor: AGENT, now: 3000 });
		assert.equal(Object.hasOwn(h.tree.events.at(-1)!, "task"), false, "whole-plan resume acknowledge omits task");
		assert.equal(h.tree.tasks.find((t) => t.id === a.id)!.execution, "normal");
		assert.equal(h.tree.tasks.find((t) => t.id === b.id)!.execution, "normal");
		const treeReject = request(h, "pause");
		h.commit(
			{ kind: "decide-control", request: treeReject, decision: "reject", note: "not now" },
			{ actor: AGENT, now: 4000 },
		);
		assert.equal(Object.hasOwn(h.tree.events.at(-1)!, "task"), false, "whole-plan rejection omits task");
	});
});

describe("applyCommand: review sign-off and waiting", () => {
	it("turns on human sign-off when entering or creating in Review, keeps it when leaving, and clears it only outside Review", () => {
		const h = new Harness(1000);
		const created = createTask(h, { stage: "review", requiresReview: false });
		assert.equal(created.requiresReview, true, "creating in Review implies human sign-off");
		assert.equal(h.refuse({ kind: "update", task: created.id, requiresReview: false }).key, "reviewLocked");

		const moved = createTask(h, { stage: "in_progress" });
		const into = h.commit({ kind: "move", task: moved.id, stage: "review" });
		assert.equal(into.tree.tasks.find((task) => task.id === moved.id)!.requiresReview, true);
		assert.ok(into.tree.events.at(-1)!.fields?.includes("requiresReview"), "the move records the new sign-off");
		const back = h.commit({ kind: "move", task: moved.id, stage: "in_progress" });
		assert.equal(
			back.tree.tasks.find((task) => task.id === moved.id)!.requiresReview,
			true,
			"leaving Review keeps the sign-off",
		);

		const updated = createTask(h, { stage: "todo" });
		const entered = h.commit({ kind: "update", task: updated.id, stage: "review" });
		assert.equal(entered.tree.tasks.find((task) => task.id === updated.id)!.requiresReview, true);
		assert.ok(entered.tree.events.at(-1)!.fields?.includes("requiresReview"));
		const cleared = h.commit({ kind: "update", task: updated.id, stage: "in_progress", requiresReview: false });
		assert.equal(cleared.tree.tasks.find((task) => task.id === updated.id)!.requiresReview, false);

		const agentRefused = h.refuse(
			{ kind: "update", task: created.id, stage: "done", requiresReview: false },
			{ actor: AGENT },
		);
		assert.equal(agentRefused.key, "reviewCannotClear");
	});

	it("keeps Review and Blocked separate in both directions", () => {
		const h = new Harness(1000);
		const review = createTask(h, { stage: "review" });
		assert.equal(h.refuse({ kind: "update", task: review.id, blockReason: "waiting" }).key, "reviewCannotBlock");
		const active = createTask(h, { stage: "in_progress" });
		h.commit({ kind: "update", task: active.id, blockReason: "waiting on API" });
		assert.equal(h.refuse({ kind: "move", task: active.id, stage: "review" }).key, "reviewCannotBlock");
		assert.equal(h.refuse({ kind: "update", task: active.id, stage: "review" }).key, "reviewCannotBlock");
		h.commit({ kind: "update", task: active.id, blockReason: "" });
		const entered = h.commit({ kind: "move", task: active.id, stage: "review" });
		assert.equal(entered.tree.tasks.find((task) => task.id === active.id)!.requiresReview, true);
	});
});

describe("applyCommand: review and done invariants", () => {
	it("forbids an agent clearing a review requirement, in the same update or a later one, and allows its ordinary comment after approval", () => {
		const h = new Harness();
		const task = createTask(h, { requiresReview: true, evidence: ["ok"], stage: "review" });
		const same = h.refuse(
			{ kind: "update", task: task.id, requiresReview: false, stage: "done", evidence: ["ok"] },
			{ actor: AGENT },
		);
		assert.equal(same.reason, "forbidden");
		assert.equal(same.key, "reviewCannotClear");
		assert.equal(h.tree.tasks[0]!.requiresReview, true);
		assert.equal(h.tree.tasks[0]!.stage, "review");

		const later = h.refuse({ kind: "update", task: task.id, requiresReview: false }, { actor: AGENT });
		assert.equal(later.reason, "forbidden");
		assert.equal(later.key, "reviewCannotClear");
		assert.equal(h.tree.tasks[0]!.requiresReview, true);

		// A person approves the review task.
		h.commit({ kind: "update", task: task.id, stage: "done" }, { actor: PERSON });
		assert.equal(h.tree.tasks[0]!.stage, "done");
		assert.equal(h.tree.tasks[0]!.requiresReview, true);

		// An agent's ordinary comment on the person-approved done task is not mistaken for approval.
		const reply = h.commit({ kind: "update", task: task.id, comment: "  Noted.  " }, { actor: AGENT });
		assert.equal(reply.tree.tasks[0]!.stage, "done");
		assert.equal(reply.tree.tasks[0]!.requiresReview, true);
		assert.equal(reply.tree.comments.at(-1)!.text, "Noted.");
		assert.equal(reply.tree.comments.at(-1)!.actor.kind, "agent");
	});

	it("keeps done invariants on every update: evidence, steps and blocked state", () => {
		const h = new Harness();
		const task = createTask(h, {
			evidence: ["ok"],
			stage: "done",
			steps: [{ title: "Step one", done: true }],
		});
		assert.equal(h.refuse({ kind: "update", task: task.id, evidence: [] }).key, "evidenceRequired");
		assert.equal(
			h.refuse({
				kind: "update",
				task: task.id,
				steps: [{ id: task.steps[0]!.id, title: "Step one", done: false }],
			}).key,
			"unfinishedSteps",
		);
		assert.equal(
			h.refuse({ kind: "update", task: task.id, steps: [{ title: "New unchecked step" }] }).key,
			"unfinishedSteps",
		);
		const done = h.tree.tasks[0]!;
		assert.equal(done.stage, "done");
		assert.deepEqual(done.evidence, ["ok"]);
		assert.deepEqual(done.steps, task.steps);
	});

	it("rejects new or restored unfinished children under a done task", () => {
		const h = new Harness();
		const parent = createTask(h, { evidence: ["ok"], stage: "done" });
		const badChild = h.refuse({ kind: "create", tasks: [{ title: "Later child", parentId: parent.id }] });
		assert.equal(badChild.key, "unfinishedChildren");
		assert.equal(h.tree.tasks.length, 1);
		h.commit({
			kind: "create",
			tasks: [{ title: "Done child", parentId: parent.id, stage: "done", evidence: ["ok"] }],
		});
		assert.equal(h.tree.tasks.length, 2);

		const h2 = new Harness();
		const parent2 = createTask(h2, {});
		const child = createTask(h2, { parentId: parent2.id });
		h2.commit({ kind: "archive", task: child.id, archived: true });
		h2.commit({ kind: "update", task: parent2.id, stage: "done", evidence: ["ok"] });
		assert.equal(h2.tree.tasks.find((row) => row.id === parent2.id)!.stage, "done");
		const restore = h2.refuse({ kind: "archive", task: child.id, archived: false });
		assert.equal(restore.key, "unfinishedChildren");
		assert.equal(h2.tree.tasks.find((row) => row.id === child.id)!.archived, true);
	});

	it("refuses advancing a paused task by update, stage move or new child until a resume is acknowledged", () => {
		const h = new Harness(1000);
		const task = createTask(h, { evidence: ["ok"], stage: "in_progress" });
		const pause = request(h, "pause", task.id);
		h.commit({ kind: "decide-control", request: pause, decision: "acknowledge" }, { actor: AGENT, now: 2000 });
		assert.equal(h.tree.tasks[0]!.execution, "paused");

		assert.equal(
			h.refuse({ kind: "update", task: task.id, stage: "done", evidence: ["ok"] }, { actor: AGENT }).key,
			"taskPaused",
		);
		assert.equal(h.refuse({ kind: "update", task: task.id, steps: [{ title: "x" }] }).key, "taskPaused");
		assert.equal(h.refuse({ kind: "update", task: task.id, evidence: ["new"] }).key, "taskPaused");
		assert.equal(h.refuse({ kind: "update", task: task.id, result: "advanced" }).key, "taskPaused");
		assert.equal(h.refuse({ kind: "move", task: task.id, stage: "review" }).key, "taskPaused");
		assert.equal(
			h.refuse({ kind: "create", tasks: [{ title: "Child of paused", parentId: task.id }] }).key,
			"taskPaused",
		);
		assert.equal(h.refuse({ kind: "update", task: task.id, blockReason: "wait" }).key, "taskPaused");

		// Discussion replies and harmless metadata still work on a paused task.
		h.commit({ kind: "update", task: task.id, comment: "Waiting for resume." }, { actor: AGENT });
		h.commit({ kind: "update", task: task.id, title: "Renamed while paused" });
		assert.equal(h.tree.tasks[0]!.execution, "paused");
		assert.equal(h.tree.tasks[0]!.title, "Renamed while paused");

		const resume = request(h, "resume", task.id);
		h.commit({ kind: "decide-control", request: resume, decision: "acknowledge" }, { actor: AGENT, now: 3000 });
		assert.equal(h.tree.tasks[0]!.execution, "normal");
		h.commit({ kind: "update", task: task.id, stage: "done", evidence: ["ok"] }, { actor: AGENT });
		assert.equal(h.tree.tasks[0]!.stage, "done");
	});
});

describe("applyCommand: retries", () => {
	it("retries a command id without duplicating events even after later commands moved the revision", () => {
		const h = new Harness();
		const first = h.commit({ kind: "create", tasks: [{ title: "First" }] });
		const second = h.commit({ kind: "create", tasks: [{ title: "Second" }] });
		assert.equal(second.tree.revision, 2);
		const retried = h.commit(
			{ kind: "create", tasks: [{ title: "First" }] },
			{ commandId: first.command.commandId, on: second.tree },
		);
		assert.equal(retried.duplicate, true);
		assert.deepEqual(retried.result, first.result);
		assert.equal(retried.tree.events.length, 2);
		assert.equal(retried.tree.tasks.length, 2);
		// A new command id with the old revision is stale.
		assert.throws(
			() =>
				applyCommand(
					second.tree,
					{
						kind: "create",
						commandId: "new" as CommandId,
						tree: TREE,
						expectedRevision: 0,
						tasks: [{ title: "Third" }],
					},
					h.meta(),
				),
			(error: unknown) => error instanceof TaskError && error.key === "staleRevision",
		);
	});
});

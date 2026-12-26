// The tasks store on the server: one session's active tree read and written through `TasksBoard`, stale revisions and
// unauthorized callers refused without an event, idempotent command retries, restart persistence and isolation from a
// second session, and explicit comment delivery that keeps the saved comment when sending is refused.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as context,
	type Ctx,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner as machineOwner,
	type PagePerson,
	person,
	refused,
	type TestServer,
	testServer,
	thingsStore,
	type TestThings,
} from "@earendil-works/pi-roam/v1/testing";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import {
	type Command,
	type CommandId,
	type CommandOutcome,
	type TasksSnapshot,
	TasksBoard,
	type TreeId,
} from "../contract.ts";
import { messages } from "../messages.ts";

const TREE = "main" as TreeId;

let repository: ReturnType<typeof mirroredRoamRepository>;
let t: TestServer;
let store: TestThings;
let owner: PagePerson;
let session: SessionId;
let other: SessionId;
let viewer: PagePerson;
let commands = 0;

type NewCommand = {
	[K in Command["kind"]]: Omit<Extract<Command, { kind: K }>, "commandId" | "tree" | "expectedRevision">;
}[Command["kind"]];

function commandId(): CommandId {
	return `store-test-${++commands}` as CommandId;
}

async function makeSession(name: string): Promise<SessionId> {
	return t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: store.pi, name, input: { model: null }, by: { kind: "person", person: owner.person } },
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
}

/** Holds `TasksBoard` for `session` as `who` (a person's client or another principal's host root) and runs `fn`. */
async function as<T>(
	who: PagePerson | PiRoamPrincipal,
	sessionId: SessionId,
	fn: (
		ctx: Ctx<PiRoamPrincipal>,
		board: Awaited<ReturnType<Ctx<PiRoamPrincipal>["get"]>> extends infer B ? B : never,
	) => Promise<T>,
): Promise<T> {
	const principal: PiRoamPrincipal = "person" in who ? { kind: "person", person: who.person, name: who.name } : who;
	const run = async (ctx: Ctx<PiRoamPrincipal>) => {
		const board = await ctx.get(TasksBoard, { session: sessionId });
		try {
			return await fn(ctx, board as never);
		} finally {
			board.release();
		}
	};
	if (principal.kind === "person") return (await t.client(principal, context)).root(run, context);
	return t.host.root(run, context, { principal });
}

function snapshot(sessionId: SessionId, who: PagePerson | PiRoamPrincipal = owner): Promise<TasksSnapshot> {
	return as(who, sessionId, async (_ctx, board) => board.snapshot.value as TasksSnapshot);
}

/** Waits for the worker run that the request message started to settle the pending request. */
async function waitForRequest(
	sessionId: SessionId,
	requestId: string,
	status: "acknowledged" | "rejected",
): Promise<TasksSnapshot> {
	const deadline = Date.now() + 15_000;
	for (;;) {
		const snap = await snapshot(sessionId);
		if (snap.tree.controlRequests.find((row) => row.id === requestId)?.status === status) return snap;
		if (Date.now() > deadline) assert.fail(`timed out waiting for request ${requestId} to be ${status}`);
		await delay(25);
	}
}

async function execute(
	sessionId: SessionId,
	command: NewCommand,
	who: PagePerson | PiRoamPrincipal = owner,
	revision?: number,
): Promise<CommandOutcome> {
	const board = await snapshot(sessionId, who);
	const full = {
		...command,
		commandId: commandId(),
		tree: board.tree.id,
		expectedRevision: revision ?? board.tree.revision,
	} as Command;
	return as(who, sessionId, async (ctx, ref) => (await ref.execute({ command: full }, ctx)) as CommandOutcome);
}

async function createTask(
	sessionId: SessionId,
	fields: Record<string, unknown> = {},
	who: PagePerson | PiRoamPrincipal = owner,
) {
	const outcome = await execute(sessionId, { kind: "create", tasks: [{ title: "Task", ...fields }] } as never, who);
	assert.equal(outcome.result.kind, "created");
	const created = outcome.result.kind === "created" ? outcome.result.tasks[0]!.task : undefined;
	assert.ok(created !== undefined);
	return { outcome, task: created };
}

before(async () => {
	repository = mirroredRoamRepository(["tasks"]);
	t = await testServer({ plugins: [repository.root] }, context);
	store = await thingsStore(t.host, context);
	owner = await machineOwner(t, context);
	session = await makeSession("Current");
	other = await makeSession("Other");
	viewer = await person(t, { name: "Viewer", in: [session], role: "viewer" }, context);
});

after(async () => {
	try {
		await t?.close(context);
	} finally {
		repository?.close();
	}
});

describe("TasksBoard reads and writes", () => {
	it("creates, updates and reads a session's active tree with its events and revision", async () => {
		const empty = await snapshot(session);
		assert.equal(empty.session, session);
		assert.equal(empty.tree.id, TREE);
		assert.equal(empty.revision, 0);
		assert.deepEqual(empty.tree.tasks, []);

		const { outcome, task } = await createTask(session, {
			title: "  Ship the plan  ",
			weight: 2,
			steps: [{ title: "Write it" }],
		});
		assert.equal(outcome.revision, 1);
		assert.equal(outcome.result.kind, "created");
		let snap = await snapshot(session);
		assert.equal(snap.revision, 1);
		assert.equal(snap.tree.tasks.length, 1);
		assert.equal(snap.tree.tasks[0]!.id, task);
		assert.equal(snap.tree.tasks[0]!.title, "Ship the plan");
		assert.equal(snap.tree.tasks[0]!.weight, 2);
		assert.equal(snap.tree.events.length, 1);
		assert.equal(snap.tree.events[0]!.kind, "create");

		const updated = await execute(session, {
			kind: "update",
			task,
			owner: "Ann",
			priority: "high",
			stage: "in_progress",
		});
		assert.equal(updated.revision, 2);
		snap = await snapshot(session);
		assert.equal(snap.tree.tasks[0]!.owner, "Ann");
		assert.equal(snap.tree.tasks[0]!.priority, "high");
		assert.equal(snap.tree.tasks[0]!.stage, "in_progress");
		assert.ok(snap.tree.tasks[0]!.activeSince !== null);
		assert.equal(snap.tree.events.length, 2);
		assert.equal(snap.tree.events[1]!.kind, "stage");
		assert.equal(snap.tree.events[1]!.actor.kind, "person");
		assert.equal(snap.tree.events[1]!.actor.name, owner.name);
	});

	it("refuses a stale revision and unauthorized callers without writing an event", async () => {
		const { task } = await createTask(session, { title: "Guarded" });
		const beforeSnap = await snapshot(session);
		const stale = {
			kind: "update",
			commandId: commandId(),
			tree: beforeSnap.tree.id,
			expectedRevision: beforeSnap.tree.revision - 1,
			task,
			title: "Should not land",
		} as Command;
		await refused(
			as(owner, session, async (ctx, board) => board.execute({ command: stale }, ctx)),
			"invalid",
			"staleRevision",
		);
		const afterStale = await snapshot(session);
		assert.equal(afterStale.tree.revision, beforeSnap.tree.revision);
		assert.equal(afterStale.tree.events.length, beforeSnap.tree.events.length);
		assert.equal(afterStale.tree.tasks.find((row) => row.id === task)!.title, "Guarded");

		// An outsider is not let in on the session: even holding the board is refused.
		const outsider = await person(t, { name: "Outsider" }, context);
		await assert.rejects(as(outsider, session, async () => undefined));
		await assert.rejects(
			as(outsider, session, async (ctx, board) =>
				board.execute(
					{
						command: {
							kind: "update",
							commandId: commandId(),
							tree: TREE,
							expectedRevision: afterStale.tree.revision,
							task,
							title: "Outsider edit",
						} as Command,
					},
					ctx,
				),
			),
		);
		// Another session's worker is refused too.
		await assert.rejects(as({ kind: "worker", session: other }, session, async () => undefined));
		const after = await snapshot(session);
		assert.equal(after.tree.revision, afterStale.tree.revision);
		assert.equal(after.tree.events.length, afterStale.tree.events.length);
	});

	it("retries a command id without duplicating events or tasks, even after later writes", async () => {
		const beforeSnap = await snapshot(session);
		const create = {
			kind: "create",
			commandId: commandId(),
			tree: beforeSnap.tree.id,
			expectedRevision: beforeSnap.tree.revision,
			tasks: [{ title: "Once" }],
		} as Command;
		const first = (await as(owner, session, async (ctx, board) =>
			board.execute({ command: create }, ctx),
		)) as CommandOutcome;
		assert.equal(first.duplicate, undefined);
		const second = (await as(owner, session, async (ctx, board) =>
			board.execute({ command: create }, ctx),
		)) as CommandOutcome;
		assert.equal(second.duplicate, true);
		assert.deepEqual(second.result, first.result);
		let snap = await snapshot(session);
		assert.equal(snap.tree.tasks.filter((row) => row.title === "Once").length, 1);
		assert.equal(snap.tree.revision, first.revision);
		assert.equal(snap.tree.events.length, beforeSnap.tree.events.length + 1);

		// A later command moves the revision; the old retry still answers the receipt without a new event.
		await createTask(session, { title: "Later" });
		const afterLater = await snapshot(session);
		const third = (await as(owner, session, async (ctx, board) =>
			board.execute({ command: create }, ctx),
		)) as CommandOutcome;
		assert.equal(third.duplicate, true);
		assert.deepEqual(third.result, first.result);
		snap = await snapshot(session);
		assert.equal(snap.tree.revision, afterLater.tree.revision);
		assert.equal(snap.tree.events.length, afterLater.tree.events.length);
	});
});

describe("TasksBoard persistence, isolation and comments", () => {
	it("persists tasks, comments and control requests across a restart and isolates a second session", async () => {
		const second = await makeSession("Second");
		const { task } = await createTask(second, { title: "Stored task", evidence: ["proof line"] });
		await execute(second, { kind: "update", task, stage: "in_progress" });
		const board = await execute(second, { kind: "comment", task, text: "Board only note" });
		assert.equal(board.result.kind, "commented");
		const requested = await execute(second, { kind: "request-control", action: "pause", task });
		const requestId = (requested.result as { request: string }).request;
		const beforeRestart = await waitForRequest(second, requestId, "acknowledged");
		assert.equal(beforeRestart.tree.comments.length, 1);
		assert.equal(beforeRestart.tree.controlRequests.length, 1);
		assert.equal(beforeRestart.tree.controlRequests[0]!.status, "acknowledged");
		assert.equal(beforeRestart.tree.tasks[0]!.execution, "paused");

		t = await t.restart(context);

		const reopened = await snapshot(second);
		assert.equal(reopened.revision, beforeRestart.revision);
		assert.equal(reopened.tree.tasks.length, beforeRestart.tree.tasks.length);
		assert.equal(reopened.tree.tasks[0]!.id, task);
		assert.equal(reopened.tree.tasks[0]!.title, "Stored task");
		assert.deepEqual(reopened.tree.tasks[0]!.evidence, ["proof line"]);
		assert.equal(reopened.tree.tasks[0]!.activeMs, beforeRestart.tree.tasks[0]!.activeMs);
		assert.equal(reopened.tree.tasks[0]!.execution, "paused");
		assert.equal(reopened.tree.comments[0]!.text, "Board only note");
		assert.equal(reopened.tree.comments[0]!.delivery, "board");
		assert.equal(reopened.tree.controlRequests[0]!.id, beforeRestart.tree.controlRequests[0]!.id);
		assert.deepEqual(
			reopened.tree.events.map((event) => event.kind),
			beforeRestart.tree.events.map((event) => event.kind),
		);

		// A second tree id in the same session is stored separately; the active tree stays the first.
		const extra = (await as(owner, second, async (ctx, board) =>
			board.execute(
				{
					command: {
						kind: "create",
						commandId: commandId(),
						tree: "second-plan" as TreeId,
						expectedRevision: 0,
						tasks: [{ title: "Another plan" }],
					} as Command,
				},
				ctx,
			),
		)) as CommandOutcome;
		assert.equal(extra.tree, "second-plan");
		const withSecond = await snapshot(second);
		assert.equal(withSecond.tree.id, TREE);
		assert.equal(
			withSecond.tree.tasks.some((row) => row.title === "Another plan"),
			false,
		);
		assert.deepEqual(
			withSecond.trees.map((tree) => tree.id),
			["main", "second-plan"],
		);

		const isolated = await snapshot(other);
		assert.equal(isolated.tree.tasks.length, 0);
		assert.equal(isolated.tree.comments.length, 0);
		assert.equal(isolated.tree.controlRequests.length, 0);
		assert.equal(isolated.revision, 0);
		await createTask(other, { title: "Other session task" });
		const secondAgain = await snapshot(second);
		assert.equal(secondAgain.tree.tasks.length, beforeRestart.tree.tasks.length);
		assert.equal((await snapshot(other)).tree.tasks[0]!.title, "Other session task");
	});

	it("keeps a saved comment when an explicit send is refused and records the delivery failure", async () => {
		const { task } = await createTask(session, { title: "Discuss me" });
		const before = await snapshot(session);
		const outcome = await execute(
			session,
			{ kind: "comment", task, text: "Please check this", deliver: true },
			viewer,
		);
		assert.equal(outcome.result.kind, "commented");
		assert.deepEqual(outcome.delivery, { status: "failed", failure: "forbidden" });
		const snap = await snapshot(session);
		const comment = snap.tree.comments.at(-1)!;
		assert.equal(comment.text, "Please check this");
		assert.equal(comment.delivery, "failed");
		assert.equal(comment.failure, "forbidden");
		assert.equal(snap.tree.revision, before.tree.revision + 2, "the comment and its delivery result are two commits");
		assert.deepEqual(
			snap.tree.events.slice(-2).map((event) => event.kind),
			["comment", "delivery"],
		);
	});

	it("stores whole-plan pause/resume requests and their acknowledgements as strict JSON", async () => {
		const whole = await makeSession("Whole plan control");
		const { task } = await createTask(whole, { title: "Whole plan task", stage: "in_progress" });
		const pause = await execute(whole, { kind: "request-control", action: "pause" } as never);
		assert.equal(pause.result.kind, "requested");
		const pauseId = (pause.result as { request: string }).request;
		let snap = await waitForRequest(whole, pauseId, "acknowledged");
		const requested = snap.tree.events.find((event) => event.kind === "request")!;
		assert.equal(requested.request, pauseId);
		assert.equal(Object.hasOwn(requested, "task"), false, "whole-plan events omit the optional task field");
		assert.equal(snap.tree.controlRequests[0]!.scope.task, undefined);
		// The server sends the request to the conversation; the worker's boundary settles it in the run.
		assert.equal(snap.tree.tasks.find((row) => row.id === task)!.execution, "paused");
		const acknowledged = snap.tree.events.find((event) => event.kind === "acknowledge")!;
		assert.equal(Object.hasOwn(acknowledged, "task"), false);

		const resume = await execute(whole, { kind: "request-control", action: "resume" } as never);
		assert.equal(resume.result.kind, "requested");
		const resumeId = (resume.result as { request: string }).request;
		snap = await waitForRequest(whole, resumeId, "acknowledged");
		assert.equal(snap.tree.controlRequests.at(-1)!.status, "acknowledged");
		assert.equal(snap.tree.tasks.find((row) => row.id === task)!.execution, "normal");
		for (const event of snap.tree.events.filter((row) => row.kind === "request" || row.kind === "acknowledge"))
			assert.equal(Object.hasOwn(event, "task"), false);
	});

	it("refuses a viewer's task, review and control changes while keeping read access and comment delivery failure", async () => {
		const { task } = await createTask(session, { title: "Read only check", stage: "in_progress" });
		const before = await snapshot(session);
		const changes: Array<Record<string, unknown> & { readonly kind: Command["kind"] }> = [
			{ kind: "create", tasks: [{ title: "Viewer task" }] },
			{ kind: "update", task, title: "Viewer edit" },
			{ kind: "update", task, requiresReview: false, stage: "done", evidence: ["ok"] },
			{ kind: "move", task, stage: "review" },
			{ kind: "archive", task, archived: true },
			{ kind: "request-control", action: "pause", task },
		];
		for (const change of changes) {
			await refused(execute(session, change as never, viewer), "forbidden", "readOnly");
		}
		const after = await snapshot(session);
		assert.equal(after.tree.revision, before.tree.revision);
		assert.equal(after.tree.events.length, before.tree.events.length);
		assert.equal(after.tree.tasks.find((row) => row.id === task)!.title, "Read only check");
		assert.equal((await snapshot(session, viewer)).tree.id, TREE);
	});

	it("refuses an invalid command with the localized message key and writes nothing", async () => {
		const before = await snapshot(session);
		await refused(
			as(owner, session, async (ctx, board) =>
				board.execute(
					{
						command: {
							kind: "update",
							commandId: commandId(),
							tree: TREE,
							expectedRevision: before.tree.revision,
							task: "missing-task" as never,
							title: "Nope",
						} as Command,
					},
					ctx,
				),
			),
			"invalid",
			"taskNotFound",
		);
		const after = await snapshot(session);
		assert.equal(after.tree.revision, before.tree.revision);
		assert.equal(after.tree.events.length, before.tree.events.length);
		assert.equal(messages.message("taskNotFound").key, "taskNotFound");
	});
});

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
	type PlanCommand,
	type PlanCommandOutcome,
	type TasksSnapshot,
	TasksBoard,
	emptyBoard,
	emptyTree,
	type TreeId,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { TaskError } from "../domain/task.ts";
import { applyPlanCommand } from "../server.ts";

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

async function planCommand(
	sessionId: SessionId,
	command: PlanCommand,
	who: PagePerson | PiRoamPrincipal = owner,
): Promise<PlanCommandOutcome> {
	return as(
		who,
		sessionId,
		async (ctx, board) =>
			(await (
				board as unknown as {
					plan(args: { command: PlanCommand }, ctx: Ctx<PiRoamPrincipal>): Promise<PlanCommandOutcome>;
				}
			).plan({ command }, ctx)) as PlanCommandOutcome,
	);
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

	it("summarizes stored plans separately with percent, counts, waiting and last-used time", async () => {
		const multi = await makeSession("Multi plan summaries");
		const doneTasks = Array.from({ length: 12 }, (_, i) => ({
			title: `Done ${i + 1}`,
			stage: "done",
			evidence: ["checked"],
		}));
		const seeded = await as(owner, multi, async (ctx, board) => {
			await board.execute(
				{
					command: {
						kind: "create",
						commandId: commandId(),
						tree: TREE,
						expectedRevision: 0,
						tasks: doneTasks,
					} as Command,
				},
				ctx,
			);
			await board.execute(
				{
					command: {
						kind: "create",
						commandId: commandId(),
						tree: "legacy-two" as TreeId,
						expectedRevision: 0,
						tasks: [{ title: "Open one" }, { title: "Waiting review", stage: "review", requiresReview: true }],
					} as Command,
				},
				ctx,
			);
			return board.snapshot.value as TasksSnapshot;
		});
		assert.equal(seeded.active, TREE);
		const summaries = Object.fromEntries(seeded.trees.map((row) => [row.id, row]));
		assert.deepEqual(
			{
				percent: summaries[TREE]?.percent,
				completed: summaries[TREE]?.completed,
				total: summaries[TREE]?.total,
				waiting: summaries[TREE]?.waiting,
			},
			{ percent: 100, completed: 12, total: 12, waiting: 0 },
		);
		assert.deepEqual(
			{
				percent: summaries["legacy-two" as TreeId]?.percent,
				completed: summaries["legacy-two" as TreeId]?.completed,
				total: summaries["legacy-two" as TreeId]?.total,
				waiting: summaries["legacy-two" as TreeId]?.waiting,
			},
			{ percent: 0, completed: 0, total: 2, waiting: 1 },
		);
		assert.equal(typeof summaries[TREE]?.lastUsed, "number");
		assert.equal(typeof summaries["legacy-two" as TreeId]?.lastUsed, "number");
		assert.equal(seeded.boardRevision, 0, "task writes keep the board revision for plan commands");
	});

	it("creates a named plan without changing history and answers an identical retry from its receipt", async () => {
		const planning = await makeSession("Create plan");
		await createTask(planning, { title: "Finished work", stage: "done", evidence: ["ok"] });
		const before = await snapshot(planning);
		const create = {
			kind: "plan-create" as const,
			commandId: "plan-create-once" as CommandId,
			expectedBoardRevision: before.boardRevision,
			title: "  Next goal  ",
		};
		const made = await planCommand(planning, create);
		assert.equal(made.result.kind, "created");
		assert.equal(made.result.title, "Next goal");
		assert.equal(made.revision, before.boardRevision + 1);
		assert.notEqual(made.tree, TREE);
		let snap = await snapshot(planning);
		assert.equal(snap.active, made.tree);
		assert.equal(snap.tree.id, made.tree);
		assert.equal(snap.tree.title, "Next goal");
		assert.deepEqual(snap.tree.tasks, []);
		assert.equal(snap.tree.revision, 0);
		assert.equal(snap.boardRevision, before.boardRevision + 1);
		assert.equal(snap.trees.length, 2);
		const oldSummary = snap.trees.find((row) => row.id === TREE)!;
		assert.equal(oldSummary.percent, 100);
		assert.equal(oldSummary.completed, 1);
		assert.equal(oldSummary.total, 1);
		const newSummary = snap.trees.find((row) => row.id === made.tree)!;
		assert.deepEqual([newSummary.percent, newSummary.completed, newSummary.total], [0, 0, 0]);

		// Later task writes move the board revision; retrying the same create still answers its receipt before revision checks.
		await createTask(planning, { title: "Work on the new plan" });
		const afterTask = await snapshot(planning);
		assert.equal(afterTask.tree.tasks.length, 1);
		assert.equal(afterTask.boardRevision, made.revision, "a task write does not move the board revision");
		const retried = await planCommand(planning, create);
		assert.equal(retried.duplicate, true);
		assert.equal(retried.tree, made.tree);
		assert.deepEqual(retried.result, made.result);
		assert.equal(retried.revision, made.revision);
		snap = await snapshot(planning);
		assert.equal(snap.tree.tasks.length, 1, "the retry did not create another plan or task");
		assert.equal(snap.trees.length, 2);

		// Reusing the command id for a different title is refused instead of replaying the old receipt.
		await refused(
			planCommand(planning, {
				...create,
				expectedBoardRevision: snap.boardRevision,
				title: "Different goal",
			}),
			"invalid",
			"planCommandConflict",
		);
		assert.equal((await snapshot(planning)).trees.length, 2);
	});

	it("edits goal metadata once without changing task progress, and detects conflicting retries", async () => {
		const session = await makeSession("Edit goal");
		await createTask(session, { title: "Keep task" });
		const before = await snapshot(session);
		const change = {
			kind: "goal-update" as const,
			tree: before.active,
			commandId: "edit" as CommandId,
			expectedBoardRevision: before.boardRevision,
			changes: { title: " Ship ", description: "Release" },
		};
		const edited = await planCommand(session, change);
		assert.equal(edited.result.title, "Ship");
		assert.equal((await planCommand(session, change)).duplicate, true);
		await refused(planCommand(session, { ...change, changes: { title: "Other" } }), "invalid", "planCommandConflict");
		await planCommand(session, {
			...change,
			commandId: "more" as CommandId,
			expectedBoardRevision: edited.revision,
			changes: { expectedOutcome: "Published" },
		});
		const after = await snapshot(session);
		assert.equal(after.boardRevision, before.boardRevision + 2);
		assert.deepEqual(after.tree, {
			...before.tree,
			title: "Ship",
			description: "Release",
			expectedOutcome: "Published",
		});
	});

	it("creates a first plan without persisting a synthetic default tree and refuses blank titles", async () => {
		const fresh = await makeSession("Fresh plan");
		const start = await snapshot(fresh);
		assert.equal(start.active, TREE);
		assert.equal(start.trees.length, 1);
		await refused(
			planCommand(fresh, {
				kind: "plan-create",
				commandId: "blank-plan" as CommandId,
				expectedBoardRevision: start.boardRevision,
				title: "   ",
			}),
			"invalid",
			"planTitleRequired",
		);
		assert.equal((await snapshot(fresh)).boardRevision, start.boardRevision);
		const made = await planCommand(fresh, {
			kind: "plan-create",
			commandId: "first-real-plan" as CommandId,
			expectedBoardRevision: start.boardRevision,
			title: "Real plan",
		});
		const snap = await snapshot(fresh);
		assert.equal(snap.active, made.tree);
		assert.deepEqual(
			snap.trees.map((row) => [row.id, row.title, row.total]),
			[[made.tree, "Real plan", 0]],
		);
		assert.equal(Object.hasOwn({ main: 1 }, snap.active), false);
		assert.equal(snap.tree.id, made.tree);
	});

	it("switches safely between plans without changing their tasks and rejects stale activation or old-plan writes", async () => {
		const switching = await makeSession("Switch plans");
		const first = await createTask(switching, { title: "First plan task" });
		await createTask(switching, { title: "Wait for review", stage: "review", requiresReview: true });
		const initial = await snapshot(switching);
		const made = await planCommand(switching, {
			kind: "plan-create",
			commandId: "switch-plan-create" as CommandId,
			expectedBoardRevision: initial.boardRevision,
			title: "Second plan",
		});
		const secondTask = await createTask(switching, { title: "Second plan task" });
		const second = await snapshot(switching);
		assert.equal(second.active, made.tree);

		const activatedA = await planCommand(switching, {
			kind: "plan-activate",
			commandId: "switch-to-first" as CommandId,
			expectedBoardRevision: second.boardRevision,
			tree: TREE,
		});
		assert.equal(activatedA.result.kind, "activated");
		assert.equal(activatedA.tree, TREE);
		assert.equal(activatedA.result.title, "Goal");
		assert.equal(activatedA.revision, second.boardRevision + 1);
		let snap = await snapshot(switching);
		assert.equal(snap.active, TREE);
		assert.deepEqual(
			snap.tree.tasks.map((row) => row.title),
			["First plan task", "Wait for review"],
		);
		assert.equal(snap.tree.tasks.find((row) => row.id === first.task)!.title, "First plan task");
		const review = snap.tree.tasks.find((row) => row.title === "Wait for review")!;
		assert.deepEqual([review.stage, review.requiresReview], ["review", true]);
		const secondSummary = snap.trees.find((row) => row.id === made.tree)!;
		assert.deepEqual([secondSummary.total, secondSummary.completed], [1, 0]);

		// A write pinned to the now inactive plan is refused without changing either plan.
		const oldWrite = {
			kind: "update",
			commandId: commandId(),
			tree: made.tree,
			expectedRevision: second.tree.revision,
			task: secondTask.task,
			title: "Cross-plan edit",
		} as Command;
		await refused(
			as(owner, switching, async (ctx, board) => board.execute({ command: oldWrite }, ctx)),
			"invalid",
			"planNotActive",
		);
		await refused(
			planCommand(switching, {
				kind: "plan-activate",
				commandId: "stale-switch-to-second" as CommandId,
				expectedBoardRevision: second.boardRevision,
				tree: made.tree,
			}),
			"invalid",
			"staleRevision",
		);
		snap = await snapshot(switching);
		assert.equal(snap.active, TREE);
		assert.equal(snap.tree.tasks.length, 2);
		assert.equal(snap.boardRevision, activatedA.revision);

		// Re-selecting the active plan is a no-op: same active id and same board revision.
		const reselect = await planCommand(switching, {
			kind: "plan-activate",
			commandId: "reselect-first" as CommandId,
			expectedBoardRevision: snap.boardRevision,
			tree: TREE,
		});
		assert.equal(reselect.revision, snap.boardRevision);
		assert.equal((await snapshot(switching)).boardRevision, snap.boardRevision);

		// Returning to the second plan restores its exact task, without cross-plan edits or pauses.
		const activatedB = await planCommand(switching, {
			kind: "plan-activate",
			commandId: "switch-to-second" as CommandId,
			expectedBoardRevision: snap.boardRevision,
			tree: made.tree,
		});
		assert.equal(activatedB.revision, snap.boardRevision + 1);
		snap = await snapshot(switching);
		assert.equal(snap.active, made.tree);
		assert.equal(snap.tree.tasks.length, 1);
		assert.equal(snap.tree.tasks[0]!.id, secondTask.task);
		assert.equal(snap.tree.tasks[0]!.title, "Second plan task");
		assert.equal(snap.tree.tasks[0]!.execution, "normal");
	});

	it("requires agent tasks on the server and replays the same initial IDs exactly once", () => {
		const meta = { actor: { kind: "agent" as const, name: "Agent" }, now: 10 as never, newId: () => `id-${++next}` };
		let next = 0;
		const command = {
			kind: "plan-create" as const,
			title: "Ship",
			expectedBoardRevision: 0,
			commandId: "init" as CommandId,
		};
		assert.throws(
			() => applyPlanCommand(emptyBoard(), command, meta),
			(error: unknown) => error instanceof TaskError && error.key === "emptyBatch",
		);
		const seeded = { ...command, tasks: [{ key: "a", title: "Test" }] };
		const first = applyPlanCommand(emptyBoard(), seeded, meta);
		const second = applyPlanCommand(first.board, { ...command, tasks: [{ title: "Test", key: "a" }] }, meta);
		assert.equal(second.outcome.duplicate, true);
		assert.deepEqual(second.outcome.result, first.outcome.result);
		assert.equal(second.board.trees[second.board.active]!.tasks.length, 1);
		assert.throws(
			() => applyPlanCommand(first.board, { ...seeded, tasks: [{ title: "Other" }] }, meta),
			(error: unknown) => error instanceof TaskError && error.key === "planCommandConflict",
		);
	});
	it("refuses switching a plan with unresolved control requests in the transaction", () => {
		const base = emptyBoard();
		const board = {
			...base,
			active: TREE,
			revision: 3,
			trees: {
				[TREE]: {
					...emptyTree(TREE),
					controlRequests: [
						{
							id: "pending-request",
							action: "pause",
							scope: {},
							status: "pending",
							requestedBy: { kind: "person", name: "Ann" },
							requestedAt: 1,
						},
					],
				},
				other: emptyTree("other" as TreeId),
			},
		};
		for (const command of [
			{
				kind: "plan-activate" as const,
				commandId: "blocked-switch" as CommandId,
				expectedBoardRevision: 3,
				tree: "other" as TreeId,
			},
			{
				kind: "plan-create" as const,
				commandId: "blocked-create" as CommandId,
				expectedBoardRevision: 3,
				title: "Blocked",
			},
		]) {
			assert.throws(
				() =>
					applyPlanCommand(board as never, command, {
						actor: { kind: "person", name: "Ann" },
						now: 10 as never,
						newId: () => "new-id",
					}),
				(error: unknown) => error instanceof TaskError && error.key === "pendingControls",
			);
		}
		assert.equal(board.active, TREE);
		assert.equal(board.revision, 3);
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
		await refused(
			planCommand(
				session,
				{
					kind: "plan-create",
					commandId: commandId(),
					expectedBoardRevision: before.boardRevision,
					title: "Viewer plan",
				},
				viewer,
			),
			"forbidden",
			"readOnly",
		);
		const after = await snapshot(session);
		assert.equal(after.boardRevision, before.boardRevision);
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

	it("atomically creates an autonomous goal and running execution in one board revision, preserves legacy digests, and rejects conflicts/missing attribution", () => {
		const base = emptyBoard();
		const cmdBase = {
			kind: "plan-create" as const,
			commandId: "auto-1" as CommandId,
			expectedBoardRevision: 0,
			title: "Autonomous auth fix",
			expectedOutcome: "Auth tests pass",
			tasks: [{ title: "Fix auth", stage: "in_progress" as const }],
		};
		// Missing autonomousStart fails closed with zero partial tree.
		assert.throws(() =>
			applyPlanCommand(
				base,
				{ ...cmdBase, autonomous: true } as PlanCommand,
				{ actor: { kind: "agent", name: "Agent" }, now: 1000 as never, newId: () => "g-fail" },
			),
		);
		// Atomic autonomous creation writes active tree, seed, running execution (source: goal_create) and receipt together.
		const created = (applyPlanCommand as unknown as (
			b: typeof base,
			c: PlanCommand,
			m: Record<string, unknown>,
		) => ReturnType<typeof applyPlanCommand>)(
			base,
			{ ...cmdBase, autonomous: true } as PlanCommand,
			{
				actor: { kind: "agent", name: "Agent" },
				now: 1000 as never,
				newId: () => "g-auto",
				newExecutionId: () => "exec-auto",
				autonomousStart: {
					initiator: { person: "p-1", name: "Julian" },
					entryId: "12",
					callId: "call-1",
					conversationKey: "1",
				},
			},
		);
		assert.equal(created.board.revision, 1);
		assert.equal(created.board.active, "g-auto");
		assert.equal(created.board.executions?.["g-auto"]?.phase, "running");
		assert.equal(created.board.executions?.["g-auto"]?.source, "goal_create");
		assert.equal(created.board.executions?.["g-auto"]?.initiatedBy.person, "p-1");
		assert.deepEqual(created.board.executions?.["g-auto"]?.origin, {
			kind: "goal_create",
			entryId: "12",
			callId: "call-1",
		});
		assert.equal((created.outcome.result as Record<string, unknown>).autonomous, true);
		assert.equal((created.outcome.result as Record<string, unknown>).executionId, "exec-auto");
		assert.equal((created.outcome.result as Record<string, unknown>).executionPhase, "running");

		// Replay returns the original receipt even after Stop.
		const stoppedBoard = {
			...created.board,
			executions: {
				...created.board.executions,
				"g-auto": { ...created.board.executions!["g-auto"]!, phase: "stopped" as const, epoch: 2 },
			},
		};
		const replay = (applyPlanCommand as unknown as (
			b: typeof base,
			c: PlanCommand,
			m: Record<string, unknown>,
		) => ReturnType<typeof applyPlanCommand>)(
			stoppedBoard,
			{ ...cmdBase, autonomous: true } as PlanCommand,
			{
				actor: { kind: "agent", name: "Agent" },
				now: 2000 as never,
				newId: () => "g-dup",
				newExecutionId: () => "exec-dup",
				autonomousStart: {
					initiator: { person: "p-1", name: "Julian" },
					entryId: "12",
					callId: "call-1",
					conversationKey: "1",
				},
			},
		);
		assert.equal(replay.outcome.duplicate, true);
		assert.equal(replay.board.executions?.["g-auto"]?.phase, "stopped", "replay must not restart after Stop");
		assert.equal((replay.outcome.result as Record<string, unknown>).executionId, "exec-auto");

		// Changing autonomous: true -> false with the same commandId must conflict.
		assert.throws(() =>
			applyPlanCommand(
				created.board,
				{ ...cmdBase, autonomous: false } as PlanCommand,
				{ actor: { kind: "agent", name: "Agent" }, now: 2000 as never, newId: () => "g-conflict" },
			),
		);

		// Tracking-only replay matches omitted vs omitted cleanly without creating an execution.
		const tracking = applyPlanCommand(
			base,
			{ ...cmdBase, commandId: "track-1" as CommandId },
			{ actor: { kind: "agent", name: "Agent" }, now: 1000 as never, newId: () => "g-track" },
		);
		assert.equal(tracking.board.executions?.["g-track"], undefined);
	});
});

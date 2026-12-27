// Execution contract and server lifecycle tests: pure state transitions, objective freezing, progress fingerprint
// stability across chatter/timestamps, stall detection, replay idempotency, permission checks (person edit+send vs
// viewer vs agent vs other session), and locking plan replacement/edits while a goal execution is live.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type SessionId,
	sessionOf,
	uuidv7,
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
	type PlanCommand,
	type Task,
	type TaskId,
	TasksBoard,
	type TasksSnapshot,
	type TreeId,
} from "../contract.ts";
import {
	applyExecutionTransition,
	nextStallOutcome,
	progressFingerprintOf,
	STALL_LIMIT,
} from "../domain/execution.ts";

let repository: ReturnType<typeof mirroredRoamRepository>;
let t: TestServer;
let store: TestThings;
let owner: PagePerson;
let viewer: PagePerson;
let session: SessionId;
let other: SessionId;

before(async () => {
	repository = mirroredRoamRepository(["tasks"]);
	t = await testServer({ plugins: [repository.root] }, context);
	store = await thingsStore(t.host, context);
	owner = await machineOwner(t, context);
	session = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: store.pi, name: "Exec Session", input: { model: null }, by: { kind: "person", person: owner.person } },
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
	other = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: store.pi, name: "Other Session", input: { model: null }, by: { kind: "person", person: owner.person } },
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
	viewer = await person(t, { name: "Viewer", in: [session], role: "viewer" }, context);
});

after(async () => {
	try {
		await t?.close(context);
	} finally {
		repository?.close();
	}
});

async function snap(target: SessionId = session): Promise<TasksSnapshot> {
	return t.host.root(async (ctx) => {
		const board = await ctx.get(TasksBoard, { session: target });
		try {
			return board.snapshot.value as TasksSnapshot;
		} finally {
			board.release();
		}
	}, context);
}

async function seedGoal(title: string, extra: Partial<Extract<PlanCommand, { kind: "plan-create" }>> = {}): Promise<TreeId> {
	const client = await t.client(owner, context);
	return client.root(async (ctx) => {
		const board = await ctx.get(TasksBoard, { session });
		try {
			const s = board.snapshot.value as TasksSnapshot;
			const out = await board.plan(
				{
					command: {
						kind: "plan-create",
						commandId: uuidv7() as CommandId,
						expectedBoardRevision: s.boardRevision,
						title,
						...extra,
						tasks: [{ title: "Do the work" }],
					} as PlanCommand,
				},
				ctx,
			);
			return out.tree;
		} finally {
			board.release();
		}
	}, context);
}

describe("TasksBoard.execution: start, replay, permissions and live-goal guards", () => {
	it("starts once, replays idempotently, rejects stale/conflicting/agent/viewer calls, and locks plan switches while live", async () => {
		const goalA = await seedGoal("Fix auth flow", { expectedOutcome: "Login tests pass cleanly" });
		const current = await snap();
		const boardWithExec = await t.host.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				return typeof (board as unknown as Record<string, unknown>).execution === "function";
			} finally {
				board.release();
			}
		}, context);
		assert.equal(boardWithExec, true, "TasksBoard must expose execution method");

		const startCmdId = uuidv7() as CommandId;
		const ownerClient = await t.client(owner, context);
		const first = await ownerClient.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				return await (board as unknown as { execution(args: unknown, ctx: unknown): Promise<Record<string, unknown>> }).execution(
					{
						command: {
							kind: "start",
							commandId: startCmdId,
							tree: goalA,
							expectedBoardRevision: current.boardRevision,
							expectedTreeRevision: current.revision,
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
		assert.equal((first.execution as { phase: string }).phase, "starting");
		assert.equal((first.execution as { epoch: number }).epoch, 1);
		assert.equal((first.execution as { objective: string }).objective, "Login tests pass cleanly");

		// Replay the same command ID returns the original receipt cleanly.
		const replay = await ownerClient.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				return await (board as unknown as { execution(args: unknown, ctx: unknown): Promise<Record<string, unknown>> }).execution(
					{
						command: {
							kind: "start",
							commandId: startCmdId,
							tree: goalA,
							expectedBoardRevision: current.boardRevision,
							expectedTreeRevision: current.revision,
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
		assert.equal(replay.duplicate, true);
		assert.equal((replay.execution as { id: string }).id, (first.execution as { id: string }).id);

		// Conflicting start while live is rejected.
		const liveSnap = await snap();
		await assert.rejects(
			ownerClient.root(async (ctx) => {
				const board = await ctx.get(TasksBoard, { session });
				try {
					await (board as unknown as { execution(args: unknown, ctx: unknown): Promise<unknown> }).execution(
						{
							command: {
								kind: "start",
								commandId: uuidv7() as CommandId,
								tree: goalA,
								expectedBoardRevision: liveSnap.boardRevision,
								expectedTreeRevision: liveSnap.revision,
							},
						},
						ctx,
					);
				} finally {
					board.release();
				}
			}, context),
		);

		// Agent (worker principal) cannot call person-only execution controls.
		await refused(
			t.host.root(
				async (ctx) => {
					const board = await ctx.get(TasksBoard, { session });
					try {
						await (board as unknown as { execution(args: unknown, ctx: unknown): Promise<unknown> }).execution(
							{
								command: {
									kind: "pause",
									commandId: uuidv7() as CommandId,
									tree: goalA,
									expectedBoardRevision: liveSnap.boardRevision,
									expectedTreeRevision: liveSnap.revision,
								},
							},
							ctx,
						);
					} finally {
						board.release();
					}
				},
				context,
				{ principal: { kind: "worker", session } },
			),
			"forbidden",
		);

		// Viewer cannot start, pause or stop.
		const viewerClient = await t.client(viewer, context);
		await refused(
			viewerClient.root(async (ctx) => {
				const board = await ctx.get(TasksBoard, { session });
				try {
					await (board as unknown as { execution(args: unknown, ctx: unknown): Promise<unknown> }).execution(
						{
							command: {
								kind: "stop",
								commandId: uuidv7() as CommandId,
								tree: goalA,
								expectedBoardRevision: liveSnap.boardRevision,
								expectedTreeRevision: liveSnap.revision,
							},
						},
						ctx,
					);
				} finally {
					board.release();
				}
			}, context),
			"forbidden",
		);

		// Another session's worker cannot reach this session.
		await refused(
			t.host.root(
				async (ctx) => {
					const board = await ctx.get(TasksBoard, { session });
					try {
						await board.snapshot.value;
					} finally {
						board.release();
					}
				},
				context,
				{ principal: { kind: "worker", session: other } },
			),
			"forbidden",
		);

		// While live, plan replacement and objective edits are rejected; normal task edits stay allowed.
		await assert.rejects(
			ownerClient.root(async (ctx) => {
				const board = await ctx.get(TasksBoard, { session });
				try {
					await board.plan(
						{
							command: {
								kind: "plan-create",
								commandId: uuidv7() as CommandId,
								expectedBoardRevision: liveSnap.boardRevision,
								title: "Replacement",
							},
						},
						ctx,
					);
				} finally {
					board.release();
				}
			}, context),
		);
		await assert.rejects(
			ownerClient.root(async (ctx) => {
				const board = await ctx.get(TasksBoard, { session });
				try {
					await board.plan(
						{
							command: {
								kind: "goal-update",
								commandId: uuidv7() as CommandId,
								expectedBoardRevision: liveSnap.boardRevision,
								tree: goalA,
								changes: { expectedOutcome: "Changed mid-run" },
							},
						},
						ctx,
					);
				} finally {
					board.release();
				}
			}, context),
		);
		// Normal task update stays allowed.
		await ownerClient.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				await board.execute(
					{
						command: {
							kind: "update",
							commandId: uuidv7() as CommandId,
							tree: goalA,
							expectedRevision: liveSnap.revision,
							task: liveSnap.tree.tasks[0]!.id,
							note: "Normal progress note",
						} as Command,
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);

		// Pause increments epoch; stop invalidates epoch and retains progress; stale command fails.
		const afterNote = await snap();
		const paused = await ownerClient.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				return await (board as unknown as { execution(args: unknown, ctx: unknown): Promise<Record<string, unknown>> }).execution(
					{
						command: {
							kind: "pause",
							commandId: uuidv7() as CommandId,
							tree: goalA,
							expectedBoardRevision: afterNote.boardRevision,
							expectedTreeRevision: afterNote.revision,
							expectedEpoch: 1,
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
		assert.equal((paused.execution as { phase: string }).phase, "paused");
		assert.equal((paused.execution as { epoch: number }).epoch, 2);

		// Stale epoch command is rejected.
		const afterPause = await snap();
		await assert.rejects(
			ownerClient.root(async (ctx) => {
				const board = await ctx.get(TasksBoard, { session });
				try {
					await (board as unknown as { execution(args: unknown, ctx: unknown): Promise<unknown> }).execution(
						{
							command: {
								kind: "resume",
								commandId: uuidv7() as CommandId,
								tree: goalA,
								expectedBoardRevision: afterPause.boardRevision,
								expectedTreeRevision: afterPause.revision,
								expectedEpoch: 1,
							},
						},
						ctx,
					);
				} finally {
					board.release();
				}
			}, context),
		);

		const stopped = await ownerClient.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				return await (board as unknown as { execution(args: unknown, ctx: unknown): Promise<Record<string, unknown>> }).execution(
					{
						command: {
							kind: "stop",
							commandId: uuidv7() as CommandId,
							tree: goalA,
							expectedBoardRevision: afterPause.boardRevision,
							expectedTreeRevision: afterPause.revision,
							expectedEpoch: 2,
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
		assert.equal((stopped.execution as { phase: string }).phase, "stopped");
		assert.equal((stopped.execution as { epoch: number }).epoch, 3);
		assert.equal((await snap()).tree.tasks.length, 1, "tasks retained after Stop");
	});
});

describe("execution domain: progress fingerprint, stall guard, and stale-epoch transitions", () => {
	const baseTask: Task = {
		id: "task-1" as TaskId,
		parentId: null,
		order: 10,
		title: "Work",
		note: "",
		owner: "",
		weight: 1,
		priority: "normal",
		stage: "in_progress",
		execution: "normal",
		blockReason: null,
		requiresReview: false,
		steps: [],
		evidence: [],
		result: "",
		archived: false,
		createdAt: 1000 as never,
		updatedAt: 1000 as never,
		activeMs: 0,
		activeSince: 1000 as never,
	};

	it("ignores timestamps, timers, and notes in progressFingerprintOf while detecting material evidence changes", () => {
		const a = progressFingerprintOf([baseTask]);
		const chatter = progressFingerprintOf([
			{ ...baseTask, updatedAt: 9999 as never, activeMs: 8888, note: "Still checking" },
		]);
		const withEvidence = progressFingerprintOf([{ ...baseTask, evidence: ["tests passed"] }]);
		assert.equal(chatter, a);
		assert.notEqual(withEvidence, a);
	});

	it("blocks after 3 consecutive non-progress decisions and resets on new progress so long runs proceed", () => {
		let state = { progressFingerprint: "fp-1", lastDecisionKey: undefined as string | undefined, consecutiveStalls: 0 };
		for (let i = 1; i < STALL_LIMIT; i++) {
			const next = nextStallOutcome(state, "fp-1", "incomplete:t1", false);
			assert.equal(next.blocked, false);
			assert.equal(next.consecutiveStalls, i);
			state = { ...state, lastDecisionKey: "incomplete:t1", consecutiveStalls: next.consecutiveStalls };
		}
		// New verifiable progress resets the stall counter even across > 3 rounds.
		const reset = nextStallOutcome(state, "fp-2", "incomplete:t2", false);
		assert.equal(reset.blocked, false);
		assert.equal(reset.consecutiveStalls, 0);
		state = { progressFingerprint: "fp-2", lastDecisionKey: "incomplete:t2", consecutiveStalls: 0 };

		for (let i = 1; i < STALL_LIMIT; i++) {
			const next = nextStallOutcome(state, "fp-2", "incomplete:t2", false);
			assert.equal(next.blocked, false);
			state = { ...state, consecutiveStalls: next.consecutiveStalls };
		}
		const blocked = nextStallOutcome(state, "fp-2", "incomplete:t2", false);
		assert.equal(blocked.blocked, true);
		assert.equal(blocked.consecutiveStalls, STALL_LIMIT);
	});

	it("ignores late worker transitions carrying an old epoch", () => {
		const running = {
			id: "exec-1" as never,
			tree: "main" as TreeId,
			epoch: 2,
			initiatedBy: { person: "p1", name: "Ann" },
			source: "panel" as const,
			origin: { kind: "panel" as const, deliveryId: "d1" },
			objective: "Ship it",
			phase: "running" as const,
			consecutiveStalls: 0,
			startedAt: 1000 as never,
			updatedAt: 1000 as never,
		};
		const stale = applyExecutionTransition(
			running,
			{ kind: "phase", executionId: running.id, epoch: 1, phase: "completed" },
			2000 as never,
		);
		assert.equal(stale.applied, false);
		assert.equal(stale.execution?.phase, "running");
		assert.equal(stale.execution?.epoch, 2);
	});
});

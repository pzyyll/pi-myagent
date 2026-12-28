// Execution contract and server lifecycle tests: pure state transitions, objective freezing, progress fingerprint
// stability across chatter/timestamps, stall detection, replay idempotency, permission checks (person edit+send vs
// viewer vs agent vs other session), and locking plan replacement/edits while a goal execution is live.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as context,
	PI_WORKSPACE,
	type SessionId,
	sessionOf,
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
	type PagePerson,
	person,
	refused,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	type TestServer,
	testServer,
	thingsStore,
	type TestThings,
} from "@earendil-works/pi-roam/v1/testing";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import {
	type Command,
	type CommandId,
	type ExecutionTransition,
	type GoalExecution,
	type PlanCommand,
	type Task,
	type TaskId,
	TasksBoard,
	type TasksSnapshot,
	type TreeId,
	TasksSettingsKind,
	emptyTree,
	summarizeTree,
} from "../contract.ts";
import { applyExecutionTransition, nextStallOutcome, progressFingerprintOf, STALL_LIMIT } from "../domain/execution.ts";
import { evaluateDeterministic, readVerificationPolicyFromThing } from "../evaluation.ts";
import { TaskExecutionEntry } from "../contract.ts";
import { createTaskWorker, planningGuidance } from "../worker.ts";

let repository: ReturnType<typeof mirroredRoamRepository>;
let holdDir: string;
let liveTestRelease: string;
let t: TestServer;
let store: TestThings;
let owner: PagePerson;
let viewer: PagePerson;
let session: SessionId;
let other: SessionId;

function createHoldPluginDir(root: string): string {
	const dir = join(root, "test-hold-plugin");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "test-hold-plugin", type: "module" }));
	writeFileSync(
		join(dir, "plugin.json"),
		JSON.stringify({
			name: "test.hold",
			version: "1.0.0",
			title: "Test Hold",
			description: "Holds a tool call until a release file appears.",
		}),
	);
	writeFileSync(
		join(dir, "worker.js"),
		`
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import { contribute, defineFacet, obj, str } from "@earendil-works/pi-roam/v1";
import { defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
export default defineFacet((host) => {
	const tool = defineTool({
		name: "hold_until_file",
		direct: true,
		scope: "main",
		description: "Wait until release file appears.",
		parameters: obj({ started: str(), release: str() }),
		execute: async ({ started, release }) => {
			writeFileSync(started, "ready");
			while (!existsSync(release)) await delay(25);
			return { output: [{ type: "text", text: "released" }] };
		},
	});
	contribute(host, "test.hold.ext", (part) => {
		part.contribute(HarnessPlugins, [defineExtension({ name: "test.hold.ext", tools: [tool] })]);
	});
});
`,
	);
	return dir;
}

before(async () => {
	repository = mirroredRoamRepository(["tasks"]);
	holdDir = join(tmpdir(), `pi-tasks-exec-${uuidv7()}`);
	const holdPlugin = createHoldPluginDir(holdDir);
	t = await testServer({ plugins: [repository.root, TEST_MODEL_PROVIDER, holdPlugin] }, context);
	store = await thingsStore(t.host, context);
	owner = await machineOwner(t, context);
	session = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const started = join(holdDir, `started-live-guard-${uuidv7()}`);
		liveTestRelease = join(holdDir, `release-live-guard-${uuidv7()}`);
		const provider = await testModelProvider(
			t,
			{
				workspace: store.pi,
				by: owner,
				name: "Faux Live Guard",
				script: [callAnswer("hold_until_file", { started, release: liveTestRelease }), "Released."],
			},
			ctx,
		);
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: store.pi,
				name: "Exec Session",
				input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
	other = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: store.pi,
				name: "Other Session",
				input: { model: null },
				by: { kind: "person", person: owner.person },
			},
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
		if (holdDir) rmSync(holdDir, { recursive: true, force: true });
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

async function seedGoal(
	title: string,
	extra: Partial<Extract<PlanCommand, { kind: "plan-create" }>> = {},
): Promise<TreeId> {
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
				return await (
					board as unknown as { execution(args: unknown, ctx: unknown): Promise<Record<string, unknown>> }
				).execution(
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
				return await (
					board as unknown as { execution(args: unknown, ctx: unknown): Promise<Record<string, unknown>> }
				).execution(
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
				return await (
					board as unknown as { execution(args: unknown, ctx: unknown): Promise<Record<string, unknown>> }
				).execution(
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
				return await (
					board as unknown as { execution(args: unknown, ctx: unknown): Promise<Record<string, unknown>> }
				).execution(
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
		writeFileSync(liveTestRelease, "go");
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
		let state = {
			progressFingerprint: "fp-1",
			lastDecisionKey: undefined as string | undefined,
			consecutiveStalls: 0,
		};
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

describe("onYield continuation, self-check evidence, review pause, and unavailable policy (real worker)", () => {
	async function scriptedSession(name: string, script: readonly string[]): Promise<SessionId> {
		const provider = await testModelProvider(
			t,
			{ workspace: store.pi, by: owner, name: `Faux ${name}`, script },
			context,
		);
		return t.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const made = await makeWorkspace(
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
			return sessionOf(made.workspace);
		}, context);
	}

	async function waitForFile(path: string): Promise<void> {
		const deadline = Date.now() + 20_000;
		while (!existsSync(path)) {
			if (Date.now() > deadline) assert.fail(`timed out waiting for ${path}`);
			await delay(25);
		}
	}

	async function configureTaskSettings(change: Record<string, unknown>): Promise<void> {
		const settingsThing = await t.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: TasksSettingsKind.name });
			try {
				return await until(one.thing, (now) => now !== undefined && now !== null, ctx);
			} finally {
				one.release();
			}
		}, context);
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const ref = await ctx.get(TasksSettingsKind.contract, { workspace: PI_WORKSPACE, thing: settingsThing! });
			try {
				await ref.configure!(change as never, ctx);
			} finally {
				ref.release();
			}
		}, context);
	}

	async function waitForPhase(
		target: SessionId,
		phases: readonly string[],
		timeoutMs = 25_000,
	): Promise<TasksSnapshot> {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const now = await snap(target);
			if (now.execution !== undefined && phases.includes(now.execution.phase)) return now;
			if (Date.now() > deadline) {
				assert.fail(`timed out waiting for phase in [${phases.join(", ")}], got ${JSON.stringify(now.execution)}`);
			}
			await delay(25);
		}
	}

	async function planAndStart(
		target: SessionId,
		title: string,
		expectedOutcome: string,
		tasks: readonly Record<string, unknown>[],
	): Promise<{ tree: TreeId; taskIds: TaskId[] }> {
		const client = await t.client(owner, context);
		const created = await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session: target });
			try {
				const s = board.snapshot.value as TasksSnapshot;
				return await board.plan(
					{
						command: {
							kind: "plan-create",
							commandId: uuidv7() as CommandId,
							expectedBoardRevision: s.boardRevision,
							title,
							expectedOutcome,
							tasks: tasks as never,
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
		const s = await snap(target);
		return { tree: created.tree, taskIds: s.tree.tasks.map((row) => row.id) };
	}

	async function startPanel(target: SessionId, tree: TreeId): Promise<void> {
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session: target });
			try {
				const s = board.snapshot.value as TasksSnapshot;
				await board.execution(
					{
						command: {
							kind: "start",
							commandId: uuidv7() as CommandId,
							tree,
							expectedBoardRevision: s.boardRevision,
							expectedTreeRevision: s.revision,
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
	}

	async function updateTask(target: SessionId, task: TaskId, patch: Record<string, unknown>): Promise<void> {
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session: target });
			try {
				const s = board.snapshot.value as TasksSnapshot;
				await board.execute(
					{
						command: {
							kind: "update",
							commandId: uuidv7() as CommandId,
							tree: s.tree.id,
							expectedRevision: s.revision,
							task,
							...patch,
						} as Command,
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
	}

	async function entriesOf(target: SessionId): Promise<readonly { kind?: string; model?: unknown }[]> {
		const client = await t.client(owner, context);
		return client.root(async (ctx) => {
			const conv = await ctx.get(AgentConversation, { session: target, conversation: "1" as ConversationKey });
			try {
				if (conv.view === undefined) return [];
				const view = await until(conv.view, (now) => now !== undefined, ctx);
				return (view as { entries?: readonly { kind?: string; model?: unknown }[] } | undefined)?.entries ?? [];
			} finally {
				conv.release();
			}
		}, context);
	}

	it("ends ordinary tracking goals normally without continuing", async () => {
		const s = await scriptedSession("Tracking only", ["Plain tracking answer.", "MUST NOT RUN."]);
		await planAndStart(s, "Track work", "Manual tracking", [{ title: "Manual task", stage: "in_progress" }]);
		await t.host.root(async (root) => {
			await (
				await root.get(SessionControl, { session: s })
			).send(
				{
					text: "Just give me a status note.",
					author: { kind: "person", person: owner.person, name: owner.name },
					requestId: `track:${uuidv7()}`,
					whenBusy: "followUp",
				},
				root,
			);
		}, context);
		const deadline = Date.now() + 15_000;
		for (;;) {
			const entries = await entriesOf(s);
			if (JSON.stringify(entries).includes("Plain tracking answer.")) break;
			if (Date.now() > deadline) assert.fail("tracking answer never arrived");
			await delay(25);
		}
		await delay(100);
		const all = JSON.stringify(await entriesOf(s));
		assert.equal(all.includes("MUST NOT RUN."), false);
		assert.equal((await snap(s)).execution, undefined);
	});

	it("continues unfinished work, refuses bare Done on a 100% board, and completes with objective evidence (direct & codemode)", async () => {
		// Direct mode: early "Done." continues -> direct tool round runs -> task completes -> bare "Done." continues -> evidence summary completes.
		await configureTaskSettings({ toolMode: "direct", verification: "self" });
		const started = join(holdDir, `started-${uuidv7()}`);
		const release = join(holdDir, `release-${uuidv7()}`);
		const directSession = await scriptedSession("Armed direct", [
			"Done.",
			callAnswer("task_list", {}),
			callAnswer("hold_until_file", { started, release }),
			"Done.",
			"Completed: all checks pass. Evidence: unit tests passed and expected outcome is verified.",
		]);
		const direct = await planAndStart(
			directSession,
			"Complete direct goal",
			"All checks pass and evidence is summarized",
			[{ title: "Run checks", stage: "in_progress" }],
		);
		await startPanel(directSession, direct.tree);
		await waitForFile(started);
		await updateTask(directSession, direct.taskIds[0]!, { stage: "done", evidence: ["unit tests passed"] });
		writeFileSync(release, "go");
		const directDone = await waitForPhase(directSession, ["completed", "blocked"]);
		assert.equal(directDone.execution?.phase, "completed", JSON.stringify(directDone.execution));
		assert.equal(directDone.execution?.verification, "self");
		assert.equal(directDone.tree.tasks[0]?.stage, "done");

		// Code Mode: early "Done." continues -> codemode calls task_list + task_update -> bare "Done." continues -> evidence summary completes.
		await configureTaskSettings({ toolMode: "codemode", verification: "self" });
		const codeSession = await scriptedSession("Armed codemode", [
			"Done.",
			callAnswer("codemode", {
				code: `const list = await tools.task_list({ scope: "open" }); return await tools.task_update({ task: list.tasks[0].id, stage: "done", evidence: ["codemode tests passed"] });`,
			}),
			"Done.",
			"Completed: codemode checks passed. Evidence: codemode tests passed and objective is verified.",
		]);
		const code = await planAndStart(codeSession, "Complete codemode goal", "Code mode checks pass with evidence", [
			{ title: "Run codemode checks", stage: "in_progress" },
		]);
		await startPanel(codeSession, code.tree);
		const codeDone = await waitForPhase(codeSession, ["completed", "blocked"]);
		assert.equal(codeDone.execution?.phase, "completed", JSON.stringify(codeDone.execution));
		assert.equal(codeDone.tree.tasks[0]?.stage, "done");
		await configureTaskSettings({ toolMode: "direct", verification: "self" });
	});

	it("pauses on human review and blocks after 3 non-progress rounds while allowing > 3 progressing rounds", async () => {
		const reviewSession = await scriptedSession("Review pause", ["Ready for your review."]);
		const review = await planAndStart(reviewSession, "Needs review", "Human signs off", [
			{ title: "Review change", stage: "review", requiresReview: true, evidence: ["ready"] },
		]);
		await startPanel(reviewSession, review.tree);
		const paused = await waitForPhase(reviewSession, ["paused", "blocked"]);
		assert.equal(paused.execution?.phase, "paused");
		assert.equal(paused.tree.tasks[0]?.stage, "review");

		// Stall guard: 3 consecutive non-progress yields block.
		const stallSession = await scriptedSession("Stall guard", ["Done.", "Done.", "Done.", "MUST NOT RUN."]);
		const stall = await planAndStart(stallSession, "Stalling goal", "Finish work", [
			{ title: "Unfinished task", stage: "in_progress" },
		]);
		await startPanel(stallSession, stall.tree);
		const stalled = await waitForPhase(stallSession, ["blocked", "completed"]);
		assert.equal(stalled.execution?.phase, "blocked");
		assert.equal(stalled.execution?.consecutiveStalls, STALL_LIMIT);
		assert.equal(JSON.stringify(await entriesOf(stallSession)).includes("MUST NOT RUN."), false);

		// Progressing run exceeds 3 rounds without stalling (4 distinct codemode task updates across yields).
		await configureTaskSettings({ toolMode: "codemode", verification: "self" });
		const updateNext = callAnswer("codemode", {
			code: `const list = await tools.task_list({ scope: "open" }); return await tools.task_update({ task: list.tasks[0].id, stage: "done", evidence: ["verified " + list.tasks[0].title] });`,
		});
		const longSession = await scriptedSession("Long progressing", [
			updateNext,
			"Done.",
			updateNext,
			"Done.",
			updateNext,
			"Done.",
			updateNext,
			"Completed: all four tasks verified. Evidence: verified Task 1, verified Task 2, verified Task 3, verified Task 4.",
		]);
		const longGoal = await planAndStart(longSession, "Four-step goal", "All four tasks verified", [
			{ title: "Task 1", stage: "in_progress" },
			{ title: "Task 2", stage: "todo" },
			{ title: "Task 3", stage: "todo" },
			{ title: "Task 4", stage: "todo" },
		]);
		await startPanel(longSession, longGoal.tree);
		const completed = await waitForPhase(longSession, ["completed", "blocked"]);
		assert.equal(completed.execution?.phase, "completed", JSON.stringify(completed.execution));
		assert.equal(completed.execution?.consecutiveStalls, 0);
		await configureTaskSettings({ toolMode: "direct", verification: "self" });
	});

	it("fails closed when verification settings are missing, not live, lost read tick, or missing reviewer (never defaults to self)", () => {
		assert.equal(readVerificationPolicyFromThing(undefined).kind, "unavailable");
		const notLive = {
			ref: { state: { value: { kind: "loading" } } },
		} as never;
		assert.equal(readVerificationPolicyFromThing(notLive).kind, "unavailable");
		const noReadTick = {
			ref: { state: { value: { kind: "live" } }, ticks: {} },
		} as never;
		assert.equal(readVerificationPolicyFromThing(noReadTick).kind, "unavailable");
		const missingReviewer = {
			ref: {
				state: { value: { kind: "live" } },
				read: {
					verification: { value: "independent" },
					reviewer: { value: null },
				},
			},
		} as never;
		// Even with a mock read face missing reviewer, independent never falls back to self.
		const result = readVerificationPolicyFromThing(missingReviewer);
		assert.equal(result.kind, "unavailable");

		// Pending control request deterministically pauses.
		const det = evaluateDeterministic(
			{ objective: "Ship it" },
			{
				tasks: [],
				controlRequests: [
					{
						id: "req-1" as never,
						action: "pause",
						scope: {},
						status: "pending",
						requestedBy: { kind: "person", name: "Ann" },
						requestedAt: 1000 as never,
					},
				],
			},
			"Done.",
		);
		assert.equal(det.kind, "pause");
	});

	for (const resume of [false, true]) {
		it(`continues the existing goal after Code Mode ${resume ? "resumes with the latest mode" : "enables Goal Mode"} without a second delivery`, async () => {
			await configureTaskSettings({ toolMode: "codemode", verification: "self" });
			const control = (action: "pause" | "resume") =>
				callAnswer("codemode", {
					code: `const {active}=await tools.goal_list({});return await tools.goal_control({goal:active,action:"${action}"});`,
				});
			const target = await scriptedSession("Enable Goal Mode", [
				callAnswer("codemode", {
					code: `return await tools.goal_create({title:"Verify build",autonomous:false,tasks:[{title:"Run build",stage:"in_progress"}]});`,
				}),
				...(resume ? [control("pause")] : []),
				callAnswer("codemode", {
					code: `const {active}=await tools.goal_list({});return await tools.goal_update({goal:active,autonomous:true});`,
				}),
				...(resume ? [control("resume")] : []),
				"Done.",
				callAnswer("codemode", {
					code: `const list=await tools.task_list({scope:"open"});return await tools.task_update({task:list.tasks[0].id,stage:"done",evidence:["build passed"]});`,
				}),
				"Verified the build: build passed and all requirements are complete.",
			]);
			await t.host.root(async (root) => {
				await (
					await root.get(SessionControl, { session: target })
				).send(
					{
						text: resume
							? "Create a tracking goal for the build, pause it, enable Goal Mode and resume it."
							: "Create a tracking goal for the build, then enable Goal Mode on it.",
						author: { kind: "person", person: owner.person, name: owner.name },
						requestId: uuidv7(),
					},
					root,
				);
			}, context);
			const done = await waitForPhase(target, ["completed", "blocked"]);
			assert.equal(done.tree.auto, true);
			if (resume) {
				assert.equal(done.tree.goalPaused, false);
				assert.deepEqual(
					done.tree.controlRequests.map((r) => r.action),
					["pause", "auto-on", "resume"],
				);
			}
			assert.equal(done.execution?.phase, "completed");
			assert.equal(done.tree.tasks[0]?.stage, "done");
			assert.equal(
				(await entriesOf(target)).some((entry) => entry.kind === TaskExecutionEntry.kind),
				false,
			);
		});
	}

	it("continues goal_create(autonomous: true) in the creating run with zero TaskExecutionEntry deliveries (direct & codemode), while autonomous: false ends normally", async () => {
		// Verify Option A intent guidance & exclusions are present in the main prompt.
		const guidance = planningGuidance("auto");
		assert.match(guidance, /autonomous:\s*true/);
		assert.match(guidance, /planning-only|do not start/i);
		assert.match(guidance, /quoted example/i);

		// Code Mode: one person message -> goal_create(autonomous: true) -> early "Done." -> continues -> updates task -> completes!
		await configureTaskSettings({ toolMode: "codemode", verification: "self" });
		const codeSession = await scriptedSession("Auto create codemode", [
			callAnswer("codemode", {
				code: `return await tools.goal_create({ title: "Fix auth", expectedOutcome: "Auth tests pass and evidence summarized", autonomous: true, tasks: [{ title: "Patch auth", stage: "in_progress" }] });`,
			}),
			"Done.",
			callAnswer("codemode", {
				code: `const list = await tools.task_list({ scope: "open" }); return await tools.task_update({ task: list.tasks[0].id, stage: "done", evidence: ["auth tests passed"] });`,
			}),
			"Completed: auth tests passed and expected outcome is verified.",
		]);
		await t.host.root(async (root) => {
			await (
				await root.get(SessionControl, { session: codeSession })
			).send(
				{
					text: "Create a long-running task to fix the auth tests.",
					author: { kind: "person", person: owner.person, name: owner.name },
					requestId: `auto-create-code:${uuidv7()}`,
					whenBusy: "followUp",
				},
				root,
			);
		}, context);
		const doneCode = await waitForPhase(codeSession, ["completed", "blocked"]);
		assert.equal(doneCode.execution?.phase, "completed", JSON.stringify(doneCode.execution));
		assert.equal(doneCode.execution?.source, "goal_create");
		assert.equal(
			(await entriesOf(codeSession)).filter((e) => e.kind === TaskExecutionEntry.kind).length,
			0,
			"goal_create(autonomous: true) must NOT send a synthetic TaskExecutionEntry",
		);

		// Direct mode: one person message -> goal_create(autonomous: true) -> early "Done." -> continues (no TaskExecutionEntry).
		await configureTaskSettings({ toolMode: "direct", verification: "self" });
		const directSession = await scriptedSession("Auto create direct", [
			callAnswer("goal_create", {
				title: "Fix login",
				expectedOutcome: "Login tests pass",
				autonomous: true,
				tasks: [{ title: "Check login", stage: "in_progress" }],
			}),
			"Done.",
			"Done.",
			"Done.",
		]);
		await t.host.root(async (root) => {
			await (
				await root.get(SessionControl, { session: directSession })
			).send(
				{
					text: "Create a long-running task to fix the login tests.",
					author: { kind: "person", person: owner.person, name: owner.name },
					requestId: `auto-create-direct:${uuidv7()}`,
					whenBusy: "followUp",
				},
				root,
			);
		}, context);
		const stalledDirect = await waitForPhase(directSession, ["blocked", "completed"]);
		assert.equal(stalledDirect.execution?.source, "goal_create");
		assert.equal(stalledDirect.execution?.phase, "blocked");
		assert.equal(stalledDirect.execution?.consecutiveStalls, STALL_LIMIT);
		assert.equal(
			(await entriesOf(directSession)).filter((e) => e.kind === TaskExecutionEntry.kind).length,
			0,
			"direct goal_create(autonomous: true) must NOT send a synthetic TaskExecutionEntry",
		);

		// Later ordinary message after blocked/stopped run must NOT restart it.
		await t.host.root(async (root) => {
			await (
				await root.get(SessionControl, { session: directSession })
			).send(
				{
					text: "Just a quick side note.",
					author: { kind: "person", person: owner.person, name: owner.name },
					requestId: `after-blocked:${uuidv7()}`,
					whenBusy: "followUp",
				},
				root,
			);
		}, context);
		await delay(150);
		assert.equal((await snap(directSession)).execution?.phase, "blocked");

		// Manual resume uses the panel delivery path (creates one TaskExecutionEntry).
		const beforeResume = await snap(directSession);
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session: directSession });
			try {
				await board.execution(
					{
						command: {
							kind: "resume",
							commandId: uuidv7() as CommandId,
							tree: beforeResume.tree.id,
							expectedBoardRevision: beforeResume.boardRevision,
							expectedTreeRevision: beforeResume.revision,
							expectedEpoch: beforeResume.execution!.epoch,
						},
					},
					ctx,
				);
			} finally {
				board.release();
			}
		}, context);
		const afterResumeDeadline = Date.now() + 15_000;
		for (;;) {
			const entries = await entriesOf(directSession);
			if (entries.some((e) => e.kind === TaskExecutionEntry.kind)) break;
			if (Date.now() > afterResumeDeadline) assert.fail("manual resume must deliver a TaskExecutionEntry");
			await delay(25);
		}
		assert.equal((await entriesOf(directSession)).filter((e) => e.kind === TaskExecutionEntry.kind).length, 1);

		// autonomous: false ends normally with zero execution and zero continuations.
		const trackSession = await scriptedSession("Auto create false", [
			callAnswer("goal_create", {
				title: "Track only",
				autonomous: false,
				tasks: [{ title: "Manual work", stage: "in_progress" }],
			}),
			"Tracked.",
			"MUST NOT CONTINUE.",
		]);
		await t.host.root(async (root) => {
			await (
				await root.get(SessionControl, { session: trackSession })
			).send(
				{
					text: "Create a task to track this work.",
					author: { kind: "person", person: owner.person, name: owner.name },
					requestId: `auto-create-false:${uuidv7()}`,
					whenBusy: "followUp",
				},
				root,
			);
		}, context);
		const trackDeadline = Date.now() + 15_000;
		for (;;) {
			if (JSON.stringify(await entriesOf(trackSession)).includes("Tracked.")) break;
			if (Date.now() > trackDeadline) assert.fail("tracking answer never arrived");
			await delay(25);
		}
		await delay(100);
		assert.equal((await snap(trackSession)).execution, undefined);
		assert.equal(JSON.stringify(await entriesOf(trackSession)).includes("MUST NOT CONTINUE."), false);
	});

	it("rejects autonomous creation, mode changes and goal controls on steered multi-origin runs and continued failed runs with zero side effects", async () => {
		let executePlanCalled = 0;
		const makeWorker = (
			liveState: {
				run: { taskId: number; inputs: number[]; turns: number; first: number };
				runFailure?: { first?: number };
			},
			firstEntry: { kind: string; data?: unknown },
		) =>
			createTaskWorker({
				session: "sess-attr" as SessionId,
				readSnapshot: async () => ({
					session: "sess-attr" as SessionId,
					active: "main" as TreeId,
					trees: [],
					tree: emptyTree("main" as TreeId),
					revision: 0,
					boardRevision: 0,
				}),
				execute: async () => {
					throw new Error("unexpected execute");
				},
				executePlan: async () => {
					executePlanCalled++;
					throw new Error("must not call executePlan");
				},
				readEntry: async () => firstEntry,
				readSettings: () => ({
					planning: "auto",
					reminderInterval: 24,
					toolMode: "direct",
					verification: "self",
				}),
				isMainConversation: () => true,
			});

		const callGoalWrite = async (
			worker: ReturnType<typeof createTaskWorker>,
			liveState: {
				run: { taskId: number; inputs: number[]; turns: number; first: number };
				runFailure?: { first?: number };
			},
			mode?: boolean | "resume",
		) => {
			const toolDef = (
				worker.extension.tools as readonly {
					name: string;
					execute: (args: unknown, api: unknown, ctx: unknown) => Promise<{ readonly isError?: boolean }>;
				}[]
			).find(
				(tool) =>
					tool.name === (mode === undefined ? "goal_create" : mode === "resume" ? "goal_control" : "goal_update"),
			)!;
			return toolDef.execute(
				mode === "resume"
					? { goal: "main", action: mode }
					: mode !== undefined
						? { goal: "main", autonomous: mode }
						: { title: "Bad auth", expectedOutcome: "Should fail", autonomous: true, tasks: [{ title: "Work" }] },
				{
					conversationId: 1,
					callId: "c1",
					memo: async (_k: string, candidate: unknown) => candidate,
					snapshot: async () => liveState,
				},
				context,
			);
		};

		const personEntry = { kind: "pi.harness.input", data: { author: { kind: "person", person: "p1", name: "Ann" } } };
		const multiOrigin = { run: { taskId: 1, inputs: [1, 2], turns: 0, first: 10 } };
		const resMulti = await callGoalWrite(makeWorker(multiOrigin, personEntry), multiOrigin);
		assert.equal(resMulti.isError, true, "must reject multi-origin steered run");

		const failedCarry = { run: { taskId: 2, inputs: [3], turns: 0, first: 10 }, runFailure: { first: 10 } };
		const resFailed = await callGoalWrite(makeWorker(failedCarry, personEntry), failedCarry);
		assert.equal(resFailed.isError, true, "must reject continued failed run carrying over old first");

		const drawnEntry = {
			kind: TaskExecutionEntry.kind,
			data: { harness: "drawn", author: { kind: "plugin", plugin: "myroam.tasks", name: "Tasks" }, drawn: {} },
		};
		const single = { run: { taskId: 3, inputs: [4], turns: 0, first: 11 } };
		const resDrawn = await callGoalWrite(makeWorker(single, drawnEntry), single);
		assert.equal(resDrawn.isError, true, "must reject drawn/plugin entry");

		const agentEntry = {
			kind: "pi.harness.input",
			data: { author: { kind: "agent", session: "s2", name: "Other" } },
		};
		const resAgent = await callGoalWrite(makeWorker(single, agentEntry), single);
		assert.equal(resAgent.isError, true, "must reject non-person origin");

		for (const mode of [true, false, "resume"] as const) {
			for (const [state, entry] of [
				[multiOrigin, personEntry],
				[failedCarry, personEntry],
				[single, drawnEntry],
				[single, agentEntry],
			] as const) {
				const rejected = await callGoalWrite(makeWorker(state, entry), state, mode);
				assert.equal(rejected.isError, true);
			}
		}
		assert.equal(executePlanCalled, 0, "none of the rejected origins may call executePlan");
	});
});

// Keep references used by later task slices clean without lint noise.
void (0 as unknown as ExecutionTransition | GoalExecution | typeof emptyTree | typeof summarizeTree);

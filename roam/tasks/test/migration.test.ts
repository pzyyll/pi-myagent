// The boards document's version bump: a version 1 or 2 store (settings on each tree) opens under version 3, which
// drops the old per-tree settings; the values now live in the global Tasks settings thing.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	arr,
	createHost,
	defineFacet,
	type Facet,
	type Host,
	int,
	map,
	method,
	obj,
	oneOf,
	openStore,
	type PiRoamPrincipal,
	Server,
	type SessionId,
	type Static,
	sqliteBackend,
	str,
	type ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import { callerKey, OneThing, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import {
	owner as machineOwner,
	person,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import {
	CommandReceipt as CommandReceiptSchema,
	PlanCommandReceipt as PlanCommandReceiptSchema,
	type SessionBoard,
	SessionBoard as SessionBoardSchema,
	Task as TaskSchema,
	TaskComment as TaskCommentSchema,
	TaskEvent as TaskEventSchema,
	ControlRequest as ControlRequestSchema,
	type TaskSettings,
	TaskSettings as TaskSettingsSchema,
	TasksSettingsKind,
} from "../contract.ts";
import { tasksPlugin } from "../plugin.ts";
import { snapshotOf } from "../contract.ts";
import { Boards, migrateBoards, migrateTasksSettings, TasksSettingsValue } from "../server.ts";

const SESSION = "session-1" as SessionId;

/** The version 1 boards shape: no `toolMode` in a tree's settings. */
const OldSettings = obj({
	planning: oneOf("manual", "auto", "always"),
	reminderInterval: int({ min: 1, max: 1000 }),
});
const OldTree = obj({
	id: str({ min: 1, max: 64 }),
	title: str({ min: 1, max: 200 }),
	revision: int({ min: 0 }),
	tasks: arr(obj({}), { max: 1000 }),
	events: arr(obj({}), { max: 2000 }),
	comments: arr(obj({}), { max: 2000 }),
	controlRequests: arr(obj({}), { max: 500 }),
	receipts: arr(obj({}), { max: 200 }),
	settings: OldSettings,
});
const OldBoardSchema = obj({ active: str({ min: 1, max: 64 }), trees: map(OldTree) });
type OldBoard = Static<typeof OldBoardSchema>;

const OldBoards = tasksPlugin.document("boards", {
	schema: OldBoardSchema,
	version: 1,
	keyed: true,
	persist: true,
	initial: (): OldBoard => ({ active: "main", trees: {} }),
	checkpointWhen: () => false,
});

/** The same object type (`myroam.tasks.store`) owns the boards in the server, so the test's objects use its name. */
const OldStore = tasksPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		put: method(obj({ key: str(), board: OldBoardSchema })),
	},
});

const oldFacet = defineFacet((host) => {
	host.serve(OldStore, (_params, self) => {
		const boards = self.document(OldBoards);
		return {
			put: ({ key, board }: { key: string; board: OldBoard }, ctx) =>
				boards.change(
					key,
					(draft) => {
						draft.active = board.active;
						draft.trees = board.trees;
						return null;
					},
					ctx,
				),
		};
	});
});

const NewStore = tasksPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		get: method(obj({ key: str() }), SessionBoardSchema),
	},
});

const newFacet = defineFacet((host) => {
	host.serve(NewStore, (_params, self) => {
		const boards = self.document(Boards);
		return { get: async ({ key }: { key: string }, ctx) => (await boards.get(key, ctx)) as SessionBoard };
	});
});

async function on(path: string, facet: Facet<PiRoamPrincipal>, work: (host: Host<PiRoamPrincipal>) => Promise<void>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(error.kind),
	});
	try {
		await host.load([{ name: "tasks", facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}

it("opens a version 1 boards document under version 3 and drops the old per-tree settings", async () => {
	const dir = await mkdtemp(join(tmpdir(), "tasks-migration-"));
	const path = join(dir, "store.db");
	try {
		await on(path, oldFacet, async (host) => {
			const seed = await host.get(OldStore, {}, context);
			await seed.put(
				{
					key: SESSION,
					board: {
						active: "main",
						trees: {
							main: {
								id: "main",
								title: "Plan",
								revision: 3,
								tasks: [],
								events: [],
								comments: [],
								controlRequests: [],
								receipts: [],
								settings: { planning: "manual", reminderInterval: 12 },
							},
						},
					},
				},
				context,
			);
		});
		await on(path, newFacet, async (host) => {
			const reader = await host.get(NewStore, {}, context);
			const board = (await reader.get({ key: SESSION }, context)) as SessionBoard;
			assert.equal(board.active, "main");
			assert.equal(board.trees.main?.revision, 3);
			assert.equal(Object.hasOwn(board.trees.main!, "settings"), false);
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

/** A version 1 tasks settings value: planning could still be `manual`. */
const OldTaskSettings = obj({
	planning: oneOf("manual", "auto", "always"),
	reminderInterval: int({ min: 1, max: 1000 }),
	toolMode: oneOf("direct", "codemode"),
});
type OldSettings = Static<typeof OldTaskSettings>;
const OldSettingsDoc = tasksPlugin.document("values", {
	schema: obj({ value: OldTaskSettings }),
	version: 1,
	keyed: true,
	persist: true,
	initial: (): { value: OldSettings } => ({
		value: { planning: "auto", reminderInterval: 24, toolMode: "direct" },
	}),
	checkpointWhen: () => true,
});
const OldSettingsStore = tasksPlugin.local("values", {
	version: 1,
	params: {},
	members: {
		put: method(obj({ thing: str(), value: OldTaskSettings })),
	},
});
const oldSettingsFacet = defineFacet((host) => {
	host.serve(OldSettingsStore, (_params, self) => {
		const values = self.document(OldSettingsDoc);
		return {
			put: ({ thing, value }: { thing: string; value: unknown }, ctx) =>
				values.change(
					thing,
					(draft) => {
						draft.value = value as never;
						return null;
					},
					ctx,
				),
		};
	});
});
const NewSettingsStore = tasksPlugin.local("values", {
	version: 3,
	params: {},
	members: { get: method(obj({ thing: str() }), TaskSettingsSchema) },
});
const newSettingsFacet = defineFacet((host) => {
	host.serve(NewSettingsStore, (_params, self) => {
		const values = self.document(TasksSettingsValue["~owner"].Values);
		return {
			get: async ({ thing }: { thing: string }, ctx) =>
				((await values.get(thing, ctx)) as { value: TaskSettings } | undefined)?.value as TaskSettings,
		};
	});
});

it("opens a version 1 tasks settings value under version 2, mapping manual planning to auto", async () => {
	const dir = await mkdtemp(join(tmpdir(), "tasks-settings-migration-"));
	const path = join(dir, "store.db");
	try {
		await on(path, oldSettingsFacet, async (host) => {
			const seed = await host.get(OldSettingsStore, {}, context);
			await seed.put(
				{
					thing: "thing-1",
					value: { planning: "manual", reminderInterval: 12, toolMode: "codemode" },
				},
				context,
			);
		});
		await on(path, newSettingsFacet, async (host) => {
			const reader = await host.get(NewSettingsStore, {}, context);
			assert.deepEqual(await reader.get({ thing: "thing-1" }, context), {
				planning: "auto",
				reminderInterval: 12,
				toolMode: "codemode",
				verification: "self",
			});
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("maps the other version 1 settings values unchanged", () => {
	assert.deepEqual(migrateTasksSettings({ planning: "always", reminderInterval: 6, toolMode: "direct" }, 1), {
		planning: "always",
		reminderInterval: 6,
		toolMode: "direct",
		verification: "self",
	});
	assert.deepEqual(migrateTasksSettings({ planning: "auto", reminderInterval: 24, toolMode: "codemode" }, 1), {
		planning: "auto",
		reminderInterval: 24,
		toolMode: "codemode",
		verification: "self",
	});
});

it("opens a version 2 settings value under version 3 defaulting verification to self and keeping all old fields", async () => {
	const dir = await mkdtemp(join(tmpdir(), "tasks-settings-v2-migration-"));
	const path = join(dir, "store.db");
	const V2Settings = obj({
		planning: oneOf("auto", "always"),
		reminderInterval: int({ min: 1, max: 1000 }),
		toolMode: oneOf("direct", "codemode"),
	});
	const V2Doc = tasksPlugin.document("values", {
		schema: obj({ value: V2Settings }),
		version: 2,
		keyed: true,
		persist: true,
		initial: () => ({ value: { planning: "auto" as const, reminderInterval: 24, toolMode: "direct" as const } }),
		checkpointWhen: () => true,
	});
	const V2Store = tasksPlugin.local("values", {
		version: 1,
		params: {},
		members: { put: method(obj({ thing: str(), value: V2Settings })) },
	});
	const v2Facet = defineFacet((host) => {
		host.serve(V2Store, (_params, self) => {
			const values = self.document(V2Doc);
			return {
				put: ({ thing, value }: { thing: string; value: Static<typeof V2Settings> }, ctx) =>
					values.change(
						thing,
						(draft) => {
							draft.value = value as never;
							return null;
						},
						ctx,
					),
			};
		});
	});
	try {
		await on(path, v2Facet, async (host) => {
			const seed = await host.get(V2Store, {}, context);
			await seed.put(
				{ thing: "thing-v2", value: { planning: "always", reminderInterval: 15, toolMode: "codemode" } },
				context,
			);
		});
		await on(path, newSettingsFacet, async (host) => {
			const reader = await host.get(NewSettingsStore, {}, context);
			const loaded = (await reader.get({ thing: "thing-v2" }, context)) as Record<string, unknown>;
			assert.deepEqual(loaded, {
				planning: "always",
				reminderInterval: 15,
				toolMode: "codemode",
				verification: "self",
			});
			assert.equal(Object.hasOwn(loaded, "reviewer"), false);
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("adds the sign-off requirement to Review tasks when migrating a version 3 boards document", () => {
	const v3 = {
		active: "main",
		trees: {
			main: {
				id: "main",
				title: "Plan",
				revision: 2,
				tasks: [
					{ id: "a", title: "Reviewing", stage: "review", requiresReview: false },
					{ id: "b", title: "Doing", stage: "in_progress", requiresReview: false },
					{ id: "c", title: "Done", stage: "done", requiresReview: true },
				],
				events: [],
				comments: [],
				controlRequests: [],
				receipts: [],
			},
		},
	};
	const migrated = migrateBoards(v3, 3);
	assert.deepEqual(
		migrated.trees.main?.tasks.map((task) => [task.id, task.requiresReview]),
		[
			["a", true],
			["b", false],
			["c", true],
		],
	);
});

it("drops the old settings from a version 2 boards document too", () => {
	const v2 = {
		active: "main",
		trees: {
			main: {
				id: "main",
				title: "Plan",
				revision: 2,
				tasks: [],
				events: [],
				comments: [],
				controlRequests: [],
				receipts: [],
				settings: { planning: "always", reminderInterval: 6, toolMode: "codemode" },
			},
		},
	};
	const migrated = migrateBoards(v2, 2);
	assert.equal(migrated.active, "main");
	assert.equal(Object.hasOwn(migrated.trees.main!, "settings"), false);
	assert.equal(migrated.trees.main?.revision, 2);
});

it("opens a version 4 board under version 5, preserving plans and deriving recency from the latest task update", () => {
	const v4 = {
		active: "plan-a",
		trees: {
			"plan-a": {
				id: "plan-a",
				title: "Plan A",
				revision: 7,
				tasks: [
					{
						id: "a1",
						parentId: null,
						order: 10,
						title: "A1",
						stage: "done",
						updatedAt: 1000,
						requiresReview: true,
						execution: "normal",
						archived: false,
						steps: [],
						evidence: ["ok"],
						weight: 1,
					},
					{
						id: "a2",
						parentId: null,
						order: 20,
						title: "A2",
						stage: "done",
						updatedAt: 1500,
						requiresReview: false,
						execution: "normal",
						archived: false,
						steps: [],
						evidence: ["ok"],
						weight: 2,
					},
				],
				events: [{ id: "e1", seq: 1 }],
				comments: [{ id: "c1" }],
				controlRequests: [],
				receipts: [{ command: "cmd-a" }],
			},
			"plan-b": {
				id: "plan-b",
				title: "Plan B",
				revision: 2,
				tasks: [
					{
						id: "b1",
						parentId: null,
						order: 10,
						title: "B1",
						stage: "todo",
						updatedAt: 900,
						execution: "normal",
						archived: false,
						steps: [],
						evidence: [],
						weight: 1,
					},
				],
				events: [],
				comments: [],
				controlRequests: [],
				receipts: [],
			},
		},
	};
	const migrated = migrateBoards(v4, 4) as unknown as {
		active: string;
		revision: number;
		usedAt: Record<string, number>;
		planReceipts: unknown[];
		trees: Record<
			string,
			{
				id: string;
				revision: number;
				receipts: { command: string }[];
				tasks: { id: string; requiresReview?: boolean }[];
			}
		>;
	};
	assert.equal(migrated.active, "plan-a");
	assert.equal(migrated.revision, 0);
	assert.deepEqual(migrated.planReceipts, []);
	assert.equal(migrated.usedAt["plan-a"], 1500);
	assert.equal(migrated.usedAt["plan-b"], 900);
	assert.equal(migrated.trees["plan-a"]?.revision, 7);
	assert.deepEqual(migrated.trees["plan-a"]?.receipts, [{ command: "cmd-a" }]);
	assert.equal(migrated.trees["plan-b"]?.tasks[0]?.id, "b1");
	const snap = snapshotOf(SESSION, migrated as never);
	assert.deepEqual(
		snap.trees.map((row) => [row.id, row.percent, row.completed, row.total, row.waiting, row.lastUsed]),
		[
			["plan-a", 100, 2, 2, 0, 1500],
			["plan-b", 0, 0, 1, 0, 900],
		],
	);
	assert.equal(snap.revision, 7, "the active tree revision stays the snapshot revision");
	assert.equal(snap.boardRevision, 0);
});

it("preserves version 5 and 6 goal titles, revisions, usage and receipts without rewriting user text", () => {
	const old = {
		active: "main",
		revision: 3,
		usedAt: { main: 42 },
		trees: {
			main: {
				id: "main",
				title: "Plan",
				revision: 1,
				tasks: [],
				events: [],
				comments: [],
				controlRequests: [],
				receipts: [],
			},
		},
		planReceipts: [{ command: "create", revision: 1, at: 42, action: "create", tree: "main", title: "Plan" }],
	};
	assert.deepEqual(migrateBoards(old, 5), old);
	assert.deepEqual(migrateBoards(old, 6), old);
});

it("opens a version 7 board with history and a 100% active tree under version 8 without starting or completing an execution", async () => {
	const dir = await mkdtemp(join(tmpdir(), "tasks-board-v7-migration-"));
	const path = join(dir, "store.db");
	const V7BoardSchema = obj({
		active: str({ min: 1, max: 64 }),
		trees: map(
			obj({
				id: str({ min: 1, max: 64 }),
				title: str({ min: 1, max: 200 }),
				revision: int({ min: 0 }),
				tasks: arr(TaskSchema, { max: 1000 }),
				events: arr(TaskEventSchema, { max: 2000 }),
				comments: arr(TaskCommentSchema, { max: 2000 }),
				controlRequests: arr(ControlRequestSchema, { max: 500 }),
				receipts: arr(CommandReceiptSchema, { max: 200 }),
			}),
		),
		revision: int({ min: 0 }),
		usedAt: map(int({ min: 0 })),
		planReceipts: arr(PlanCommandReceiptSchema, { max: 200 }),
	});
	const V7Boards = tasksPlugin.document("boards", {
		schema: V7BoardSchema,
		version: 7,
		keyed: true,
		persist: true,
		initial: () => ({ active: "active-100", trees: {}, revision: 0, usedAt: {}, planReceipts: [] }),
		checkpointWhen: () => false,
	});
	const V7Store = tasksPlugin.local("store", {
		version: 3,
		params: {},
		members: { put: method(obj({ key: str(), board: V7BoardSchema })) },
	});
	const v7Facet = defineFacet((host) => {
		host.serve(V7Store, (_params, self) => {
			const boards = self.document(V7Boards);
			return {
				put: ({ key, board }: { key: string; board: Static<typeof V7BoardSchema> }, ctx) =>
					boards.change(
						key,
						(draft) => {
							draft.active = board.active;
							draft.trees = board.trees;
							draft.revision = board.revision;
							draft.usedAt = board.usedAt;
							draft.planReceipts = board.planReceipts;
							return null;
						},
						ctx,
					),
			};
		});
	});
	try {
		await on(path, v7Facet, async (host) => {
			const seed = await host.get(V7Store, {}, context);
			await seed.put(
				{
					key: SESSION,
					board: {
						active: "active-100",
						revision: 4,
						usedAt: { "active-100": 2000 as never, history: 1000 as never },
						planReceipts: [
							{
								command: "pc-1" as never,
								revision: 4,
								at: 2000 as never,
								action: "activate",
								tree: "active-100" as never,
							},
						],
						trees: {
							"active-100": {
								id: "active-100",
								title: "Shipped release",
								revision: 5,
								tasks: [
									{
										id: "t1" as never,
										parentId: null,
										order: 10,
										title: "Done task",
										note: "",
										owner: "",
										weight: 1,
										priority: "normal",
										stage: "done",
										execution: "normal",
										blockReason: null,
										requiresReview: false,
										steps: [],
										evidence: ["verified"],
										result: "ok",
										archived: false,
										createdAt: 1000 as never,
										updatedAt: 2000 as never,
										activeMs: 0,
										activeSince: null,
									},
								],
								events: [
									{
										id: "e1" as never,
										seq: 1,
										at: 1000 as never,
										actor: { kind: "person", name: "Ann" },
										kind: "create",
										task: "t1" as never,
										to: "done",
										commandId: "c1" as never,
									},
								],
								comments: [],
								controlRequests: [],
								receipts: [
									{
										command: "c1" as never,
										revision: 5,
										at: 2000 as never,
										result: { kind: "updated", task: "t1" as never },
									},
								],
							},
							history: {
								id: "history",
								title: "Old goal",
								revision: 2,
								tasks: [],
								events: [],
								comments: [],
								controlRequests: [],
								receipts: [],
							},
						},
					},
				},
				context,
			);
		});
		await on(path, newFacet, async (host) => {
			const reader = await host.get(NewStore, {}, context);
			const board = (await reader.get({ key: SESSION }, context)) as SessionBoard & {
				executions?: Record<string, unknown>;
				executionReceipts?: unknown[];
			};
			assert.equal(board.active, "active-100");
			assert.equal(board.revision, 4);
			assert.equal(board.trees["active-100"]?.revision, 5);
			assert.equal(board.trees.history?.title, "Old goal");
			assert.equal(board.planReceipts.length, 1);
			assert.deepEqual(board.executions ?? {}, {});
			assert.deepEqual(board.executionReceipts ?? [], []);
			const snap = snapshotOf(SESSION, board) as Record<string, unknown>;
			assert.equal(snap.execution, undefined, "100% migrated tree stays in tracking mode with no execution");
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("validates, persists, retains reviewer across toggles, preserves partial updates and blocks viewers on TasksSettingsKind.configure", async () => {
	const repository = mirroredRoamRepository(["tasks"]);
	const t = await testServer({ plugins: [repository.root] }, context);
	try {
		const store = await thingsStore(t.host, context);
		const owner = await machineOwner(t, context);
		const viewer = await person(t, { name: "Viewer", in: [store.pi], role: "viewer" }, context);
		const settingsId = await t.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: TasksSettingsKind.name });
			try {
				return (await until(one.thing, (id) => id !== "", ctx)) as ThingId;
			} finally {
				one.release();
			}
		}, context);
		const ownerClient = await t.client(owner, context);
		const viewerClient = await t.client(viewer, context);

		await ownerClient.root(async (ctx) => {
			const ref = await ctx.get(TasksSettingsKind.contract, { workspace: store.pi, thing: settingsId });
			try {
				assert.equal(ref.verification!.value, "self");
				assert.equal(ref.reviewer!.value, null);
				// Enabling independent without a reviewer must be rejected.
				await assert.rejects(ref.configure!({ verification: "independent" }, ctx));
				assert.equal(ref.verification!.value, "self");
				// Blank provider or model must be rejected.
				await assert.rejects(
					ref.configure!({ verification: "independent", reviewer: { provider: "  ", model: "m1" } }, ctx),
				);
				// Atomic save of independent + reviewer succeeds.
				const enabled = await ref.configure!(
					{ verification: "independent", reviewer: { provider: "prov-a", model: "model-1" } },
					ctx,
				);
				assert.deepEqual(enabled.reviewer, { provider: "prov-a", model: "model-1" });
				assert.equal(enabled.verification, "independent");
				// Partial update keeps verification and reviewer.
				const partial = await ref.configure!({ reminderInterval: 10 }, ctx);
				assert.equal(partial.reminderInterval, 10);
				assert.equal(partial.verification, "independent");
				assert.deepEqual(partial.reviewer, { provider: "prov-a", model: "model-1" });
				// Switching back to self retains reviewer.
				const backSelf = await ref.configure!({ verification: "self" }, ctx);
				assert.equal(backSelf.verification, "self");
				assert.deepEqual(backSelf.reviewer, { provider: "prov-a", model: "model-1" });
				// Re-enabling independent without specifying reviewer reuses the retained reviewer.
				const backIndep = await ref.configure!({ verification: "independent" }, ctx);
				assert.equal(backIndep.verification, "independent");
				assert.deepEqual(backIndep.reviewer, { provider: "prov-a", model: "model-1" });
			} finally {
				ref.release();
			}
		}, context);

		await viewerClient.root(async (ctx) => {
			const ref = await ctx.get(TasksSettingsKind.contract, { workspace: store.pi, thing: settingsId });
			try {
				assert.equal(ref.verification!.value, "independent");
				assert.equal(ref.configure, undefined, "viewer must not receive configure capability");
			} finally {
				ref.release();
			}
		}, context);
	} finally {
		await t.close(context);
		repository.close();
	}
});

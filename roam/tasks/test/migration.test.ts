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
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { type SessionBoard, SessionBoard as SessionBoardSchema } from "../contract.ts";
import { tasksPlugin } from "../plugin.ts";
import { Boards, migrateBoards } from "../server.ts";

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

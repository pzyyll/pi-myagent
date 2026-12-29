// Isolated server fixture helper for Kanban integration tests (never touches a daily Pi Roam instance).

import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { BACKGROUND_CONTEXT as context, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testServer,
	type TestThings,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";

export type IsolatedKanbanInstance = {
	readonly server: TestServer;
	readonly store: TestThings;
	readonly owner: PagePerson;
	makeSession(name: string): Promise<SessionId>;
	close(): Promise<void>;
};

/** Spins up an isolated Pi Roam test server with `myroam.kanban` and `myroam.tasks` loaded from this checkout. */
export async function startIsolatedKanban(): Promise<IsolatedKanbanInstance> {
	const repository = mirroredRoamRepository(
		["kanban", "tasks", "my-agent-setting"],
		["@pzyyll/event-center-pi-roam-provider"],
	);
	const providerFixture = join(repository.root, "provider-fixture");
	cpSync(
		join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "test", "fixtures", "event-center-provider"),
		providerFixture,
		{
			recursive: true,
		},
	);
	const fixtureModule = join(providerFixture, "node_modules", "@pzyyll", "event-center-pi-roam-provider");
	mkdirSync(dirname(fixtureModule), { recursive: true });
	cpSync(
		join(
			fileURLToPath(new URL(".", import.meta.url)),
			"..",
			"..",
			"..",
			"node_modules",
			"@pzyyll",
			"event-center-pi-roam-provider",
		),
		fixtureModule,
		{ recursive: true },
	);
	const server = await testServer(
		{ plugins: [repository.root, providerFixture, TEST_MODEL_PROVIDER], leaveOut: ["ssh"] },
		context,
	);
	const store = await thingsStore(server.host, context);
	const owner = await machineOwner(server, context);
	return {
		server,
		store,
		owner,
		async makeSession(name: string): Promise<SessionId> {
			return server.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const made = await makeWorkspace(
					things,
					SessionWorkspace,
					{ workspace: store.pi, name, input: { model: null }, by: { kind: "person", person: owner.person } },
					ctx,
				);
				return sessionOf(made.workspace);
			}, context);
		},
		async close() {
			try {
				await server.close(context);
			} finally {
				repository.close();
			}
		},
	};
}

// The "My Agent Setting" group on a real server: the owner registers the interface, and the four settings kinds list as
// implementing it, which is what a place's Settings groups them under.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, ThingKindsView, until } from "@earendil-works/pi-roam/v1";
import { type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { mirroredRoamRepository, type RoamRepositoryMirror } from "../../../test/roam-repository.ts";
import { MyAgent } from "../contract.ts";

/** The settings kinds that belong under "My Agent Setting". */
const GROUPED = [
	"myroam.tasks.settings",
	"myroam.watchdog.settings",
	"myroam.web-tools.settings",
	"myroam.auto-session-name.settings",
];

let server: TestServer | undefined;
let repository: RoamRepositoryMirror | undefined;

afterEach(async () => {
	await server?.close(context);
	server = undefined;
	repository?.close();
	repository = undefined;
});

it("lists the four settings kinds as implementing My Agent Setting", async () => {
	repository = mirroredRoamRepository(["my-agent-setting", "tasks", "watchdog", "web-tools", "auto-session-name"]);
	server = await testServer({ plugins: [repository.root] }, context);
	const started = server;
	await started.host.root(async (ctx) => {
		const view = await ctx.get(ThingKindsView, {});
		try {
			const data = await until(view.kinds, (kinds) => GROUPED.every((kind) => kinds[kind] !== undefined), ctx);
			for (const kind of GROUPED) assert.equal(data[kind]?.implements, MyAgent.name, kind);
			const owners = view.interfaces.value;
			assert.equal(owners[MyAgent.name]?.versions.at(-1)?.version, 1);
		} finally {
			view.release();
		}
	}, context);
});

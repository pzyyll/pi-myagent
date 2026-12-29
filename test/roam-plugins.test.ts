import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { TEST_MODEL_PROVIDER, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { mirroredRoamRepository } from "./roam-repository.ts";

it("discovers every Roam plugin from the repository root", async () => {
	const repository = mirroredRoamRepository();
	let server: TestServer | undefined;
	try {
		server = await testServer({ plugins: [repository.root, TEST_MODEL_PROVIDER] }, context);
		const { plugins } = (await server.host.registry(ServerRuntime, context)).value;
		const names = plugins
			.rows()
			.all.filter((row) => row.verdict.kind === "chosen" && row.manifest?.name.startsWith("myroam."))
			.map((row) => row.manifest!.name)
			.sort();
		assert.deepEqual(names, [
			"myroam.auto-session-name",
			"myroam.ext-prompts",
			"myroam.ext-status",
			"myroam.ext-theme",
			"myroam.kanban",
			"myroam.my-agent-setting",
			"myroam.newapi",
			"myroam.notifications",
			"myroam.quote-selection",
			"myroam.supergrok",
			"myroam.tasks",
			"myroam.usage-bar",
			"myroam.watchdog",
			"myroam.web-tools",
		]);
	} finally {
		try {
			await server?.close(context);
		} finally {
			repository.close();
		}
	}
});

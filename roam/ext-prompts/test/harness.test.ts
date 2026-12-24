import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type FolderPath, until } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { WINDOWS_BASH_SECTION, WINDOWS_BASH_TEXT } from "../windows-bash.ts";

const BUILT_INS = fileURLToPath(
	new URL("../plugins/", import.meta.resolve("@earendil-works/pi-roam/tsconfig.plugin.json")),
);

it("adds the windows-bash section to a session's prompt on Windows while bash is offered", async () => {
	const repository = mirroredRoamRepository(["ext-prompts"]);
	const root = repository.plugin("ext-prompts");
	let t: TestServer | undefined;
	let h: TestHarness | undefined;
	try {
		t = await testServer({ plugins: [repository.root, TEST_MODEL_PROVIDER] }, context);
		const device = await t.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: ThisDevice.name });
			await until(one.thing, (id) => id !== "", within("This device", ctx));
			return one.thing.value as MachineId;
		}, context);
		h = await testHarness(
			t,
			{
				plugins: [root, `${BUILT_INS}tools`, `${BUILT_INS}environments`],
				location: { machine: device, folder: t.home as FolderPath },
			},
			context,
		);
		h.respond([fauxAssistantMessage([fauxText("done")])]);
		const settled = await h.ask("Say done.", context);
		assert.equal(settled.status, "done");
		const section = h.sections().get(WINDOWS_BASH_SECTION);
		if (process.platform === "win32") {
			assert.equal(section, `<${WINDOWS_BASH_SECTION}>\n${WINDOWS_BASH_TEXT}\n</${WINDOWS_BASH_SECTION}>`);
		} else {
			assert.equal(section, undefined);
		}
	} finally {
		try {
			await h?.close(context);
		} finally {
			try {
				await t?.close(context);
			} finally {
				repository.close();
			}
		}
	}
});

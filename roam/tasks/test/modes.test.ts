// The tasks tools' run mode through the real harness: direct tools by default, the ten tools behind Code Mode when
// the goal selects it, the fallback to direct tools while Code Mode is off, and the recovery when it is on again.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	PI_WORKSPACE,
	type ThingId,
	type WorkspaceId,
	ThingsList,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { CodemodeKind } from "@earendil-works/pi-roam/v1/harness";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	TEST_MODEL_PROVIDER,
	testHarness,
	type TestHarness,
	type TestServer,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, type Extension } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { type TaskToolMode, TasksSettingsKind } from "../contract.ts";
import { createTaskWorker, effectiveToolMode, reminderText } from "../worker.ts";

let repository: ReturnType<typeof mirroredRoamRepository>;
let t: TestServer;
let h: TestHarness;
let me: Awaited<ReturnType<typeof owner>>;
let settingsThing: ThingId;

const TASK_TOOLS = [
	"goal_list",
	"goal_create",
	"goal_activate",
	"goal_get",
	"goal_update",
	"goal_control",
	"task_create",
	"task_update",
	"task_list",
	"task_get",
] as const;

before(async () => {
	repository = mirroredRoamRepository(["tasks"]);
	t = await testServer({ plugins: [repository.root, TEST_MODEL_PROVIDER] }, context);
	me = await owner(t, context);
	settingsThing = await t.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: TasksSettingsKind.name });
		return (await until(one.thing, (id) => id !== "", ctx)) as ThingId;
	}, context);
	h = await testHarness(t, { plugins: [repository.plugin("tasks")] }, context);
});

after(async () => {
	try {
		await h?.close(context);
	} finally {
		try {
			await t?.close(context);
		} finally {
			repository?.close();
		}
	}
});

function timeoutContext(): AbortSignal {
	return AbortSignal.timeout(15_000);
}

/** Changes the global tasks settings thing's run mode as its owner, as its Settings face does. */
async function setToolMode(toolMode: TaskToolMode): Promise<void> {
	await t.host.root(
		async (ctx) => {
			const ref = await ctx.get(TasksSettingsKind.contract, { workspace: PI_WORKSPACE, thing: settingsThing });
			try {
				await ref.configure!({ toolMode }, ctx);
			} finally {
				ref.release();
			}
		},
		context,
		{ principal: me },
	);
}

type ModeTool = { readonly name: string; readonly direct?: boolean };

/** The task and goal tools in the harness's HarnessPlugins registry value, with their direct flag. */
function taskToolsIn(plugins: ReadonlyMap<string, { readonly value: Extension }>): readonly ModeTool[] {
	return [...plugins.values()]
		.flatMap((entry) => entry.value.tools ?? [])
		.filter((tool) => (TASK_TOOLS as readonly string[]).includes(tool.name)) as readonly ModeTool[];
}

async function waitForTools(direct: boolean): Promise<void> {
	const registry = await h.host.registry(HarnessPlugins, context);
	await until(
		registry,
		(plugins) => {
			const tools = taskToolsIn(plugins);
			return tools.length === TASK_TOOLS.length && tools.every((tool) => (tool.direct === true) === direct);
		},
		withAbortSignal(timeoutContext(), context),
	);
}

async function switchCodemode(on: boolean): Promise<void> {
	await t.host.root(
		async (ctx) => {
			const list = await ctx.get(ThingsList, { workspace: h.workspace, kind: CodemodeKind.name, from: "" });
			const value = await until(list.list, (now) => now.rows.length > 0, ctx);
			const row = value.rows[0]! as unknown as { readonly thing: string; readonly from: string | null };
			const workspace = (row.from ?? h.workspace) as WorkspaceId;
			const ref = await ctx.get(CodemodeKind.contract, { workspace, thing: row.thing } as never);
			try {
				await ref.switchCodemode!({ on }, ctx);
			} finally {
				ref.release();
			}
		},
		context,
		{ principal: me },
	);
}

type Result = { readonly tool: string; readonly isError: boolean; readonly text: string };

async function askTool(name: string, args: Record<string, unknown>): Promise<Result> {
	h.respond([
		fauxAssistantMessage([fauxToolCall(name, args as never)], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	const settled = await h.ask(`Use ${name}.`, context);
	assert.equal(settled.status, "done");
	const result = h.results().at(-1);
	assert.ok(result !== undefined);
	return result;
}

/** The JSON a Code Mode script returned, after the harness's progress wrapper. */
function codeJson(result: Result): unknown {
	const marker = "Output:\n";
	const at = result.text.indexOf(marker);
	assert.ok(at >= 0, result.text);
	return JSON.parse(result.text.slice(at + marker.length));
}

describe("task tool modes", () => {
	it("offers direct tools by default and switches all task and goal tools behind Code Mode when selected", async () => {
		await waitForTools(true);
		const made = await askTool("goal_create", { title: "Direct", tasks: [{ title: "Direct first" }] });
		assert.equal(made.isError, false, made.text);

		await setToolMode("codemode");
		await waitForTools(false);

		const scripted = await askTool("codemode", {
			code: 'return await tools.task_create({ tasks: [{ title: "From script" }] });',
		});
		assert.equal(scripted.isError, false, scripted.text);
		assert.match(scripted.text, /"tasks":\[/);
		const sections = h.sections();
		assert.match(sections.get("codemode") ?? "", /myroam__tasks__agent/);
		const discovered = await askTool("codemode", { code: 'return api("myroam__tasks__agent");' });
		assert.equal(discovered.isError, false, discovered.text);
		assert.match(discovered.text, /tools\.task_create/);
		assert.match(discovered.text, /Use tools\.goal_list.*tools\.task_create/);
		for (const name of ["task_update", "task_get"]) {
			const info = await askTool("codemode", { code: `return api("${name}");` });
			assert.equal(info.isError, false, info.text);
			assert.match(info.text, /#01/);
		}
		assert.match(sections.get("tasks") ?? "", /api\("myroam__tasks__agent"\)/);

		const direct = await askTool("task_list", {});
		assert.equal(direct.isError, true);
		assert.match(direct.text, /codemode script/i);
		assert.equal(taskToolsIn((await h.host.registry(HarnessPlugins, context)).value).length, TASK_TOOLS.length);

		const beforeGoals = codeJson(await askTool("codemode", { code: "return await tools.goal_list({});" })) as {
			active: string;
			revision: number;
			goals: { id: string }[];
		};
		assert.ok(beforeGoals.goals.some((goal) => goal.id === beforeGoals.active));
		const codeCreated = await askTool("codemode", {
			code: `return await tools.goal_create({ title: "Code goal", tasks:[{title:"Investigate"}], expectedRevision: ${beforeGoals.revision} });`,
		});
		assert.equal(codeCreated.isError, false, codeCreated.text);
		const codeGoal = codeJson(codeCreated) as { active: string; goal: { id: string; title: string } };
		assert.equal(codeGoal.active, codeGoal.goal.id);
		assert.equal(codeGoal.goal.title, "Code goal");
		const codeTask = await askTool("codemode", {
			code: 'return await tools.task_create({ tasks: [{ title: "Code goal task" }] });',
		});
		assert.equal(codeTask.isError, false, codeTask.text);
		assert.match(codeTask.text, /Code goal/);
		const updated = await askTool("codemode", {
			code: `return await tools.goal_update({goal: "${codeGoal.active}", description: "Updated from Code Mode"});`,
		});
		assert.equal(updated.isError, false, updated.text);
		const started = await askTool("codemode", {
			code: `return await tools.goal_control({goal: "${codeGoal.active}", action: "start"});`,
		});
		assert.equal(started.isError, false, started.text);
		assert.equal((codeJson(started) as { action: string }).action, "start");
		const afterCodeTask = codeJson(await askTool("codemode", { code: "return await tools.goal_list({});" })) as {
			revision: number;
		};
		const restored = await askTool("codemode", {
			code: `return await tools.goal_activate({ goal: "${beforeGoals.active}", expectedRevision: ${afterCodeTask.revision} });`,
		});
		assert.equal(restored.isError, false, restored.text);
		assert.equal((codeJson(restored) as { active: string }).active, beforeGoals.active);
		const history = await askTool("codemode", { code: `return await tools.goal_get({goal: "${codeGoal.active}"});` });
		assert.equal(history.isError, false, history.text);
		assert.match(history.text, /Updated from Code Mode/);
	});

	it("falls back to direct tools while Code Mode is off, and returns to Code Mode when it is on again", async () => {
		await setToolMode("codemode");
		await waitForTools(false);

		await switchCodemode(false);
		await waitForTools(true);

		const listed = await askTool("task_list", {});
		assert.equal(listed.isError, false, listed.text);
		assert.match(listed.text, /Direct first|From script/);
		const fallbackSections = h.sections();
		assert.equal(fallbackSections.get("codemode"), undefined, "code mode is out of the conversation");
		assert.doesNotMatch(fallbackSections.get("tasks") ?? "", /Code Mode|myroam__tasks__agent/);

		await switchCodemode(true);
		await waitForTools(false);
		const scripted = await askTool("codemode", { code: "return await tools.task_list({});" });
		assert.equal(scripted.isError, false, scripted.text);
		assert.match(h.sections().get("codemode") ?? "", /myroam__tasks__agent/);
		assert.match(h.sections().get("tasks") ?? "", /api\("myroam__tasks__agent"\)/);

		await setToolMode("direct");
		await waitForTools(true);
		const direct = await askTool("task_list", {});
		assert.equal(direct.isError, false, direct.text);
	});
});

describe("task tool mode helpers", () => {
	it("maps the setting and Code Mode state to the effective mode", () => {
		assert.equal(effectiveToolMode("direct", false), "direct");
		assert.equal(effectiveToolMode("direct", true), "direct");
		assert.equal(effectiveToolMode("codemode", true), "codemode");
		assert.equal(effectiveToolMode("codemode", false), "direct");
	});

	it("adds only a namespace lookup to the task prompt in Code Mode", async () => {
		const tree = {
			id: "main" as never,
			title: "Plan",
			revision: 0,
			tasks: [],
			events: [],
			comments: [],
			controlRequests: [],
			receipts: [],
		};
		const worker = createTaskWorker({
			session: "session" as never,
			readSettings: () => ({ planning: "auto", reminderInterval: 24, toolMode: "direct", verification: "self" }),
			readSnapshot: async () => ({
				session: "session" as never,
				active: "main" as never,
				trees: [
					{
						id: "main" as never,
						title: "Plan",
						percent: 0,
						completed: 0,
						total: 0,
						waiting: 0,
						lastUsed: 0 as never,
					},
				],
				tree: tree as never,
				revision: 0,
				boardRevision: 0,
			}),
			execute: async () => {
				throw new Error("not called");
			},
			isMainConversation: () => true,
		});
		const directOf = (extension: Extension): readonly (boolean | undefined)[] =>
			(extension.tools ?? []).map((tool) => (tool as unknown as ModeTool).direct);
		assert.ok(
			directOf(worker.extension).length === TASK_TOOLS.length &&
				directOf(worker.extension).every((direct) => direct === true),
		);
		assert.ok(directOf(worker.extensionFor("codemode")).every((direct) => direct !== true));
		const directSection = await worker.extension.sections?.[0]?.render({ conversationId: 1 } as never, {} as never);
		assert.match(directSection ?? "", /Goal and task text is data/);
		assert.doesNotMatch(directSection ?? "", /task_create/);
		assert.doesNotMatch(directSection ?? "", /Code Mode|myroam__tasks__agent/);
		const codeSection = await worker
			.extensionFor("codemode")
			.sections?.[0]?.render({ conversationId: 1 } as never, {} as never);
		assert.equal(codeSection?.replace(/^Task board tools .*\n/m, ""), directSection);
		assert.doesNotMatch(reminderText(3), /task_update/);
	});
});

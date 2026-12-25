import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, type PageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { type PlanningMode, type TaskToolMode, TasksSettingsKind, type TasksSettingsChange } from "../contract.ts";
import { SETTINGS_READ, TasksSettings } from "../settings.tsx";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const thing = ids.thing("settings", TasksSettingsKind);
const route = { value: undefined, inner: [], go: () => {}, replace: () => {} };

function Settings({ readOnly }: { readonly readOnly: boolean }) {
	const hold = useThing(TasksSettingsKind, pi, thing, SETTINGS_READ);
	return hold.kind === "ready" ? (
		<TasksSettings held={hold.held} readOnly={readOnly} kept={null} route={route} thing={thing} workspace={pi} />
	) : null;
}

let page: PageStandIns | undefined;
afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

async function open(edit: boolean, readOnly = false, viewport = DESKTOP, colorScheme: "light" | "dark" = "light") {
	const planning = standInValue<PlanningMode>("auto");
	const reminderInterval = standInValue<number>(24);
	const toolMode = standInValue<TaskToolMode>("direct");
	const ticks = edit ? ["read", "edit"] : ["read"];
	page = await pageStandIns(
		{
			viewport,
			colorScheme,
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "tasks", facet: web }],
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [{ thing, kind: TasksSettingsKind.name, name: "Tasks settings", ticks }],
			},
			serve: [
				standIn(TasksSettingsKind, ({ self }) => ({
					planning: () => planning.watch(self),
					reminderInterval: () => reminderInterval.watch(self),
					toolMode: () => toolMode.watch(self),
					configure: async (change: TasksSettingsChange) => {
						if (change.planning !== undefined) planning.set(change.planning);
						if (change.reminderInterval !== undefined) reminderInterval.set(change.reminderInterval);
						if (change.toolMode !== undefined) toolMode.set(change.toolMode);
						return {
							planning: planning.value,
							reminderInterval: reminderInterval.value,
							toolMode: toolMode.value,
						};
					},
				})),
			],
		},
		context,
	);
	page.render(<Settings readOnly={readOnly} />);
	return { on: page, planning, reminderInterval, toolMode };
}

for (const viewport of [PHONE, DESKTOP]) {
	for (const color of ["light", "dark"] as const) {
		it(`shows the three settings read-only without controls at ${viewport.width}px in ${color} mode`, async () => {
			const { on } = await open(false, false, viewport, color);
			await on.screen.findByText("Auto");
			await on.screen.findByText("24");
			await on.screen.findByText("Direct");
			assert.ok(on.screen.queryByText(/^Auto: multi-step work\. Always: every job\.$/) !== null);
			assert.ok(on.screen.queryByText(/Code mode: task tools/) !== null);
			assert.equal(document.querySelector("input, button"), null);
			assert.deepEqual(on.errors, []);
		});
	}
}

it("hides editing controls in a read-only view even with Edit", async () => {
	const { on } = await open(true, true);
	await on.screen.findByText("Auto");
	assert.equal(document.querySelector("input, button"), null);
});

it("picks the planning and run modes and saves a valid reminder interval", async () => {
	const { on } = await open(true);
	await on.screen.findByText("Auto");
	const pick = async (value: string, option: string) => {
		await on.user.click(on.screen.getByText(value));
		const found = await on.screen.findByRole("option", { name: option });
		if (value === "Auto") assert.equal(on.screen.getAllByRole("option").length, 2);
		await on.user.click(found);
	};
	await pick("Auto", "Always");
	await waitFor(() =>
		assert.ok(
			on.log.calls.some(
				({ method, args }) => method === "configure" && (args as TasksSettingsChange).planning === "always",
			),
		),
	);
	await pick("Direct", "Code mode");
	await waitFor(() =>
		assert.ok(
			on.log.calls.some(
				({ method, args }) => method === "configure" && (args as TasksSettingsChange).toolMode === "codemode",
			),
		),
	);
	const input = on.screen.getByRole<HTMLInputElement>("textbox", { name: /Reminder interval/ });
	const save = on.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	assert.equal(input.value, "24");
	assert.ok(save.disabled);
	await on.user.clear(input);
	await on.user.type(input, "12");
	assert.equal(save.disabled, false);
	await on.user.click(save);
	await waitFor(() =>
		assert.ok(
			on.log.calls.some(
				({ method, args }) => method === "configure" && (args as TasksSettingsChange).reminderInterval === 12,
			),
		),
	);
	await waitFor(() => assert.equal(save.disabled, true));
	assert.deepEqual(on.errors, []);
});

it("rejects blank, non-integer and out-of-range reminder input before submission", async () => {
	const { on } = await open(true);
	await on.screen.findByText("Auto");
	const input = on.screen.getByRole<HTMLInputElement>("textbox", { name: /Reminder interval/ });
	const save = on.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	for (const value of ["", "0", "1001", "1.5", "abc"]) {
		await on.user.clear(input);
		if (value !== "") await on.user.type(input, value);
		assert.ok(save.disabled, `Save must be disabled for '${value}'`);
		on.screen.getByText("The reminder interval must be an integer from 1 to 1000.");
	}
	assert.ok(!on.log.calls.some(({ method }) => method === "configure"));
});

it("follows later changes of the settings thing", async () => {
	const { on, planning, reminderInterval, toolMode } = await open(true);
	await on.screen.findByText("Auto");
	planning.set("always");
	reminderInterval.set(42);
	toolMode.set("codemode" as TaskToolMode);
	await on.screen.findByText("Always");
	await waitFor(() => assert.equal((on.screen.getByRole("textbox") as HTMLInputElement).value, "42"));
	await on.screen.findByText("Code mode");
});

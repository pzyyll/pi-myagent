// roam-test: server test/pages/server-tasks.ts
// The Tasks settings component on a real page and server: read-only rows, live values, dropdown picks and the
// reminder interval saved at its bounds, with invalid input refused before submission.

import assert from "node:assert/strict";
import { it } from "node:test";
import type { IdOf, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { DESKTOP, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { type TasksSettingsChange, TasksSettingsKind } from "../../roam/tasks/contract.ts";
import { SETTINGS_READ, TasksSettings } from "../../roam/tasks/settings.tsx";
import tasksWeb from "../../roam/tasks/web.tsx";
import { configureTasksSettings } from "./tasks.node.ts";

const route = { value: undefined, inner: [], go: () => {}, replace: () => {} };

function Settings({
	readOnly,
	workspace,
	thing,
}: {
	readonly readOnly: boolean;
	readonly workspace: WorkspaceId;
	readonly thing: IdOf<typeof TasksSettingsKind>;
}) {
	const hold = useThing(TasksSettingsKind, workspace, thing, SETTINGS_READ);
	return hold.kind === "ready" ? (
		<TasksSettings
			held={hold.held}
			readOnly={readOnly}
			kept={null}
			route={route}
			thing={thing}
			workspace={workspace}
		/>
	) : null;
}

async function open(edit: boolean, readOnly = false, viewport = DESKTOP, colorScheme: "light" | "dark" = "light") {
	const page = await componentPage({
		as: edit ? "editor" : "viewer",
		viewport,
		colorScheme,
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "mentions", "preferences"],
	});
	const thing = await page.make(TasksSettingsKind, { name: "Tasks settings" });
	page.render(<Settings readOnly={readOnly} workspace={page.team} thing={thing} />);
	await page.loaded();
	return { page, thing };
}

for (const viewport of [PHONE, DESKTOP]) {
	for (const color of ["light", "dark"] as const) {
		it(`shows the three settings read-only without controls at ${viewport.width}px in ${color} mode`, async () => {
			const { page } = await open(false, false, viewport, color);
			await page.screen.findByText("Auto");
			await page.screen.findByText("24");
			await page.screen.findByText("Direct");
			assert.ok(page.screen.queryByText(/^Auto: multi-step work\. Always: every job\.$/) !== null);
			assert.ok(page.screen.queryByText(/Code mode: task tools/) !== null);
			assert.equal(document.querySelector("input, button"), null);
		});
	}
}

it("hides editing controls in a read-only view even with Edit", async () => {
	const { page } = await open(true, true);
	await page.screen.findByText("Auto");
	assert.equal(document.querySelector("input, button"), null);
});

it("picks the planning and run modes and saves a valid reminder interval", async () => {
	const { page } = await open(true);
	await page.screen.findByText("Auto");
	const pick = async (value: string, option: string) => {
		await page.user.click(page.screen.getByText(value));
		const found = await page.screen.findByRole("option", { name: option });
		if (value === "Auto") assert.equal(page.screen.getAllByRole("option").length, 2);
		await page.user.click(found);
	};
	await pick("Auto", "Always");
	await waitFor(() =>
		assert.match(document.querySelector("[data-tasks-settings-planning]")?.textContent ?? "", /Always/),
	);
	await pick("Direct", "Code mode");
	await waitFor(() =>
		assert.match(document.querySelector("[data-tasks-settings-run-mode]")?.textContent ?? "", /Code mode/),
	);
	const input = page.screen.getByRole<HTMLInputElement>("textbox", { name: /Reminder interval/ });
	await waitFor(() =>
		assert.equal(page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled, true),
	);
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	assert.equal(input.value, "24");
	await page.user.clear(input);
	await page.user.type(input, "12");
	assert.equal(save.disabled, false);
	await page.user.click(save);
	await waitFor(() => assert.equal(save.disabled, true));
});

it("rejects blank, non-integer and out-of-range reminder input before submission", async () => {
	const { page } = await open(true);
	await page.screen.findByText("Auto");
	const input = page.screen.getByRole<HTMLInputElement>("textbox", { name: /Reminder interval/ });
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	for (const value of ["", "0", "1001", "1.5", "abc"]) {
		await page.user.clear(input);
		if (value !== "") await page.user.type(input, value);
		assert.ok(save.disabled, `Save must be disabled for '${value}'`);
		page.screen.getByText("The reminder interval must be an integer from 1 to 1000.");
	}
});

it("follows later changes of the settings thing", async () => {
	const { page, thing } = await open(true);
	await page.screen.findByText("Auto");
	await configureTasksSettings(page.team, thing, {
		planning: "always",
		reminderInterval: 42,
		toolMode: "codemode",
	} as TasksSettingsChange);
	await page.screen.findByText("Always");
	await waitFor(() => assert.equal((page.screen.getByRole("textbox") as HTMLInputElement).value, "42"));
	await page.screen.findByText("Code mode");
});

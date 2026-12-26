// roam-test: server test/pages/server-watchdog.ts
// The Watchdog settings component on a real page and server: read-only rows, live values from the settings thing,
// saving whole minutes at both bounds, and refusing invalid input before any call.

import assert from "node:assert/strict";
import { it } from "node:test";
import type { IdOf, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { DESKTOP, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { WatchdogSettingsKind } from "../../roam/watchdog/contract.ts";
import { setWatchdogMinutes } from "./watchdog.node.ts";
import watchdogWeb, { SETTINGS_READ, WatchdogSettings } from "../../roam/watchdog/web.tsx";

const route = { value: undefined, inner: [], go: () => {}, replace: () => {} };

function Settings({
	readOnly,
	workspace,
	thing,
}: {
	readonly readOnly: boolean;
	readonly workspace: WorkspaceId;
	readonly thing: IdOf<typeof WatchdogSettingsKind>;
}) {
	const hold = useThing(WatchdogSettingsKind, workspace, thing, SETTINGS_READ);
	return hold.kind === "ready" ? (
		<WatchdogSettings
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
		facets: [{ name: "watchdog", facet: watchdogWeb }],
		builtIns: ["things", "transcript", "mentions", "preferences"],
	});
	const thing = await page.make(WatchdogSettingsKind, { name: "Watchdog settings" });
	page.render(<Settings readOnly={readOnly} workspace={page.team} thing={thing} />);
	await page.loaded();
	return {
		page,
		thing,
		async setMinutes(minutes: number) {
			await setWatchdogMinutes(page.team, thing, minutes);
		},
	};
}

for (const viewport of [PHONE, DESKTOP]) {
	for (const color of ["light", "dark"] as const) {
		it(`shows the live timeout without controls at ${viewport.width}px in ${color} mode`, async () => {
			const { page, setMinutes } = await open(false, false, viewport, color);
			await page.screen.findByText("Default Bash timeout (minutes)");
			await page.screen.findByText("15");
			await setMinutes(42);
			await page.screen.findByText("42");
			assert.equal(document.querySelector("input, button"), null);
		});
	}
}

it("hides editing controls in a read-only view even with Edit", async () => {
	const { page } = await open(true, true);
	await page.screen.findByText("15");
	assert.equal(document.querySelector("input, button"), null);
});

it("saves whole minutes at both limits and follows later changes", async () => {
	const { page, setMinutes } = await open(true);
	const input = await page.screen.findByRole<HTMLInputElement>("textbox", { name: /Default Bash timeout/ });
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	assert.equal(input.value, "15");
	assert.ok(save.disabled);
	for (const value of [1, 120]) {
		await page.user.clear(input);
		await page.user.type(input, String(value));
		await page.user.click(save);
		await waitFor(() => assert.ok(save.disabled));
		await setMinutes(42);
		await waitFor(() => assert.equal(input.value, "42"));
	}
});

it("rejects blank, non-integer and out-of-range input before submission", async () => {
	const { page } = await open(true);
	const input = await page.screen.findByRole("textbox");
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	for (const value of ["", "0", "121", "1.5", "1e2", "abc"]) {
		await page.user.clear(input);
		if (value !== "") await page.user.type(input, value);
		assert.ok(save.disabled, `Save must be disabled for '${value}'`);
		page.screen.getByText("Enter a whole number from 1 to 120.");
	}
});

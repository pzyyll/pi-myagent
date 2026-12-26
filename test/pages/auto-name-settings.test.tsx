// roam-test: server test/pages/server-auto-session-name.ts
// The auto-name settings component on a real page and server: read-only rows, length validation and saving.

import assert from "node:assert/strict";
import { it } from "node:test";
import type { IdOf, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { AutoNameSettingsKind } from "../../roam/auto-session-name/contract.ts";
import autoNameWeb, { AutoNameSettingsView, SETTINGS_READ } from "../../roam/auto-session-name/web.tsx";

const route = { value: undefined, inner: [], go: () => {}, replace: () => {} };

function Settings({
	readOnly,
	workspace,
	thing,
}: {
	readonly readOnly: boolean;
	readonly workspace: WorkspaceId;
	readonly thing: IdOf<typeof AutoNameSettingsKind>;
}) {
	const hold = useThing(AutoNameSettingsKind, workspace, thing, SETTINGS_READ);
	return hold.kind === "ready" ? (
		<AutoNameSettingsView
			held={hold.held}
			readOnly={readOnly}
			kept={null}
			route={route}
			thing={thing}
			workspace={workspace}
		/>
	) : null;
}

async function open(edit: boolean, readOnly = false) {
	const page = await componentPage({
		as: edit ? "editor" : "viewer",
		facets: [{ name: "auto-session-name", facet: autoNameWeb }],
		builtIns: ["things", "transcript", "mentions", "preferences", "coding"],
	});
	const thing = await page.make(AutoNameSettingsKind, { name: "Auto-name settings" });
	page.render(<Settings readOnly={readOnly} workspace={page.team} thing={thing} />);
	await page.loaded();
	return page;
}

it("shows the read-only settings without editable controls", async () => {
	const page = await open(false);
	await page.screen.findByText("Concise");
	await page.screen.findByText("40");
	await page.screen.findByText("Built-in");
	await page.screen.findByText("Session model");
	await page.screen.findByText("None");
	assert.equal(document.querySelector("input:not([disabled]), button:not([disabled])"), null);
});

it("hides editing controls in a read-only view even with Edit", async () => {
	const page = await open(true, true);
	await page.screen.findByText("Concise");
	assert.equal(document.querySelector("input:not([disabled]), button:not([disabled])"), null);
});

it("validates the maximum length before saving", async () => {
	const page = await open(true);
	await page.screen.findByText("Concise");
	const input = page.screen.getByRole<HTMLInputElement>("textbox", { name: /Maximum/ });
	assert.equal(input.value, "40");
	const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	assert.ok(save.disabled);
	await page.user.clear(input);
	await page.user.type(input, "60");
	assert.equal(save.disabled, false);
	await page.user.click(save);
	await waitFor(() => assert.equal(save.disabled, true));
});

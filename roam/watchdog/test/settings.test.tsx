import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { WatchdogSettingsKind } from "../contract.ts";
import watchdogWeb, { SETTINGS_READ, WatchdogSettings } from "../web.tsx";

const pi = ids.workspace("pi");
const thing = ids.thing("watchdog", WatchdogSettingsKind);
const route = { value: undefined, inner: [], go: () => {}, replace: () => {} };

function Settings({ readOnly }: { readOnly: boolean }) {
	const hold = useThing(WatchdogSettingsKind, pi, thing, SETTINGS_READ);
	return hold.kind === "ready" ? (
		<WatchdogSettings held={hold.held} readOnly={readOnly} kept={null} route={route} thing={thing} workspace={pi} />
	) : null;
}

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

async function open(edit: boolean, readOnly = false, viewport = DESKTOP, colorScheme: "light" | "dark" = "light") {
	const minutes = standInValue<number>(15);
	const ticks = edit ? ["read", "edit"] : ["read"];
	page = await pageStandIns(
		{
			viewport,
			colorScheme,
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "watchdog", facet: watchdogWeb }],
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [{ thing, kind: WatchdogSettingsKind.name, name: "Watchdog settings", ticks }],
			},
			serve: [
				standIn(WatchdogSettingsKind, ({ self }) => ({
					bashTimeoutMinutes: () => minutes.watch(self),
					setBashTimeoutMinutes: async ({ bashTimeoutMinutes }) => {
						minutes.set(bashTimeoutMinutes);
						return null;
					},
				})),
			],
		},
		context,
	);
	page.render(<Settings readOnly={readOnly} />);
	return { on: page, minutes };
}

for (const viewport of [PHONE, DESKTOP]) {
	for (const color of ["light", "dark"] as const) {
		it(`shows the live timeout without controls at ${viewport.width}px in ${color} mode`, async () => {
			const { on, minutes } = await open(false, false, viewport, color);
			await on.screen.findByText("Default Bash timeout (minutes)");
			await on.screen.findByText("15");
			minutes.set(42);
			await on.screen.findByText("42");
			assert.equal(document.querySelector("input, button"), null);
		});
	}
}

it("hides editing controls in a read-only view even with Edit", async () => {
	const { on } = await open(true, true);
	await on.screen.findByText("15");
	assert.equal(document.querySelector("input, button"), null);
});

it("saves whole minutes at both limits and follows later changes", async () => {
	const { on, minutes } = await open(true);
	const input = await on.screen.findByRole<HTMLInputElement>("textbox", { name: /Default Bash timeout/ });
	const save = on.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	assert.equal(input.value, "15");
	assert.ok(save.disabled);
	for (const value of [1, 120]) {
		await on.user.clear(input);
		await on.user.type(input, String(value));
		await on.user.click(save);
		await waitFor(() => assert.ok(save.disabled));
		minutes.set(42);
		await waitFor(() => assert.equal(input.value, "42"));
	}
	assert.deepEqual(
		on.log.calls.filter(({ method }) => method === "setBashTimeoutMinutes").map(({ args }) => args),
		[{ bashTimeoutMinutes: 1 }, { bashTimeoutMinutes: 120 }],
	);
});

it("rejects blank, non-integer and out-of-range input before submission", async () => {
	const { on } = await open(true);
	const input = await on.screen.findByRole("textbox");
	const save = on.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
	for (const value of ["", "0", "121", "1.5", "1e2", "abc"]) {
		await on.user.clear(input);
		if (value !== "") await on.user.type(input, value);
		assert.ok(save.disabled, `Save must be disabled for '${value}'`);
		on.screen.getByText("Enter a whole number from 1 to 120.");
	}
	assert.ok(!on.log.calls.some(({ method }) => method === "setBashTimeoutMinutes"));
});

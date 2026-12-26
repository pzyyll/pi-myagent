// roam-test: server test/pages/server-minimal.ts
// The Tasks progress card and the plan-control icon states on a real page.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { PlanControl } from "../../roam/tasks/components/PlanControl.tsx";
import tasksWeb, { TaskProgressCard } from "../../roam/tasks/web.tsx";

it("draws an expandable transcript progress card from a task tool answer", async () => {
	const page = await componentPage({
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	page.render(
		<TaskProgressCard
			call={{
				output: JSON.stringify({
					progress: { percent: 75, completed: 1, total: 2 },
					tasks: [
						{ title: "Build", stage: "done" },
						{ title: "Ship", stage: "in_progress" },
					],
				}),
			}}
		/>,
	);
	await page.screen.findByText(/75% · 1\/2/);
	const card = document.querySelector<HTMLDetailsElement>("details[data-tasks-card]");
	assert.ok(card !== null);
	assert.equal(card.hasAttribute("open"), false, "collapsed until expanded");
	await page.user.click(card.querySelector("summary")!);
	await page.screen.findByText("Build · done");
	assert.ok(page.screen.queryByText("Ship · in_progress") !== null);
});

it("shows the plan control as one icon toggle before the progress bar", async () => {
	const page = await componentPage({
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	let requested: string | undefined;
	const render = (pending: boolean) =>
		page.render(
			<PlanControl
				action="pause"
				pending={pending}
				busy={false}
				onRequest={(action) => {
					requested = action;
				}}
			/>,
		);
	render(false);
	const pause = await page.screen.findByRole("button", { name: "Pause plan" });
	assert.equal(pause.textContent?.trim(), "");
	assert.ok(pause.querySelector("svg") !== null);
	assert.equal(pause.getAttribute("data-action"), "pause");
	assert.equal(pause.getAttribute("data-pending"), null);
	await page.user.click(pause);
	assert.equal(requested, "pause");
	render(true);
	await waitFor(() => assert.ok(document.querySelector('[data-control-pending="pause"]') !== null));
	const pending = document.querySelector<HTMLButtonElement>("[data-tasks-plan-control]")!;
	assert.equal(pending.disabled, true);
	assert.equal(pending.getAttribute("data-pending"), "true");
	assert.equal(pending.getAttribute("aria-label"), "Pause requested — waiting for the agent");
	assert.equal(pending.textContent?.trim(), "");
});

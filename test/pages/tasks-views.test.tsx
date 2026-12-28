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

it("shows the goal control as one icon toggle before the progress bar", async () => {
	const page = await componentPage({
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	let requested: string | undefined;
	const render = (pending: boolean) =>
		page.render(
			<PlanControl
				action="pause"
				pending={pending ? "pause" : undefined}
				busy={false}
				onRequest={(action) => {
					requested = action;
				}}
			/>,
		);
	render(false);
	const pause = await page.screen.findByRole("button", { name: "Pause goal" });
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

it("keeps the normal action glyph and appearance while a request is in flight without a pending control request", async () => {
	const page = await componentPage({
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	let requests = 0;
	const render = (busy: boolean) =>
		page.render(
			<div data-test-busy={busy ? "true" : "false"}>
				<PlanControl
					action="pause"
					pending={undefined}
					busy={busy}
					onRequest={() => {
						requests++;
					}}
				/>
			</div>,
		);
	render(false);
	const idle = await page.screen.findByRole<HTMLButtonElement>("button", { name: "Pause goal" });
	const actionGlyph = idle.querySelector("svg path")?.getAttribute("d");
	const idleOpacity = getComputedStyle(idle).opacity;
	assert.ok(actionGlyph);
	render(true);
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal(document.querySelector("[data-test-busy]")?.getAttribute("data-test-busy"), "true");
	const busy = page.screen.getByRole<HTMLButtonElement>("button", { name: "Pause goal" });
	assert.equal(busy.disabled, false);
	assert.equal(
		busy.querySelector("svg path")?.getAttribute("d"),
		actionGlyph,
		"in-flight request must keep the Pause glyph",
	);
	assert.equal(busy.getAttribute("data-pending"), null);
	assert.equal(busy.getAttribute("data-disabled"), null);
	assert.equal(getComputedStyle(busy).opacity, idleOpacity, "in-flight request must not dim the action");
	await page.user.click(busy);
	assert.equal(requests, 0, "in-flight request must still ignore repeated clicks");
});

it("shows goal titles from legacy plan and plans answers", async () => {
	const page = await componentPage({
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	page.render(
		<div>
			<TaskProgressCard
				call={{
					output: JSON.stringify({
						plan: { id: "plan-1", title: "Launch" },
						progress: { percent: 75, completed: 1, total: 2 },
						tasks: [{ title: "Build", stage: "done" }],
					}),
				}}
			/>
			<TaskProgressCard
				call={{
					output: JSON.stringify({
						active: "plan-1",
						plans: [
							{ id: "plan-1", title: "Launch", percent: 60, completed: 1, total: 2, waiting: 0 },
							{ id: "plan-2", title: "Old", percent: 100, completed: 1, total: 1, waiting: 1 },
						],
					}),
				}}
			/>
		</div>,
	);
	await page.screen.findByText("Launch · 75% · 1/2");
	const cards = [...document.querySelectorAll("[data-tasks-card]")];
	assert.equal(cards.length, 2);
	assert.match(cards[0]?.textContent ?? "", /Launch · 75% · 1\/2/);
	await page.user.click(cards[1]!.querySelector("summary")!);
	assert.match(cards[1]?.textContent ?? "", /Launch \(active\) · 60% · 1\/2/);
	assert.match(cards[1]?.textContent ?? "", /Old · 100% · 1\/1 · 1 waiting/);
});

it("shows goal details, updates and lists in transcript cards", async () => {
	const page = await componentPage({
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	page.render(
		<div>
			<TaskProgressCard
				call={{
					output: JSON.stringify({
						goal: { title: "Launch", percent: 0, completed: 0, total: 1 },
						tasks: [{ title: "Ship" }],
					}),
				}}
			/>
			<TaskProgressCard call={{ output: JSON.stringify({ goal: { title: "New title" } }) }} />
			<TaskProgressCard call={{ output: JSON.stringify({ goals: [{ title: "Explore" }] }) }} />
		</div>,
	);
	await page.screen.findByText("Launch · 0% · 0/1");
	await page.user.click(page.screen.getByText("Launch · 0% · 0/1"));
	await page.screen.findByText("Ship");
	assert.ok(page.screen.getByText("New title"));
	assert.ok(page.screen.getByText("1 goal"));
});

it("summarizes a created goal and expands its initial tasks", async () => {
	const page = await componentPage({
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	page.render(
		<TaskProgressCard
			call={{
				name: "goal_create",
				output: JSON.stringify({
					goal: { id: "g1", title: "Release", percent: 0, completed: 0, total: 2 },
					tasks: [
						{ task: "t1", key: "build", title: "Build", stage: "in_progress" },
						{ task: "t2", title: "Publish", stage: "todo" },
					],
					progress: { percent: 0, completed: 0, total: 2 },
				}),
			}}
		/>,
	);
	const summary = await page.screen.findByText(/Release/);
	assert.equal(summary.textContent, "Release · 2 tasks · 0% · 0/2");
	await page.user.click(summary);
	assert.deepEqual(
		page.screen.getAllByRole("listitem").map((item) => item.textContent),
		["Build · in_progress", "Publish · todo"],
	);
});

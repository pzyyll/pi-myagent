// roam-test: server test/pages/server-tasks.ts
// Multiple plans in the Tasks panel on a real page: browsing history is read-only and does not activate, creating and
// resuming plans asks before leaving unfinished work, and every view scopes itself to the viewed tree.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { DESKTOP, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { waitFor } from "@testing-library/dom";
import { TasksPanel } from "../../roam/tasks/components/TasksPanel.tsx";
import type { TaskDraft } from "../../roam/tasks/contract.ts";
import tasksWeb from "../../roam/tasks/web.tsx";
import { boardSnapshot, createPlan, makeTasksSession } from "./tasks-layout.node.ts";

const route = { value: undefined, inner: [], go: () => {}, replace: () => {} };
const conversation = "main" as never;

const DONE_A: readonly TaskDraft[] = [{ title: "Finished A", stage: "done", evidence: ["Verified A"] }];
const OPEN_B: readonly TaskDraft[] = [{ title: "Beta one" }, { title: "Beta two" }];

async function openPlans() {
	const page = await componentPage({
		as: "owner",
		viewport: DESKTOP,
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	const session = await makeTasksSession(page.team, page.person, "Plans session");
	const planA = await createPlan(session, page.person, page.name, "Alpha plan", DONE_A);
	const planB = await createPlan(session, page.person, page.name, "Beta plan", OPEN_B);
	page.render(<TasksPanel conversation={conversation} route={route} session={session} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 15_000 });
	await page.screen.findByText("Beta one");
	return { page, session, planA, planB };
}

const trigger = () => document.querySelector<HTMLButtonElement>("[data-tasks-plan-picker]");
const percent = () => document.querySelector("[data-tasks-summary-percent]")?.textContent ?? "";
const count = () => document.querySelector("[data-tasks-count]")?.textContent ?? "";
const planTitle = () => document.querySelector("[data-tasks-plan-title]")?.textContent ?? "";

async function openPlanMenu(page: Awaited<ReturnType<typeof openPlans>>["page"]) {
	const button = trigger();
	assert.ok(button !== null, "the plan picker trigger exists");
	await page.user.click(button);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-plan-menu]") !== null));
}

it("browses a completed history plan read-only while the active plan keeps its own progress", async () => {
	const { page, session, planA, planB } = await openPlans();
	assert.equal(planTitle(), "/ Beta plan");
	assert.equal(percent(), "0%");
	assert.equal(count(), "0 / 2 done");
	assert.equal(page.screen.getByRole<HTMLButtonElement>("button", { name: "New task" }).disabled, false);

	await openPlanMenu(page);
	const rows = [...document.querySelectorAll<HTMLButtonElement>("[data-plan-option]")];
	assert.equal(rows[0]?.dataset.planId, planB, "the active plan comes first");
	assert.equal(rows[0]?.dataset.planActive, "true");
	assert.match(rows[0]?.textContent ?? "", /Active/);
	assert.ok(document.querySelector('[data-plan-group="completed"]') !== null);
	const rowA = document.querySelector<HTMLButtonElement>(`[data-plan-id="${planA}"]`);
	assert.ok(rowA !== null);
	assert.match(rowA.textContent ?? "", /100%/);
	await page.user.click(rowA);

	await waitFor(() => assert.equal(percent(), "100%"), { timeout: 10_000 });
	assert.equal(planTitle(), "/ Alpha plan");
	assert.equal(count(), "1 / 1 done");
	assert.ok(document.querySelector("[data-tasks-history-banner]") !== null, "history shows a read-only banner");
	assert.equal(page.screen.getByRole<HTMLButtonElement>("button", { name: "New task" }).disabled, true);
	assert.equal(document.querySelector("[data-tasks-plan-control]"), null, "history has no plan control");
	assert.ok(page.screen.queryByText("Finished A") !== null);
	assert.equal(page.screen.queryByText("Beta one"), null);
	assert.equal((await boardSnapshot(session, page.person, page.name)).active, planB, "browsing did not activate A");
	await page.user.click(page.screen.getByRole("button", { name: "Return to active goal" }));
	await waitFor(() => assert.equal(planTitle(), "/ Beta plan"));
	assert.equal(percent(), "0%");
	assert.equal(count(), "0 / 2 done");
	assert.equal(document.querySelector("[data-tasks-history-banner]"), null);
	assert.equal(page.screen.getByRole<HTMLButtonElement>("button", { name: "New task" }).disabled, false);
	assert.equal((await boardSnapshot(session, page.person, page.name)).active, planB);
});

it("requires a plan name, confirms before leaving unfinished work, creates and resumes plans on success", async () => {
	const { page, session, planA, planB } = await openPlans();

	// Explicitly activate A from history: B has unfinished work, so the panel asks first.
	await openPlanMenu(page);
	await page.user.click(document.querySelector(`[data-plan-id="${planA}"]`)!);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 10_000 });
	assert.ok(document.querySelector("[data-tasks-history-banner]") !== null);
	await page.user.click(page.screen.getByRole("button", { name: "Make active" }));
	await waitFor(() => assert.ok(document.querySelector("[data-plan-confirm]") !== null));
	assert.match(document.querySelector("[data-plan-confirm]")?.textContent ?? "", /unfinished work/);
	assert.match(
		document.querySelector("[data-plan-confirm]")?.textContent ?? "",
		/does not pause or stop running work/,
	);
	await page.user.click(page.screen.getByRole("button", { name: "Keep current goal" }));
	await waitFor(() => assert.equal(document.querySelector("[data-plan-confirm]"), null));
	assert.equal((await boardSnapshot(session, page.person, page.name)).active, planB, "cancel keeps the active plan");
	assert.ok(document.querySelector("[data-tasks-history-banner]") !== null, "the viewed history stays selected");

	await page.user.click(page.screen.getByRole("button", { name: "Make active" }));
	await page.user.click(document.querySelector("[data-plan-confirm-act]")!);
	await waitFor(() => assert.equal(planTitle(), "/ Alpha plan"));
	await waitFor(() => assert.equal(document.querySelector("[data-tasks-history-banner]"), null));
	assert.equal(percent(), "100%");
	const afterActivate = await boardSnapshot(session, page.person, page.name);
	assert.equal(afterActivate.active, planA);
	assert.equal(afterActivate.tree.tasks.length, 1);
	assert.equal(afterActivate.tree.tasks[0]!.title, "Finished A");

	// Alpha is complete, so creating the independent plan needs no confirmation.
	await openPlanMenu(page);
	await page.user.click(page.screen.getByRole("button", { name: "New goal" }));
	const name = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Goal name" });
	const submit = page.screen.getByRole<HTMLButtonElement>("button", { name: "Create and activate" });
	assert.equal(submit.disabled, true, "a plan name is required");
	await page.user.type(name, "Release goal");
	assert.equal(submit.disabled, false);
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.equal(planTitle(), "/ Release goal"));
	assert.equal(document.querySelector("[data-plan-confirm]"), null);
	const afterCreate = await boardSnapshot(session, page.person, page.name);
	assert.notEqual(afterCreate.active, planA);
	assert.notEqual(afterCreate.active, planB);
	assert.equal(afterCreate.tree.title, "Release goal");
	assert.equal(afterCreate.tree.tasks.length, 0);
	assert.equal(afterCreate.trees.find((row) => row.id === planA)?.completed, 1);
	assert.equal(afterCreate.trees.find((row) => row.id === planB)?.total, 2);
	assert.ok(page.screen.queryByText("No tasks yet") !== null);

	// Resume B from history; the new empty plan has no unfinished work to leave.
	await openPlanMenu(page);
	await page.user.click(document.querySelector(`[data-plan-id="${planB}"]`)!);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 10_000 });
	assert.equal(planTitle(), "/ Beta plan");
	assert.ok(document.querySelector("[data-tasks-history-banner]") !== null);
	await page.user.click(page.screen.getByRole("button", { name: "Make active" }));
	await waitFor(() => assert.equal(document.querySelector("[data-tasks-history-banner]"), null));
	await waitFor(() => assert.equal(percent(), "0%"));
	assert.equal(count(), "0 / 2 done");
	const resumed = await boardSnapshot(session, page.person, page.name);
	assert.equal(resumed.active, planB);
	assert.deepEqual(
		resumed.tree.tasks.map((task) => task.title),
		["Beta one", "Beta two"],
	);
});

it("scopes every view to the viewed history, keeps its edits disabled, surfaces waiting reviews and clears selections", async () => {
	const page = await componentPage({
		as: "owner",
		viewport: DESKTOP,
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	const session = await makeTasksSession(page.team, page.person, "Scoped views session");
	const planA = await createPlan(session, page.person, page.name, "History A", [
		{
			title: "Alpha work",
			stage: "in_progress",
			steps: [{ title: "Alpha step" }],
		},
		{ title: "Alpha review", stage: "review", requiresReview: true },
	]);
	const planB = await createPlan(session, page.person, page.name, "Active B", [
		{ title: "Beta one" },
		{ title: "Beta two" },
	]);
	page.render(<TasksPanel conversation={conversation} route={route} session={session} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 15_000 });
	await page.screen.findByText("Beta one");
	assert.equal(document.querySelector("[data-tasks-history-banner]"), null);
	assert.equal(document.querySelector("[data-tasks-waiting]"), null, "zero waiting reviews are hidden");
	assert.equal(document.querySelector("[data-plan-other-waiting]")?.getAttribute("data-plan-other-waiting"), "1");

	await openPlanMenu(page);
	assert.match(document.querySelector(`[data-plan-id="${planA}"]`)?.textContent ?? "", /1 waiting/);
	await page.user.click(document.querySelector(`[data-plan-id="${planA}"]`)!);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 10_000 });
	assert.equal(planTitle(), "/ History A");
	await waitFor(() => assert.equal(document.querySelector("[data-tasks-waiting]")?.textContent, "◇1 waiting for you"));
	assert.equal(page.screen.getByRole<HTMLButtonElement>("button", { name: "New task" }).disabled, true);
	assert.equal(document.querySelector("[data-tasks-plan-control]"), null);
	assert.ok(page.screen.queryByText("Alpha work") !== null);
	assert.equal(page.screen.queryByText("Beta one"), null);

	// Folding is local inspection and still works in history.
	const fold = page.screen.getByRole<HTMLButtonElement>("button", { name: /Show or hide children: Alpha work/ });
	await page.user.click(fold);
	await waitFor(() => assert.equal(page.screen.queryByText("Alpha step"), null));
	await page.user.click(fold);
	await waitFor(() => assert.ok(page.screen.queryByText("Alpha step") !== null));

	// Activity only lists A's events.
	await page.user.click(page.screen.getByLabelText("Timeline view"));
	await page.user.click(await page.screen.findByRole("option", { name: "Activity" }));
	await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="activity"]') !== null));
	const activity = document.querySelector('[data-tasks-view="activity"]')?.textContent ?? "";
	assert.match(activity, /Alpha work/);
	assert.doesNotMatch(activity, /Beta one/);

	// List only lists A's tasks; opening a detail is read-only.
	await page.user.click(page.screen.getByRole("button", { name: "List" }));
	await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="list"]') !== null));
	const list = document.querySelector('[data-tasks-view="list"]')?.textContent ?? "";
	assert.match(list, /Alpha work/);
	assert.doesNotMatch(list, /Beta one/);
	const search = page.screen.getByRole<HTMLInputElement>("textbox", { name: "Search tasks" });
	await page.user.type(search, "Alpha");
	assert.equal(search.value, "Alpha");
	await page.user.click(document.querySelector("[data-list-row]")!);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
	assert.ok(document.querySelector("[data-detail-readonly]") !== null);
	assert.equal(page.screen.getByRole<HTMLInputElement>("textbox", { name: "Title" }).disabled, true);
	assert.equal(page.screen.getByRole<HTMLInputElement>("textbox", { name: "Owner" }).disabled, true);
	assert.equal(page.screen.queryByRole("button", { name: "Save" }), null, "history detail has no save");
	assert.equal(page.screen.queryByRole("button", { name: "Archive" }), null, "history detail has no archive");
	assert.equal(
		page.screen.queryByRole("textbox", { name: "Comment" }),
		null,
		"history detail has no comment composer",
	);
	const detailControls = [
		...document.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
			"[data-tasks-detail] input, [data-tasks-detail] button, [data-tasks-detail] textarea, [data-tasks-detail] select",
		),
	];
	for (const control of detailControls) {
		if (control.dataset.detailBack !== undefined || control.dataset.detailClose !== undefined) continue;
		if (control.closest("[data-detail-field='history']")) continue;
		assert.equal(control.disabled, true, `history detail control is disabled: ${control.outerHTML}`);
	}
	await page.user.click(page.screen.getByRole("button", { name: "Back to tasks" }));
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null));
	await page.user.click(page.screen.getByRole("button", { name: "Kanban" }));
	await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="kanban"]') !== null));
	// Kanban shows A only; drag and quick moves are disabled, inspection still opens the read-only detail.
	const kanban = document.querySelector('[data-tasks-view="kanban"]');
	assert.ok(kanban !== null);
	assert.match(kanban.textContent ?? "", /Alpha work/);
	assert.doesNotMatch(kanban.textContent ?? "", /Beta one/);
	for (const card of kanban.querySelectorAll<HTMLElement>("[data-tasks-kanban-card]")) {
		assert.equal(card.getAttribute("aria-disabled"), "true");
	}
	const moveButtons = [...kanban.querySelectorAll<HTMLButtonElement>("[data-tasks-card-actions] button")];
	assert.ok(moveButtons.length > 0);
	assert.ok(
		moveButtons.every((button) => button.disabled),
		"kanban quick actions are disabled",
	);
	await page.user.click(kanban.querySelector("[data-tasks-kanban-card] button")!);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null));
	assert.ok(document.querySelector("[data-detail-readonly]") !== null);
	await page.user.click(page.screen.getByRole("button", { name: "Back to tasks" }));
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null));

	// Returning to active B clears transient view selections and shows only B again.
	await page.user.click(page.screen.getByRole("button", { name: "Return to active goal" }));
	await waitFor(() => assert.equal(planTitle(), "/ Active B"));
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null));
	assert.equal(document.querySelector("[data-tasks-history-banner]"), null);
	assert.equal(
		page.screen.getByRole<HTMLInputElement>("textbox", { name: "Search tasks" }).value,
		"",
		"tree change resets search",
	);
	await page.user.click(page.screen.getByRole("button", { name: "Timeline" }));
	await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="activity"]') !== null));
	await page.user.click(page.screen.getByLabelText("Timeline view"));
	await page.user.click(await page.screen.findByRole("option", { name: "Task tree" }));
	await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="tree"]') !== null));
	assert.ok(page.screen.queryByText("Beta one") !== null);
	assert.equal(page.screen.queryByText("Alpha work"), null);
	assert.equal(document.querySelector("[data-tasks-waiting]"), null, "zero waiting reviews are hidden");
	const snap = await boardSnapshot(session, page.person, page.name);
	assert.equal(snap.active, planB);
	assert.equal(snap.tree.tasks.length, 2);
});

it("shows up to five recent other plans grouped by completion and All goals includes older unfinished plans", async () => {
	const page = await componentPage({
		as: "owner",
		viewport: DESKTOP,
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	const session = await makeTasksSession(page.team, page.person, "Recent plans session");
	const older = await createPlan(session, page.person, page.name, "Older unfinished", [{ title: "Old work" }]);
	for (let i = 2; i <= 6; i++) {
		await createPlan(session, page.person, page.name, `Done plan ${i}`, [
			{ title: `Done work ${i}`, stage: "done", evidence: ["ok"] },
		]);
	}
	const active = await createPlan(session, page.person, page.name, "Current plan", [{ title: "Current work" }]);
	page.render(<TasksPanel conversation={conversation} route={route} session={session} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 15_000 });
	await page.screen.findByText("Current work");

	await openPlanMenu(page);
	const options = [...document.querySelectorAll<HTMLButtonElement>("[data-plan-option]")];
	assert.equal(options.length, 6, "active plus five recent others");
	assert.equal(options[0]?.dataset.planId, active);
	assert.equal(document.querySelector(`[data-plan-id="${older}"]`), null, "the older plan is not in the recent list");
	assert.equal(
		document.querySelector('[data-plan-group="open"]'),
		null,
		"only completed plans are among the five recent others",
	);
	assert.ok(document.querySelector('[data-plan-group="completed"]') !== null);
	assert.match(document.querySelector("[data-tasks-plan-menu]")?.textContent ?? "", /Done plan 6/);

	await page.user.click(page.screen.getByRole("button", { name: /All goals \(7\)/ }));
	await waitFor(() => assert.ok(document.querySelector(`[data-plan-id="${older}"]`) !== null));
	assert.equal(document.querySelectorAll("[data-plan-option]").length, 7);
	assert.ok(document.querySelector('[data-plan-group="open"]') !== null);
	assert.match(document.querySelector("[data-tasks-plan-menu]")?.textContent ?? "", /Older unfinished/);
});

it("keeps a long plan title and its picker inside a phone viewport in dark mode", async () => {
	const page = await componentPage({
		as: "owner",
		viewport: PHONE,
		colorScheme: "dark",
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	const longTitle = "为 Windows 桌面端准备一个非常长的任务计划名称并验证它不会溢出窄屏布局";
	const session = await makeTasksSession(page.team, page.person, "Narrow plans session");
	await createPlan(session, page.person, page.name, longTitle, [{ title: "Narrow work" }]);
	page.render(<TasksPanel conversation={conversation} route={route} session={session} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 15_000 });
	assert.equal(planTitle(), `/ ${longTitle}`);
	assert.ok(
		document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
		"no horizontal overflow",
	);
	const button = trigger();
	assert.ok(button !== null);
	assert.ok(button.getBoundingClientRect().right <= document.documentElement.clientWidth + 1);
	await page.user.click(button);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-plan-menu]") !== null));
	const menu = document.querySelector<HTMLElement>("[data-tasks-plan-menu]")!;
	const box = menu.getBoundingClientRect();
	assert.ok(box.left >= -1 && box.right <= document.documentElement.clientWidth + 1, "the menu fits the viewport");
});

it("shows autonomous goal controls on the active goal, transitions through stop/start, and hides them in history", async () => {
	const { page, session, planA, planB } = await openPlans();
	// Active goal Beta has tasks and no execution yet: show Run until complete distinct from PlanControl.
	const startBtn = document.querySelector<HTMLButtonElement>("[data-tasks-goal-start]");
	assert.ok(startBtn !== null, "active goal with tasks must show Run until complete");
	assert.equal(startBtn.textContent, "", "autonomous start control is compact icon-only");
	assert.equal(startBtn.dataset.hierarchy, "tertiary", "avoid Elanor secondary inner border");
	assert.equal(getComputedStyle(startBtn, "::before").content, "none", "avoid nested IconButton ::before box");
	assert.match(startBtn.getAttribute("aria-label") ?? "", /Run until complete/i);
	assert.equal(startBtn.getAttribute("title"), startBtn.getAttribute("aria-label"));

	// Browsing history hides autonomous execution controls completely.
	await openPlanMenu(page);
	await page.user.click(document.querySelector(`[data-plan-id="${planA}"]`)!);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 10_000 });
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-history-banner]") !== null));
	assert.equal(document.querySelector("[data-tasks-goal-control]"), null, "history hides GoalControl");
	assert.equal(document.querySelector("[data-tasks-goal-start]"), null);
	await page.user.click(page.screen.getByRole("button", { name: "Return to active goal" }));
	await waitFor(() => assert.equal(planTitle(), "/ Beta plan"));
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null));
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-goal-start]") !== null));
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-tasks-goal-start]")!);
	// `makeTasksSession` uses `model: null`, so wait for `starting` to settle to a resumable state before clicking Stop;
	// otherwise the phase pill widens mid-click and shifts Stop under the pointer.
	await waitFor(
		() => {
			assert.ok(document.querySelector("[data-tasks-goal-resume]") !== null);
			assert.ok(document.querySelector("[data-tasks-goal-stop]") !== null);
		},
		{ timeout: 10_000 },
	);
	const phaseEl = document.querySelector("[data-tasks-goal-phase]");
	assert.ok(phaseEl !== null, "execution phase badge must be shown");

	const stopBtn = document.querySelector<HTMLButtonElement>("[data-tasks-goal-stop]")!;
	await page.user.click(stopBtn);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-goal-start]") !== null), { timeout: 10_000 });
	const afterStop = await boardSnapshot(session, page.person, page.name);
	assert.equal(afterStop.active, planB);
	assert.equal(afterStop.execution?.phase, "stopped");
	assert.equal(afterStop.tree.tasks.length, 2, "stopping retains tasks");
});

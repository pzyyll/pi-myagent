// roam-test: server test/pages/server-tasks.ts
// The Tasks header's unified progress on a real page: one summary row and a full-width segmented bar in every view,
// aligned with the title row at desktop and phone widths, and a Timeline tree card without the repeated total.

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

// One done task (weight 3), one active task (weight 1) and one task waiting for a person (weight 1): 60% done.
const drafts: readonly TaskDraft[] = [
	{ key: "build", title: "Build", weight: 3, stage: "done", evidence: ["Tests pass"] },
	{ key: "ship", title: "Ship", weight: 1, stage: "in_progress", steps: [{ title: "Pack" }] },
	{ key: "wait", title: "Wait for review", weight: 1, stage: "review", requiresReview: true },
];

async function openPanel(viewport = DESKTOP, colorScheme: "dark" | "light" = "light") {
	const page = await componentPage({
		as: "owner",
		viewport,
		colorScheme,
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	const session = await makeTasksSession(page.team, page.person, "Layout session");
	await createPlan(session, page.person, page.name, "Ship the build", drafts);
	page.render(<TasksPanel conversation={conversation} route={route} session={session} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 15_000 });
	await page.screen.findByText("Build");
	return { page, session };
}

it("keeps the reminder selector without claiming that tasks are synced", async () => {
	await openPanel();
	const footer = document.querySelector("[data-tasks-settings]");
	assert.ok(footer?.querySelector("[data-tasks-stale-select]"));
	assert.doesNotMatch(footer?.textContent ?? "", /Synced|已同步/);
});

function rect(selector: string): DOMRect {
	const found = document.querySelector(selector);
	assert.ok(found !== null, `element ${selector}`);
	return found.getBoundingClientRect();
}

function assertHeaderProgress(progress: Element): void {
	assert.equal(progress.querySelector("[data-tasks-summary-percent]")?.textContent, "60%");
	assert.equal(progress.querySelector("[data-tasks-count]")?.textContent, "1 / 3 done");
	assert.match(progress.querySelector("[data-tasks-waiting]")?.textContent ?? "", /1 waiting for you/);
	const bar = progress.querySelector('[role="progressbar"]');
	assert.ok(bar !== null, "the header keeps its segmented bar");
	assert.equal(bar.getAttribute("aria-valuenow"), "60");
	assert.ok(bar.getClientRects().length > 0, "the header bar stays visible");
}

it("shows the same header progress in every view and leaves only the title and fold-all icon in the tree card", async () => {
	const { page } = await openPanel();
	const progress = document.querySelector("[data-tasks-progress]");
	assert.ok(progress !== null, "the header progress area exists");
	const bar = progress.querySelector<HTMLElement>('[role="progressbar"]');
	assert.ok(bar !== null, "the header summary has a segmented bar");
	assertHeaderProgress(progress);
	assert.equal(progress.querySelector("[data-tasks-plan-control]")?.getAttribute("data-action"), "pause");
	assert.equal(document.querySelectorAll('[role="progressbar"]').length, 1, "one total progress bar in the panel");

	// The header bar uses the measured segments and their existing colours: done 3/5, in progress 1/5, review 1/5.
	const shares = Object.fromEntries(
		[...bar.querySelectorAll<HTMLElement>("[data-tasks-segment]")].map((segment) => [
			segment.getAttribute("data-tasks-segment"),
			segment.style.inlineSize,
		]),
	);
	assert.deepEqual(shares, { done: "60%", in_progress: "20%", review: "20%" });
	const active = bar.querySelector<HTMLElement>('[data-tasks-segment="in_progress"]');
	assert.ok(active !== null);
	const shimmer = getComputedStyle(active, "::after");
	assert.notEqual(shimmer.content, "none", "in-progress draws a shimmer layer");
	assert.notEqual(shimmer.backgroundImage, "none", "the shimmer layer has a highlight gradient");
	assert.notEqual(shimmer.animationName, "none", "the shimmer layer animates");
	assert.equal(shimmer.animationIterationCount, "infinite");
	const done = bar.querySelector<HTMLElement>('[data-tasks-segment="done"]');
	assert.ok(done !== null);
	assert.equal(getComputedStyle(done, "::after").content, "none", "done shares do not shimmer");

	// The Timeline tree card keeps its title, collapse-all icon and each task's own percent; the total is not repeated there.
	const card = document.querySelector("[data-tasks-tree-card]");
	assert.ok(card !== null, "Timeline starts on the task tree");
	assert.equal(card.querySelector('[role="progressbar"]'), null, "the tree card has no total bar");
	assert.equal(card.querySelector("[data-tasks-summary-percent]"), null, "the tree card has no total percent");
	assert.equal(card.querySelector("[data-tasks-percent-text]"), null, "the old tree total percent is gone");
	assert.equal(card.textContent?.includes("60%"), false, "the tree card does not repeat the total percent");
	assert.deepEqual(
		[...card.querySelectorAll("[data-tree-ratio]")].map((ratio) => ratio.textContent),
		["100%", "0%", "0%"],
		"each task row keeps its own percent",
	);
	assert.deepEqual(
		[...card.querySelectorAll("[data-tasks-tree-dot]")].map((dot) => dot.getAttribute("data-stage")),
		["done", "in_progress", "review"],
		"each task row keeps its stage dot",
	);
	const workingDots = [...card.querySelectorAll<HTMLElement>("[data-tasks-tree-dot][data-working]")];
	assert.equal(workingDots.length, 1, "only the in-progress tree task dot animates");
	assert.equal(workingDots[0]?.getAttribute("data-stage"), "in_progress");
	const dotStream = workingDots[0]?.querySelector<HTMLElement>("[data-tasks-tree-dot-stream]");
	assert.ok(dotStream !== null, "working tree dot renders the dual-stream ring");
	const dotStreamStyle = getComputedStyle(dotStream);
	assert.ok(
		dotStreamStyle.backgroundImage.includes("conic-gradient"),
		"working tree dot stream uses a conic-gradient",
	);
	assert.notEqual(dotStreamStyle.animationName, "none", "working tree dot stream animates");
	assert.equal(dotStreamStyle.animationIterationCount, "infinite");
	const legendInProgress = [...document.querySelectorAll<HTMLElement>('[data-stage="in_progress"]')].find(
		(el) =>
			el.closest("[data-tasks-tree-card]") === null && el.matches("span") && !el.hasAttribute("data-tasks-tree-dot"),
	);
	assert.ok(legendInProgress !== undefined, "footer legend keeps its in-progress dot");
	assert.equal(legendInProgress.hasAttribute("data-working"), false, "legend dot stays static");
	assert.equal(
		legendInProgress.querySelector("[data-tasks-tree-dot-stream]"),
		null,
		"legend dot does not render the stream ring",
	);
	const workingTargets = [...card.querySelectorAll<HTMLElement>("[data-tasks-tree-target][data-working]")];
	assert.equal(workingTargets.length, 1, "only the in-progress tree row gets the left-edge accent");
	const workingTargetStyle = getComputedStyle(workingTargets[0]!);
	assert.notEqual(workingTargetStyle.boxShadow, "none", "active tree row renders the inset left-edge bar");
	assert.ok(
		workingTargetStyle.backgroundImage.includes("linear-gradient"),
		"active tree row renders the subtle linear-gradient wash",
	);
	const firstBranch = card.querySelector("[data-tree-task]");
	assert.ok(firstBranch !== null);
	assert.notEqual(getComputedStyle(firstBranch, "::before").content, "none", "sibling dots keep their connector");
	assert.ok(card.querySelector("[data-tree-step]") !== null, "task steps stay in the tree");
	const collapseAll = page.screen.getByRole("button", { name: "Collapse all" });
	assert.equal(collapseAll.textContent, "", "the collapse-all control is icon-only");
	assert.equal(collapseAll.getAttribute("title"), "Collapse all");
	const collapsePath = collapseAll.querySelector("svg path")?.getAttribute("d");
	assert.ok(typeof collapsePath === "string" && collapsePath.length > 0, "collapse-all draws an icon");
	await page.user.click(collapseAll);
	await waitFor(() => assert.equal(card.querySelector("[data-tree-step]"), null, "Collapse all still folds the tree"));
	const expandAll = page.screen.getByRole("button", { name: "Expand all" });
	assert.equal(expandAll.textContent, "", "the expand-all control is icon-only");
	assert.equal(expandAll.getAttribute("title"), "Expand all");
	const expandPath = expandAll.querySelector("svg path")?.getAttribute("d");
	assert.ok(typeof expandPath === "string" && expandPath.length > 0, "expand-all draws an icon");
	assert.notEqual(expandPath, collapsePath, "the glyph switches between collapse-all and expand-all");
	await page.user.click(expandAll);
	await waitFor(() => assert.ok(card.querySelector("[data-tree-step]") !== null, "Expand all still opens the tree"));

	const expectView = async (selector: string) => {
		await waitFor(() => assert.ok(document.querySelector(selector) !== null, selector));
		const current = document.querySelector("[data-tasks-progress]");
		assert.equal(current, progress, "the header progress is not remounted by a view switch");
		assert.equal(current?.querySelector('[role="progressbar"]'), bar, "the same header bar stays in place");
		assertHeaderProgress(current!);
		assert.equal(document.querySelectorAll('[role="progressbar"]').length, 1, "no view adds a second total bar");
	};

	await page.user.click(page.screen.getByRole("button", { name: "Kanban" }));
	await expectView('[data-tasks-view="kanban"]');

	await page.user.click(page.screen.getByRole("button", { name: "List" }));
	await expectView('[data-tasks-view="list"]');

	await page.user.click(page.screen.getByRole("button", { name: "Timeline" }));
	await expectView('[data-tasks-view="tree"]');

	await page.user.click(page.screen.getByLabelText("Timeline view"));
	await page.user.click(await page.screen.findByRole("option", { name: "Activity" }));
	await expectView('[data-tasks-view="activity"]');

	await page.user.click(page.screen.getByLabelText("Timeline view"));
	await page.user.click(await page.screen.findByRole("option", { name: "Task tree" }));
	await expectView('[data-tasks-view="tree"]');
	assert.deepEqual(page.errors, []);
});

for (const [name, viewport] of [
	["desktop", DESKTOP],
	["phone", PHONE],
] as const) {
	for (const theme of ["light", "dark"] as const) {
		it(`puts the summary row and the full-width bar between the title row and the toolbar at ${name} width in ${theme} mode`, async () => {
			const { page } = await openPanel(viewport, theme);
			const head = rect("[data-tasks-panel] > header");
			const progress = rect("[data-tasks-progress]");
			const meta = rect("[data-tasks-progress-meta]");
			const bar = rect("[data-tasks-progress-bar]");
			const toolbar = rect("[data-tasks-toolbar]");

			// Vertical order: title row, summary row, full-width bar, then the view tabs and filters.
			assert.ok(head.top < meta.top, "the summary row sits below the title row");
			assert.ok(meta.bottom <= bar.top + 1, "the bar is a separate row below the summary");
			assert.ok(bar.bottom <= toolbar.top + 1, "the view tabs come below the bar");
			assert.ok(bar.height <= meta.height, "the bar is a thin row");

			// The summary area and the bar align with both sides of the title row.
			assert.ok(Math.abs(progress.left - head.left) <= 1, "the summary starts with the title row");
			assert.ok(Math.abs(progress.right - head.right) <= 1, "the summary ends with the title row");
			assert.ok(Math.abs(bar.left - head.left) <= 1, "the bar starts with the title row");
			assert.ok(Math.abs(bar.right - head.right) <= 1, "the bar ends with the title row");
			assert.ok(bar.width >= head.width - 1, "the bar spans the whole header width");

			// Summary left: plan control, percent, done count and Goal Mode. The waiting count stays flush right.
			const control = rect("[data-tasks-plan-control]");
			const percent = rect("[data-tasks-summary-percent]");
			const count = rect("[data-tasks-count]");
			const waiting = rect("[data-tasks-waiting]");
			const auto = rect("[data-tasks-goal-auto]");
			const center = (box: DOMRect) => box.top + box.height / 2;
			assert.ok(control.right <= percent.left + 1, "the plan control comes before the percent");
			assert.ok(Math.abs(center(control) - center(percent)) <= 2, "the control and percent share the summary row");
			assert.ok(percent.right <= count.left + 1, "the done count follows the percent");
			assert.ok(Math.abs(center(percent) - center(waiting)) <= 2, "waiting stays on the summary row");
			assert.ok(auto.right <= waiting.left, "Goal Mode precedes waiting");
			const gap = Number.parseFloat(
				getComputedStyle(document.querySelector("[data-tasks-progress-meta]")!).columnGap,
			);
			assert.ok(Math.abs(auto.left - count.right - gap) <= 1, "Goal Mode follows the done count");
			const label = document.querySelector("[data-tasks-goal-auto]")!;
			const text = document.createRange();
			text.selectNodeContents([...label.childNodes].find((node) => node.textContent === "Goal Mode")!);
			assert.ok(
				rect('[data-tasks-goal-auto] [role="switch"]').right <= text.getBoundingClientRect().left,
				"switch precedes Goal Mode text",
			);
			const divider = getComputedStyle(label, "::before");
			assert.ok(
				Number.parseFloat(divider.width) > 0 && Number.parseFloat(divider.height) > 0,
				"Goal Mode has a visible separator",
			);
			assert.ok(Math.abs(waiting.right - head.right) <= 1, "waiting is flush right with the title row");
			assert.ok(Math.abs(center(control) - center(auto)) <= 2, "both controls share the summary row");
			assert.ok(waiting.left > count.right, "waiting is on the right side of the summary");

			assert.ok(
				document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
				"the header does not overflow horizontally",
			);
			assert.deepEqual(page.errors, []);
		});
	}
	it(`shows the unified 0% header progress on an empty plan at ${name} width`, async () => {
		const page = await componentPage({
			as: "owner",
			viewport,
			facets: [{ name: "tasks", facet: tasksWeb }],
			builtIns: ["things", "transcript", "preferences"],
		});
		const session = await makeTasksSession(page.team, page.person, "Empty session");
		page.render(<TasksPanel conversation={conversation} route={route} session={session} />);
		await page.loaded();
		await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 15_000 });
		const progress = document.querySelector("[data-tasks-progress]");
		assert.ok(progress !== null);
		assert.equal(progress.querySelector("[data-tasks-summary-percent]")?.textContent, "0%");
		assert.equal(progress.querySelector("[data-tasks-count]")?.textContent, "0 / 0 done");
		assert.equal(progress.querySelector("[data-tasks-waiting]"), null, "zero waiting reviews are hidden");
		assert.equal(progress.querySelector("[data-tasks-plan-control]"), null, "an empty goal cannot start");
		assert.equal(progress.querySelector('[role="switch"]'), null);
		const bar = progress.querySelector('[role="progressbar"]');
		assert.ok(bar !== null);
		assert.equal(bar.querySelectorAll("[data-tasks-segment]").length, 0, "an empty plan has no filled segment");
		assert.equal(bar.getAttribute("aria-label"), "Goal progress");
		await page.screen.findByText("Create a task to start working toward this goal.");
		assert.deepEqual(page.errors, []);
	});
}

it("lets a paused goal change Goal Mode without resuming work", async () => {
	const { page, session } = await openPanel();
	await page.user.click(page.screen.getByRole("button", { name: "Pause goal" }));
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Resume goal" })), { timeout: 5000 });
	const auto = page.screen.getByRole("switch", { name: "Goal Mode" });
	await page.user.click(auto);
	await waitFor(() => assert.equal(auto.getAttribute("aria-checked"), "true"));
	const resume = page.screen.getByRole<HTMLButtonElement>("button", { name: "Resume goal" });
	await waitFor(() => assert.equal(resume.disabled, false));
	await page.user.click(resume);
	await waitFor(async () => {
		const { tree } = await boardSnapshot(session, page.person, page.name);
		assert.deepEqual(
			tree.controlRequests.map((request) => request.action),
			["pause", "auto-on", "resume"],
		);
	});
});

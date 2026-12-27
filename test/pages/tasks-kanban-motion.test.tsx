// roam-test: server test/pages/server-tasks.ts
// Real TasksPanel Kanban motion: agent-driven cross-column updates jump in an unclipped floating arc while neighbors
// glide into place, landing with a brief stage highlight and leaving a single interactive card.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { DESKTOP, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { waitFor } from "@testing-library/dom";
import { TasksPanel } from "../../roam/tasks/components/TasksPanel.tsx";
import type { TaskDraft, TaskId } from "../../roam/tasks/contract.ts";
import tasksWeb from "../../roam/tasks/web.tsx";
import { boardSnapshot, createPlan, makeTasksSession } from "./tasks-layout.node.ts";
import { agentMoveTask, agentUpdateStage, personMoveTask } from "./tasks-kanban-motion.node.ts";

const route = { value: undefined, inner: [], go: () => {}, replace: () => {} };
const conversation = "main" as never;

async function openKanban(drafts: readonly TaskDraft[], viewport = DESKTOP, colorScheme: "light" | "dark" = "light") {
	const page = await componentPage({
		as: "owner",
		viewport,
		colorScheme,
		facets: [{ name: "tasks", facet: tasksWeb }],
		builtIns: ["things", "transcript", "preferences"],
	});
	const session = await makeTasksSession(page.team, page.person, "Kanban motion session");
	const planId = await createPlan(session, page.person, page.name, "Motion goal", drafts);
	const snap = await boardSnapshot(session, page.person, page.name);
	const idByTitle = new Map<string, TaskId>(snap.tree.tasks.map((task) => [task.title, task.id]));
	page.render(<TasksPanel conversation={conversation} route={route} session={session} />);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-toolbar]") !== null), { timeout: 15_000 });
	await page.user.click(page.screen.getByRole("button", { name: "Kanban" }));
	await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="kanban"]') !== null), { timeout: 10_000 });
	return { page, session, planId, idByTitle };
}

for (const [viewport, color] of [
	[DESKTOP, "light"],
	[PHONE, "dark"],
] as const) {
	it(`moves the border light only on working cards (${color})`, async () => {
		const { page, idByTitle, session } = await openKanban(
			[{ title: "Start", stage: "in_progress", evidence: ["New"] }, { title: "Wait" }],
			viewport,
			color,
		);
		const card = document.querySelector<HTMLElement>(`[data-task-id="${idByTitle.get("Start")}"]`)!;
		const idle = document.querySelector<HTMLElement>(`[data-task-id="${idByTitle.get("Wait")}"]`)!;
		const border = () => getComputedStyle(card);
		assert.equal(border().borderTopWidth, getComputedStyle(idle).borderTopWidth);
		assert.equal(border().borderRadius, getComputedStyle(idle).borderRadius);
		assert.equal(getComputedStyle(card, "::before").content, "none");
		assert.equal(border().backgroundClip, "padding-box, border-box");
		assert.equal(getComputedStyle(idle).animationName, "none");
		assert.equal(border().animationIterationCount, "infinite");
		const orbit = card
			.getAnimations()
			.find((animation) => animation instanceof CSSAnimation && animation.animationName === border().animationName);
		assert.ok(orbit);
		orbit.pause();
		orbit.currentTime = 0;
		const start = border().backgroundImage;
		orbit.currentTime = 1000;
		assert.notEqual(border().backgroundImage, start);
		await personMoveTask(session, page.person, page.name, { task: idByTitle.get("Start")!, stage: "review" });
		const moved = await waitFor(() => {
			const el = document.querySelector(`[data-task-stage="review"][data-task-id="${idByTitle.get("Start")}"]`);
			assert.ok(el);
			return el;
		});
		assert.equal(getComputedStyle(moved).animationName, "none");
	});
}

it("inserts a newly completed card first and keeps a later manual position", async () => {
	const { page, idByTitle, session } = await openKanban([
		{ title: "Old", stage: "done", evidence: ["Old"] },
		{ title: "Middle", stage: "done", evidence: ["Middle"] },
		{ title: "New", stage: "in_progress", evidence: ["New"] },
	]);
	const doneIds = () =>
		[...document.querySelectorAll('[data-lane="done"] [data-task-id]')].map((card) =>
			card.getAttribute("data-task-id"),
		);
	assert.deepEqual(doneIds(), [idByTitle.get("Old"), idByTitle.get("Middle")]);
	await personMoveTask(session, page.person, page.name, { task: idByTitle.get("New")!, stage: "done" });
	await waitFor(() =>
		assert.deepEqual(doneIds(), [idByTitle.get("New"), idByTitle.get("Old"), idByTitle.get("Middle")]),
	);
	const placed = await boardSnapshot(session, page.person, page.name);
	const orderOf = (title: string) => placed.tree.tasks.find((task) => task.title === title)!.order;
	assert.ok(orderOf("New") < orderOf("Old"));
	await personMoveTask(session, page.person, page.name, {
		task: idByTitle.get("New")!,
		order: orderOf("Middle") + 10,
	});
	await waitFor(() =>
		assert.deepEqual(doneIds(), [idByTitle.get("Old"), idByTitle.get("Middle"), idByTitle.get("New")]),
	);
	await page.user.click(page.screen.getByRole("button", { name: "List" }));
	const list = await waitFor(() => {
		const rows = [...document.querySelectorAll('[data-tasks-view="list"] [data-task-id]')];
		assert.ok(rows.length === 3);
		return rows.map((row) => row.getAttribute("data-task-id"));
	});
	assert.deepEqual(list, [idByTitle.get("Old"), idByTitle.get("Middle"), idByTitle.get("New")]);
	const after = await boardSnapshot(session, page.person, page.name);
	assert.deepEqual(
		after.tree.tasks.map((task) => task.title),
		["Old", "Middle", "New"],
	);
});

function matrixStats(element: Element): { angleDeg: number; scaleX: number; scaleY: number } {
	const raw = getComputedStyle(element).transform;
	if (!raw || raw === "none") return { angleDeg: 0, scaleX: 1, scaleY: 1 };
	const m = new DOMMatrixReadOnly(raw);
	return {
		angleDeg: (Math.atan2(m.b, m.a) * 180) / Math.PI,
		scaleX: Math.hypot(m.a, m.b),
		scaleY: Math.hypot(m.c, m.d),
	};
}

function centerOf(rect: DOMRect): { x: number; y: number } {
	return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

type GhostSample = {
	readonly cx: number;
	readonly cy: number;
	readonly angleDeg: number;
	readonly scaleX: number;
	readonly scaleY: number;
	readonly boxShadow: string;
	readonly pointerEvents: string;
	readonly ariaHidden: string | null;
	readonly insideLane: boolean;
	readonly hasTaskId: boolean;
	readonly hasCardMarker: boolean;
};

function sampleUntilSettled(
	durationMs: number,
	betaEl: Element | null,
	gammaEl: Element | null,
	alphaId: TaskId,
): Promise<{
	ghosts: GhostSample[];
	betaAnimated: boolean;
	gammaAnimated: boolean;
	landingFlashSeen: boolean;
}> {
	return new Promise((resolve) => {
		const start = performance.now();
		const ghosts: GhostSample[] = [];
		let betaAnimated = false;
		let gammaAnimated = false;
		let landingFlashSeen = false;
		const tick = () => {
			const ghost = document.querySelector<HTMLElement>("[data-tasks-kanban-ghost]");
			if (ghost !== null) {
				const rect = ghost.getBoundingClientRect();
				const c = centerOf(rect);
				const m = matrixStats(ghost);
				const cs = getComputedStyle(ghost);
				ghosts.push({
					cx: c.x,
					cy: c.y,
					angleDeg: m.angleDeg,
					scaleX: m.scaleX,
					scaleY: m.scaleY,
					boxShadow: cs.boxShadow,
					pointerEvents: cs.pointerEvents,
					ariaHidden: ghost.getAttribute("aria-hidden"),
					insideLane: ghost.closest("[data-lane]") !== null,
					hasTaskId: ghost.hasAttribute("data-task-id"),
					hasCardMarker: ghost.hasAttribute("data-tasks-kanban-card"),
				});
			}
			if (betaEl && betaEl.getAnimations({ subtree: false }).length > 0) betaAnimated = true;
			if (gammaEl && gammaEl.getAnimations({ subtree: false }).length > 0) gammaAnimated = true;
			const alphaEl = document.querySelector(`[data-task-id="${alphaId}"]`);
			if (alphaEl) {
				const pseudoAnims = alphaEl
					.getAnimations({ subtree: true })
					.filter((anim) => (anim.effect as KeyframeEffect | null)?.pseudoElement === "::after");
				if (pseudoAnims.length > 0) landingFlashSeen = true;
			}
			if (performance.now() - start >= durationMs) {
				resolve({ ghosts, betaAnimated, gammaAnimated, landingFlashSeen });
				return;
			}
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
}

it("jumps an existing card in an unclipped arc when an agent moves it across columns, shifts neighbors, flashes on landing, and leaves one interactive card", async () => {
	const { page, idByTitle, session } = await openKanban([
		{ title: "Alpha", stage: "todo", evidence: ["Verified"] },
		{ title: "Beta", stage: "todo" },
		{ title: "Gamma", stage: "done", evidence: ["Done"] },
	]);
	const alphaId = idByTitle.get("Alpha")!;
	const betaId = idByTitle.get("Beta")!;
	const gammaId = idByTitle.get("Gamma")!;

	const alphaBefore = document.querySelector<HTMLElement>(`[data-task-id="${alphaId}"]`)!;
	const betaBefore = document.querySelector<HTMLElement>(`[data-task-id="${betaId}"]`)!;
	const gammaBefore = document.querySelector<HTMLElement>(`[data-task-id="${gammaId}"]`)!;
	const restingShadow = getComputedStyle(alphaBefore).boxShadow;
	const startCenter = centerOf(alphaBefore.getBoundingClientRect());

	const sampling = sampleUntilSettled(1200, betaBefore, gammaBefore, alphaId);
	await agentMoveTask(session, { task: alphaId, stage: "done", order: 5 });
	const result = await sampling;

	const alphaAfter = document.querySelector<HTMLElement>(`[data-task-id="${alphaId}"]`);
	assert.ok(alphaAfter !== null, "moved card exists in DOM");
	assert.equal(alphaAfter.closest("[data-lane]")?.getAttribute("data-lane"), "done", "card landed in done lane");
	const endCenter = centerOf(alphaAfter.getBoundingClientRect());

	assert.ok(result.ghosts.length >= 3, `expected mid-flight floating clone samples, got ${result.ghosts.length}`);
	for (const sample of result.ghosts) {
		assert.equal(sample.pointerEvents, "none", "floating clone must be non-interactive");
		assert.equal(sample.ariaHidden, "true", "floating clone must be hidden from assistive tech");
		assert.equal(sample.insideLane, false, "floating clone must not be clipped inside a lane");
		assert.equal(sample.hasTaskId, false, "floating clone must not duplicate data-task-id");
		assert.equal(sample.hasCardMarker, false, "floating clone must not duplicate kanban card marker");
	}

	const maxArcLift = Math.max(
		...result.ghosts.map((sample) => {
			const span = endCenter.x - startCenter.x;
			const t = Math.abs(span) > 1 ? Math.min(1, Math.max(0, (sample.cx - startCenter.x) / span)) : 0.5;
			const linearY = startCenter.y + (endCenter.y - startCenter.y) * t;
			return linearY - sample.cy;
		}),
	);
	assert.ok(maxArcLift > 12, `expected elevated arc above straight path, got ${maxArcLift.toFixed(1)}px`);

	const maxTilt = Math.max(...result.ghosts.map((sample) => Math.abs(sample.angleDeg)));
	assert.ok(maxTilt >= 3 && maxTilt <= 6.2, `expected peak tilt in 3-6deg range, got ${maxTilt.toFixed(2)}deg`);

	const maxScale = Math.max(...result.ghosts.map((sample) => Math.max(sample.scaleX, sample.scaleY)));
	assert.ok(maxScale > 1.01, `expected lift scale > 1.01, got ${maxScale.toFixed(3)}`);

	assert.ok(
		result.ghosts.some((sample) => sample.boxShadow !== "none" && sample.boxShadow !== restingShadow),
		"expected deeper box-shadow during flight",
	);
	assert.equal(result.betaAnimated, true, "source-lane neighbor should smoothly shift to fill gap");
	assert.equal(result.gammaAnimated, true, "target-lane neighbor should smoothly shift to make room");
	assert.equal(result.landingFlashSeen, true, "target card should briefly highlight in destination stage color");

	await waitFor(() => assert.equal(document.querySelectorAll("[data-tasks-kanban-ghost]").length, 0), {
		timeout: 3000,
	});
	assert.equal(document.querySelectorAll(`[data-task-id="${alphaId}"]`).length, 1, "only one real card remains");
	assert.equal(getComputedStyle(alphaAfter).opacity, "1", "real card is visible after landing");

	await page.user.click(alphaAfter.querySelector("button")!);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-detail]") !== null), { timeout: 5000 });
});

it("staggers a 6-card atomic batch update by ~80ms while capping total stagger delay", async () => {
	const drafts: TaskDraft[] = [
		{ key: "d0", title: "Chain 0", stage: "done", evidence: ["ok"] },
		{ key: "d1", parentKey: "d0", title: "Chain 1", stage: "done", evidence: ["ok"] },
		{ key: "d2", parentKey: "d1", title: "Chain 2", stage: "done", evidence: ["ok"] },
		{ key: "d3", parentKey: "d2", title: "Chain 3", stage: "done", evidence: ["ok"] },
		{ key: "d4", parentKey: "d3", title: "Chain 4", stage: "done", evidence: ["ok"] },
		{ key: "d5", parentKey: "d4", title: "Chain 5", stage: "done", evidence: ["ok"] },
	];
	const { idByTitle, session } = await openKanban(drafts);
	const leafId = idByTitle.get("Chain 5")!;

	await agentUpdateStage(session, { task: leafId, stage: "in_progress" });
	await waitFor(() => assert.equal(document.querySelectorAll("[data-tasks-kanban-ghost]").length, 6), {
		timeout: 5000,
	});
	const delays = [...document.querySelectorAll<HTMLElement>("[data-tasks-kanban-ghost]")]
		.map((ghost) => {
			const timing = ghost.getAnimations()[0]?.effect?.getTiming();
			return typeof timing?.delay === "number" ? timing.delay : -1;
		})
		.sort((a, b) => a - b);

	assert.equal(delays[0], 0, `first card should start immediately, got ${JSON.stringify(delays)}`);
	assert.equal(delays[1], 80, `second card should stagger by 80ms, got ${JSON.stringify(delays)}`);
	assert.equal(delays[2], 160, `third card should stagger by 160ms, got ${JSON.stringify(delays)}`);
	const maxDelay = delays.at(-1)!;
	assert.ok(maxDelay <= 320, `total stagger delay must be capped <= 320ms, got ${JSON.stringify(delays)}`);

	await waitFor(() => assert.equal(document.querySelectorAll("[data-tasks-kanban-ghost]").length, 0), {
		timeout: 3000,
	});
	assert.equal(document.querySelectorAll('[data-lane="in_progress"] [data-task-id]').length, 6);
});

it("redirects a mid-flight card continuously from its live visual position without snapping back or queuing", async () => {
	const { idByTitle, session } = await openKanban([
		{ title: "Relay", stage: "todo", evidence: ["ok"] },
		{ title: "Anchor", stage: "in_progress", evidence: ["New"] },
		{ title: "Finish", stage: "done", evidence: ["ok"] },
	]);
	const relayId = idByTitle.get("Relay")!;

	const startMove = agentMoveTask(session, { task: relayId, stage: "in_progress", order: 5 });
	await waitFor(
		() => {
			const ghost = document.querySelector<HTMLElement>(`[data-tasks-kanban-ghost="${relayId}"]`);
			assert.ok(ghost !== null);
		},
		{ timeout: 5000 },
	);
	await startMove;

	// Wait until the card is genuinely mid-air away from both endpoints.
	const firstGhost = document.querySelector<HTMLElement>(`[data-tasks-kanban-ghost="${relayId}"]`)!;
	const inProgressCard = document.querySelector<HTMLElement>(`[data-task-id="${relayId}"]`)!;
	const inProgressSlot = centerOf(inProgressCard.getBoundingClientRect());
	const firstAnim = firstGhost.getAnimations()[0]!;
	await new Promise((r) => setTimeout(r, 80));

	let lastCenter = centerOf(firstGhost.getBoundingClientRect());
	const track = new Promise<{
		newDelay: number;
		newStartCenter: { x: number; y: number };
		ghostCount: number;
		distFromLive: number;
		distFromInProgressSlot: number;
	}>((resolve, reject) => {
		const deadline = performance.now() + 4000;
		const tick = () => {
			if (performance.now() > deadline) {
				reject(new Error("timed out waiting for retargeted flight"));
				return;
			}
			const ghosts = document.querySelectorAll<HTMLElement>(`[data-tasks-kanban-ghost="${relayId}"]`);
			const current = ghosts[0];
			const anim = current?.getAnimations()[0];
			if (current && anim && anim !== firstAnim) {
				const newStartCenter = centerOf(current.getBoundingClientRect());
				const timing = anim.effect?.getTiming();
				resolve({
					newDelay: typeof timing?.delay === "number" ? timing.delay : -1,
					newStartCenter,
					ghostCount: ghosts.length,
					distFromLive: Math.hypot(newStartCenter.x - lastCenter.x, newStartCenter.y - lastCenter.y),
					distFromInProgressSlot: Math.hypot(
						newStartCenter.x - inProgressSlot.x,
						newStartCenter.y - inProgressSlot.y,
					),
				});
				return;
			}
			if (current) lastCenter = centerOf(current.getBoundingClientRect());
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});

	await agentMoveTask(session, { task: relayId, stage: "done", order: 5 });
	const redirect = await track;

	assert.equal(redirect.ghostCount, 1, "retargeting must replace the active ghost, never queue a second one");
	assert.equal(redirect.newDelay, 0, "retargeted flight should start immediately");
	assert.ok(
		redirect.distFromLive < 45 && redirect.distFromLive < redirect.distFromInProgressSlot,
		`expected retarget from live position (distFromLive=${redirect.distFromLive.toFixed(1)}px, distFromSlot=${redirect.distFromInProgressSlot.toFixed(1)}px)`,
	);

	await waitFor(() => assert.equal(document.querySelectorAll("[data-tasks-kanban-ghost]").length, 0), {
		timeout: 3000,
	});
	const finalCard = document.querySelector<HTMLElement>(`[data-task-id="${relayId}"]`)!;
	assert.equal(finalCard.closest("[data-lane]")?.getAttribute("data-lane"), "done");
	assert.equal(getComputedStyle(finalCard).opacity, "1");
});

it("cleans up active floating ghosts and overlay layer when unmounting mid-flight", async () => {
	const { page, idByTitle, session } = await openKanban([
		{ title: "Flyer", stage: "todo", evidence: ["ok"] },
		{ title: "Done", stage: "done", evidence: ["ok"] },
	]);
	const flyerId = idByTitle.get("Flyer")!;

	await agentMoveTask(session, { task: flyerId, stage: "done", order: 5 });
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-kanban-ghost]") !== null), { timeout: 5000 });

	await page.user.click(page.screen.getByRole("button", { name: "List" }));
	await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="list"]') !== null), { timeout: 5000 });

	assert.equal(document.querySelectorAll("[data-tasks-kanban-ghost]").length, 0, "no ghost remains after unmount");
	assert.equal(
		document.querySelectorAll("[data-tasks-kanban-motion-layer]").length,
		0,
		"overlay layer is removed on unmount",
	);
});

async function observeGhostsFor(ms: number): Promise<number> {
	let maxGhosts = 0;
	const end = performance.now() + ms;
	while (performance.now() < end) {
		const count = document.querySelectorAll("[data-tasks-kanban-ghost]").length;
		if (count > maxGhosts) maxGhosts = count;
		await new Promise<void>((r) => requestAnimationFrame(() => r()));
	}
	return maxGhosts;
}

it("lifts a dragged card, hides its source, and opens a slot in the target lane", async () => {
	const { idByTitle } = await openKanban([
		{ title: "Local", stage: "todo", evidence: ["ok"] },
		{ title: "Second", stage: "todo" },
	]);
	const localId = idByTitle.get("Local")!;
	const card = document.querySelector<HTMLElement>(`[data-task-id="${localId}"]`)!;
	const lane = document.querySelector<HTMLElement>('[data-lane="review"]')!;
	const dt = new DataTransfer();
	const started = card.dispatchEvent(
		new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }),
	);
	assert.equal(started, true, "dragstart was not cancelled");
	assert.equal(getComputedStyle(card).visibility, "hidden", "source collapses out of the way");
	const floating = document.querySelector<HTMLElement>("[data-tasks-drag-lift]");
	assert.ok(floating !== null, "a floating copy follows the pointer");
	assert.equal(floating.getAttribute("data-task-id"), null, "the copy is not a second task");
	const overed = lane.dispatchEvent(
		new DragEvent("dragover", {
			bubbles: true,
			cancelable: true,
			clientY: lane.getBoundingClientRect().bottom - 4,
			dataTransfer: dt,
		}),
	);
	assert.equal(overed, false, "dragover should be accepted");
	const slot = await waitFor(() => {
		const found = document.querySelector<HTMLElement>('[data-lane="review"] [data-tasks-drop-slot]');
		assert.ok(found !== null);
		return found;
	});
	assert.ok(slot.offsetHeight > 0, "the slot takes the card's height");
	card.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
	await waitFor(() => assert.equal(document.querySelector("[data-tasks-drop-slot]"), null));
	assert.equal(getComputedStyle(card).visibility, "visible");
	assert.equal(document.querySelector("[data-tasks-drag-lift]"), null, "the floating copy goes away");
});

it("does not jump for local quick moves, drag-and-drop, person moves, same-column reorder, view switches, or goal switches", async () => {
	const { page, idByTitle, session, planId } = await openKanban([
		{ title: "Local", stage: "todo", evidence: ["ok"] },
		{ title: "Second", stage: "todo" },
	]);
	const localId = idByTitle.get("Local")!;

	// Initial switch to Kanban already happened in openKanban; verify no stray ghost.
	assert.equal(document.querySelectorAll("[data-tasks-kanban-ghost]").length, 0);

	// View switch back and forth must not trigger jump motion.
	await page.user.click(page.screen.getByRole("button", { name: "List" }));
	await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="list"]') !== null));
	await page.user.click(page.screen.getByRole("button", { name: "Kanban" }));
	await waitFor(() => assert.ok(document.querySelector('[data-tasks-view="kanban"]') !== null));
	assert.equal(await observeGhostsFor(150), 0, "view switch must not jump");

	// Same-column reorder by agent must not jump.
	const reorderWatch = observeGhostsFor(250);
	await agentMoveTask(session, { task: localId, order: 30 });
	assert.equal(await reorderWatch, 0, "same-column reorder must not jump");

	// Local quick-move button (person actor) must not jump.
	const quickWatch = observeGhostsFor(250);
	const moveNext = page.screen.getByRole<HTMLButtonElement>("button", { name: "Next stage: Local" });
	moveNext.focus();
	await page.user.click(moveNext);
	await waitFor(() =>
		assert.equal(
			document.querySelector(`[data-task-id="${localId}"]`)?.closest("[data-lane]")?.getAttribute("data-lane"),
			"in_progress",
		),
	);
	assert.equal(await quickWatch, 0, "quick-move button must not jump");

	// Local drag-and-drop (person actor) must not jump.
	const card = document.querySelector<HTMLElement>(`[data-task-id="${localId}"]`)!;
	const targetLane = document.querySelector<HTMLElement>('[data-lane="review"]')!;
	assert.equal(card.getAttribute("draggable"), "true", "card remains draggable");
	const dt = new DataTransfer();
	const dragWatch = observeGhostsFor(250);
	card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
	targetLane.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
	targetLane.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
	card.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
	await waitFor(() =>
		assert.equal(
			document.querySelector(`[data-task-id="${localId}"]`)?.closest("[data-lane]")?.getAttribute("data-lane"),
			"review",
		),
	);
	assert.equal(await dragWatch, 0, "local drag-and-drop must not jump");

	// Remote person move must not jump.
	const personWatch = observeGhostsFor(250);
	await personMoveTask(session, page.person, page.name, { task: localId, stage: "done", order: 5 });
	await waitFor(() =>
		assert.equal(
			document.querySelector(`[data-task-id="${localId}"]`)?.closest("[data-lane]")?.getAttribute("data-lane"),
			"done",
		),
	);
	assert.equal(await personWatch, 0, "person move must not jump");

	// Goal/plan switch must not jump.
	const otherPlan = await createPlan(session, page.person, page.name, "Other goal", [
		{ title: "Local", stage: "todo" },
	]);
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-tasks-plan-picker]")!);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-plan-menu]") !== null));
	const planWatch = observeGhostsFor(250);
	await page.user.click(document.querySelector<HTMLButtonElement>(`[data-plan-id="${otherPlan}"]`)!);
	await waitFor(() => assert.ok(document.querySelector("[data-tasks-history-banner]") === null));
	assert.equal(await planWatch, 0, "switching goals must not jump");
	assert.notEqual(otherPlan, planId);
});

it("skips jump motion under prefers-reduced-motion, hidden document, or missing Web Animations API", async () => {
	const { idByTitle, session } = await openKanban([
		{ title: "Calm", stage: "todo", evidence: ["ok"] },
		{ title: "Keep", stage: "done", evidence: ["ok"] },
	]);
	const calmId = idByTitle.get("Calm")!;

	// prefers-reduced-motion: reduce
	const originalMatchMedia = window.matchMedia.bind(window);
	window.matchMedia = ((query: string) => {
		if (query.includes("prefers-reduced-motion")) {
			return {
				matches: true,
				media: query,
				onchange: null,
				addEventListener: () => {},
				removeEventListener: () => {},
				addListener: () => {},
				removeListener: () => {},
				dispatchEvent: () => false,
			} as MediaQueryList;
		}
		return originalMatchMedia(query);
	}) as typeof window.matchMedia;
	try {
		const watch = observeGhostsFor(250);
		await agentMoveTask(session, { task: calmId, stage: "done", order: 5 });
		await waitFor(() =>
			assert.equal(
				document.querySelector(`[data-task-id="${calmId}"]`)?.closest("[data-lane]")?.getAttribute("data-lane"),
				"done",
			),
		);
		assert.equal(await watch, 0, "reduced motion must not animate");
		assert.equal(getComputedStyle(document.querySelector(`[data-task-id="${calmId}"]`)!).opacity, "1");
	} finally {
		window.matchMedia = originalMatchMedia;
	}

	// document.visibilityState === "hidden"
	const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
	Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
	try {
		const watch = observeGhostsFor(250);
		await agentMoveTask(session, { task: calmId, stage: "in_progress", order: 5 });
		await waitFor(() =>
			assert.equal(
				document.querySelector(`[data-task-id="${calmId}"]`)?.closest("[data-lane]")?.getAttribute("data-lane"),
				"in_progress",
			),
		);
		assert.equal(await watch, 0, "hidden document must not animate");
		assert.equal(getComputedStyle(document.querySelector(`[data-task-id="${calmId}"]`)!).opacity, "1");
	} finally {
		if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility);
		else delete (document as { visibilityState?: string }).visibilityState;
	}

	// Missing Element.prototype.animate
	const originalAnimate = Element.prototype.animate;
	(Element.prototype as { animate?: typeof originalAnimate }).animate = undefined;
	try {
		await agentMoveTask(session, { task: calmId, stage: "todo", order: 5 });
		await waitFor(() =>
			assert.equal(
				document.querySelector(`[data-task-id="${calmId}"]`)?.closest("[data-lane]")?.getAttribute("data-lane"),
				"todo",
			),
		);
		assert.equal(document.querySelectorAll("[data-tasks-kanban-ghost]").length, 0);
		assert.equal(getComputedStyle(document.querySelector(`[data-task-id="${calmId}"]`)!).opacity, "1");
	} finally {
		Element.prototype.animate = originalAnimate;
	}
});

it("jumps cleanly on a narrow phone viewport without horizontal overflow and keeps focus on an unrelated card", async () => {
	const { idByTitle, session } = await openKanban(
		[
			{ title: "Mobile jump", stage: "todo", evidence: ["ok"] },
			{ title: "Focused card", stage: "in_progress", evidence: ["New"] },
			{ title: "Done anchor", stage: "done", evidence: ["ok"] },
		],
		PHONE,
	);
	const jumpId = idByTitle.get("Mobile jump")!;
	const focusedId = idByTitle.get("Focused card")!;
	const focusedButton = document.querySelector<HTMLButtonElement>(`[data-task-id="${focusedId}"] button`)!;
	focusedButton.focus();
	assert.equal(document.activeElement, focusedButton);

	const sampling = sampleUntilSettled(1100, null, null, jumpId);
	await agentMoveTask(session, { task: jumpId, stage: "done", order: 5 });
	const result = await sampling;

	assert.ok(result.ghosts.length >= 2, `expected mobile ghost frames, got ${result.ghosts.length}`);
	assert.ok(result.ghosts.every((sample) => !sample.insideLane && sample.pointerEvents === "none"));
	const maxTilt = Math.max(...result.ghosts.map((sample) => Math.abs(sample.angleDeg)));
	assert.ok(maxTilt >= 3 && maxTilt <= 6.2, `expected mobile tilt in 3-6deg, got ${maxTilt.toFixed(2)}deg`);
	assert.equal(document.activeElement, focusedButton, "unrelated card focus must not be disturbed");
	assert.ok(
		document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
		"phone viewport must not overflow horizontally",
	);

	await waitFor(() => assert.equal(document.querySelectorAll("[data-tasks-kanban-ghost]").length, 0), {
		timeout: 3000,
	});
	const finalCard = document.querySelector<HTMLElement>(`[data-task-id="${jumpId}"]`)!;
	assert.equal(finalCard.closest("[data-lane]")?.getAttribute("data-lane"), "done");
	assert.equal(getComputedStyle(finalCard).opacity, "1");
});

it("keeps an active flying ghost anchored to the destination card when the page scrolls mid-flight", async () => {
	const drafts: TaskDraft[] = [{ title: "Scroller", stage: "todo", evidence: ["ok"] }];
	for (let i = 0; i < 18; i++) drafts.push({ title: `Filler ${i}`, stage: "done", evidence: ["ok"] });
	const { idByTitle, session } = await openKanban(drafts);
	const scrollerId = idByTitle.get("Scroller")!;

	await agentMoveTask(session, { task: scrollerId, stage: "done", order: 5 });
	await waitFor(() => assert.ok(document.querySelector(`[data-tasks-kanban-ghost="${scrollerId}"]`) !== null), {
		timeout: 5000,
	});
	const ghost = document.querySelector<HTMLElement>(`[data-tasks-kanban-ghost="${scrollerId}"]`)!;
	const realCard = document.querySelector<HTMLElement>(`[data-task-id="${scrollerId}"]`)!;
	const ghostTopBefore = parseFloat(ghost.style.top);
	const cardTopBefore = realCard.getBoundingClientRect().top;

	window.scrollTo({ top: 180, behavior: "instant" });
	window.dispatchEvent(new Event("scroll"));
	await new Promise<void>((r) => requestAnimationFrame(() => r()));
	await new Promise<void>((r) => requestAnimationFrame(() => r()));

	const cardTopAfter = realCard.getBoundingClientRect().top;
	const ghostTopAfter = parseFloat(ghost.style.top);
	const scrollDelta = cardTopAfter - cardTopBefore;
	assert.ok(Math.abs(scrollDelta) > 20, `expected page scroll delta > 20px, got ${scrollDelta.toFixed(1)}px`);
	assert.ok(
		Math.abs(ghostTopAfter - ghostTopBefore - scrollDelta) < 2,
		`expected ghost anchor to track scroll delta ${scrollDelta.toFixed(1)}px, moved ${(ghostTopAfter - ghostTopBefore).toFixed(1)}px`,
	);
	window.scrollTo({ top: 0, behavior: "instant" });
});

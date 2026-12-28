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
		assert.equal(
			getComputedStyle(card, "::after").animationName,
			"none",
			"working beam leaves ::after free for landing flash",
		);
		assert.equal(idle.querySelector("[data-tasks-card-working-beam]"), null);
		const beam = card.querySelector<SVGSVGElement>("[data-tasks-card-working-beam]");
		assert.ok(beam !== null, "working card renders the perimeter SVG beam");
		assert.equal(beam.getAttribute("aria-hidden"), "true");
		assert.equal(getComputedStyle(beam).pointerEvents, "none");
		const layers = [...beam.querySelectorAll<SVGRectElement>("rect")];
		assert.equal(layers.length, 4, "halo, tail, core and head layers render together");
		for (const layer of layers) {
			assert.equal(layer.getAttribute("pathLength"), "100");
			const style = getComputedStyle(layer);
			assert.equal(style.animationIterationCount, "infinite");
			assert.ok(Number.parseFloat(style.rx) > 0, `expected rounded SVG corner rx, got ${style.rx}`);
			assert.equal(style.rx, style.ry);
			const anim = layer
				.getAnimations()
				.find((candidate) => candidate instanceof CSSAnimation && candidate.animationName === style.animationName);
			assert.ok(anim, `expected CSS animation on beam layer ${style.animationName}`);
			anim.pause();
			anim.currentTime = 0;
			const startOffset = getComputedStyle(layer).strokeDashoffset;
			anim.currentTime = 1000;
			assert.notEqual(getComputedStyle(layer).strokeDashoffset, startOffset);
		}
		await personMoveTask(session, page.person, page.name, { task: idByTitle.get("Start")!, stage: "review" });
		const moved = await waitFor(() => {
			const el = document.querySelector(`[data-task-stage="review"][data-task-id="${idByTitle.get("Start")}"]`);
			assert.ok(el);
			return el;
		});
		assert.equal(moved.querySelector("[data-tasks-card-working-beam]"), null);
		assert.deepEqual(page.errors, []);
	});
}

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

async function frames(count = 1): Promise<void> {
	for (let index = 0; index < count; index++) {
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
	}
}

function pointerEvent(type: string, x: number, y: number, down: boolean): PointerEvent {
	return new PointerEvent(type, {
		bubbles: true,
		cancelable: true,
		composed: true,
		pointerId: 1,
		pointerType: "mouse",
		isPrimary: true,
		button: type === "pointermove" ? -1 : 0,
		buttons: down ? 1 : 0,
		clientX: x,
		clientY: y,
	});
}

async function dragCard(
	card: HTMLElement,
	to: { readonly x: number; readonly y: number },
	options: { readonly inspect?: () => void | Promise<void> } = {},
): Promise<void> {
	const rect = card.getBoundingClientRect();
	const from = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
	card.dispatchEvent(pointerEvent("pointerdown", from.x, from.y, true));
	await frames(1);
	for (const step of [0.2, 0.4, 0.6, 0.8, 1]) {
		document.dispatchEvent(
			pointerEvent("pointermove", from.x + (to.x - from.x) * step, from.y + (to.y - from.y) * step, true),
		);
		await frames(1);
	}
	await frames(2);
	if (options.inspect !== undefined) await options.inspect();
	document.dispatchEvent(pointerEvent("pointerup", to.x, to.y, false));
	await frames(2);
}

function laneIds(stage: string): string[] {
	return [...document.querySelectorAll(`[data-lane="${stage}"] [data-task-id]`)].map(
		(node) => node.getAttribute("data-task-id") ?? "",
	);
}

async function storedStage(
	session: Parameters<typeof boardSnapshot>[0],
	person: Parameters<typeof boardSnapshot>[1],
	name: string,
	stage: string,
): Promise<string[]> {
	const snapshot = await boardSnapshot(session, person, name);
	return snapshot.tree.tasks
		.filter((task) => task.stage === stage && !task.archived)
		.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
		.map((task) => task.title);
}

async function waitForStoredStage(
	session: Parameters<typeof boardSnapshot>[0],
	person: Parameters<typeof boardSnapshot>[1],
	name: string,
	stage: string,
	titles: readonly string[],
): Promise<void> {
	let last: string[] = [];
	for (let attempt = 0; attempt < 60; attempt++) {
		last = await storedStage(session, person, name, stage);
		if (JSON.stringify(last) === JSON.stringify(titles)) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert.deepEqual(last, titles);
}

it("lifts the dragged card into a full overlay and opens a placeholder where it drops", async () => {
	const { page, idByTitle, session } = await openKanban([
		{ title: "First", stage: "todo", evidence: ["ok"] },
		{ title: "Second", stage: "todo" },
	]);
	const firstId = idByTitle.get("First")!;
	const secondId = idByTitle.get("Second")!;
	const firstRect = document.querySelector<HTMLElement>(`[data-task-id="${firstId}"]`)!.getBoundingClientRect();
	const source = document.querySelector<HTMLElement>(`[data-task-id="${secondId}"]`)!;
	await dragCard(
		source,
		{ x: firstRect.left + firstRect.width / 2, y: firstRect.top + firstRect.height * 0.2 },
		{
			inspect: () => {
				const placeholder = document.querySelector<HTMLElement>("[data-tasks-card-placeholder]");
				const overlay = document.querySelector<HTMLElement>("[data-tasks-drag-overlay]");
				assert.equal(placeholder, source, "the dragged card becomes the placeholder");
				assert.equal(getComputedStyle(placeholder!).borderTopStyle, "dashed");
				assert.equal(getComputedStyle(placeholder!.firstElementChild!).visibility, "hidden");
				assert.ok(placeholder!.offsetHeight > 60, "placeholder keeps the card height");
				assert.ok(overlay !== null, "the floating overlay shows the card");
				assert.equal(overlay!.querySelector("[data-task-id]"), null, "the overlay is not a second task");
				const text = [...overlay!.querySelectorAll("button, p, span")]
					.map((node) => node.textContent ?? "")
					.join(" ");
				assert.ok(text.includes("Second"), "the overlay shows the card's title");
				assert.equal(getComputedStyle(overlay!.parentElement!).position, "fixed");
				assert.deepEqual(laneIds("todo"), [secondId, firstId], "the placeholder sits at the insertion point");
			},
		},
	);
	assert.equal(document.querySelector("[data-tasks-drag-overlay]"), null);
	assert.equal(document.querySelector("[data-tasks-card-placeholder]"), null);
	assert.deepEqual(laneIds("todo"), [secondId, firstId], "the dropped order stays");
	await waitForStoredStage(session, page.person, page.name, "todo", ["Second", "First"]);
});

it("moves a card to the pointer position in another lane with displacement animation and keeps it", async () => {
	const { page, idByTitle, session } = await openKanban([
		{ title: "Alpha", stage: "todo", evidence: ["ok"] },
		{ title: "Beta", stage: "todo" },
		{ title: "Old", stage: "done", evidence: ["ok"] },
		{ title: "New", stage: "done", evidence: ["ok"] },
	]);
	const alphaId = idByTitle.get("Alpha")!;
	const oldId = idByTitle.get("Old")!;
	const newId = idByTitle.get("New")!;
	const done = document.querySelector<HTMLElement>('[data-lane="done"]')!.getBoundingClientRect();
	const oldRect = document.querySelector<HTMLElement>(`[data-task-id="${oldId}"]`)!.getBoundingClientRect();
	const newRect = document.querySelector<HTMLElement>(`[data-task-id="${newId}"]`)!.getBoundingClientRect();
	const alpha = document.querySelector<HTMLElement>(`[data-task-id="${alphaId}"]`)!;
	const start = alpha.getBoundingClientRect();
	const from = { x: start.left + start.width / 2, y: start.top + start.height / 2 };
	const to = { x: done.left + done.width / 2, y: (oldRect.bottom + newRect.top) / 2 };
	alpha.dispatchEvent(pointerEvent("pointerdown", from.x, from.y, true));
	await frames(1);
	for (const step of [0.2, 0.4, 0.6, 0.8, 1]) {
		document.dispatchEvent(
			pointerEvent("pointermove", from.x + (to.x - from.x) * step, from.y + (to.y - from.y) * step, true),
		);
		await frames(1);
	}
	await frames(4);
	assert.deepEqual(laneIds("todo"), [idByTitle.get("Beta")!]);
	assert.deepEqual(laneIds("done"), [oldId, alphaId, newId], "the placeholder opens between Old and New");

	const samples: number[] = [];
	let finalTop = newRect.top;
	for (let frame = 0; frame < 24; frame++) {
		finalTop = document.querySelector<HTMLElement>(`[data-task-id="${newId}"]`)!.getBoundingClientRect().top;
		samples.push(finalTop);
		await frames(1);
	}
	assert.ok(finalTop > newRect.top + 40, `New should end below its old slot, moved ${finalTop - newRect.top}`);
	const glided = samples.some((top) => top > newRect.top + 0.5 && top < finalTop - 0.5);
	assert.ok(
		glided,
		`New should animate through intermediate positions: ${samples.map((value) => value.toFixed(1)).join(",")}`,
	);
	document.dispatchEvent(pointerEvent("pointerup", to.x, to.y, false));
	await frames(2);
	assert.deepEqual(laneIds("done"), [oldId, alphaId, newId]);
	await waitForStoredStage(session, page.person, page.name, "done", ["Old", "Alpha", "New"]);
	await agentMoveTask(session, { task: idByTitle.get("Beta")!, stage: "in_progress" });
	await waitFor(() => assert.deepEqual(laneIds("in_progress"), [idByTitle.get("Beta")!]), { timeout: 5000 });
	assert.deepEqual(laneIds("done"), [oldId, alphaId, newId], "the manual position survives another change");
	await waitForStoredStage(session, page.person, page.name, "done", ["Old", "Alpha", "New"]);
});

it("inserts an automatically completed card first, then lets a manual drag place it", async () => {
	const { page, idByTitle, session } = await openKanban([
		{ title: "Older", stage: "done", evidence: ["ok"] },
		{ title: "Fresh", stage: "in_progress", evidence: ["ok"] },
	]);
	const olderId = idByTitle.get("Older")!;
	const freshId = idByTitle.get("Fresh")!;
	assert.deepEqual(laneIds("done"), [olderId]);
	await agentUpdateStage(session, { task: freshId, stage: "done" });
	await waitFor(() => assert.deepEqual(laneIds("done"), [freshId, olderId]), { timeout: 5000 });
	await waitFor(() => assert.equal(document.querySelectorAll("[data-tasks-kanban-ghost]").length, 0), {
		timeout: 5000,
	});
	await frames(6);
	const freshRect = document.querySelector<HTMLElement>(`[data-task-id="${freshId}"]`)!.getBoundingClientRect();
	const older = document.querySelector<HTMLElement>(`[data-task-id="${olderId}"]`)!;
	await dragCard(older, {
		x: freshRect.left + freshRect.width / 2,
		y: freshRect.top + freshRect.height * 0.15,
	});
	assert.deepEqual(laneIds("done"), [olderId, freshId], "the manual drop moves Older above Fresh");
	await waitForStoredStage(session, page.person, page.name, "done", ["Older", "Fresh"]);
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

	// A pointer drag uses dnd-kit and must not start the agent jump animation.
	const card = document.querySelector<HTMLElement>(`[data-task-id="${localId}"]`)!;
	const dragWatch = observeGhostsFor(250);
	const review = document.querySelector<HTMLElement>('[data-lane="review"]')!.getBoundingClientRect();
	await dragCard(card, { x: review.left + review.width / 2, y: review.top + review.height / 2 });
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

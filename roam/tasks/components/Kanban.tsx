// The Kanban view: four v5 stage lanes with glyph headers and equal-height columns. Cards are ordered by sibling
// order; dragging moves a card between stages or to a position in a lane, while the move buttons stay available to
// keyboard focus and hover. A selected card keeps the prototype's outline.

import { Button, IconButton, Tooltip } from "@earendil-works/elanor-react";
import {
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	DescriptionIcon,
	ErrorLine,
	HistoryIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	DndContext,
	DragOverlay,
	PointerSensor,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
	type DragEndEvent,
	type DragMoveEvent,
	type DragStartEvent,
} from "@dnd-kit/core";
import { LayoutGroup, motion } from "motion/react-sync";
import { useLayoutEffect, useRef, useState } from "react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	type CommandId,
	STAGES,
	type Task,
	type TaskId,
	type TaskStage,
	type TaskTree,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { type BoardPlain, byOrder, numberText, stageLabel, taskDuration } from "./projection.ts";
import { ReviewMark } from "./ReviewMark.tsx";
import { StageGlyph } from "./StageGlyph.tsx";
import styles from "./tasks.module.css";

export type KanbanProps = {
	readonly tree: TaskTree;
	/** The tasks after the panel's local filters. */
	readonly tasks: readonly Task[];
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly plain: BoardPlain;
	readonly selected?: TaskId | null;
	readonly onSelect?: (task: TaskId) => void;
	readonly onOpen: (task: TaskId) => void;
	readonly readOnly?: boolean;
};

// Keep adjacent lanes together when the board wraps from four columns to two.
const LANE_PAIRS = [STAGES.slice(0, 2), STAGES.slice(2)];

const JUMP_DURATION_MS = 520;
const NEIGHBOR_DURATION_MS = 340;
const LANDING_FLASH_MS = 380;
const LANDING_LEAD_RATIO = 0.78;
const STAGGER_STEP_MS = 80;
const MAX_TOTAL_STAGGER_MS = 320;
const MIN_ARC_LIFT_PX = 28;
const MAX_ARC_LIFT_PX = 72;
const ARC_LIFT_RATIO = 0.18;
const HORIZONTAL_TILT_DEG = 4.5;
const VERTICAL_TILT_DEG = 3.5;
const MOTION_EPSILON_PX = 0.5;
const NEIGHBOR_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const LIFT_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

type RelativeRect = {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
};

type BoardSnapshot = {
	readonly treeId: TaskTree["id"];
	readonly lastEventSeq: number;
	readonly stages: Map<TaskId, TaskStage>;
	readonly rects: Map<TaskId, RelativeRect>;
};

type ActiveFlight = {
	readonly taskId: TaskId;
	readonly ghost: HTMLElement;
	readonly animation: Animation;
	readonly cardEl: HTMLElement;
	landingTimer?: ReturnType<typeof setTimeout>;
	landingAnimation?: Animation;
	cancelled: boolean;
};

function stripCloneInteractivity(clone: HTMLElement): void {
	clone.removeAttribute("data-task-id");
	clone.removeAttribute("data-tasks-kanban-card");
	clone.removeAttribute("data-selected");
	clone.removeAttribute("id");
	clone.removeAttribute("draggable");
	clone.setAttribute("aria-hidden", "true");
	clone.setAttribute("inert", "");
	clone.inert = true;
	for (const node of clone.querySelectorAll<HTMLElement>(
		"[id], [data-task-id], [data-tasks-kanban-card], [data-selected], [draggable], [tabindex]",
	)) {
		node.removeAttribute("id");
		node.removeAttribute("data-task-id");
		node.removeAttribute("data-tasks-kanban-card");
		node.removeAttribute("data-selected");
		node.removeAttribute("draggable");
		node.removeAttribute("tabindex");
	}
}

function isValidRect(rect: {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}): boolean {
	return (
		Number.isFinite(rect.left) &&
		Number.isFinite(rect.top) &&
		Number.isFinite(rect.width) &&
		Number.isFinite(rect.height) &&
		rect.width > 0 &&
		rect.height > 0
	);
}

function prefersReducedMotion(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

function isElementVisible(element: HTMLElement): boolean {
	if (element.getClientRects().length === 0) return false;
	const style = getComputedStyle(element);
	return style.display !== "none" && style.visibility !== "hidden";
}

function maxEventSeqOf(events: TaskTree["events"]): number {
	let max = 0;
	for (const event of events) {
		if (event.seq > max) max = event.seq;
	}
	return max;
}

function isAgentStageTransition(
	events: TaskTree["events"],
	sinceSeq: number,
	taskId: TaskId,
	toStage: TaskStage,
): boolean {
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i]!;
		if (event.seq <= sinceSeq) break;
		if (event.kind === "stage" && event.task === taskId && event.to === toStage) {
			return event.actor.kind === "agent";
		}
	}
	return false;
}

function readCardElements(board: HTMLElement): Map<TaskId, HTMLElement> {
	const map = new Map<TaskId, HTMLElement>();
	for (const element of board.querySelectorAll<HTMLElement>("[data-task-id]")) {
		const id = element.dataset.taskId as TaskId | undefined;
		if (id !== undefined) map.set(id, element);
	}
	return map;
}

function captureSnapshot(tree: TaskTree, tasks: readonly Task[], board: HTMLElement): BoardSnapshot {
	const boardRect = board.getBoundingClientRect();
	const elements = readCardElements(board);
	const stages = new Map<TaskId, TaskStage>();
	const rects = new Map<TaskId, RelativeRect>();
	for (const task of tasks) {
		stages.set(task.id, task.stage);
		const el = elements.get(task.id);
		if (el === undefined) continue;
		const r = el.getBoundingClientRect();
		if (!isValidRect(r)) continue;
		rects.set(task.id, {
			left: r.left - boardRect.left,
			top: r.top - boardRect.top,
			width: r.width,
			height: r.height,
		});
	}
	return { treeId: tree.id, lastEventSeq: maxEventSeqOf(tree.events), stages, rects };
}

function readLiveTransform(element: HTMLElement): { rotateDeg: number; scaleX: number; scaleY: number } {
	const raw = getComputedStyle(element).transform;
	if (!raw || raw === "none") return { rotateDeg: 0, scaleX: 1, scaleY: 1 };
	const m = new DOMMatrixReadOnly(raw);
	return {
		rotateDeg: (Math.atan2(m.b, m.a) * 180) / Math.PI,
		scaleX: Math.hypot(m.a, m.b),
		scaleY: Math.hypot(m.c, m.d),
	};
}

function buildJumpKeyframes(
	dx: number,
	dy: number,
	startScaleX: number,
	startScaleY: number,
	startRotateDeg: number,
	restingShadow: string,
	liftedShadow: string,
	midShadow: string,
): Keyframe[] {
	const travelX = -dx;
	const travelY = -dy;
	const distance = Math.hypot(travelX, travelY);
	const arcLift = Math.min(MAX_ARC_LIFT_PX, Math.max(MIN_ARC_LIFT_PX, distance * ARC_LIFT_RATIO));
	const isMostlyVertical = Math.abs(travelX) < 16;
	const dir = isMostlyVertical ? (travelY >= 0 ? 1 : -1) : travelX >= 0 ? 1 : -1;
	const tiltDeg = (isMostlyVertical ? VERTICAL_TILT_DEG : HORIZONTAL_TILT_DEG) * dir;
	return [
		{
			offset: 0,
			transform: `translate(${dx}px, ${dy}px) rotate(${startRotateDeg}deg) scale(${startScaleX}, ${startScaleY})`,
			boxShadow: restingShadow,
			easing: LIFT_EASING,
		},
		{
			offset: 0.22,
			transform: `translate(${dx * 0.72}px, ${dy * 0.72 - arcLift * 0.78}px) rotate(${tiltDeg * 0.92}deg) scale(1.045, 1.045)`,
			boxShadow: liftedShadow,
			easing: "ease-out",
		},
		{
			offset: 0.48,
			transform: `translate(${dx * 0.36}px, ${dy * 0.36 - arcLift}px) rotate(${tiltDeg}deg) scale(1.06, 1.06)`,
			boxShadow: liftedShadow,
			easing: "ease-in-out",
		},
		{
			offset: 0.74,
			transform: `translate(${dx * 0.06}px, ${dy * 0.06 - arcLift * 0.16}px) rotate(${tiltDeg * 0.25}deg) scale(1.025, 1.025)`,
			boxShadow: midShadow,
			easing: "ease-in",
		},
		{
			offset: 0.84,
			transform: "translate(0px, 2px) rotate(0deg) scale(1.03, 0.955)",
			boxShadow: midShadow,
			easing: "ease-out",
		},
		{
			offset: 0.93,
			transform: "translate(0px, -4px) rotate(0deg) scale(0.992, 1.015)",
			boxShadow: restingShadow,
			easing: "ease-in-out",
		},
		{
			offset: 1,
			transform: "translate(0px, 0px) rotate(0deg) scale(1, 1)",
			boxShadow: restingShadow,
		},
	];
}

function useKanbanJumpMotion(
	boardRef: React.RefObject<HTMLDivElement | null>,
	tree: TaskTree,
	tasks: readonly Task[],
): void {
	const previousRef = useRef<BoardSnapshot | null>(null);
	const overlayRef = useRef<HTMLDivElement | null>(null);
	const flightsRef = useRef<Map<TaskId, ActiveFlight>>(new Map());
	const neighborAnimsRef = useRef<Map<TaskId, Animation>>(new Map());
	const scrollListenerRef = useRef<(() => void) | null>(null);

	const detachScrollListener = () => {
		if (scrollListenerRef.current !== null && typeof window !== "undefined") {
			window.removeEventListener("scroll", scrollListenerRef.current, true);
			scrollListenerRef.current = null;
		}
	};

	const syncGhostAnchors = () => {
		for (const flight of flightsRef.current.values()) {
			if (flight.cancelled || !flight.ghost.isConnected || !flight.cardEl.isConnected) continue;
			const rect = flight.cardEl.getBoundingClientRect();
			if (!isValidRect(rect)) continue;
			flight.ghost.style.left = `${rect.left}px`;
			flight.ghost.style.top = `${rect.top}px`;
		}
	};

	const ensureScrollListener = () => {
		if (scrollListenerRef.current !== null || typeof window === "undefined") return;
		const onScroll = () => syncGhostAnchors();
		window.addEventListener("scroll", onScroll, { capture: true, passive: true });
		scrollListenerRef.current = onScroll;
	};

	const ensureOverlay = (): HTMLDivElement => {
		if (overlayRef.current !== null && overlayRef.current.isConnected) return overlayRef.current;
		const layer = document.createElement("div");
		layer.className = styles.motionLayer!;
		layer.setAttribute("aria-hidden", "true");
		layer.setAttribute("data-tasks-kanban-motion-layer", "");
		document.body.appendChild(layer);
		overlayRef.current = layer;
		return layer;
	};

	const removeOverlayIfEmpty = () => {
		if (flightsRef.current.size === 0) {
			detachScrollListener();
			if (overlayRef.current !== null) {
				overlayRef.current.remove();
				overlayRef.current = null;
			}
		}
	};

	const clearFlight = (taskId: TaskId) => {
		const flight = flightsRef.current.get(taskId);
		if (flight === undefined) return;
		flight.cancelled = true;
		if (flight.landingTimer !== undefined) clearTimeout(flight.landingTimer);
		flight.landingAnimation?.cancel();
		flight.animation.cancel();
		flight.ghost.remove();
		flight.cardEl.classList.remove(styles.cardInFlight!, styles.cardLanding!);
		flightsRef.current.delete(taskId);
		removeOverlayIfEmpty();
	};

	const cancelAll = () => {
		for (const taskId of flightsRef.current.keys()) clearFlight(taskId);
		for (const anim of neighborAnimsRef.current.values()) anim.cancel();
		neighborAnimsRef.current.clear();
		detachScrollListener();
		if (overlayRef.current !== null) {
			overlayRef.current.remove();
			overlayRef.current = null;
		}
	};

	useLayoutEffect(() => {
		const board = boardRef.current;
		if (board === null || typeof document === "undefined") return;
		const prev = previousRef.current;
		const nextSnapshot = captureSnapshot(tree, tasks, board);

		if (prev === null || prev.treeId !== tree.id) {
			cancelAll();
			previousRef.current = nextSnapshot;
			return;
		}

		if (
			typeof Element.prototype.animate !== "function" ||
			document.visibilityState === "hidden" ||
			prefersReducedMotion()
		) {
			cancelAll();
			previousRef.current = nextSnapshot;
			return;
		}

		const boardRect = board.getBoundingClientRect();
		const elements = readCardElements(board);
		const jumped: Array<{
			readonly taskId: TaskId;
			readonly fromStage: TaskStage;
			readonly toStage: TaskStage;
			readonly first: RelativeRect;
			readonly last: DOMRect;
			readonly cardEl: HTMLElement;
			readonly retargeted: boolean;
			readonly startScaleX: number;
			readonly startScaleY: number;
			readonly startRotateDeg: number;
		}> = [];

		for (const task of tasks) {
			const fromStage = prev.stages.get(task.id);
			if (fromStage === undefined || fromStage === task.stage) continue;
			if (!isAgentStageTransition(tree.events, prev.lastEventSeq, task.id, task.stage)) continue;
			const prevRel = prev.rects.get(task.id);
			const cardEl = elements.get(task.id);
			if (prevRel === undefined || cardEl === undefined || !isElementVisible(cardEl)) continue;
			const last = cardEl.getBoundingClientRect();
			if (!isValidRect(prevRel) || !isValidRect(last)) continue;

			const active = flightsRef.current.get(task.id);
			const useLiveGhost = active !== undefined && !active.cancelled && active.ghost.isConnected;
			const liveRect = useLiveGhost ? active.ghost.getBoundingClientRect() : undefined;
			if (liveRect !== undefined && isValidRect(liveRect)) {
				const liveTransform = readLiveTransform(active!.ghost);
				jumped.push({
					taskId: task.id,
					fromStage,
					toStage: task.stage,
					first: {
						left: liveRect.left,
						top: liveRect.top,
						width: liveRect.width,
						height: liveRect.height,
					},
					last,
					cardEl,
					retargeted: true,
					startScaleX: liveTransform.scaleX,
					startScaleY: liveTransform.scaleY,
					startRotateDeg: liveTransform.rotateDeg,
				});
				continue;
			}
			jumped.push({
				taskId: task.id,
				fromStage,
				toStage: task.stage,
				first: {
					left: boardRect.left + prevRel.left,
					top: boardRect.top + prevRel.top,
					width: prevRel.width,
					height: prevRel.height,
				},
				last,
				cardEl,
				retargeted: false,
				startScaleX: prevRel.width / last.width,
				startScaleY: prevRel.height / last.height,
				startRotateDeg: 0,
			});
		}

		if (jumped.length > 0) {
			const affectedStages = new Set<TaskStage>();
			const jumpedIds = new Set<TaskId>();
			for (const item of jumped) {
				affectedStages.add(item.fromStage);
				affectedStages.add(item.toStage);
				jumpedIds.add(item.taskId);
			}

			// Animate neighbor cards in affected lanes so vacated and target slots glide smoothly.
			for (const task of tasks) {
				if (jumpedIds.has(task.id)) continue;
				const fromStage = prev.stages.get(task.id);
				if (fromStage === undefined) continue;
				if (!affectedStages.has(fromStage) && !affectedStages.has(task.stage)) continue;
				const prevRel = prev.rects.get(task.id);
				const el = elements.get(task.id);
				if (prevRel === undefined || el === undefined || !isElementVisible(el)) continue;
				const last = el.getBoundingClientRect();
				if (!isValidRect(prevRel) || !isValidRect(last)) continue;
				const dx = boardRect.left + prevRel.left - last.left;
				const dy = boardRect.top + prevRel.top - last.top;
				if (Math.abs(dx) <= MOTION_EPSILON_PX && Math.abs(dy) <= MOTION_EPSILON_PX) continue;
				neighborAnimsRef.current.get(task.id)?.cancel();
				const anim = el.animate(
					[{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }],
					{ duration: NEIGHBOR_DURATION_MS, easing: NEIGHBOR_EASING },
				);
				neighborAnimsRef.current.set(task.id, anim);
				anim.onfinish = () => {
					if (neighborAnimsRef.current.get(task.id) === anim) neighborAnimsRef.current.delete(task.id);
				};
				anim.oncancel = () => {
					if (neighborAnimsRef.current.get(task.id) === anim) neighborAnimsRef.current.delete(task.id);
				};
			}

			const rootStyles = getComputedStyle(board);
			const stickyShadow = rootStyles.getPropertyValue("--semantic-shadow-sticky").trim();
			const popupShadow = rootStyles.getPropertyValue("--semantic-shadow-popup").trim();

			jumped.sort((a, b) => a.first.left - b.first.left || a.first.top - b.first.top);
			let staggerIndex = 0;
			for (const item of jumped) {
				clearFlight(item.taskId);
				const layer = ensureOverlay();
				const cardStyles = getComputedStyle(item.cardEl);
				const existingShadow = cardStyles.boxShadow && cardStyles.boxShadow !== "none" ? cardStyles.boxShadow : "";
				const baseShadow = existingShadow || stickyShadow || "none";
				const liftedShadow = [existingShadow, stickyShadow, popupShadow].filter(Boolean).join(", ") || baseShadow;
				const midShadow = [existingShadow, stickyShadow].filter(Boolean).join(", ") || baseShadow;

				const ghost = item.cardEl.cloneNode(true) as HTMLElement;
				stripCloneInteractivity(ghost);
				ghost.classList.add(styles.cardGhost!);
				ghost.setAttribute("data-tasks-kanban-ghost", item.taskId);
				ghost.style.left = `${item.last.left}px`;
				ghost.style.top = `${item.last.top}px`;
				ghost.style.width = `${item.last.width}px`;
				ghost.style.height = `${item.last.height}px`;
				layer.appendChild(ghost);

				const dx = item.first.left + item.first.width / 2 - (item.last.left + item.last.width / 2);
				const dy = item.first.top + item.first.height / 2 - (item.last.top + item.last.height / 2);
				const delay = item.retargeted ? 0 : Math.min(staggerIndex++ * STAGGER_STEP_MS, MAX_TOTAL_STAGGER_MS);
				const keyframes = buildJumpKeyframes(
					dx,
					dy,
					item.startScaleX,
					item.startScaleY,
					item.startRotateDeg,
					baseShadow,
					liftedShadow,
					midShadow,
				);

				item.cardEl.classList.add(styles.cardInFlight!);
				const animation = ghost.animate(keyframes, {
					duration: JUMP_DURATION_MS,
					delay,
					fill: "both",
					easing: "linear",
				});
				const flight: ActiveFlight = {
					taskId: item.taskId,
					ghost,
					animation,
					cardEl: item.cardEl,
					cancelled: false,
				};
				flightsRef.current.set(item.taskId, flight);
				ensureScrollListener();

				flight.landingTimer = setTimeout(
					() => {
						if (flight.cancelled || !flight.cardEl.isConnected) return;
						flight.cardEl.classList.add(styles.cardLanding!);
						const flash = flight.cardEl.animate(
							[
								{ opacity: 0, offset: 0 },
								{ opacity: 0.92, offset: 0.25 },
								{ opacity: 0, offset: 1 },
							],
							{ pseudoElement: "::after", duration: LANDING_FLASH_MS, easing: "ease-out" },
						);
						flight.landingAnimation = flash;
						flash.onfinish = () => {
							if (!flight.cancelled) flight.cardEl.classList.remove(styles.cardLanding!);
							if (flightsRef.current.get(item.taskId) === flight && flight.animation.playState === "finished") {
								clearFlight(item.taskId);
							}
						};
						flash.oncancel = () => {
							flight.cardEl.classList.remove(styles.cardLanding!);
						};
					},
					delay + Math.round(JUMP_DURATION_MS * LANDING_LEAD_RATIO),
				);

				animation.onfinish = () => {
					if (flight.cancelled) return;
					flight.ghost.remove();
					flight.cardEl.classList.remove(styles.cardInFlight!);
					if (flight.landingAnimation === undefined && flight.landingTimer !== undefined) {
						return;
					}
					if (flight.landingAnimation === undefined || flight.landingAnimation.playState === "finished") {
						flightsRef.current.delete(item.taskId);
						removeOverlayIfEmpty();
					}
				};
			}
		}

		previousRef.current = nextSnapshot;
	});

	useLayoutEffect(() => () => cancelAll(), []);
}

type Columns = Record<TaskStage, TaskId[]>;

/** Visible cards per lane in their stored order. */
function columnsOf(tasks: readonly Task[]): Columns {
	const columns: Columns = { todo: [], in_progress: [], review: [], done: [] };
	for (const stage of STAGES) {
		columns[stage] = tasks
			.filter((task) => task.stage === stage)
			.sort(byOrder)
			.map((task) => task.id);
	}
	return columns;
}

function sameColumns(a: Columns, b: Columns): boolean {
	return STAGES.every(
		(stage) => a[stage].length === b[stage].length && a[stage].every((id, index) => id === b[stage][index]),
	);
}

/** The board: one lane per stage, cards in their stored order. */
export function Kanban({ tree, tasks, numbers, plain, selected, onSelect, onOpen, readOnly = false }: KanbanProps) {
	const [dragging, setDragging] = useState<TaskId | null>(null);
	const [over, setOver] = useState<TaskStage | null>(null);
	const [preview, setPreview] = useState<Columns | null>(null);
	const [overlayWidth, setOverlayWidth] = useState<number | null>(null);
	const dropAction = useBoardMove(plain);
	const boardRef = useRef<HTMLDivElement | null>(null);
	const previewRef = useRef<Columns | null>(null);
	const overRef = useRef<TaskStage | null>(null);
	const startPoint = useRef<{ x: number; y: number } | null>(null);
	useKanbanJumpMotion(boardRef, tree, tasks);
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
	const columns = preview ?? columnsOf(tasks);
	const byId = new Map(tasks.map((task) => [task.id, task]));
	const dragged = dragging === null ? undefined : byId.get(dragging);

	const resetDrag = () => {
		previewRef.current = null;
		overRef.current = null;
		startPoint.current = null;
		setPreview(null);
		setOver(null);
		setOverlayWidth(null);
		setDragging(null);
	};

	const movePreview = (activeId: TaskId, clientX: number, clientY: number) => {
		const board = boardRef.current;
		const current = previewRef.current;
		if (board === null || current === null) return;
		let target: { stage: TaskStage; index: number } | null = null;
		for (const stage of STAGES) {
			const lane = board.querySelector<HTMLElement>(`[data-lane="${stage}"]`);
			if (lane === null) continue;
			const rect = lane.getBoundingClientRect();
			if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) continue;
			const cards = [...lane.querySelectorAll<HTMLElement>("[data-task-id]")].filter(
				(card) => card.dataset.taskId !== activeId,
			);
			let index = cards.length;
			for (let i = 0; i < cards.length; i++) {
				const card = cards[i]!;
				// offsetTop ignores the motion transform, so a card moving aside cannot move the target.
				const top = rect.top + (card.offsetTop - lane.offsetTop);
				if (clientY < top + card.offsetHeight / 2) {
					index = i;
					break;
				}
			}
			target = { stage, index };
			break;
		}
		const stage = target?.stage ?? null;
		if (overRef.current !== stage) {
			overRef.current = stage;
			setOver(stage);
		}
		if (target === null) return;
		const next: Columns = { todo: [], in_progress: [], review: [], done: [] };
		for (const name of STAGES) next[name] = current[name].filter((id) => id !== activeId);
		next[target.stage].splice(Math.min(target.index, next[target.stage].length), 0, activeId);
		if (sameColumns(next, current)) return;
		previewRef.current = next;
		setPreview(next);
	};

	const startDrag = (event: DragStartEvent) => {
		const id = event.active.id as TaskId;
		const native = event.activatorEvent as PointerEvent;
		const initial = columnsOf(tasks);
		startPoint.current = { x: native.clientX, y: native.clientY };
		previewRef.current = initial;
		overRef.current = tasks.find((task) => task.id === id)?.stage ?? null;
		setPreview(initial);
		setOver(overRef.current);
		setOverlayWidth(event.active.rect.current.initial?.width ?? null);
		setDragging(id);
	};

	const moveDrag = (event: DragMoveEvent) => {
		const start = startPoint.current;
		if (start === null) return;
		movePreview(event.active.id as TaskId, start.x + event.delta.x, start.y + event.delta.y);
	};

	const finishDrag = (activeId: TaskId | null) => {
		const final = previewRef.current;
		const stage = overRef.current;
		const task = activeId === null ? undefined : byId.get(activeId);
		if (!readOnly && task !== undefined && !task.archived && final !== null && stage !== null) {
			const list = final[stage];
			const at = list.indexOf(task.id);
			const before = at > 0 ? byId.get(list[at - 1]!) : undefined;
			const after = at >= 0 && at < list.length - 1 ? byId.get(list[at + 1]!) : undefined;
			const order =
				before === undefined
					? after === undefined
						? task.order
						: after.order - 10
					: after === undefined
						? before.order + 10
						: (before.order + after.order) / 2;
			if (task.stage !== stage || order !== task.order) {
				void dropAction.move(tree, { task: task.id, stage, order });
			}
		}
		resetDrag();
	};

	return (
		<DndContext
			onDragCancel={() => finishDrag(null)}
			onDragEnd={(event: DragEndEvent) => finishDrag(event.active.id as TaskId)}
			onDragMove={moveDrag}
			onDragStart={startDrag}
			sensors={sensors}
		>
			<div className={styles.boardWrap} data-tasks-board="">
				<div className={styles.board} data-tasks-view="kanban" ref={boardRef}>
					<LayoutGroup>
						{LANE_PAIRS.map((pair) => (
							<div className={styles.lanePair} key={pair[0]}>
								{pair.map((stage) => {
									const rows = columns[stage]
										.map((id) => byId.get(id))
										.filter((task): task is Task => task !== undefined);
									return (
										<Lane count={rows.length} key={stage} over={over === stage} stage={stage}>
											{rows.map((task) => (
												<TaskCard
													animateLayout={dragging !== null}
													dragging={dragging === task.id}
													key={task.id}
													numbers={numbers}
													onOpen={onOpen}
													onSelect={onSelect}
													plain={plain}
													readOnly={readOnly}
													selected={selected === task.id}
													task={task}
													tasks={tasks}
													tree={tree}
												/>
											))}
										</Lane>
									);
								})}
							</div>
						))}
					</LayoutGroup>
				</div>
				{dropAction.error === undefined ? null : <ErrorLine text={dropAction.error} />}
			</div>
			<DragOverlay dropAnimation={null}>
				{dragged === undefined ? null : (
					<div
						className={styles.dragOverlay}
						data-tasks-drag-overlay=""
						style={{ width: overlayWidth ?? undefined }}
					>
						<TaskCardView
							animateLayout={false}
							dragging={false}
							numbers={numbers}
							onOpen={() => {}}
							overlay
							plain={plain}
							readOnly
							selected={false}
							task={dragged}
							tasks={tasks}
							tree={tree}
						/>
					</div>
				)}
			</DragOverlay>
		</DndContext>
	);
}

function Lane({
	stage,
	over,
	count,
	children,
}: {
	readonly stage: TaskStage;
	readonly over: boolean;
	readonly count: number;
	readonly children: React.ReactNode;
}) {
	const { t } = useMessages(messages);
	const { setNodeRef } = useDroppable({ id: stage });
	return (
		<section
			className={over ? `${styles.lane} ${styles.laneOver}` : styles.lane}
			data-drop-over={over ? "" : undefined}
			data-lane={stage}
			ref={setNodeRef}
		>
			<h3 className={styles.laneHead} data-lane-count={count}>
				<StageGlyph stage={stage} />
				<span>{stageLabel(stage, t)}</span>
				<span className={styles.laneCount} data-tasks-lane-count="">
					{count}
				</span>
			</h3>
			{children}
		</section>
	);
}

function useBoardMove(plain: BoardPlain) {
	const action = useAction(plain);
	return {
		pending: action.pending,
		error: action.error,
		move: (tree: TaskTree, input: { readonly task: TaskId; readonly stage?: TaskStage; readonly order?: number }) => {
			const command = {
				kind: "move",
				commandId: uuidv7() as CommandId,
				tree: tree.id,
				expectedRevision: tree.revision,
				...input,
			} as Command;
			return action.run((ctx) => plain.execute({ command }, ctx));
		},
	};
}

type TaskCardProps = {
	readonly tree: TaskTree;
	readonly task: Task;
	readonly tasks: readonly Task[];
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly plain: BoardPlain;
	readonly readOnly: boolean;
	readonly selected: boolean;
	readonly onSelect?: (task: TaskId) => void;
	readonly onOpen: (task: TaskId) => void;
	readonly dragging: boolean;
	readonly animateLayout: boolean;
};

const PRIORITY_LABEL = {
	low: "priorityLow",
	normal: "priorityNormal",
	high: "priorityHigh",
} as const;

function PriorityDot({ priority }: { readonly priority: Task["priority"] }) {
	const { t } = useMessages(messages);
	const label = t(PRIORITY_LABEL[priority]);
	return (
		<Tooltip.Root disableHoverablePopup>
			<Tooltip.Trigger
				delay={0}
				render={
					<span
						aria-label={label}
						className={styles.cardPriority}
						data-badge={priority}
						data-priority-dot={priority}
						role="img"
					/>
				}
			/>
			<Tooltip.Portal>
				<Tooltip.Positioner side="top">
					<Tooltip.Popup data-tasks-priority-tip="" role="tooltip">
						{label}
					</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

type CardDrag = {
	readonly ref: (element: HTMLElement | null) => void;
	readonly attributes: ReturnType<typeof useDraggable>["attributes"];
	readonly listeners: ReturnType<typeof useDraggable>["listeners"];
};

function TaskCard(props: TaskCardProps & { readonly overlay?: false }) {
	const { setNodeRef, attributes, listeners } = useDraggable({
		id: props.task.id,
		disabled: props.readOnly || props.task.archived,
	});
	return <TaskCardView {...props} drag={{ ref: setNodeRef, attributes, listeners }} />;
}

function TaskCardView({
	tree,
	task,
	tasks,
	numbers,
	plain,
	readOnly,
	selected,
	onSelect,
	onOpen,
	dragging,
	animateLayout,
	drag,
	overlay = false,
}: TaskCardProps & { readonly drag?: CardDrag; readonly overlay?: boolean }) {
	const { t } = useMessages(messages);
	const action = useAction(plain);
	const number = numbers.get(task.id) ?? 0;
	const lane = tasks.filter((candidate) => candidate.stage === task.stage && !candidate.archived).sort(byOrder);
	const index = lane.findIndex((candidate) => candidate.id === task.id);
	const stageIndex = STAGES.indexOf(task.stage);
	const previousStage = stageIndex > 0 ? STAGES[stageIndex - 1] : undefined;
	const nextStage = stageIndex >= 0 && stageIndex < STAGES.length - 1 ? STAGES[stageIndex + 1] : undefined;
	const runMove = (input: { readonly stage?: TaskStage; readonly order?: number }) => {
		if (readOnly) return;
		const command = {
			kind: "move",
			commandId: uuidv7() as CommandId,
			tree: tree.id,
			expectedRevision: tree.revision,
			task: task.id,
			...input,
		} as Command;
		void action.run((ctx) => plain.execute({ command }, ctx));
	};
	const moveUp = () => {
		if (readOnly || index <= 0) return;
		const previous = lane[index - 1]!;
		const before = lane[index - 2];
		const order = before === undefined ? previous.order - 10 : (before.order + previous.order) / 2;
		if (order === task.order) return;
		runMove({ order });
	};
	const moveDown = () => {
		if (readOnly || index < 0 || index >= lane.length - 1) return;
		const next = lane[index + 1]!;
		const after = lane[index + 2];
		runMove({ order: after === undefined ? next.order + 10 : (next.order + after.order) / 2 });
	};
	const stepsDone = task.steps.filter((step) => step.done).length;
	const duration = taskDuration(task, t);
	const openCard = () => {
		onSelect?.(task.id);
		onOpen(task.id);
	};
	const isWorking =
		!overlay && !readOnly && !task.archived && task.stage === "in_progress" && task.execution === "normal";
	const motionProps = animateLayout
		? { layout: "position" as const, transition: { duration: 0.18, ease: "easeOut" as const } }
		: {};
	return (
		<motion.article
			{...motionProps}
			aria-hidden={overlay ? true : undefined}
			inert={overlay ? true : undefined}
			ref={drag?.ref}
			{...drag?.attributes}
			{...drag?.listeners}
			className={[
				styles.card,
				task.priority === "high" ? styles.cardHigh : "",
				selected ? styles.cardSelected : "",
				dragging ? styles.cardDragging : "",
				overlay ? styles.cardOverlay : "",
			]
				.filter(Boolean)
				.join(" ")}
			data-priority={overlay ? undefined : task.priority}
			data-selected={overlay ? undefined : selected ? "true" : undefined}
			data-task-id={overlay ? undefined : task.id}
			data-tasks-card-placeholder={overlay ? undefined : dragging ? "" : undefined}
			data-task-stage={task.stage}
			data-working={isWorking ? "" : undefined}
			data-tasks-kanban-card={overlay ? undefined : ""}
			onClick={(event) => {
				if (overlay) return;
				if ((event.target as HTMLElement).closest("button,a,input,textarea,select") !== null) return;
				openCard();
			}}
		>
			{isWorking ? (
				<svg aria-hidden="true" className={styles.cardWorkingSvg} data-tasks-card-working-beam="" focusable="false">
					<rect className={styles.cardWorkingHalo} height="100%" pathLength={100} width="100%" x="0" y="0" />
					<rect className={styles.cardWorkingTail} height="100%" pathLength={100} width="100%" x="0" y="0" />
					<rect className={styles.cardWorkingCore} height="100%" pathLength={100} width="100%" x="0" y="0" />
					<rect className={styles.cardWorkingHead} height="100%" pathLength={100} width="100%" x="0" y="0" />
				</svg>
			) : null}
			<div className={styles.cardTop} data-tasks-card-meta="">
				<span className={styles.meta}>{numberText(number)}</span>
				<span className={styles.grow} />
				{task.stage === "done" ? (
					<span aria-label={stageLabel("done", t)} className={styles.cardDone} data-tasks-card-done="" role="img">
						<CheckIcon aria-hidden="true" className={styles.inlineIcon} />
					</span>
				) : duration === undefined ? null : (
					<span className={styles.meta}>
						<HistoryIcon aria-hidden="true" className={styles.inlineIcon} /> {duration}
					</span>
				)}
			</div>
			<div className={styles.cardTitleRow}>
				<Button
					aria-label={task.title}
					className={styles.cardTitle}
					density="compact"
					hierarchy="tertiary"
					onClick={openCard}
					type="button"
				>
					{task.title}
				</Button>
			</div>
			{task.note === "" ? null : (
				<p className={styles.cardNote} data-tasks-card-note="">
					{task.note}
				</p>
			)}
			<div className={styles.cardFoot}>
				<div className={styles.cardSignals}>
					{task.execution === "blocked" ? (
						<span className={`${styles.cardSignal} ${styles.badgeNegative}`} data-badge="blocked">
							{t("blockedBadge")}
						</span>
					) : null}
					{task.execution === "paused" ? (
						<span className={`${styles.cardSignal} ${styles.badgeWarning}`} data-badge="paused">
							{t("pausedBadge")}
						</span>
					) : null}
					<PriorityDot priority={task.priority} />
					{task.requiresReview ? <ReviewMark /> : null}
					{task.owner === "" ? null : (
						<small className={styles.cardOwner} data-tasks-card-owner="">
							{task.owner}
						</small>
					)}
				</div>
				<div className={styles.cardStats}>
					{task.steps.length > 0 ? (
						<span
							className={
								stepsDone === task.steps.length
									? `${styles.cardMetric} ${styles.cardMetricDone}`
									: styles.cardMetric
							}
							data-tasks-card-steps=""
							title={t("stepsCount", stepsDone, task.steps.length)}
						>
							<CheckIcon aria-hidden="true" className={styles.inlineIcon} />
							<span>{t("stepRatio", stepsDone, task.steps.length)}</span>
						</span>
					) : null}
					{task.evidence.length > 0 ? (
						<span
							className={styles.cardMetric}
							data-tasks-card-evidence=""
							title={t("evidenceCount", task.evidence.length)}
						>
							<DescriptionIcon aria-hidden="true" className={styles.inlineIcon} />
							<span>{task.evidence.length}</span>
						</span>
					) : null}
				</div>
				<div className={styles.cardActions} data-tasks-card-actions="">
					<IconButton
						aria-label={`${t("movePrev")}: ${task.title}`}
						density="compact"
						disabled={readOnly || task.archived || previousStage === undefined || action.pending}
						hierarchy="tertiary"
						onClick={() => previousStage !== undefined && runMove({ stage: previousStage })}
					>
						<ChevronLeftIcon />
					</IconButton>
					<IconButton
						aria-label={`${t("moveNext")}: ${task.title}`}
						density="compact"
						disabled={readOnly || task.archived || nextStage === undefined || action.pending}
						hierarchy="tertiary"
						onClick={() => nextStage !== undefined && runMove({ stage: nextStage })}
					>
						<ChevronRightIcon />
					</IconButton>
					<IconButton
						aria-label={`${t("moveUp")}: ${task.title}`}
						density="compact"
						disabled={readOnly || task.archived || index <= 0 || action.pending}
						hierarchy="tertiary"
						onClick={moveUp}
					>
						<ArrowUpwardIcon />
					</IconButton>
					<IconButton
						aria-label={`${t("moveDown")}: ${task.title}`}
						density="compact"
						disabled={readOnly || task.archived || index < 0 || index >= lane.length - 1 || action.pending}
						hierarchy="tertiary"
						onClick={moveDown}
					>
						<ArrowDownwardIcon />
					</IconButton>
				</div>
			</div>
			{action.error === undefined ? null : (
				<div className={styles.cardError}>
					<ErrorLine text={action.error} />
				</div>
			)}
		</motion.article>
	);
}

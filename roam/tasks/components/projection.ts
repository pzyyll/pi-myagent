// Shared projections for the tasks page: task numbers, filters, the tree's ordered rows and the board/list orders.
// Local to the page: search, view selection, filters and folded nodes live in the panel's state and never change the
// tree's stored state or the progress denominator.

import type { Held } from "@earendil-works/pi-roam/v1/web";
import type { Task, TaskEvent, TaskId, TaskPriority, TaskStage, TaskTree, TasksBoard } from "../contract.ts";

/** The board's plain API snapshot the panel passes to its parts for `useAction`. */
export type BoardPlain = Held<typeof TasksBoard, ["snapshot"]>["plain"];

/** The `t` of this plugin's messages, as the components have it. */
export type Translator = (key: any, ...args: any[]) => string;

/** A task's filters as the panel keeps them locally. */
export type TaskFilter = {
	readonly search: string;
	readonly stage: "all" | "open" | TaskStage | "archived";
	readonly owner: string;
	readonly priority: "" | TaskPriority;
};

export const NO_FILTER: TaskFilter = { search: "", stage: "all", owner: "", priority: "" };

/** A task's stable display number: its place in the tree's task list (tasks are archived, never deleted). */
export function taskNumbers(tree: Pick<TaskTree, "tasks">): ReadonlyMap<TaskId, number> {
	const numbers = new Map<TaskId, number>();
	tree.tasks.forEach((task, index) => numbers.set(task.id, index + 1));
	return numbers;
}

/** The task's siblings and roots order: by `order`, then creation, then id. */
export function byOrder(a: Task, b: Task): number {
	return a.order - b.order || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Done cards on the Kanban: newest completion first. Other lanes keep sibling order. */
export function byLane(a: Task, b: Task): number {
	if (a.stage === "done" && b.stage === "done") return b.updatedAt - a.updatedAt || byOrder(a, b);
	return byOrder(a, b);
}

/** Number text as the page shows it: `#01`. */
export function numberText(value: number): string {
	return `#${String(value).padStart(2, "0")}`;
}

/** Whether `task` passes the local filters; archived tasks show only under the archived stage filter. */
export function matchesFilter(task: Task, filter: TaskFilter, number: number): boolean {
	if (filter.stage === "archived" ? !task.archived : task.archived) return false;
	if (filter.stage === "open") {
		if (task.stage === "done") return false;
	} else if (filter.stage !== "all" && filter.stage !== "archived" && task.stage !== filter.stage) return false;
	if (filter.owner !== "" && task.owner !== filter.owner) return false;
	if (filter.priority !== "" && task.priority !== filter.priority) return false;
	const needle = filter.search.trim().toLowerCase();
	if (needle === "") return true;
	const haystack = [
		task.title,
		task.note,
		task.owner,
		...task.steps.map((step) => step.title),
		numberText(number),
		`#${number}`,
	]
		.join("\n")
		.toLowerCase();
	return haystack.includes(needle);
}

/** Tasks matching `filter`, in `tree.tasks` order. Filters never change the stored tree or the progress measure. */
export function filterTasks(tree: TaskTree, filter: TaskFilter): Task[] {
	const numbers = taskNumbers(tree);
	return tree.tasks.filter((task) => matchesFilter(task, filter, numbers.get(task.id) ?? 0));
}

/** Every distinct non-empty owner in the tree, sorted, for the owner filter. */
export function ownersOf(tree: TaskTree): string[] {
	return [...new Set(tree.tasks.map((task) => task.owner).filter((owner) => owner !== ""))].sort((a, b) =>
		a.localeCompare(b),
	);
}

/** Tasks of one stage among `tasks`, in sibling/order order. */
export function inStage(tasks: readonly Task[], stage: TaskStage | "archived"): Task[] {
	return tasks
		.filter((task) => (stage === "archived" ? task.archived : !task.archived && task.stage === stage))
		.sort(byOrder);
}

/** Children of `parentId` among `tasks`, ordered; `null`: the roots. */
export function childrenAmong(tasks: readonly Task[], parentId: TaskId | null): Task[] {
	return tasks.filter((task) => task.parentId === parentId).sort(byOrder);
}

/** The tree's activity events, newest first, filtered by the local search and task filters. */
export function filterEvents(
	tree: Pick<TaskTree, "tasks" | "events">,
	filter: TaskFilter,
	numbers: ReadonlyMap<TaskId, number>,
): TaskEvent[] {
	const needle = filter.search.trim().toLowerCase();
	const taskFilterActive = filter.stage !== "all" || filter.owner !== "" || filter.priority !== "";
	return [...tree.events].reverse().filter((event) => {
		const task = event.task === undefined ? undefined : tree.tasks.find((candidate) => candidate.id === event.task);
		if (needle !== "") {
			const haystack = [task?.title ?? "", task?.note ?? "", event.text ?? ""].join("\n").toLowerCase();
			if (!haystack.includes(needle)) return false;
		}
		if (!taskFilterActive) return true;
		if (task === undefined) return false;
		return matchesFilter(task, filter, numbers.get(task.id) ?? 0);
	});
}

/** A stage's label in the reader's language. */
export function stageLabel(stage: TaskStage, t: Translator): string {
	switch (stage) {
		case "todo":
			return t("stageTodo");
		case "in_progress":
			return t("stageInProgress");
		case "review":
			return t("stageReview");
		case "done":
			return t("stageDone");
	}
}

/** A priority's label in the reader's language. */
export function priorityLabel(priority: TaskPriority, t: Translator): string {
	switch (priority) {
		case "low":
			return t("priorityLow");
		case "normal":
			return t("priorityNormal");
		case "high":
			return t("priorityHigh");
	}
}

function fieldLabel(field: string, t: Translator): string {
	switch (field) {
		case "title":
			return t("fieldTitleName");
		case "note":
			return t("fieldNoteName");
		case "owner":
			return t("fieldOwnerName");
		case "weight":
			return t("fieldWeightName");
		case "priority":
			return t("fieldPriorityName");
		case "stage":
			return t("fieldStageName");
		case "blockReason":
			return t("fieldBlockReasonName");
		case "steps":
			return t("fieldStepsName");
		case "evidence":
			return t("fieldEvidenceName");
		case "result":
			return t("fieldResultName");
		case "requiresReview":
			return t("fieldRequiresReviewName");
		default:
			return t("fieldSettingsName");
	}
}

/** The task's active board time formatted cleanly (`8h 57m`, `57m`, `45s`), or undefined when under 1s. */
export function taskDuration(task: Task, t: Translator): string | undefined {
	const ms = task.activeMs + (task.activeSince === null ? 0 : Math.max(0, Date.now() - task.activeSince));
	if (ms < 1000) return undefined;
	const seconds = Math.floor(ms / 1000);
	if (seconds < 60) return t("activeSeconds", seconds);
	const totalMinutes = Math.floor(seconds / 60);
	if (totalMinutes < 60) return t("activeMinutes", totalMinutes);
	return t("activeHours", Math.floor(totalMinutes / 60), totalMinutes % 60);
}

/** Stale-update elapsed duration (`45 min`, `2h 51m`). */
export function formatElapsed(minutes: number, t: Translator): string {
	if (minutes < 60) return t("elapsedMinutes", minutes);
	return t("elapsedHours", Math.floor(minutes / 60), minutes % 60);
}

/** The detail line of one activity event (the title is the task's title beside it). */
export function eventDetail(event: TaskEvent, t: Translator): string {
	switch (event.kind) {
		case "create":
			return t("activityCreate", stageLabel(event.to ?? "todo", t));
		case "update":
			return t("activityUpdate", (event.fields ?? []).map((field) => fieldLabel(field, t)).join(", "));
		case "stage":
			return t("activityStage", stageLabel(event.from ?? "todo", t), stageLabel(event.to ?? "todo", t));
		case "order":
			return t("activityOrder");
		case "archive":
			return t("activityArchive");
		case "restore":
			return t("activityRestore");
		case "comment":
			return t("activityComment", event.text ?? "");
		case "delivery":
			return (event.fields ?? []).includes("sent") ? t("activityDeliverySent") : t("activityDeliveryFailed");
		case "request":
		case "acknowledge":
		case "reject": {
			const action = event.text === "resume" ? t("actionResume") : t("actionPause");
			return event.kind === "request"
				? t("activityRequest", action)
				: event.kind === "acknowledge"
					? t("activityAcknowledge", action)
					: t("activityReject", action);
		}
		case "settings":
			return t("eventSettings");
	}
}

/** One event's line in Activity and in the task's history, in the reader's language. */
export function eventSummary(
	event: TaskEvent,
	tree: Pick<TaskTree, "tasks">,
	numbers: ReadonlyMap<TaskId, number>,
	t: Translator,
): string {
	const task = event.task === undefined ? undefined : tree.tasks.find((candidate) => candidate.id === event.task);
	const label = task === undefined ? t("scopeTree") : `${numberText(numbers.get(task.id) ?? 0)} ${task.title}`;
	switch (event.kind) {
		case "create":
			return t("eventCreate", label, stageLabel(event.to ?? "todo", t));
		case "update":
			return t("eventUpdate", label, (event.fields ?? []).map((field) => fieldLabel(field, t)).join(", "));
		case "stage":
			return t("eventStage", label, stageLabel(event.from ?? "todo", t), stageLabel(event.to ?? "todo", t));
		case "order":
			return t("eventOrder", label);
		case "archive":
			return t("eventArchive", label);
		case "restore":
			return t("eventRestore", label);
		case "comment":
			return t("eventComment", label);
		case "delivery":
			return (event.fields ?? []).includes("sent") ? t("eventDeliverySent", label) : t("eventDeliveryFailed", label);
		case "request":
		case "acknowledge":
		case "reject": {
			const action = event.text === "resume" ? t("actionResume") : t("actionPause");
			const scope = task === undefined ? t("scopeTree") : label;
			const line =
				event.kind === "request"
					? t("eventRequest", action, scope)
					: event.kind === "acknowledge"
						? t("eventAcknowledge", action, scope)
						: t("eventReject", action, scope);
			return event.text !== undefined && event.kind === "reject" ? `${line} (${event.text})` : line;
		}
		case "settings":
			return t("eventSettings");
	}
}

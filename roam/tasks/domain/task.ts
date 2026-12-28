// The task tree's shapes and rules: ids, parent links, sibling order, weight, priority, stage, execution state, owner
// and steps. Data only (the schemas every host reads) plus the checks the store and the progress maths share.

import {
	arr,
	bool,
	type Brand,
	EpochMs as EpochMsSchema,
	int,
	nul,
	num,
	obj,
	oneOf,
	opt,
	str,
	type Static,
	union,
} from "@earendil-works/pi-roam/v1";

/** A task's id, minted by the server (a UUIDv7). Stable for the task's whole life. */
export type TaskId = Brand<string, "myroam.tasks.task">;
export const TaskId = str<TaskId>({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });

/** A step's id (real child ids, never checkbox text). */
export type StepId = Brand<string, "myroam.tasks.step">;
export const StepId = str<StepId>({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });

/** A task tree's id inside one session. */
export type TreeId = Brand<string, "myroam.tasks.tree">;
export const TreeId = str<TreeId>({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });

/** An event's id. */
export type EventId = Brand<string, "myroam.tasks.event">;
export const EventId = str<EventId>({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });

/** A comment's id. */
export type CommentId = Brand<string, "myroam.tasks.comment">;
export const CommentId = str<CommentId>({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });

/** A control request's id. */
export type RequestId = Brand<string, "myroam.tasks.request">;
export const RequestId = str<RequestId>({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });

/** A command's id: the idempotency key a caller mints for one write. */
export type CommandId = Brand<string, "myroam.tasks.command">;
export const CommandId = str<CommandId>({ min: 1, max: 80, pattern: "^[A-Za-z0-9_.:-]+$" });

export const WEIGHT_MIN = 1;
export const WEIGHT_MAX = 100;
export const DEFAULT_WEIGHT = 1;

export const TITLE_MAX = 120;
export const NOTE_MAX = 1500;
export const OWNER_MAX = 40;
export const BLOCK_REASON_MAX = 180;
export const STEP_TITLE_MAX = 200;
export const STEPS_MAX = 100;
export const EVIDENCE_MAX = 500;
export const EVIDENCE_COUNT_MAX = 20;
export const RESULT_MAX = 2000;
export const COMMENT_MAX = 1500;
export const TREE_TITLE_MAX = 200;
export const REQUEST_NOTE_MAX = 300;

export const TASKS_MAX = 1000;
export const EVENTS_MAX = 2000;
export const COMMENTS_MAX = 2000;
export const REQUESTS_MAX = 500;
export const RECEIPTS_MAX = 200;
export const TASK_LIMITS = {
	tasks: TASKS_MAX,
	events: EVENTS_MAX,
	comments: COMMENTS_MAX,
	requests: REQUESTS_MAX,
	receipts: RECEIPTS_MAX,
} as const;

export const REMINDER_INTERVAL_MIN = 1;
export const REMINDER_INTERVAL_MAX = 1000;
export const REMINDER_INTERVAL_DEFAULT = 24;

/** The one active tree a session starts with ("Start with one active tree"). */
export const DEFAULT_TREE: TreeId = "main" as TreeId;
export const DEFAULT_TREE_TITLE = "Goal";

/** Stages; the order is the board's and the list's order. */
export const TaskStage = oneOf("todo", "in_progress", "review", "done");
export type TaskStage = Static<typeof TaskStage>;
/** The stage names and meanings shown in Agent tool inputs. */
export const TASK_STAGE_DESCRIPTION =
	"Task workflow stage. Valid values: todo (not started), in_progress (being worked on), review (waiting for human review), done (completed). pending is not a stage.";
export const STAGES: readonly TaskStage[] = ["todo", "in_progress", "review", "done"];

/** Execution: normal, paused (acknowledged pause request) or blocked (with a reason). */
export const ExecutionState = oneOf("normal", "paused", "blocked");
export type ExecutionState = Static<typeof ExecutionState>;

export const TaskPriority = oneOf("low", "normal", "high");
export type TaskPriority = Static<typeof TaskPriority>;
export const PRIORITIES: readonly TaskPriority[] = ["low", "normal", "high"];

export const PlanningMode = oneOf("auto", "always");
export type PlanningMode = Static<typeof PlanningMode>;
export const DEFAULT_PLANNING: PlanningMode = "auto";

/**
 * How the task tools are offered to the agents: directly to the model, or behind code mode. With `codemode`, the
 * harness falls back to direct tools while code mode is off for the session, so the plan never disappears.
 */
export const TaskToolMode = oneOf("direct", "codemode");
export type TaskToolMode = Static<typeof TaskToolMode>;
export const TOOL_MODES: readonly TaskToolMode[] = ["direct", "codemode"];
export const DEFAULT_TOOL_MODE: TaskToolMode = "direct";

/** How an autonomous goal completion claim is verified: by agent self-check or a separate tool-free model call. */
export const VerificationMode = oneOf("self", "independent");
export type VerificationMode = Static<typeof VerificationMode>;
export const DEFAULT_VERIFICATION: VerificationMode = "self";

/** Stable provider thing ID and model ID for independent verification (never credentials or display names). */
export const ReviewerRef = obj({
	provider: str({ min: 1, max: 120 }),
	model: str({ min: 1, max: 200 }),
});
export type ReviewerRef = Static<typeof ReviewerRef>;

/** Who wrote an event, a comment or a request. The server fills it from the caller's principal, never from input. */
export const Actor = obj({ kind: oneOf("person", "agent", "plugin"), name: str({ max: 120 }) });
export type Actor = Static<typeof Actor>;

/** A step of a task: a real id, its title and whether it is done. */
export const TaskStep = obj({
	id: StepId,
	title: str({ min: 1, max: STEP_TITLE_MAX }),
	done: bool(),
});
export type TaskStep = Static<typeof TaskStep>;

/** One task of the tree. */
export const Task = obj({
	id: TaskId,
	parentId: union([TaskId, nul()]),
	order: num(),
	title: str({ min: 1, max: TITLE_MAX }),
	note: str({ max: NOTE_MAX }),
	owner: str({ max: OWNER_MAX }),
	weight: int({ min: WEIGHT_MIN, max: WEIGHT_MAX }),
	priority: TaskPriority,
	stage: TaskStage,
	execution: ExecutionState,
	blockReason: union([str({ max: BLOCK_REASON_MAX }), nul()]),
	requiresReview: bool(),
	steps: arr(TaskStep, { max: STEPS_MAX }),
	evidence: arr(str({ min: 1, max: EVIDENCE_MAX }), { max: EVIDENCE_COUNT_MAX }),
	result: str({ max: RESULT_MAX }),
	archived: bool(),
	createdAt: EpochMsSchema,
	updatedAt: EpochMsSchema,
	/** Active board time accumulated while the task ran (`in_progress`, normal, not archived). */
	activeMs: num({ min: 0 }),
	/** Since when the active timer runs; null while it does not. */
	activeSince: union([EpochMsSchema, nul()]),
});
export type Task = Static<typeof Task>;

export const TaskSettings = obj({
	planning: PlanningMode,
	reminderInterval: int({ min: REMINDER_INTERVAL_MIN, max: REMINDER_INTERVAL_MAX }),
	toolMode: TaskToolMode,
	verification: VerificationMode,
	reviewer: opt(ReviewerRef),
});
export type TaskSettings = Static<typeof TaskSettings>;

export function defaultSettings(): TaskSettings {
	return {
		planning: DEFAULT_PLANNING,
		reminderInterval: REMINDER_INTERVAL_DEFAULT,
		toolMode: DEFAULT_TOOL_MODE,
		verification: DEFAULT_VERIFICATION,
	};
}

/** Where a comment went: board only, being sent, sent to the session's agent, or failed. */
export const DeliveryStatus = oneOf("board", "pending", "sent", "failed");
export type DeliveryStatus = Static<typeof DeliveryStatus>;

/** Why an explicit send failed. */
export const DeliveryFailure = oneOf("forbidden", "unavailable", "failed");
export type DeliveryFailure = Static<typeof DeliveryFailure>;

export const TaskComment = obj({
	id: CommentId,
	task: TaskId,
	at: EpochMsSchema,
	actor: Actor,
	text: str({ min: 1, max: COMMENT_MAX }),
	delivery: DeliveryStatus,
	failure: opt(DeliveryFailure),
});
export type TaskComment = Static<typeof TaskComment>;

export const RequestAction = oneOf("pause", "resume", "start", "auto-on", "auto-off");
export type RequestAction = Static<typeof RequestAction>;

export const RequestStatus = oneOf("pending", "acknowledged", "rejected", "superseded");
export type RequestStatus = Static<typeof RequestStatus>;

/** A control request's scope: one task, or the whole tree (no `task`). */
export const ControlScope = obj({ task: opt(TaskId) });
export type ControlScope = Static<typeof ControlScope>;

export const ControlRequest = obj({
	id: RequestId,
	action: RequestAction,
	scope: ControlScope,
	status: RequestStatus,
	requestedBy: Actor,
	person: opt(str({ min: 1, max: 120 })),
	requestedAt: EpochMsSchema,
	decidedBy: opt(Actor),
	decidedAt: opt(EpochMsSchema),
	note: opt(str({ max: REQUEST_NOTE_MAX })),
});
export type ControlRequest = Static<typeof ControlRequest>;

/** Why a tree or command was refused. */
export type TaskErrorReason = "invalid" | "stale" | "forbidden" | "not-found";

/** A domain refusal with its message key; the server turns it into a Chord error. */
export class TaskError extends Error {
	readonly reason: TaskErrorReason;
	readonly key: string;

	constructor(reason: TaskErrorReason, key: string, message: string) {
		super(message);
		this.name = "TaskError";
		this.reason = reason;
		this.key = key;
	}
}

export function fail(reason: TaskErrorReason, key: string, message: string): never {
	throw new TaskError(reason, key, message);
}

/** A task's weight with the default applied; invalid weights throw. */
export function weightOf(task: Pick<Task, "weight">): number {
	const weight = (task as { readonly weight?: number }).weight ?? DEFAULT_WEIGHT;
	if (typeof weight !== "number" || !Number.isInteger(weight) || weight < WEIGHT_MIN || weight > WEIGHT_MAX) {
		fail("invalid", "invalidWeight", `myroam.tasks: weight ${String(weight)} is not an integer from 1 to 100`);
	}
	return weight;
}

/**
 * Checks a task list's structure: unique ids, valid weights, every parent present, no cycles. Returns the tasks by id.
 * Callers throw `TaskError` with the message key of the rule broken.
 */
export function indexTasks(tasks: readonly Task[]): ReadonlyMap<TaskId, Task> {
	const byId = new Map<TaskId, Task>();
	for (const task of tasks) {
		if (byId.has(task.id)) fail("invalid", "duplicateId", `myroam.tasks: duplicate task id ${task.id}`);
		weightOf(task);
		byId.set(task.id, task);
	}
	for (const task of tasks) {
		if (task.parentId === null) continue;
		if (!byId.has(task.parentId))
			fail("invalid", "missingParent", `myroam.tasks: task ${task.id} names missing parent ${task.parentId}`);
		const seen = new Set<TaskId>([task.id]);
		let current: TaskId | null = task.parentId;
		while (current !== null) {
			if (seen.has(current)) fail("invalid", "cycle", `myroam.tasks: task ${task.id} is in a parent cycle`);
			seen.add(current);
			current = byId.get(current)?.parentId ?? null;
		}
	}
	return byId;
}

/** A task's direct children, ordered by sibling order then id. */
export function childrenOf(tasks: readonly Task[], parentId: TaskId | null): Task[] {
	return tasks
		.filter((task) => task.parentId === parentId)
		.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Whether `task` is a descendant of `ancestor` (walking parents). */
export function isDescendantOf(byId: ReadonlyMap<TaskId, Task>, task: TaskId, ancestor: TaskId): boolean {
	let current: TaskId | null = byId.get(task)?.parentId ?? null;
	while (current !== null) {
		if (current === ancestor) return true;
		current = byId.get(current)?.parentId ?? null;
	}
	return false;
}

/** Non-archived tasks that have earned a person's review: `requiresReview` and sitting in the `review` stage. */
export function pendingReviewCount(tasks: readonly Task[]): number {
	return tasks.filter((task) => !task.archived && task.requiresReview && task.stage === "review").length;
}

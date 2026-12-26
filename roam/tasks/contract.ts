// The plugin's public contract: the task tree's schema, its commands, the read model the page and the worker share,
// the `TasksBoard` remote contract and the transcript entry kind a sent comment is placed as. Data and pure read
// helpers only; every host imports it.

import {
	arr,
	bool,
	int,
	editor,
	type IdOf,
	lit,
	map,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId as SessionIdSchema,
	str,
	type SessionId,
	type Static,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { EpochMs as EpochMsSchema } from "@earendil-works/pi-roam/v1";
import { TaskEvent as TaskEventSchema } from "./domain/events.ts";
import {
	type CommentId,
	CommentId as CommentIdSchema,
	ControlRequest,
	DEFAULT_TREE,
	DEFAULT_TREE_TITLE,
	PlanningMode as PlanningModeSchema,
	REMINDER_INTERVAL_MAX,
	REMINDER_INTERVAL_MIN,
	RequestId as RequestIdSchema,
	StepId as StepIdSchema,
	type TaskId,
	TaskId as TaskIdSchema,
	Task as TaskSchema,
	TaskComment as TaskCommentSchema,
	TaskPriority as TaskPrioritySchema,
	TaskSettings,
	TaskStage as TaskStageSchema,
	TaskToolMode,
	TASK_LIMITS,
	type TreeId,
	TreeId as TreeIdSchema,
	CommandId as CommandIdSchema,
} from "./domain/task.ts";
import { MyAgent } from "../my-agent-setting/contract.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";

export * from "./domain/task.ts";
export * from "./domain/events.ts";

/** What a command answered, kept on its receipt so a retry answers the same: the created tasks, the updated task... */
export const CreatedTask = obj({
	task: TaskIdSchema,
	key: opt(str({ min: 1, max: 64 })),
});
export type CreatedTask = Static<typeof CreatedTask>;

export const CommandResult = union([
	obj({ kind: lit("created"), tasks: arr(CreatedTask, { max: 100 }) }),
	obj({ kind: lit("updated"), task: TaskIdSchema }),
	obj({ kind: lit("moved"), task: TaskIdSchema }),
	obj({ kind: lit("commented"), comment: CommentIdSchema }),
	obj({ kind: lit("delivered"), comment: CommentIdSchema, status: oneOf("sent", "failed") }),
	obj({ kind: lit("archived"), task: TaskIdSchema, archived: bool() }),
	obj({ kind: lit("requested"), request: RequestIdSchema, duplicate: opt(bool()) }),
	obj({ kind: lit("decided"), request: RequestIdSchema, status: oneOf("acknowledged", "rejected") }),
	obj({ kind: lit("settings") }),
]);
export type CommandResult = Static<typeof CommandResult>;

/** One accepted command's receipt: its idempotency key, the revision it produced and its result. */
export const CommandReceipt = obj({
	command: CommandIdSchema,
	revision: int({ min: 0 }),
	at: EpochMsSchema,
	result: CommandResult,
});
export type CommandReceipt = Static<typeof CommandReceipt>;

/** One plan's task tree with its events, discussions and control requests. */
export const TaskTree = obj({
	id: TreeIdSchema,
	title: str({ min: 1, max: 200 }),
	revision: int({ min: 0 }),
	tasks: arr(TaskSchema, { max: TASK_LIMITS.tasks }),
	events: arr(TaskEventSchema, { max: TASK_LIMITS.events }),
	comments: arr(TaskCommentSchema, { max: TASK_LIMITS.comments }),
	controlRequests: arr(ControlRequest, { max: TASK_LIMITS.requests }),
	receipts: arr(CommandReceipt, { max: TASK_LIMITS.receipts }),
});
export type TaskTree = Static<typeof TaskTree>;

/** One session's persisted boards: its active tree and every tree by id. */
export const SessionBoard = obj({
	active: TreeIdSchema,
	trees: map(TaskTree),
});
export type SessionBoard = Static<typeof SessionBoard>;

/** One tree's summary in the session snapshot. */
export const TreeSummary = obj({ id: TreeIdSchema, title: str({ max: 200 }) });
export type TreeSummary = Static<typeof TreeSummary>;

/** What the page and the worker read of one session: the active tree and every tree's summary. */
export const TasksSnapshot = obj({
	session: SessionIdSchema,
	active: TreeIdSchema,
	trees: arr(TreeSummary, { max: 100 }),
	tree: TaskTree,
	revision: int({ min: 0 }),
});
export type TasksSnapshot = Static<typeof TasksSnapshot>;

/** A step as a write gives it: an existing step keeps its id; a new one leaves `id` out. */
export const StepInput = obj({
	id: opt(StepIdSchema),
	title: str({ min: 1, max: 200 }),
	done: opt(bool()),
});
export type StepInput = Static<typeof StepInput>;

/** One task as a create batch gives it; `parentKey` names another draft of the same batch. */
export const TaskDraft = obj({
	key: opt(str({ min: 1, max: 64 })),
	parentId: opt(TaskIdSchema),
	parentKey: opt(str({ min: 1, max: 64 })),
	title: str({ min: 1, max: 120 }),
	note: opt(str({ max: 1500 })),
	owner: opt(str({ max: 40 })),
	weight: opt(int({ min: 1, max: 100 })),
	priority: opt(TaskPrioritySchema),
	stage: opt(TaskStageSchema),
	requiresReview: opt(bool()),
	steps: opt(arr(StepInput, { max: 100 })),
	evidence: opt(arr(str({ min: 1, max: 500 }), { max: 20 })),
	result: opt(str({ max: 2000 })),
});
export type TaskDraft = Static<typeof TaskDraft>;

export const CreateCommand = obj({
	kind: lit("create"),
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedRevision: int({ min: 0 }),
	tasks: arr(TaskDraft, { min: 1, max: 100 }),
});
export type CreateCommand = Static<typeof CreateCommand>;

export const UpdateCommand = obj({
	kind: lit("update"),
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedRevision: int({ min: 0 }),
	task: TaskIdSchema,
	title: opt(str({ min: 1, max: 120 })),
	note: opt(str({ max: 1500 })),
	owner: opt(str({ max: 40 })),
	weight: opt(int({ min: 1, max: 100 })),
	priority: opt(TaskPrioritySchema),
	stage: opt(TaskStageSchema),
	requiresReview: opt(bool()),
	blockReason: opt(union([str({ max: 180 }), nul()])),
	steps: opt(arr(StepInput, { max: 100 })),
	evidence: opt(arr(str({ min: 1, max: 500 }), { max: 20 })),
	result: opt(str({ max: 2000 })),
	comment: opt(str({ min: 1, max: 1500 })),
});
export type UpdateCommand = Static<typeof UpdateCommand>;

export const MoveCommand = obj({
	kind: lit("move"),
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedRevision: int({ min: 0 }),
	task: TaskIdSchema,
	stage: opt(TaskStageSchema),
	order: opt(num()),
});
export type MoveCommand = Static<typeof MoveCommand>;

export const ArchiveCommand = obj({
	kind: lit("archive"),
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedRevision: int({ min: 0 }),
	task: TaskIdSchema,
	archived: bool(),
});
export type ArchiveCommand = Static<typeof ArchiveCommand>;

export const CommentCommand = obj({
	kind: lit("comment"),
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedRevision: int({ min: 0 }),
	task: TaskIdSchema,
	text: str({ min: 1, max: 1500 }),
	/** Explicitly send the comment to the session's agent after saving it on the board. */
	deliver: opt(bool()),
});
export type CommentCommand = Static<typeof CommentCommand>;

export const DeliveryCommand = obj({
	kind: lit("delivery"),
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedRevision: int({ min: 0 }),
	comment: CommentIdSchema,
	status: oneOf("sent", "failed"),
	failure: opt(oneOf("forbidden", "unavailable", "failed")),
});
export type DeliveryCommand = Static<typeof DeliveryCommand>;

export const RequestControlCommand = obj({
	kind: lit("request-control"),
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedRevision: int({ min: 0 }),
	action: oneOf("pause", "resume"),
	/** Left out: a request for the whole tree. */
	task: opt(TaskIdSchema),
});
export type RequestControlCommand = Static<typeof RequestControlCommand>;

export const DecideControlCommand = obj({
	kind: lit("decide-control"),
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedRevision: int({ min: 0 }),
	request: RequestIdSchema,
	decision: oneOf("acknowledge", "reject"),
	note: opt(str({ max: 300 })),
});
export type DecideControlCommand = Static<typeof DecideControlCommand>;

/** Every command the page and the worker write through `TasksBoard.execute`. */
export const Command = union([
	CreateCommand,
	UpdateCommand,
	MoveCommand,
	ArchiveCommand,
	CommentCommand,
	DeliveryCommand,
	RequestControlCommand,
	DecideControlCommand,
]);
export type Command = Static<typeof Command>;

/** How an explicit send ended. */
export const DeliveryOutcome = obj({
	status: oneOf("sent", "failed"),
	failure: opt(oneOf("forbidden", "unavailable", "failed")),
});
export type DeliveryOutcome = Static<typeof DeliveryOutcome>;

/** One command's answer: its tree, current revision, result, whether it only repeated an earlier command, and delivery. */
export const CommandOutcome = obj({
	tree: TreeIdSchema,
	revision: int({ min: 0 }),
	result: CommandResult,
	duplicate: opt(bool()),
	delivery: opt(DeliveryOutcome),
});
export type CommandOutcome = Static<typeof CommandOutcome>;

/** What a sent comment's transcript entry carries: the tree, task and comment it belongs to. */
export type TaskCommentEntryData = {
	readonly tree: TreeId;
	readonly task: TaskId;
	readonly comment: CommentId;
	readonly text: string;
};

/** A comment explicitly sent to the session's agent (placed as its own transcript entry kind). */
export const TaskCommentEntry = tasksPlugin.entry<TaskCommentEntryData>("comment");

/** A change of the tasks settings: each field given replaces its own, each left out is kept. */
export const TasksSettingsChange = obj({
	planning: opt(PlanningModeSchema),
	reminderInterval: opt(int({ min: REMINDER_INTERVAL_MIN, max: REMINDER_INTERVAL_MAX })),
	toolMode: opt(TaskToolMode),
});
export type TasksSettingsChange = Static<typeof TasksSettingsChange>;

/**
 * The tasks plugin's global settings thing (kind `myroam.tasks.settings`, seeded once in Pi): the plan's planning
 * guidance, its active-step reminder interval and how its four tools are offered (`planning`, `reminderInterval`,
 * `toolMode`). People at Editor change the values through `configure`; a session's worker reads them.
 */
export const TasksSettingsKind = tasksPlugin.thing("settings", {
	implements: MyAgent,
	version: 1,
	state: {
		planning: PlanningModeSchema,
		reminderInterval: int({ min: REMINDER_INTERVAL_MIN, max: REMINDER_INTERVAL_MAX }),
		toolMode: TaskToolMode,
	},
	methods: {
		/** Changes the fields given in the value's transaction, the others kept. Answers all values then. */
		configure: method(TasksSettingsChange, TaskSettings),
	},
	ticks: {
		read: {
			label: messages.message("settingsTickRead"),
			gives: ["planning", "reminderInterval", "toolMode"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("settingsTickEdit"),
			for: "people",
			gives: ["read", "configure"],
			atLeast: editor,
		},
	},
	input: TasksSettingsChange,
	seed: { name: "Tasks settings", input: {} },
});
export type TasksSettingsId = IdOf<typeof TasksSettingsKind>;
export const TasksSettingsId = str<TasksSettingsId>();

/**
 * A session's task boards: the live snapshot of its active tree and the one command interface both the page and the
 * session's worker write through. People let in on the session, its own worker and the server hold it.
 */
export const TasksBoard = tasksPlugin.remote("board", {
	version: 2,
	params: { session: SessionIdSchema },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { snapshot: TasksSnapshot },
	methods: {
		/** Applies one command; answers its outcome (a repeated command id answers the receipt without a new event). */
		execute: method(obj({ command: Command }), CommandOutcome),
	},
});

/** An empty tree of tree `id`: no tasks, no events. */
export function emptyTree(id: TreeId): TaskTree {
	return {
		id,
		title: DEFAULT_TREE_TITLE,
		revision: 0,
		tasks: [],
		events: [],
		comments: [],
		controlRequests: [],
		receipts: [],
	};
}

/** An empty session board: no stored trees, the default tree id active. */
export function emptyBoard(): SessionBoard {
	return { active: DEFAULT_TREE, trees: {} };
}

/** The snapshot of `session`'s board: its active tree (an empty default until first written) and every tree's summary. */
export function snapshotOf(session: SessionId, board: SessionBoard): TasksSnapshot {
	const active = board.active;
	const tree = board.trees[active] ?? emptyTree(active);
	const trees: TreeSummary[] = Object.values(board.trees)
		.map((stored) => ({ id: stored.id, title: stored.title }))
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	if (!Object.hasOwn(board.trees, active)) trees.push({ id: active, title: tree.title });
	return { session, active, trees, tree, revision: tree.revision };
}

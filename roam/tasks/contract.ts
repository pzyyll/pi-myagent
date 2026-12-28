// The plugin's public contract: the task tree's schema, its commands, the read model the page and the worker share,
// the `TasksBoard` remote contract and the transcript entry kind a sent comment is placed as. Data and pure read
// helpers only; every host imports it.

import {
	arr,
	bool,
	described,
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
import { type EpochMs, EpochMs as EpochMsSchema } from "@earendil-works/pi-roam/v1";
import { TaskEvent as TaskEventSchema } from "./domain/events.ts";
import {
	activeExecutionOf,
	autoMode,
	EXECUTION_RECEIPTS_MAX,
	ExecutionBinding,
	ExecutionCommand,
	ExecutionId,
	ExecutionInitiator,
	ExecutionOutcome,
	ExecutionPhase,
	ExecutionReceipt,
	ExecutionTransition,
	GoalExecution,
} from "./domain/execution.ts";
import { measureTree } from "./domain/progress.ts";
import {
	type CommentId,
	CommentId as CommentIdSchema,
	ControlRequest,
	RequestAction,
	DEFAULT_TREE,
	DEFAULT_TREE_TITLE,
	NOTE_MAX,
	PlanningMode as PlanningModeSchema,
	REMINDER_INTERVAL_MAX,
	REMINDER_INTERVAL_MIN,
	RequestId as RequestIdSchema,
	ReviewerRef,
	StepId as StepIdSchema,
	type TaskId,
	TaskId as TaskIdSchema,
	Task as TaskSchema,
	TaskComment as TaskCommentSchema,
	TaskPriority as TaskPrioritySchema,
	TaskSettings,
	TaskStage as TaskStageSchema,
	TASK_STAGE_DESCRIPTION,
	pendingReviewCount,
	TaskToolMode,
	TASK_LIMITS,
	type TreeId,
	TreeId as TreeIdSchema,
	CommandId as CommandIdSchema,
	VerificationMode,
} from "./domain/task.ts";
import { MyAgent } from "../my-agent-setting/contract.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";

export * from "./domain/task.ts";
export * from "./domain/events.ts";
export * from "./domain/execution.ts";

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

export const GoalDetails = {
	description: opt(str({ max: NOTE_MAX })),
	expectedOutcome: opt(str({ max: NOTE_MAX })),
};
export const GoalPatch = { title: opt(str({ min: 1, max: 200 })), ...GoalDetails };

/** One goal's task tree with its events, discussions and control requests. */
export const TaskTree = obj({
	...GoalDetails,
	auto: opt(bool()),
	goalPaused: opt(bool()),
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

/** One tree's summary in the session snapshot: progress, waiting reviews and last-use time. */
const summaryFields = {
	id: TreeIdSchema,
	title: str({ max: 200 }),
	percent: num({ min: 0, max: 100 }),
	completed: int({ min: 0 }),
	total: int({ min: 0 }),
	waiting: int({ min: 0 }),
	lastUsed: EpochMsSchema,
};
export const TreeSummary = obj(summaryFields);
const goalStatusFields = {
	autonomous: bool(),
	goalPaused: bool(),
	executionPhase: opt(ExecutionPhase),
};
const goalExecutionFields = { ...goalStatusFields, executionReason: opt(str({ max: 400 })) };
const SnapshotSummary = obj({ ...summaryFields, status: opt(obj(goalExecutionFields)) });
export const GoalListSummary = obj({ ...summaryFields, ...goalStatusFields });
export const GoalDetailSummary = obj({ ...summaryFields, ...goalExecutionFields, ...GoalDetails });
export type TreeSummary = Static<typeof TreeSummary>;

const GoalSeed = obj({
	summary: TreeSummary,
	treeRevision: int({ min: 1 }),
	tasks: arr(CreatedTask, { min: 1, max: 100 }),
});
/** How many plan-command receipts one session board keeps (oldest dropped first). */
export const PLAN_RECEIPTS_MAX = 200;

/** Server-verified attribution for an explicit Goal Mode change or autonomous creation (never taken from model args). */
export const AutonomousStart = obj({
	initiator: ExecutionInitiator,
	runTaskId: opt(str({ min: 1, max: 160 })),
	entryId: str({ min: 1, max: 160 }),
	callId: str({ min: 1, max: 200 }),
	conversationKey: opt(str({ min: 1, max: 64 })),
});
export type AutonomousStart = Static<typeof AutonomousStart>;

export const GoalControlAction = oneOf("start", "pause", "resume");

/** One plan command's idempotency receipt: what it asked and the board revision it answered with. */
export const PlanCommandReceipt = obj({
	command: CommandIdSchema,
	revision: int({ min: 0 }),
	at: EpochMsSchema,
	action: oneOf("create", "activate", "update"),
	control: opt(GoalControlAction),
	changes: opt(obj(GoalPatch)),
	seed: opt(GoalSeed),
	seedDigest: opt(str({ max: 64 })),
	tree: TreeIdSchema,
	title: opt(str({ max: 200 })),
	autonomous: opt(bool()),
	executionId: opt(ExecutionId),
	executionPhase: opt(ExecutionPhase),
	entryId: opt(str({ min: 1, max: 160 })),
	callId: opt(str({ min: 1, max: 200 })),
});
export type PlanCommandReceipt = Static<typeof PlanCommandReceipt>;

/** One session's persisted boards: its active tree, every tree by id, board revision, plan use times, receipts, and per-tree executions. */
export const SessionBoard = obj({
	active: TreeIdSchema,
	trees: map(TaskTree),
	revision: int({ min: 0 }),
	usedAt: map(EpochMsSchema),
	planReceipts: arr(PlanCommandReceipt, { max: PLAN_RECEIPTS_MAX }),
	executions: opt(map(GoalExecution)),
	executionReceipts: opt(arr(ExecutionReceipt, { max: EXECUTION_RECEIPTS_MAX })),
});
export type SessionBoard = Static<typeof SessionBoard>;

/** A plan is complete only when it has counted top-level tasks and all of them are done. */
export function isPlanComplete(summary: Pick<TreeSummary, "completed" | "total">): boolean {
	return summary.total > 0 && summary.completed === summary.total;
}

/** What the page and the worker read of one session: the active tree, its execution if any, and every tree's summary. */
export const TasksSnapshot = obj({
	session: SessionIdSchema,
	active: TreeIdSchema,
	trees: arr(SnapshotSummary, { max: 100 }),
	tree: TaskTree,
	revision: int({ min: 0 }),
	boardRevision: int({ min: 0 }),
	execution: opt(GoalExecution),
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
	stage: opt(
		described(
			TaskStageSchema,
			`${TASK_STAGE_DESCRIPTION} Defaults to todo when omitted; omit stage for new tasks that have not started.`,
		),
	),
	requiresReview: opt(bool()),
	steps: opt(arr(StepInput, { max: 100 })),
	evidence: opt(arr(str({ min: 1, max: 500 }), { max: 20 })),
	result: opt(str({ max: 2000 })),
});
export type TaskDraft = Static<typeof TaskDraft>;
export const TaskBatch = arr(TaskDraft, { min: 1, max: 100 });

export const CreateCommand = obj({
	kind: lit("create"),
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedRevision: int({ min: 0 }),
	tasks: TaskBatch,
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
	action: RequestAction,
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
	binding: opt(ExecutionBinding),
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

/** People may start empty. Agent commands must include an initial task batch. Only `goal_create` may set `autonomous`. */
export const CreatePlanCommand = obj({
	kind: lit("plan-create"),
	...GoalDetails,
	tasks: opt(TaskBatch),
	autonomous: opt(bool()),
	commandId: CommandIdSchema,
	expectedBoardRevision: int({ min: 0 }),
	title: str({ min: 1, max: 200 }),
});
export type CreatePlanCommand = Static<typeof CreatePlanCommand>;

/** Activate an existing plan explicitly by id. */
export const ActivatePlanCommand = obj({
	kind: lit("plan-activate"),
	commandId: CommandIdSchema,
	expectedBoardRevision: int({ min: 0 }),
	tree: TreeIdSchema,
});
export type ActivatePlanCommand = Static<typeof ActivatePlanCommand>;

/** Every plan command: separate from task transitions, versioned by the board revision. */
const UpdateGoalCommand = obj({
	kind: lit("goal-update"),
	control: opt(GoalControlAction),
	autonomous: opt(bool()),
	commandId: CommandIdSchema,
	expectedBoardRevision: int({ min: 0 }),
	tree: TreeIdSchema,
	changes: obj(GoalPatch),
});
export const PlanCommand = union([CreatePlanCommand, ActivatePlanCommand, UpdateGoalCommand]);
export type PlanCommand = Static<typeof PlanCommand>;

/** What a plan command did. */
export const PlanCommandResult = union([
	obj({ kind: lit("updated"), tree: TreeIdSchema, title: str({ max: 200 }) }),
	obj({
		kind: lit("created"),
		tree: TreeIdSchema,
		title: str({ max: 200 }),
		seed: opt(GoalSeed),
		autonomous: opt(bool()),
		executionId: opt(ExecutionId),
		executionPhase: opt(ExecutionPhase),
	}),
	obj({ kind: lit("activated"), tree: TreeIdSchema, title: str({ max: 200 }) }),
]);
export type PlanCommandResult = Static<typeof PlanCommandResult>;

/** One plan command's answer: the active tree, the resulting board revision and whether it replayed a receipt. */
export const PlanCommandOutcome = obj({
	tree: TreeIdSchema,
	revision: int({ min: 0 }),
	result: PlanCommandResult,
	duplicate: opt(bool()),
});
export type PlanCommandOutcome = Static<typeof PlanCommandOutcome>;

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

/** Data carried on the typed plugin entry that starts or resumes an autonomous goal execution. */
export type TaskExecutionEntryData = {
	readonly executionId: string;
	readonly tree: TreeId;
	readonly epoch: number;
	readonly action: "start" | "resume";
	readonly deliveryId: string;
};

/** Typed entry kind placed for panel-initiated autonomous goal start/resume deliveries. */
export const TaskExecutionEntry = tasksPlugin.entry<TaskExecutionEntryData>("execution");

/** Version 1 settings change and snapshot shape, kept for evolving `TasksSettingsKind` cleanly. */
const TasksSettingsChangeV1 = obj({
	planning: opt(PlanningModeSchema),
	reminderInterval: opt(int({ min: REMINDER_INTERVAL_MIN, max: REMINDER_INTERVAL_MAX })),
	toolMode: opt(TaskToolMode),
});
const TaskSettingsV1 = obj({
	planning: PlanningModeSchema,
	reminderInterval: int({ min: REMINDER_INTERVAL_MIN, max: REMINDER_INTERVAL_MAX }),
	toolMode: TaskToolMode,
});

/** A change of the tasks settings: each field given replaces its own, each left out is kept. */
export const TasksSettingsChange = obj({
	planning: opt(PlanningModeSchema),
	reminderInterval: opt(int({ min: REMINDER_INTERVAL_MIN, max: REMINDER_INTERVAL_MAX })),
	toolMode: opt(TaskToolMode),
	verification: opt(VerificationMode),
	reviewer: opt(ReviewerRef),
});
export type TasksSettingsChange = Static<typeof TasksSettingsChange>;

const TasksSettingsKindV1 = tasksPlugin.thing("settings", {
	implements: MyAgent,
	version: 1,
	state: {
		planning: PlanningModeSchema,
		reminderInterval: int({ min: REMINDER_INTERVAL_MIN, max: REMINDER_INTERVAL_MAX }),
		toolMode: TaskToolMode,
	},
	methods: {
		configure: method(TasksSettingsChangeV1, TaskSettingsV1),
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
	input: TasksSettingsChangeV1,
	seed: { name: "Tasks settings", input: {} },
});

/**
 * The tasks plugin's global settings thing (kind `myroam.tasks.settings`, seeded once in Pi): planning guidance,
 * active-step reminder interval, tool run mode, and autonomous verification policy (`verification`, optional
 * `reviewer`). People at Editor change the values through `configure`; a session's worker reads them.
 */
export const TasksSettingsKind = TasksSettingsKindV1.evolve((e) =>
	e
		.addState("verification", VerificationMode)
		.addState("reviewer", union([ReviewerRef, nul()]))
		.method("configure", TasksSettingsChange, TaskSettings)
		.changeTick("read", {
			gives: ["planning", "reminderInterval", "toolMode", "verification", "reviewer"],
		}),
);
export type TasksSettingsId = IdOf<typeof TasksSettingsKind>;
export const TasksSettingsId = str<TasksSettingsId>();

/**
 * A session's task boards: the live snapshot of its active tree and the one command interface both the page and the
 * session's worker write through. People let in on the session, its own worker and the server hold it.
 */
export const TasksBoard = tasksPlugin.remote("board", {
	version: 6,
	params: { session: SessionIdSchema },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { snapshot: TasksSnapshot },
	methods: {
		/** Applies one command; answers its outcome (a repeated command id answers the receipt without a new event). */
		execute: method(obj({ command: Command }), CommandOutcome),
		/** Applies one plan command; answers the active plan and resulting board revision. */
		plan: method(obj({ command: PlanCommand, autonomousStart: opt(AutonomousStart) }), PlanCommandOutcome),
		/** Applies one person-only goal execution command (start, pause, resume, stop). */
		execution: method(obj({ command: ExecutionCommand }), ExecutionOutcome),
		/** Applies one worker-only execution state transition guarded by (executionId, epoch). */
		transitionExecution: method(
			obj({ tree: TreeIdSchema, transition: ExecutionTransition }),
			obj({ applied: bool(), execution: union([GoalExecution, nul()]) }),
		),
		/** Reads one stored plan tree (including inactive history) after session access is admitted. */
		readTree: method(obj({ tree: TreeIdSchema }), TaskTree),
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
	return {
		active: DEFAULT_TREE,
		trees: {},
		revision: 0,
		usedAt: {},
		planReceipts: [],
		executions: {},
		executionReceipts: [],
	};
}

/** One tree's summary from its stored tasks and the board's last-use timestamp. */
export function summarizeTree(board: Pick<SessionBoard, "usedAt">, tree: TaskTree): TreeSummary {
	const measure = measureTree(tree);
	const latest = tree.tasks.reduce((max, task) => Math.max(max, task.updatedAt), 0);
	return {
		id: tree.id,
		title: tree.title,
		percent: measure.percent,
		completed: measure.completed,
		total: measure.total,
		waiting: pendingReviewCount(tree.tasks),
		lastUsed: Math.max(board.usedAt[tree.id] ?? 0, latest) as EpochMs,
	};
}

/** The snapshot of `session`'s board: its active tree (an empty default until first written) and every tree's summary. */
export function snapshotOf(session: SessionId, board: SessionBoard): TasksSnapshot {
	const active = board.active;
	const tree = board.trees[active] ?? emptyTree(active);
	function snapshotSummary(stored: TaskTree) {
		const execution = activeExecutionOf(stored.id, board.executions);
		return {
			...summarizeTree(board, stored),
			status: {
				autonomous: autoMode(stored.auto, execution),
				goalPaused: stored.goalPaused === true,
				...(execution && { executionPhase: execution.phase }),
				...(execution?.reason !== undefined && { executionReason: execution.reason }),
			},
		};
	}
	const trees = Object.values(board.trees)
		.map(snapshotSummary)
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	if (!Object.hasOwn(board.trees, active)) trees.push(snapshotSummary(tree));
	const execution = activeExecutionOf(active, board.executions);
	return {
		session,
		active,
		trees,
		tree,
		revision: tree.revision,
		boardRevision: board.revision,
		...(execution === undefined ? {} : { execution }),
	};
}

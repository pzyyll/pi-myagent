// The task tree's transitions: one pure function applies an accepted command and returns the next tree, its result and
// whether it repeated an earlier command id. Nothing here touches storage or the clock: the caller hands in the actor,
// the time and an id generator, so the same rules run for the page and the worker and are tested directly.

import type {
	ArchiveCommand,
	Command,
	CommandId,
	CommandResult,
	CommentCommand,
	CreateCommand,
	DecideControlCommand,
	DeliveryCommand,
	MoveCommand,
	RequestControlCommand,
	StepInput,
	Task,
	TaskComment,
	TaskDraft,
	TaskEventInput,
	TaskTree,
	UpdateCommand,
} from "../contract.ts";
import { type EpochMs } from "@earendil-works/pi-roam/v1";
import { appendEvent, makeEvent } from "./events.ts";
import {
	type Actor,
	type CommentId,
	EVIDENCE_COUNT_MAX,
	fail,
	indexTasks,
	RECEIPTS_MAX,
	type RequestId,
	type StepId,
	STEPS_MAX,
	TASK_LIMITS,
	type TaskId,
	type TaskStep,
	weightOf,
} from "./task.ts";

/** What ticks one command: who acts, when, and how its ids are minted. */
export type ApplyMeta = {
	readonly actor: Actor;
	readonly person?: string;
	readonly settleMode?: boolean;
	readonly live?: boolean;
	readonly resumable?: boolean;
	readonly now: EpochMs;
	readonly newId: (kind: "task" | "step" | "event" | "comment" | "request") => string;
};

/** One command's accepted outcome. `duplicate` marks a command id seen before (the receipt answered, no new event). */
export type ApplyResult = {
	readonly tree: TaskTree;
	readonly result: CommandResult;
	readonly duplicate: boolean;
};

type Run = ApplyMeta & { readonly commandId: CommandId };

/** Applies `command` to `tree`. Throws `TaskError` for a refusal; never mutates `tree`. */
export function applyCommand(tree: TaskTree, command: Command, meta: ApplyMeta): ApplyResult {
	if (tree.id !== command.tree)
		fail("invalid", "treeMismatch", `myroam.tasks: command names tree ${command.tree}, not ${tree.id}`);
	const receipt = tree.receipts.find((entry) => entry.command === command.commandId);
	if (receipt !== undefined) return { tree, result: receipt.result, duplicate: true };
	if (command.expectedRevision !== tree.revision)
		fail(
			"stale",
			"staleRevision",
			`myroam.tasks: revision ${command.expectedRevision} is stale; the tree is at ${tree.revision}`,
		);
	indexTasks(tree.tasks);
	const working = structuredClone(tree) as TaskTree;
	const run: Run = { ...meta, commandId: command.commandId };
	const result = dispatch(working, command, run);
	working.revision = tree.revision + 1;
	working.receipts.push({ command: command.commandId, revision: working.revision, at: meta.now, result });
	if (working.receipts.length > RECEIPTS_MAX) working.receipts.splice(0, working.receipts.length - RECEIPTS_MAX);
	return { tree: working, result, duplicate: false };
}

function dispatch(working: TaskTree, command: Command, run: Run): CommandResult {
	switch (command.kind) {
		case "create":
			return create(working, command, run);
		case "update":
			return update(working, command, run);
		case "move":
			return move(working, command, run);
		case "archive":
			return archive(working, command, run);
		case "comment":
			return comment(working, command, run);
		case "delivery":
			return delivery(working, command, run);
		case "request-control":
			return requestControl(working, command, run);
		case "decide-control":
			return decideControl(working, command, run);
	}
	fail("invalid", "invalidCommand", "myroam.tasks: unknown command");
}

function addEvent(working: TaskTree, input: TaskEventInput, run: Run): void {
	appendEvent(working.events, makeEvent(working.events, input, run));
}

function isRunning(task: Task): boolean {
	return !task.archived && task.stage === "in_progress" && task.execution === "normal";
}

/** Starts or stops the task's active timer according to its current state; a gap while on hold is not counted. */
function syncTimer(task: Task, now: EpochMs): void {
	if (isRunning(task)) {
		if (task.activeSince === null) task.activeSince = now;
		return;
	}
	if (task.activeSince !== null) {
		task.activeMs += Math.max(0, now - task.activeSince);
		task.activeSince = null;
	}
}

function cleanTitle(value: string): string {
	const title = value.trim();
	if (title === "") fail("invalid", "titleRequired", "myroam.tasks: a task needs a title");
	return title;
}

function normalizeEvidence(list: readonly string[]): string[] {
	const lines = list.map((line) => line.trim()).filter((line) => line !== "");
	if (lines.length > EVIDENCE_COUNT_MAX)
		fail("invalid", "invalidCommand", `myroam.tasks: at most ${EVIDENCE_COUNT_MAX} evidence lines`);
	return lines;
}

function normalizeSteps(inputs: readonly StepInput[], existing: readonly TaskStep[], run: Run): TaskStep[] {
	if (inputs.length > STEPS_MAX) fail("invalid", "invalidCommand", `myroam.tasks: at most ${STEPS_MAX} steps`);
	const byId = new Map(existing.map((step) => [step.id, step]));
	const seen = new Set<string>();
	const steps: TaskStep[] = [];
	for (const input of inputs) {
		const title = input.title.trim();
		if (title === "") fail("invalid", "stepRequired", "myroam.tasks: a step needs a title");
		let id: StepId;
		let done = input.done ?? false;
		if (input.id !== undefined) {
			const prior = byId.get(input.id);
			if (prior === undefined) fail("invalid", "unknownStep", `myroam.tasks: step ${input.id} is not on this task`);
			if (seen.has(input.id)) fail("invalid", "duplicateStep", `myroam.tasks: step ${input.id} appears twice`);
			id = input.id;
			done = input.done ?? prior.done;
		} else {
			id = run.newId("step") as StepId;
		}
		seen.add(id);
		steps.push({ id, title, done });
	}
	return steps;
}

function nextOrder(tasks: readonly Task[], parentId: TaskId | null): number {
	let max = 0;
	for (const task of tasks) if (task.parentId === parentId && task.order > max) max = task.order;
	return max + 10;
}

/** Puts a task that has just entered Done ahead of its siblings. An explicit order is left untouched. */
function placeCompletedFirst(tasks: readonly Task[], task: Task): void {
	let first = Infinity;
	for (const sibling of tasks) {
		if (sibling === task || sibling.parentId !== task.parentId) continue;
		if (sibling.order < first) first = sibling.order;
	}
	if (task.order >= first) task.order = first - 10;
}

function findTask(working: TaskTree, id: TaskId): Task {
	const task = working.tasks.find((candidate) => candidate.id === id);
	if (task === undefined) fail("not-found", "taskNotFound", `myroam.tasks: task ${id} does not exist`);
	return task;
}

/** Checks the invariants every `done` task holds: not blocked, evidence, checked steps and done children; and a person's approval when entering done. */
function assertDoneInvariants(working: TaskTree, task: Task, actor: Actor, reviewCheck: boolean): void {
	if (task.execution === "blocked" || task.blockReason !== null)
		fail("invalid", "taskBlocked", `myroam.tasks: task ${task.id} is blocked and cannot be completed`);
	if (reviewCheck && task.requiresReview && actor.kind === "agent")
		fail("forbidden", "reviewNeedsPerson", `myroam.tasks: task ${task.id} needs a person's approval`);
	if (task.evidence.length === 0)
		fail("invalid", "evidenceRequired", `myroam.tasks: task ${task.id} needs verifiable evidence to complete`);
	if (task.steps.some((step) => !step.done))
		fail("invalid", "unfinishedSteps", `myroam.tasks: task ${task.id} has unfinished steps`);
	const children = working.tasks.filter((candidate) => candidate.parentId === task.id && !candidate.archived);
	if (children.some((child) => child.stage !== "done"))
		fail("invalid", "unfinishedChildren", `myroam.tasks: task ${task.id} has unfinished child tasks`);
}

/** Reopens every `done` ancestor of a task reopened from `done`: a parent cannot be done while its child is not. */
function reopenAncestors(working: TaskTree, task: Task, run: Run): void {
	let parentId = task.parentId;
	const seen = new Set<TaskId>();
	while (parentId !== null && !seen.has(parentId)) {
		seen.add(parentId);
		const parent = working.tasks.find((candidate) => candidate.id === parentId);
		if (parent === undefined || parent.stage !== "done") break;
		parent.stage = "in_progress";
		parent.execution = "normal";
		parent.blockReason = null;
		parent.updatedAt = run.now;
		syncTimer(parent, run.now);
		addEvent(working, { kind: "stage", task: parent.id, from: "done", to: "in_progress" }, run);
		parentId = parent.parentId;
	}
}

function parentArchived(working: TaskTree, task: Task): boolean {
	let parentId = task.parentId;
	const seen = new Set<TaskId>();
	while (parentId !== null && !seen.has(parentId)) {
		seen.add(parentId);
		const parent = working.tasks.find((candidate) => candidate.id === parentId);
		if (parent === undefined) return false;
		if (parent.archived) return true;
		parentId = parent.parentId;
	}
	return false;
}

function create(working: TaskTree, command: CreateCommand, run: Run): CommandResult {
	if (command.tasks.length === 0) fail("invalid", "emptyBatch", "myroam.tasks: add at least one task");
	if (working.tasks.length + command.tasks.length > TASK_LIMITS.tasks)
		fail("invalid", "taskLimit", `myroam.tasks: at most ${TASK_LIMITS.tasks} tasks per goal`);
	const keys = new Map<string, TaskId>();
	const created: { readonly task: Task; readonly key?: string }[] = [];
	for (const draft of command.tasks) {
		const task = createOne(working, draft, keys, run);
		created.push({ task, ...(draft.key === undefined ? {} : { key: draft.key }) });
	}
	for (const { task } of created) {
		if (task.stage === "done") assertDoneInvariants(working, task, run.actor, true);
	}
	for (const { task } of created) {
		if (task.parentId === null) continue;
		const parent = working.tasks.find((candidate) => candidate.id === task.parentId);
		if (parent !== undefined && parent.stage === "done") assertDoneInvariants(working, parent, run.actor, false);
	}
	for (const { task } of created) {
		addEvent(working, { kind: "create", task: task.id, to: task.stage }, run);
	}
	return {
		kind: "created",
		tasks: created.map(({ task, key }) => ({ task: task.id, ...(key === undefined ? {} : { key }) })),
	};
}

function createOne(working: TaskTree, draft: TaskDraft, keys: Map<string, TaskId>, run: Run): Task {
	if (draft.key !== undefined && keys.has(draft.key))
		fail("invalid", "duplicateKey", `myroam.tasks: draft key ${draft.key} appears twice`);
	if (draft.parentId !== undefined && draft.parentKey !== undefined)
		fail("invalid", "conflictingParent", "myroam.tasks: a draft names both a parent task and a parent draft");
	let parentId: TaskId | null = null;
	if (draft.parentKey !== undefined) {
		const found = keys.get(draft.parentKey);
		if (found === undefined)
			fail("invalid", "unknownParent", `myroam.tasks: draft key ${draft.parentKey} is not an earlier draft`);
		parentId = found;
	} else if (draft.parentId !== undefined) {
		parentId = draft.parentId;
	}
	if (parentId !== null) {
		const parent = working.tasks.find((candidate) => candidate.id === parentId);
		if (parent === undefined) fail("invalid", "missingParent", `myroam.tasks: parent ${parentId} does not exist`);
		if (parent.archived || parentArchived(working, parent))
			fail("invalid", "parentArchived", `myroam.tasks: parent ${parentId} is archived`);
		if (parent.execution === "paused") fail("invalid", "taskPaused", `myroam.tasks: parent ${parentId} is paused`);
	}
	const title = cleanTitle(draft.title);
	const weight = draft.weight ?? 1;
	weightOf({ weight });
	const id = run.newId("task") as TaskId;
	const task: Task = {
		id,
		parentId,
		order: nextOrder(working.tasks, parentId),
		title,
		note: draft.note ?? "",
		owner: (draft.owner ?? "").trim(),
		weight,
		priority: draft.priority ?? "normal",
		stage: draft.stage ?? "todo",
		execution: "normal",
		blockReason: null,
		requiresReview: draft.stage === "review" ? true : (draft.requiresReview ?? false),
		steps: normalizeSteps(draft.steps ?? [], [], run),
		evidence: normalizeEvidence(draft.evidence ?? []),
		result: draft.result ?? "",
		archived: false,
		createdAt: run.now,
		updatedAt: run.now,
		activeMs: 0,
		activeSince: null,
	};
	syncTimer(task, run.now);
	working.tasks.push(task);
	if (draft.key !== undefined) keys.set(draft.key, id);
	return task;
}

function update(working: TaskTree, command: UpdateCommand, run: Run): CommandResult {
	const task = findTask(working, command.task);
	if (task.archived) fail("invalid", "taskArchived", `myroam.tasks: task ${task.id} is archived`);
	const previousStage = task.stage;
	const wasReviewRequired = task.requiresReview;
	const nextStage = command.stage ?? task.stage;
	if (run.actor.kind === "agent" && wasReviewRequired && command.requiresReview === false)
		fail(
			"forbidden",
			"reviewCannotClear",
			`myroam.tasks: an agent cannot clear task ${task.id}'s review requirement`,
		);
	if (command.requiresReview === false && nextStage === "review")
		fail("invalid", "reviewLocked", `myroam.tasks: task ${task.id} keeps its human sign-off while in review`);
	if (task.execution === "paused") {
		const advances =
			(command.stage !== undefined && command.stage !== task.stage) ||
			command.steps !== undefined ||
			command.evidence !== undefined ||
			command.result !== undefined;
		if (advances) fail("invalid", "taskPaused", `myroam.tasks: task ${task.id} is paused`);
	}
	const fields: string[] = [];
	if (command.title !== undefined) {
		const title = cleanTitle(command.title);
		if (title !== task.title) {
			task.title = title;
			fields.push("title");
		}
	}
	if (command.note !== undefined && command.note !== task.note) {
		task.note = command.note;
		fields.push("note");
	}
	if (command.owner !== undefined) {
		const owner = command.owner.trim();
		if (owner !== task.owner) {
			task.owner = owner;
			fields.push("owner");
		}
	}
	if (command.weight !== undefined) {
		weightOf({ weight: command.weight });
		if (command.weight !== task.weight) {
			task.weight = command.weight;
			fields.push("weight");
		}
	}
	if (command.priority !== undefined && command.priority !== task.priority) {
		task.priority = command.priority;
		fields.push("priority");
	}
	if (command.requiresReview !== undefined && command.requiresReview !== task.requiresReview) {
		task.requiresReview = command.requiresReview;
		fields.push("requiresReview");
	}
	if (command.steps !== undefined) {
		const steps = normalizeSteps(command.steps, task.steps, run);
		if (JSON.stringify(steps) !== JSON.stringify(task.steps)) {
			task.steps = steps;
			fields.push("steps");
		}
	}
	if (command.evidence !== undefined) {
		const evidence = normalizeEvidence(command.evidence);
		if (JSON.stringify(evidence) !== JSON.stringify(task.evidence)) {
			task.evidence = evidence;
			fields.push("evidence");
		}
	}
	if (command.result !== undefined && command.result !== task.result) {
		task.result = command.result;
		fields.push("result");
	}
	if (command.stage !== undefined && command.stage !== previousStage) {
		task.stage = command.stage;
		fields.push("stage");
	}
	if (task.stage === "review" && !task.requiresReview) {
		task.requiresReview = true;
		if (!fields.includes("requiresReview")) fields.push("requiresReview");
	}
	if (command.blockReason !== undefined) {
		const next =
			command.blockReason === null || command.blockReason.trim() === "" ? null : command.blockReason.trim();
		if (next === null) {
			if (task.blockReason !== null || task.execution === "blocked") {
				task.blockReason = null;
				if (task.execution === "blocked") task.execution = "normal";
				fields.push("blockReason");
			}
		} else {
			if (next.length > 180) fail("invalid", "invalidCommand", "myroam.tasks: block reason is too long");
			if (task.stage === "done") fail("invalid", "doneTaskCannotBlock", `myroam.tasks: task ${task.id} is done`);
			if (task.stage === "review")
				fail("invalid", "reviewCannotBlock", `myroam.tasks: task ${task.id} is waiting for review`);
			if (task.execution === "paused" && task.blockReason === null)
				fail("invalid", "taskPaused", `myroam.tasks: task ${task.id} is paused`);
			if (task.blockReason !== next || task.execution !== "blocked") {
				task.blockReason = next;
				task.execution = "blocked";
				fields.push("blockReason");
			}
		}
	}
	if (task.stage === "review" && (task.execution === "blocked" || task.blockReason !== null))
		fail("invalid", "reviewCannotBlock", `myroam.tasks: task ${task.id} cannot be blocked while waiting for review`);
	const stageChanged = task.stage !== previousStage;
	if (stageChanged && task.stage === "done") placeCompletedFirst(working.tasks, task);
	if (task.stage === "done") assertDoneInvariants(working, task, run.actor, previousStage !== "done");
	let commented = false;
	if (command.comment !== undefined) {
		const text = command.comment.trim();
		if (text === "") fail("invalid", "commentRequired", "myroam.tasks: a comment needs text");
		addComment(working, task.id, text, "board", run);
		commented = true;
	}
	if (!stageChanged && !commented && fields.length === 0)
		fail("invalid", "nothingToChange", "myroam.tasks: the update changes nothing");
	if (fields.length > 0 || stageChanged) {
		task.updatedAt = run.now;
		syncTimer(task, run.now);
	}
	if (fields.length > 0) {
		if (stageChanged)
			addEvent(working, { kind: "stage", task: task.id, from: previousStage, to: task.stage, fields }, run);
		else addEvent(working, { kind: "update", task: task.id, fields }, run);
	}
	if (stageChanged && previousStage === "done") reopenAncestors(working, task, run);
	return { kind: "updated", task: task.id };
}

function addComment(
	working: TaskTree,
	task: TaskId,
	text: string,
	delivery: TaskComment["delivery"],
	run: Run,
): CommentId {
	const id = run.newId("comment") as CommentId;
	const entry: TaskComment = { id, task, at: run.now, actor: run.actor, text, delivery };
	working.comments.push(entry);
	addEvent(working, { kind: "comment", task, comment: id, text }, run);
	return id;
}

function move(working: TaskTree, command: MoveCommand, run: Run): CommandResult {
	const task = findTask(working, command.task);
	if (task.archived) fail("invalid", "taskArchived", `myroam.tasks: task ${task.id} is archived`);
	const previousStage = task.stage;
	if (task.execution === "paused" && command.stage !== undefined && command.stage !== task.stage)
		fail("invalid", "taskPaused", `myroam.tasks: task ${task.id} is paused`);
	let movedStage = false;
	let reordered = false;
	if (command.stage !== undefined && command.stage !== task.stage) {
		if (command.stage === "review" && (task.execution === "blocked" || task.blockReason !== null))
			fail("invalid", "reviewCannotBlock", `myroam.tasks: task ${task.id} is blocked and cannot enter review`);
		task.stage = command.stage;
		movedStage = true;
	}
	if (command.order !== undefined) {
		if (typeof command.order !== "number" || !Number.isFinite(command.order))
			fail("invalid", "invalidOrder", "myroam.tasks: order must be a finite number");
		if (command.order !== task.order) {
			task.order = command.order;
			reordered = true;
		}
	}
	if (movedStage && task.stage === "done" && command.order === undefined) {
		const before = task.order;
		placeCompletedFirst(working.tasks, task);
		reordered = task.order !== before;
	}
	if (!movedStage && !reordered) fail("invalid", "nothingToChange", "myroam.tasks: the move changes nothing");
	const reviewLocked = movedStage && task.stage === "review" && !task.requiresReview;
	if (reviewLocked) task.requiresReview = true;
	if (task.stage === "done") assertDoneInvariants(working, task, run.actor, previousStage !== "done");
	task.updatedAt = run.now;
	syncTimer(task, run.now);
	if (movedStage) {
		const fields = [...(reordered ? ["order"] : []), ...(reviewLocked ? ["requiresReview"] : [])];
		addEvent(
			working,
			{
				kind: "stage",
				task: task.id,
				from: previousStage,
				to: task.stage,
				...(fields.length > 0 ? { fields } : {}),
			},
			run,
		);
	} else if (reordered) addEvent(working, { kind: "order", task: task.id }, run);
	if (movedStage && previousStage === "done") reopenAncestors(working, task, run);
	return { kind: "moved", task: task.id };
}

function archive(working: TaskTree, command: ArchiveCommand, run: Run): CommandResult {
	const task = findTask(working, command.task);
	if (task.archived === command.archived)
		fail("invalid", "nothingToChange", "myroam.tasks: the archive state is unchanged");
	if (!command.archived && parentArchived(working, task))
		fail("invalid", "parentArchived", `myroam.tasks: parent of task ${task.id} is archived`);
	task.archived = command.archived;
	if (!command.archived) {
		if (task.stage === "done") assertDoneInvariants(working, task, run.actor, false);
		else if (task.parentId !== null) {
			const parent = working.tasks.find((candidate) => candidate.id === task.parentId);
			if (parent !== undefined && !parent.archived && parent.stage === "done")
				fail("invalid", "unfinishedChildren", `myroam.tasks: parent ${parent.id} is done`);
		}
	}
	task.updatedAt = run.now;
	syncTimer(task, run.now);
	addEvent(working, { kind: command.archived ? "archive" : "restore", task: task.id }, run);
	return { kind: "archived", task: task.id, archived: task.archived };
}

function comment(working: TaskTree, command: CommentCommand, run: Run): CommandResult {
	const task = findTask(working, command.task);
	if (task.archived) fail("invalid", "taskArchived", `myroam.tasks: task ${task.id} is archived`);
	const text = command.text.trim();
	if (text === "") fail("invalid", "commentRequired", "myroam.tasks: a comment needs text");
	const id = addComment(working, task.id, text, command.deliver === true ? "pending" : "board", run);
	return { kind: "commented", comment: id };
}

function delivery(working: TaskTree, command: DeliveryCommand, run: Run): CommandResult {
	if (run.actor.kind !== "plugin")
		fail("forbidden", "deliveryLocked", "myroam.tasks: only the server records delivery");
	const entry = working.comments.find((candidate) => candidate.id === command.comment);
	if (entry === undefined)
		fail("not-found", "commentNotFound", `myroam.tasks: comment ${command.comment} does not exist`);
	if (entry.delivery !== "pending")
		fail("invalid", "deliverySettled", `myroam.tasks: comment ${entry.id} has delivery ${entry.delivery}`);
	entry.delivery = command.status;
	if (command.status === "failed") entry.failure = command.failure ?? "failed";
	else delete entry.failure;
	addEvent(working, { kind: "delivery", task: entry.task, comment: entry.id, fields: [command.status] }, run);
	return { kind: "delivered", comment: entry.id, status: command.status };
}

function requestControl(working: TaskTree, command: RequestControlCommand, run: Run): CommandResult {
	const taskId = command.task ?? null;
	const mode = command.action === "auto-on" || command.action === "auto-off";
	if ((mode || command.action === "start") && (taskId !== null || !working.tasks.some((task) => !task.archived)))
		fail("invalid", "notActive", "Goal control requires a nonempty goal");
	const scopeMatches = (request: TaskTree["controlRequests"][number]) => (request.scope.task ?? null) === taskId;
	const duplicate = working.controlRequests.find(
		(request) => request.status === "pending" && request.action === command.action && scopeMatches(request),
	);
	if (duplicate !== undefined) return { kind: "requested", request: duplicate.id, duplicate: true };
	if (working.controlRequests.some((request) => request.status === "pending" && scopeMatches(request)))
		fail("invalid", "requestPending", "myroam.tasks: another control request is pending for this scope");
	if (
		command.action === "start" &&
		(run.live ||
			run.resumable ||
			working.goalPaused ||
			working.tasks.some((task) => !task.archived && task.execution === "paused"))
	)
		fail("invalid", "executionStateInvalid", "Cannot start a running or paused goal");
	if (taskId !== null) {
		const task = findTask(working, taskId);
		if (task.archived) fail("invalid", "taskArchived", `myroam.tasks: task ${task.id} is archived`);
		if (command.action === "pause") {
			if (task.execution === "paused") fail("invalid", "alreadyPaused", `myroam.tasks: task ${task.id} is paused`);
			if (task.execution === "blocked") fail("invalid", "taskBlocked", `myroam.tasks: task ${task.id} is blocked`);
			if (task.stage !== "in_progress")
				fail("invalid", "notActive", `myroam.tasks: task ${task.id} is not in progress`);
		} else if (task.execution !== "paused") {
			fail("invalid", "notPaused", `myroam.tasks: task ${task.id} is not paused`);
		}
	} else if (command.action === "pause") {
		const active = working.tasks.some(
			(task) => !task.archived && task.stage === "in_progress" && task.execution === "normal",
		);
		if (!active && !run.live) fail("invalid", "notActive", "myroam.tasks: no active task to pause");
	} else if (command.action === "resume") {
		const paused = working.tasks.some((task) => !task.archived && task.execution === "paused");
		if (!paused && !working.goalPaused && !run.resumable)
			fail("invalid", "notPaused", "myroam.tasks: no paused task to resume");
	}
	const id = run.newId("request") as RequestId;
	working.controlRequests.push({
		id,
		action: command.action,
		scope: command.task === undefined ? {} : { task: command.task },
		status: "pending",
		...(run.person === undefined ? {} : { person: run.person }),
		requestedBy: run.actor,
		requestedAt: run.now,
	});
	addEvent(working, { kind: "request", task: command.task, request: id, text: command.action }, run);
	if (mode && run.settleMode)
		decideControl(
			working,
			{
				kind: "decide-control",
				commandId: run.commandId,
				tree: working.id,
				expectedRevision: working.revision,
				request: id,
				decision: "acknowledge",
			},
			{ ...run, actor: { kind: "plugin", name: "myroam.tasks" } },
		);
	return { kind: "requested", request: id };
}

type ControlRequestRow = TaskTree["controlRequests"][number];

function decideControl(working: TaskTree, command: DecideControlCommand, run: Run): CommandResult {
	if (run.actor.kind === "person")
		fail("forbidden", "onlyAgentDecides", "myroam.tasks: only the session's agent decides a control request");
	const request = working.controlRequests.find((candidate) => candidate.id === command.request);
	if (request === undefined)
		fail("not-found", "requestNotFound", `myroam.tasks: request ${command.request} does not exist`);
	if (request.status !== "pending")
		fail("invalid", "requestSettled", `myroam.tasks: request ${request.id} is already ${request.status}`);
	if (command.decision === "reject") {
		request.status = "rejected";
		request.decidedBy = run.actor;
		request.decidedAt = run.now;
		const note = command.note?.trim() ?? "";
		if (note !== "") request.note = note;
		addEvent(working, { kind: "reject", task: request.scope.task, request: request.id, text: request.action }, run);
		return { kind: "decided", request: request.id, status: "rejected" };
	}
	const affected = affectedTasks(working, request, run);
	if (request.scope.task === undefined) {
		if (request.action === "auto-on" || request.action === "auto-off") working.auto = request.action === "auto-on";
		else working.goalPaused = request.action === "pause";
	}
	for (const task of affected) {
		task.execution = request.action === "pause" ? "paused" : "normal";
		task.updatedAt = run.now;
		syncTimer(task, run.now);
	}
	request.status = "acknowledged";
	request.decidedBy = run.actor;
	request.decidedAt = run.now;
	addEvent(working, { kind: "acknowledge", task: request.scope.task, request: request.id, text: request.action }, run);
	return { kind: "decided", request: request.id, status: "acknowledged" };
}

/** The tasks a pending request applies to, checked now; a state that no longer fits is refused (the agent rejects). */
function affectedTasks(working: TaskTree, request: ControlRequestRow, run: Run): Task[] {
	const taskId = request.scope.task;
	if (taskId !== undefined) {
		const task = working.tasks.find((candidate) => candidate.id === taskId);
		if (task === undefined || task.archived)
			fail("invalid", "notActive", `myroam.tasks: task ${taskId} is no longer available`);
		if (request.action === "pause") {
			if (task.execution === "paused") fail("invalid", "alreadyPaused", `myroam.tasks: task ${task.id} is paused`);
			if (task.execution === "blocked") fail("invalid", "taskBlocked", `myroam.tasks: task ${task.id} is blocked`);
			if (task.stage !== "in_progress")
				fail("invalid", "notActive", `myroam.tasks: task ${task.id} is not in progress`);
		} else if (task.execution !== "paused") {
			fail("invalid", "notPaused", `myroam.tasks: task ${task.id} is not paused`);
		}
		return [task];
	}
	if (request.action !== "pause" && request.action !== "resume") return [];
	if (request.action === "pause") {
		const tasks = working.tasks.filter(
			(task) => !task.archived && task.stage === "in_progress" && task.execution === "normal",
		);
		if (tasks.length === 0 && !run.live) fail("invalid", "notActive", "myroam.tasks: no active task to pause");
		return tasks;
	}
	const tasks = working.tasks.filter((task) => !task.archived && task.execution === "paused");
	if (tasks.length === 0 && !working.goalPaused && !run.resumable)
		fail("invalid", "notPaused", "myroam.tasks: no paused task to resume");
	return tasks;
}

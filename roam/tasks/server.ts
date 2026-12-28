// The tasks plugin on the server: the session boards (one persisted keyed document per session, every goal keyed by
// its tree id), the read model the page and the worker hold, and the one command path both write through. Each
// accepted command and its events commit in one document transaction; stale revisions and refusals write nothing.

import { createHash } from "node:crypto";
import {
	type Admission,
	type AdmitSelf,
	allow,
	bool,
	constant,
	type Ctx,
	defineFacet,
	deny,
	type EpochMs,
	EpochMs as EpochMsSchema,
	epochNow,
	forbidden,
	invalid,
	int,
	isChordError,
	type JsonObject,
	type JsonValue,
	keyed,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	SessionId as SessionIdSchema,
	type Watchable,
	union,
	until,
	uuidv7,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { callerKey, ServerRuntime, SessionAccess, thingServer } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Actor,
	Actor as ActorSchema,
	type AutonomousStart,
	AutonomousStart as AutonomousStartSchema,
	type Command,
	Command as CommandSchema,
	type CommandId,
	CommandId as CommandIdSchema,
	type CommandOutcome,
	CommandOutcome as CommandOutcomeSchema,
	type DeliveryOutcome,
	type ExecutionCommand,
	ExecutionCommand as ExecutionCommandSchema,
	type ExecutionId,
	ExecutionInitiator,
	type ExecutionOutcome,
	ExecutionOutcome as ExecutionOutcomeSchema,
	type ExecutionTransition,
	ExecutionTransition as ExecutionTransitionSchema,
	GoalExecution,
	type PlanCommand,
	PlanCommand as PlanCommandSchema,
	type PlanCommandOutcome,
	PlanCommandOutcome as PlanCommandOutcomeSchema,
	type PlanCommandReceipt,
	PLAN_RECEIPTS_MAX,
	DEFAULT_PLANNING,
	DEFAULT_TOOL_MODE,
	DEFAULT_VERIFICATION,
	defaultSettings,
	emptyBoard,
	emptyTree,
	DEFAULT_TREE_TITLE,
	REMINDER_INTERVAL_DEFAULT,
	type ReviewerRef,
	type SessionBoard,
	SessionBoard as SessionBoardSchema,
	type TaskCommentEntryData,
	TaskCommentEntry,
	type TaskExecutionEntryData,
	TaskExecutionEntry,
	TaskSettings,
	type TaskSettings as TaskSettingsType,
	TaskTree as TaskTreeSchema,
	type TaskTree,
	type TreeId,
	TasksBoard,
	TasksSettingsKind,
	TreeId as TreeIdSchema,
	snapshotOf,
	summarizeTree,
} from "./contract.ts";
import { errorMessage, type TaskErrorKey } from "./messages.ts";
import { applyCommand } from "./domain/transitions.ts";
import {
	applyExecutionCommand,
	applyExecutionTransition,
	createRunningExecution,
	autoMode,
	freezeObjective,
	hasLiveExecution,
	isLiveExecution,
	RESUMABLE_EXECUTION_PHASES,
} from "./domain/execution.ts";
import { fail, TaskError } from "./domain/task.ts";
import { tasksPlugin } from "./plugin.ts";

/** One persisted document per session: its active tree and every goal by tree id. */
export const Boards = tasksPlugin.document("boards", {
	schema: SessionBoardSchema,
	version: 10,
	keyed: true,
	persist: true,
	initial: () => emptyBoard(),
	migrate: migrateBoards,
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});

/**
 * Versions 1 and 2 stored each goal's settings on its tree (`settings`): version 1 had no tool mode. The settings
 * now live in the global `TasksSettingsKind` thing, so the tree's old `settings` is dropped here. Version 4 made
 * Review imply a person's sign-off, so older persisted Review tasks without `requiresReview` get the requirement.
 * Version 5 adds the board revision, goal use times and plan-command receipts; legacy recency falls back to the
 * latest task update, or zero for an empty or never-updated goal. Version 8 adds per-tree autonomous execution
 * records (absent meaning tracking) and execution command receipts. Version 9 adds optional mode and pause fields.
 * Version 10 adds an optional control action to goal update receipts.
 */
export function migrateBoards(old: JsonObject, from: number): SessionBoard {
	// Version 6 only adds optional goal metadata and a new receipt variant.
	// Version 7 adds optional initial task receipts.
	if (from === 5 || from === 6 || from === 7 || from === 8 || from === 9) return old as unknown as SessionBoard;
	if (from !== 1 && from !== 2 && from !== 3 && from !== 4)
		throw new Error(`myroam.tasks: no migration of boards from version ${from}`);
	const board = old as unknown as {
		readonly active: string;
		readonly trees: Record<string, Record<string, unknown>>;
	};
	const usedAt: Record<string, EpochMs> = {};
	const trees = Object.fromEntries(
		Object.entries(board.trees).map(([id, tree]) => {
			const copy = { ...tree };
			delete copy.settings;
			if (Array.isArray(copy.tasks)) {
				const rows = copy.tasks as unknown[];
				if (from !== 4) {
					copy.tasks = rows.map((task) => {
						if (task === null || typeof task !== "object") return task;
						const row = task as Record<string, unknown>;
						return row.stage === "review" && row.requiresReview !== true ? { ...row, requiresReview: true } : row;
					});
				}
				let latest = 0;
				for (const task of rows) {
					if (task === null || typeof task !== "object") continue;
					const updated = (task as { updatedAt?: unknown }).updatedAt;
					if (typeof updated === "number" && Number.isFinite(updated)) latest = Math.max(latest, updated);
				}
				usedAt[id] = latest as EpochMs;
			} else {
				usedAt[id] = 0 as EpochMs;
			}
			return [id, copy];
		}),
	);
	return { active: board.active, trees, revision: 0, usedAt, planReceipts: [] } as unknown as SessionBoard;
}

/**
 * Each tasks settings thing's values: written by `making` or `configure`, retired with its thing. Version 1 could
 * store the removed `manual` planning mode; version 2 migrated it to `auto`. Version 3 adds `verification`
 * (defaulting to `self`) and optional `reviewer`.
 */
export const TasksSettingsValue = tasksPlugin.thingValue(TasksSettingsKind, "values", {
	version: 3,
	schema: TaskSettings,
	empty: defaultSettings(),
	migrate: migrateTasksSettings,
});

function normalizeReviewer(reviewer: ReviewerRef | undefined): ReviewerRef | undefined {
	if (reviewer === undefined) return undefined;
	const provider = reviewer.provider.trim();
	const model = reviewer.model.trim();
	if (provider === "" || model === "") {
		throw invalid("args", "myroam.tasks: reviewer provider and model must be non-empty", {
			message: errorMessage("invalidReviewer"),
		});
	}
	return { provider, model };
}

function nextSettingsValue(
	current: TaskSettingsType,
	change: {
		readonly planning?: TaskSettingsType["planning"];
		readonly reminderInterval?: number;
		readonly toolMode?: TaskSettingsType["toolMode"];
		readonly verification?: TaskSettingsType["verification"];
		readonly reviewer?: ReviewerRef;
	},
): TaskSettingsType {
	const verification = change.verification ?? current.verification ?? DEFAULT_VERIFICATION;
	const reviewer =
		change.reviewer !== undefined ? normalizeReviewer(change.reviewer) : normalizeReviewer(current.reviewer);
	if (verification === "independent" && reviewer === undefined) {
		throw invalid("args", "myroam.tasks: independent verification requires a reviewer provider and model", {
			message: errorMessage("invalidReviewer"),
		});
	}
	return {
		planning: change.planning ?? current.planning,
		reminderInterval: change.reminderInterval ?? current.reminderInterval,
		toolMode: change.toolMode ?? current.toolMode,
		verification,
		...(reviewer === undefined ? {} : { reviewer }),
	};
}

/** Maps version 1 or 2 tasks settings values to version 3 (defaulting verification to `self`). */
export function migrateTasksSettings(old: JsonValue, from: number): TaskSettingsType {
	if (from !== 1 && from !== 2) throw new Error(`myroam.tasks: no migration of tasks settings from version ${from}`);
	const value = old as unknown as {
		readonly planning?: unknown;
		readonly reminderInterval?: unknown;
		readonly toolMode?: unknown;
	};
	return {
		planning: value.planning === "always" ? "always" : DEFAULT_PLANNING,
		reminderInterval: typeof value.reminderInterval === "number" ? value.reminderInterval : REMINDER_INTERVAL_DEFAULT,
		toolMode: value.toolMode === "codemode" ? "codemode" : DEFAULT_TOOL_MODE,
		verification: DEFAULT_VERIFICATION,
	};
}

/** The server's store contract: the keyed boards, one transaction per command and a revision read. */
const TasksStore = tasksPlugin.local("store", {
	version: 7,
	params: {},
	members: {
		board: keyed(SessionBoardSchema),
		execute: method(
			obj({
				session: SessionIdSchema,
				actor: ActorSchema,
				now: EpochMsSchema,
				command: CommandSchema,
				initiator: opt(ExecutionInitiator),
				idleMode: opt(bool()),
			}),
			CommandOutcomeSchema,
		),
		plan: method(
			obj({
				session: SessionIdSchema,
				actor: ActorSchema,
				now: EpochMsSchema,
				command: PlanCommandSchema,
				autonomousStart: opt(AutonomousStartSchema),
			}),
			PlanCommandOutcomeSchema,
		),
		execution: method(
			obj({
				session: SessionIdSchema,
				actor: ActorSchema,
				initiator: ExecutionInitiator,
				now: EpochMsSchema,
				command: ExecutionCommandSchema,
			}),
			ExecutionOutcomeSchema,
		),
		transitionExecution: method(
			obj({
				session: SessionIdSchema,
				tree: TreeIdSchema,
				now: EpochMsSchema,
				transition: ExecutionTransitionSchema,
			}),
			obj({ applied: bool(), execution: union([GoalExecution, nul()]) }),
		),
		executionReceipt: method(
			obj({ session: SessionIdSchema, commandId: CommandIdSchema }),
			union([ExecutionOutcomeSchema, nul()]),
		),
		readTree: method(obj({ session: SessionIdSchema, tree: TreeIdSchema }), TaskTreeSchema),
		revision: method(obj({ session: SessionIdSchema, tree: TreeIdSchema }), int({ min: 0 })),
	},
});

/** The next plan-use timestamp for this board: `now`, kept strictly after earlier use times for stable recency. */
function nextUseTime(board: Pick<SessionBoard, "usedAt">, now: EpochMs): EpochMs {
	let latest = 0;
	for (const value of Object.values(board.usedAt)) latest = Math.max(latest, value);
	return Math.max(now, latest + 1) as EpochMs;
}

// An empty main snapshot is a UI placeholder, not a stored goal.
function requireAgentGoal(board: SessionBoard, tree: TreeId, actor: Actor) {
	if (actor.kind === "agent" && !Object.hasOwn(board.trees, tree))
		fail("invalid", "goalRequired", "myroam.tasks: use goal_create with initial tasks first");
}

function initialTaskDigest(command: Extract<PlanCommand, { kind: "plan-create" }>) {
	const { description, expectedOutcome, tasks, autonomous } = command;
	if (tasks === undefined && description === undefined && expectedOutcome === undefined && autonomous !== true)
		return undefined;
	// Preserve legacy digests verbatim when autonomous is omitted or false; distinguish true.
	const payload =
		autonomous === true
			? [description, expectedOutcome, tasks, "autonomous:true"]
			: [description, expectedOutcome, tasks];
	const input = JSON.stringify(payload, (_key, value: unknown) => {
		if (!value || typeof value !== "object" || Array.isArray(value)) return value;
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map((key) => [key, (value as Record<string, unknown>)[key]]),
		);
	});
	return createHash("sha256").update(input).digest("hex");
}

/** Applies one goal command to a plain board copy; never mutates `board`. */
export function applyPlanCommand(
	board: SessionBoard,
	command: PlanCommand,
	meta: {
		readonly actor: Actor;
		readonly now: EpochMs;
		readonly newId: () => string;
		readonly newExecutionId?: () => ExecutionId;
		readonly autonomousStart?: AutonomousStart;
	},
): { readonly board: SessionBoard; readonly outcome: PlanCommandOutcome } {
	const title = command.kind === "plan-create" ? command.title.trim() : undefined;
	if (command.kind === "plan-create" && meta.actor.kind === "agent" && !command.tasks?.length)
		fail("invalid", "emptyBatch", "myroam.tasks: goal_create requires at least one initial task");
	// Match retries without copying the full drafts into each receipt.
	const seedDigest = command.kind === "plan-create" ? initialTaskDigest(command) : undefined;
	const existing = board.planReceipts.find((receipt) => receipt.command === command.commandId);
	if (existing !== undefined) {
		const same =
			existing.action === "update"
				? command.kind === "goal-update" &&
					existing.tree === command.tree &&
					existing.changes?.title === command.changes.title &&
					existing.changes?.description === command.changes.description &&
					existing.changes?.expectedOutcome === command.changes.expectedOutcome &&
					existing.control === command.control &&
					existing.autonomous === command.autonomous &&
					((command.autonomous === undefined && command.control === undefined) ||
						(existing.entryId === meta.autonomousStart?.entryId &&
							existing.callId === meta.autonomousStart?.callId))
				: existing.action === "create"
					? command.kind === "plan-create" &&
						existing.title === title &&
						existing.seedDigest === seedDigest &&
						(existing.autonomous === true) === (command.autonomous === true) &&
						(command.autonomous !== true ||
							(existing.entryId === meta.autonomousStart?.entryId &&
								existing.callId === meta.autonomousStart?.callId))
					: command.kind === "plan-activate" && existing.tree === command.tree;
		if (!same)
			fail("invalid", "planCommandConflict", "myroam.tasks: this goal command id was used for another request");
		return {
			board,
			outcome: {
				tree: existing.tree,
				revision: existing.revision,
				result: {
					kind: existing.action === "update" ? "updated" : existing.action === "create" ? "created" : "activated",
					tree: existing.tree,
					title: existing.title ?? board.trees[existing.tree]?.title ?? DEFAULT_TREE_TITLE,
					...(existing.seed ? { seed: existing.seed } : {}),
					...(existing.action === "create" && existing.autonomous !== undefined
						? { autonomous: existing.autonomous }
						: {}),
					...(existing.executionId === undefined ? {} : { executionId: existing.executionId }),
					...(existing.executionPhase === undefined ? {} : { executionPhase: existing.executionPhase }),
				},
				duplicate: true,
			},
		};
	}
	if (command.expectedBoardRevision !== board.revision)
		fail(
			"stale",
			"staleRevision",
			`myroam.tasks: board revision ${command.expectedBoardRevision} is stale; the board is at ${board.revision}`,
		);
	if (command.kind === "goal-update") {
		const control =
			command.control ??
			(command.autonomous === undefined ? undefined : command.autonomous ? "auto-on" : "auto-off");
		if (control === undefined && hasLiveExecution(board.executions)) {
			fail(
				"invalid",
				"executionLive",
				"myroam.tasks: cannot edit goal objective while autonomous execution is live",
			);
		}
		const { tree, changes } = command;
		if (tree !== board.active) fail("invalid", "planNotActive", "myroam.tasks: activate this goal before editing it");
		const edits =
			changes.title !== undefined || changes.description !== undefined || changes.expectedOutcome !== undefined;
		if (Number(edits) + Number(command.autonomous !== undefined) + Number(command.control !== undefined) !== 1)
			fail("invalid", "invalidCommand", "Supply metadata, a mode change or one goal control");
		requireAgentGoal(board, tree, meta.actor);
		const current = board.trees[tree] ?? emptyTree(tree);
		const title = changes.title?.trim() ?? current.title;
		if (!title) fail("invalid", "planTitleRequired", "myroam.tasks: a goal needs a title");
		let updated = { ...current, ...changes, title };
		let execution: GoalExecution | undefined;
		const origin = meta.autonomousStart;
		if (control !== undefined) {
			if (meta.actor.kind !== "agent" || !origin?.runTaskId)
				fail("forbidden", "executionOnlyPerson", "Goal control needs a verified person and current run");
			// Record the same control and activity as the switch. The main worker is already handling this input.
			const previous = board.executions?.[tree];
			const applied = applyCommand(
				current,
				{
					kind: "request-control",
					action: control,
					commandId: meta.newId() as CommandId,
					expectedRevision: current.revision,
					tree,
				},
				{
					actor: { kind: "person", name: origin.initiator.name },
					person: origin.initiator.person,
					settleControl: true,
					live: isLiveExecution(previous),
					resumable: previous !== undefined && RESUMABLE_EXECUTION_PHASES.has(previous.phase),
					now: meta.now,
					newId: meta.newId,
				},
			);
			if (applied.result.kind !== "requested" || applied.result.duplicate || applied.duplicate)
				fail("invalid", "requestPending", "A control request is pending");
			updated = applied.tree;
			execution = executionForControl(
				updated,
				updated.controlRequests.at(-1)!,
				{ entryId: origin.entryId, runTaskId: origin.runTaskId },
				previous,
				meta.now,
				() => meta.newExecutionId?.() ?? (meta.newId() as ExecutionId),
			);
		}
		const revision = board.revision + 1;
		const receipt: PlanCommandReceipt = {
			command: command.commandId,
			action: "update",
			...(command.control !== undefined ? { control: command.control } : {}),
			...(command.autonomous !== undefined ? { autonomous: command.autonomous } : {}),
			...(control !== undefined && origin ? { entryId: origin.entryId, callId: origin.callId } : {}),
			tree,
			title,
			changes,
			revision,
			at: meta.now,
		};
		return {
			board: {
				...board,
				revision,
				trees: { ...board.trees, [tree]: updated },
				...(execution ? { executions: { ...board.executions, [tree]: execution } } : {}),
				planReceipts: [...board.planReceipts, receipt].slice(-PLAN_RECEIPTS_MAX),
			},
			outcome: { tree, revision, result: { kind: "updated", tree, title } },
		};
	}
	if (command.kind === "plan-create") {
		if (hasLiveExecution(board.executions)) {
			fail(
				"invalid",
				"executionLive",
				"myroam.tasks: cannot replace the active goal while autonomous execution is live",
			);
		}
		if (command.autonomous === true) {
			if (meta.actor.kind !== "agent" || meta.autonomousStart === undefined) {
				fail(
					"forbidden",
					"executionOnlyPerson",
					"myroam.tasks: Goal Mode requires verified main-run person attribution",
				);
			}
			if (!command.tasks?.length) {
				fail("invalid", "emptyBatch", "myroam.tasks: goal_create requires at least one initial task");
			}
		}
		if (title === undefined || title === "")
			fail("invalid", "planTitleRequired", "myroam.tasks: a goal needs a title");
		if (title.length > 200) fail("invalid", "invalidCommand", "myroam.tasks: a goal title is too long");
		const activeTree = board.trees[board.active];
		if (activeTree?.controlRequests.some((request) => request.status === "pending"))
			fail("invalid", "pendingControls", "myroam.tasks: resolve pending control requests before switching goals");
		const id = meta.newId() as TreeId;
		if (Object.hasOwn(board.trees, id)) fail("invalid", "invalidCommand", "myroam.tasks: duplicate goal id");
		let created: TaskTree = {
			...emptyTree(id),
			title,
			...(command.description === undefined ? {} : { description: command.description }),
			...(command.expectedOutcome === undefined ? {} : { expectedOutcome: command.expectedOutcome }),
		};
		const usedAt = { ...board.usedAt, [id]: nextUseTime(board, meta.now) };
		let seed: PlanCommandReceipt["seed"];
		if (command.tasks) {
			const applied = applyCommand(
				created,
				{ kind: "create", commandId: command.commandId, tree: id, expectedRevision: 0, tasks: command.tasks },
				meta,
			);
			if (applied.result.kind !== "created")
				fail("invalid", "invalidCommand", "myroam.tasks: unexpected initial task result");
			created = applied.tree;
			seed = {
				summary: summarizeTree({ usedAt }, created),
				treeRevision: created.revision,
				tasks: applied.result.tasks,
			};
		}
		let execution: GoalExecution | undefined;
		if (command.autonomous === true && meta.autonomousStart !== undefined) {
			const execId = meta.newExecutionId ? meta.newExecutionId() : (meta.newId() as ExecutionId);
			execution = createRunningExecution({
				id: execId,
				tree: created,
				initiatedBy: meta.autonomousStart.initiator,
				source: "goal_create",
				origin: {
					kind: "goal_create",
					entryId: meta.autonomousStart.entryId,
					callId: meta.autonomousStart.callId,
				},
				binding: {
					...(meta.autonomousStart.conversationKey === undefined
						? {}
						: { conversationKey: meta.autonomousStart.conversationKey }),
					entryId: meta.autonomousStart.entryId,
				},
				phase: "running",
				now: meta.now,
			});
		}
		const revision = board.revision + 1;

		const receipt: PlanCommandReceipt = {
			command: command.commandId,
			revision,
			at: meta.now,
			action: "create",
			...(seed ? { seed } : {}),
			...(seedDigest ? { seedDigest } : {}),
			tree: id,
			title,
			...(execution === undefined
				? {}
				: {
						autonomous: true,
						executionId: execution.id,
						executionPhase: execution.phase,
						entryId: meta.autonomousStart!.entryId,
						callId: meta.autonomousStart!.callId,
					}),
		};
		const next: SessionBoard = {
			...board,
			active: id,
			trees: { ...board.trees, [id]: created },
			revision,
			usedAt,
			planReceipts: [...board.planReceipts, receipt].slice(-PLAN_RECEIPTS_MAX),
			...(execution === undefined ? {} : { executions: { ...board.executions, [id]: execution } }),
		};
		return {
			board: next,
			outcome: {
				tree: id,
				revision,
				result: {
					kind: "created",
					tree: id,
					title,
					...(seed ? { seed } : {}),
					...(execution === undefined
						? {}
						: { autonomous: true, executionId: execution.id, executionPhase: execution.phase }),
				},
			},
		};
	}
	if (command.kind !== "plan-activate") fail("invalid", "invalidCommand", "myroam.tasks: unknown goal command");
	if (command.tree !== board.active && hasLiveExecution(board.executions)) {
		fail("invalid", "executionLive", "myroam.tasks: cannot switch goals while autonomous execution is live");
	}
	if (command.tree === board.active) {
		const titleNow = board.trees[command.tree]?.title ?? DEFAULT_TREE_TITLE;
		const receipt: PlanCommandReceipt = {
			command: command.commandId,
			revision: board.revision,
			at: meta.now,
			action: "activate",
			tree: command.tree,
			title: titleNow,
		};
		return {
			board: {
				...board,
				planReceipts: [...board.planReceipts, receipt].slice(-PLAN_RECEIPTS_MAX),
			},
			outcome: {
				tree: command.tree,
				revision: board.revision,
				result: { kind: "activated", tree: command.tree, title: titleNow },
			},
		};
	}
	const target = board.trees[command.tree];
	if (target === undefined) fail("not-found", "planNotFound", `myroam.tasks: goal ${command.tree} does not exist`);
	if (
		board.trees[board.active]?.controlRequests.some((request) => request.status === "pending") ||
		target.controlRequests.some((request) => request.status === "pending")
	)
		fail("invalid", "pendingControls", "myroam.tasks: resolve pending control requests before switching goals");
	const revision = board.revision + 1;
	const used = nextUseTime(board, meta.now);
	const receipt: PlanCommandReceipt = {
		command: command.commandId,
		revision,
		at: meta.now,
		action: "activate",
		tree: target.id,
		title: target.title,
	};
	const next: SessionBoard = {
		...board,
		active: target.id,
		revision,
		usedAt: { ...board.usedAt, [target.id]: used },
		planReceipts: [...board.planReceipts, receipt].slice(-PLAN_RECEIPTS_MAX),
	};
	return {
		board: next,
		outcome: { tree: target.id, revision, result: { kind: "activated", tree: target.id, title: target.title } },
	};
}

export default defineFacet((host) => {
	thingServer(host, TasksSettingsKind, {
		values: [TasksSettingsValue],
		accepts: {
			1: {
				methods: {
					configure: {
						args: (old) => old,
						result: ({ planning, reminderInterval, toolMode }) => ({ planning, reminderInterval, toolMode }),
					},
				},
			},
		},
		implement: ({ thing, self }) => {
			const settings = TasksSettingsValue.at(self, thing);
			return {
				planning: () => self.derive([settings.value], ([value]) => value.planning),
				reminderInterval: () => self.derive([settings.value], ([value]) => value.reminderInterval),
				toolMode: () => self.derive([settings.value], ([value]) => value.toolMode),
				verification: () => self.derive([settings.value], ([value]) => value.verification ?? DEFAULT_VERIFICATION),
				reviewer: () => self.derive([settings.value], ([value]) => value.reviewer ?? null),
				configure: async (change, ctx) => {
					let written = defaultSettings();
					await settings.update((now) => {
						written = nextSettingsValue(now, change);
						now.planning = written.planning;
						now.reminderInterval = written.reminderInterval;
						now.toolMode = written.toolMode;
						now.verification = written.verification;
						if (written.reviewer === undefined) delete now.reviewer;
						else now.reviewer = written.reviewer;
						return now;
					}, ctx);
					return written;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await TasksSettingsValue.start(thing, nextSettingsValue(defaultSettings(), input), ctx);
		},
	});

	host.serve(TasksStore, (_params, self) => {
		const boards = self.document(Boards);
		return {
			board: boards,
			execute: async ({ session, actor, now, command, initiator, idleMode }, ctx): Promise<CommandOutcome> => {
				const outcome = await boards.change(
					session,
					(draft) => {
						// A plain copy of the stored board: the domain rules run on plain JSON and never on a draft proxy.
						const current = JSON.parse(JSON.stringify(draft)) as SessionBoard;
						if (
							actor.kind !== "plugin" &&
							Object.hasOwn(current.trees, command.tree) &&
							command.tree !== current.active
						)
							throw toChordError(
								new TaskError(
									"invalid",
									"planNotActive",
									`myroam.tasks: goal ${command.tree} is not active; switch to it first`,
								),
							);
						let applied;
						const tree = current.trees[command.tree] ?? emptyTree(command.tree);
						try {
							requireAgentGoal(current, command.tree, actor);
							if (Object.keys(current.trees).length === 0) current.active = command.tree;
							const previous = current.executions?.[tree.id];
							const live = isLiveExecution(previous);
							const resumable = previous !== undefined && RESUMABLE_EXECUTION_PHASES.has(previous.phase);
							applied = applyCommand(tree, command, {
								live,
								resumable,
								...(initiator ? { person: initiator.person } : {}),
								...(idleMode ? { settleControl: true } : {}),
								actor,
								now,
								newId: () => uuidv7(),
							});
							// Reject before sending a work message rather than silently running without Goal Mode.
							if (
								!applied.duplicate &&
								command.kind === "request-control" &&
								command.task === undefined &&
								(((command.action === "start" || command.action === "resume") &&
									autoMode(tree.auto, previous)) ||
									(command.action === "auto-on" && !idleMode && !tree.goalPaused && !resumable))
							)
								freezeObjective(tree);
							if (
								!applied.duplicate &&
								command.kind === "decide-control" &&
								command.decision === "acknowledge"
							) {
								const request = applied.tree.controlRequests.find((row) => row.id === command.request);
								if (request && request.scope.task === undefined) {
									const next = executionForControl(applied.tree, request, command.binding, previous, now);
									if (next !== undefined) {
										draft.executions = { ...current.executions, [tree.id]: next };
										draft.revision = current.revision + 1;
									}
								}
							}
						} catch (error) {
							throw toChordError(error);
						}
						if (applied.tree !== tree) {
							draft.trees = { ...current.trees, [command.tree]: applied.tree };
							if (draft.active !== current.active) draft.active = current.active;
						}
						return {
							tree: command.tree,
							revision: applied.tree.revision,
							result: applied.result,
							...(applied.duplicate ? { duplicate: true } : {}),
						};
					},
					ctx,
				);
				return outcome;
			},
			plan: async ({ session, actor, now, command, autonomousStart }, ctx): Promise<PlanCommandOutcome> => {
				return boards.change(
					session,
					(draft) => {
						const current = JSON.parse(JSON.stringify(draft)) as SessionBoard;
						let applied;
						try {
							applied = applyPlanCommand(current, command, {
								actor,
								now,
								newId: () => uuidv7(),
								newExecutionId: () => uuidv7() as ExecutionId,
								...(autonomousStart === undefined ? {} : { autonomousStart }),
							});
						} catch (error) {
							throw toChordError(error);
						}
						if (applied.board !== current) {
							draft.active = applied.board.active;
							draft.trees = applied.board.trees;
							draft.revision = applied.board.revision;
							draft.usedAt = applied.board.usedAt;
							draft.planReceipts = applied.board.planReceipts;
							if (applied.board.executions !== undefined) draft.executions = applied.board.executions;
						}
						return applied.outcome;
					},
					ctx,
				);
			},
			execution: async ({ session, actor, initiator, now, command }, ctx): Promise<ExecutionOutcome> => {
				return boards.change(
					session,
					(draft) => {
						const current = JSON.parse(JSON.stringify(draft)) as SessionBoard;
						let applied;
						try {
							applied = applyExecutionCommand(current, command, {
								actor,
								initiator,
								now,
								newExecutionId: () => uuidv7() as ExecutionId,
								newDeliveryId: () => uuidv7(),
							});
						} catch (error) {
							throw toChordError(error);
						}
						if (applied.board !== current) {
							draft.revision = applied.board.revision;
							draft.executions = applied.board.executions;
							draft.executionReceipts = applied.board.executionReceipts;
						}
						return applied.outcome;
					},
					ctx,
				);
			},
			transitionExecution: async ({ session, tree, now, transition }, ctx) => {
				return boards.change(
					session,
					(draft) => {
						const current = JSON.parse(JSON.stringify(draft)) as SessionBoard;
						const existing = current.executions?.[tree];
						const applied = applyExecutionTransition(existing, transition, now);
						if (!applied.applied || applied.execution === undefined) {
							return { applied: false, execution: existing ?? null };
						}
						draft.executions = { ...current.executions, [tree]: applied.execution };
						return { applied: true, execution: applied.execution };
					},
					ctx,
				);
			},
			executionReceipt: async ({ session, commandId }, ctx): Promise<ExecutionOutcome | null> => {
				const board = (await boards.get(session, ctx)) as SessionBoard | undefined;
				const found = board?.executionReceipts?.find((entry) => entry.command === commandId);
				if (found === undefined) return null;
				return {
					tree: found.tree,
					boardRevision: found.boardRevision,
					execution: found.execution,
					duplicate: true,
				};
			},
			readTree: async ({ session, tree }, ctx): Promise<TaskTree> => {
				const board = await boards.get(session, ctx);
				const found = board?.trees[tree];
				if (found === undefined) {
					throw invalid("args", `myroam.tasks: goal ${tree} does not exist`, {
						message: errorMessage("planNotFound"),
					});
				}
				return found as TaskTree;
			},
			revision: async ({ session, tree }, ctx) => {
				const board = await boards.get(session, ctx);
				return board?.trees[tree]?.revision ?? 0;
			},
		};
	});

	host.serve(
		TasksBoard,
		({ session }, _principal, _admitted, self) => {
			const store = self.get(TasksStore, {});
			const runtime = self.registry(ServerRuntime);
			const board = store.board.at(session);
			return {
				snapshot: self.derive([board], ([value]) => snapshotOf(session, value as SessionBoard)),
				execute: (args, ctx) => executeBoard(runtime.value, session, store, args.command, ctx),
				plan: (args, ctx) => executePlan(session, store, args.command, args.autonomousStart, ctx),
				execution: (args, ctx) => executeGoalExecution(runtime.value, session, store, args.command, ctx),
				transitionExecution: (args, ctx) =>
					transitionGoalExecution(session, store, args.tree, args.transition, ctx),
				readTree: (args, ctx) => store.readTree({ session, tree: args.tree }, ctx) as Promise<TaskTree>,
			};
		},
		{ admit },
	);
});

/** Admits people let in on session `session`'s agent thing, its own worker, and the server. */
function admit(
	{ session }: { readonly session: SessionId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	switch (principal.kind) {
		case "server":
			return constant(allow({}));
		case "worker":
			return constant(
				principal.session === session ? allow({}) : deny("myroam.tasks: a worker reaches no other session's tasks"),
			);
		case "person": {
			const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
			return self.derive([answer], ([given]) =>
				given === null ? deny("myroam.tasks: no access to this session") : allow({}),
			);
		}
	}
}

function actorOf(principal: PiRoamPrincipal | undefined): Actor {
	if (principal?.kind === "person") return { kind: "person", name: principal.name };
	if (principal?.kind === "worker") return { kind: "agent", name: "Agent" };
	return { kind: "plugin", name: "myroam.tasks" };
}

function toChordError(error: unknown): unknown {
	if (!(error instanceof TaskError)) return error;
	const message = errorMessage(error.key as TaskErrorKey);
	return error.reason === "forbidden"
		? forbidden(error.message, { message })
		: invalid("args", error.message, { message });
}

/** Settle the execution and task states in the same transaction, using the worker's current run. */
function executionForControl(
	tree: TaskTree,
	request: TaskTree["controlRequests"][number],
	binding: GoalExecution["binding"],
	previous: GoalExecution | undefined,
	now: EpochMs,
	newId: () => ExecutionId = () => uuidv7() as ExecutionId,
): GoalExecution | undefined {
	const action = request.action;
	const paused =
		tree.goalPaused ||
		tree.tasks.some((task) => !task.archived && task.execution === "paused") ||
		(previous && RESUMABLE_EXECUTION_PHASES.has(previous.phase));
	const auto = autoMode(tree.auto, previous);
	if (action === "pause" || !auto) {
		if (
			!previous ||
			(!isLiveExecution(previous) && !(action === "resume" && RESUMABLE_EXECUTION_PHASES.has(previous.phase)))
		)
			return;
		return {
			...previous,
			epoch: previous.epoch + 1,
			phase: action === "pause" ? "paused" : "stopped",
			updatedAt: now,
		};
	}
	if (isLiveExecution(previous) || (action === "auto-on" && paused)) return;
	if (!request.person || !binding?.entryId || !binding.runTaskId) return;
	return createRunningExecution({
		id: newId(),
		tree,
		initiatedBy: { person: request.person, name: request.requestedBy.name },
		source: "control",
		origin: { kind: "control", request: request.id },
		binding,
		phase: "running",
		now,
	});
}

/** Ticks on the session's agent thing that show a person may change the goal (Participant or above). */
const WRITE_TICKS = new Set(["send", "stop", "archive", "configure"]);

/** Refuses task, review, control and settings writes from a viewer; discussion comments keep their own delivery check. */
async function assertCanWrite(
	session: SessionId,
	command: Command | PlanCommand,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const principal = ctx.principal;
	if (principal?.kind !== "person" || command.kind === "comment") return;
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (
			answer === null ||
			!answer.ticks.some((tick) => WRITE_TICKS.has(tick)) ||
			(command.kind === "request-control" && command.task === undefined && !answer.ticks.includes("send"))
		) {
			throw forbidden("myroam.tasks: this caller may only read the goal", { message: errorMessage("readOnly") });
		}
	} finally {
		access.release();
	}
}

/**
 * Sends an accepted work control request to the main conversation as a plugin input. When a run is active the input is
 * queued as a steer and handled at its next step; when the session is idle it starts a run at once. The worker's main
 * boundary hook then acknowledges or rejects the pending request, and the agent pauses or continues the work.
 */
async function sendControlRequest(
	runtime: ServerRuntime,
	session: SessionId,
	command: Extract<Command, { kind: "request-control" }>,
	requestId: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const action = {
		pause: "Pause goal",
		resume: "Resume goal",
		start: "Start goal",
		"auto-on": "Enable Goal Mode",
		"auto-off": "Disable Goal Mode",
	}[command.action];
	const scope = command.task === undefined ? "whole goal" : `task ${command.task}`;
	const instruction =
		command.action === "auto-on" || command.action === "auto-off"
			? "Change the goal mode only. Do not start or resume paused work. Continue current work without interruption. Follow the latest task-control and goal-execution state."
			: command.action === "start"
				? "Start work on the active goal. Use task_list to check the tasks and update progress as you work."
				: command.action === "pause"
					? "Pause active work in this scope at a safe checkpoint and preserve saved progress. Do not advance paused tasks until a resume request is acknowledged. If other requested work remains, continue it; otherwise end the turn."
					: "Continue work in this scope from saved progress. Check blocked dependencies first, then continue eligible tasks and update the task board as you work.";
	const text = [
		"Tasks · Work control",
		"",
		`Request: ${action}`,
		`Scope: ${scope} (tree ${command.tree})`,
		"",
		instruction,
	].join("\n");
	try {
		await runtime.host.root(async (root) => {
			await (
				await root.get(SessionControl, { session })
			).send(
				{
					text,
					author: { kind: "plugin", plugin: tasksPlugin.name, name: "Tasks" },
					requestId: `myroam.tasks:control:${requestId}`,
					whenBusy: "steer",
				},
				root,
			);
		}, ctx);
	} catch {
		// The request stays pending and the next main boundary (or run end) settles it when the worker cannot be reached.
	}
}

/** The server object the board contract calls: check write permission, apply the command, then deliver an explicit comment if asked. */
async function executeBoard(
	runtime: ServerRuntime,
	session: SessionId,
	store: Reference<typeof TasksStore>,
	command: Command,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<CommandOutcome> {
	await assertCanWrite(session, command, ctx);
	const goalControl = command.kind === "request-control" && command.task === undefined;
	const person = ctx.principal?.kind === "person" ? ctx.principal : undefined;
	if (goalControl && !person)
		throw forbidden("Goal controls require a person", { message: errorMessage("executionOnlyPerson") });
	const idleMode =
		goalControl &&
		(command.action === "auto-on" || command.action === "auto-off") &&
		(await runtime.host.root(
			async (root) =>
				(await (await root.get(SessionControl, { session })).answer({ entries: 1 }, root)).state === "idle",
			ctx,
		));
	const outcome = await store.execute(
		{
			session,
			actor: actorOf(ctx.principal),
			now: epochNow(),
			command,
			idleMode,
			...(goalControl && person ? { initiator: { person: person.person, name: person.name } } : {}),
		},
		ctx,
	);
	if (
		command.kind === "request-control" &&
		outcome.result.kind === "requested" &&
		!idleMode &&
		!outcome.result.duplicate &&
		outcome.duplicate !== true
	) {
		await sendControlRequest(runtime, session, command, outcome.result.request, ctx);
	}
	if (
		command.kind !== "comment" ||
		command.deliver !== true ||
		outcome.result.kind !== "commented" ||
		outcome.duplicate === true
	)
		return outcome;
	const comment = outcome.result.comment;
	const data: TaskCommentEntryData = {
		tree: command.tree,
		task: command.task,
		comment,
		text: command.text.trim(),
	};
	const delivery = await deliverComment(runtime, session, data, ctx);
	let revision = outcome.revision;
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const current = await store.revision({ session, tree: command.tree }, ctx);
			const updated = await store.execute(
				{
					session,
					actor: { kind: "plugin", name: "myroam.tasks" },
					now: epochNow(),
					command: {
						kind: "delivery",
						commandId: `${command.commandId}:delivery` as CommandId,
						tree: command.tree,
						expectedRevision: current,
						comment,
						status: delivery.status,
						...(delivery.failure === undefined ? {} : { failure: delivery.failure }),
					},
				},
				ctx,
			);
			revision = updated.revision;
			break;
		} catch (error) {
			// Another write moved the revision between the two commits: try again with the revision now.
			if (attempt < 2 && isChordError(error, "invalid")) continue;
			break;
		}
	}
	return { ...outcome, revision, delivery };
}

/** Checks write permission and applies one goal command atomically on the board. */
async function executePlan(
	session: SessionId,
	store: Reference<typeof TasksStore>,
	command: PlanCommand,
	autonomousStart: AutonomousStart | undefined,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<PlanCommandOutcome> {
	if (
		(command.kind === "plan-create" && command.autonomous === true) ||
		(command.kind === "goal-update" && (command.autonomous !== undefined || command.control !== undefined))
	) {
		const principal = ctx.principal;
		if (principal?.kind !== "worker" || principal.session !== session || autonomousStart === undefined) {
			throw forbidden("myroam.tasks: Goal control requires this session's verified main worker", {
				message: errorMessage("executionOnlyPerson"),
			});
		}
		const initiatorPerson = autonomousStart.initiator.person.trim();
		if (initiatorPerson === "") {
			throw forbidden("myroam.tasks: Goal control requires a verified initiating person", {
				message: errorMessage("executionOnlyPerson"),
			});
		}
		const access = await ctx.get(SessionAccess, {
			session,
			callerKey: callerKey({
				kind: "person",
				person: initiatorPerson as never,
				name: autonomousStart.initiator.name,
			}),
		});
		try {
			const answer = await until(access.answer, (now) => now !== undefined, ctx);
			const canEdit = answer !== null && answer.ticks.some((tick) => WRITE_TICKS.has(tick));
			const canSend = answer !== null && answer.ticks.includes("send");
			if (!canEdit || !canSend) {
				throw forbidden("myroam.tasks: initiating person lacks edit and send access on this session", {
					message: errorMessage("readOnly"),
				});
			}
		} finally {
			access.release();
		}
		return store.plan({ session, actor: actorOf(principal), now: epochNow(), command, autonomousStart }, ctx);
	}
	await assertCanWrite(session, command, ctx);
	return store.plan({ session, actor: actorOf(ctx.principal), now: epochNow(), command }, ctx);
}

/** Checks person edit + send permission, rejects known busy starts, persists receipt before sending, and delivers once. */
async function executeGoalExecution(
	runtime: ServerRuntime,
	session: SessionId,
	store: Reference<typeof TasksStore>,
	command: ExecutionCommand,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<ExecutionOutcome> {
	const principal = ctx.principal;
	if (principal?.kind !== "person") {
		throw forbidden("myroam.tasks: only an authorized person may control goal execution", {
			message: errorMessage("executionOnlyPerson"),
		});
	}
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		const canEdit = answer !== null && answer.ticks.some((tick) => WRITE_TICKS.has(tick));
		const canSend = answer !== null && answer.ticks.includes("send");
		if (!canEdit || !canSend) {
			throw forbidden("myroam.tasks: caller needs edit and send access on this session", {
				message: errorMessage("readOnly"),
			});
		}
	} finally {
		access.release();
	}

	const needsDelivery = command.kind === "start" || command.kind === "resume";
	const prior = needsDelivery ? await store.executionReceipt({ session, commandId: command.commandId }, ctx) : null;
	if (prior === null && needsDelivery) {
		await assertSessionIdle(runtime, session, ctx);
	}

	const outcome = await store.execution(
		{
			session,
			actor: actorOf(principal),
			initiator: { person: principal.person, name: principal.name },
			now: epochNow(),
			command,
		},
		ctx,
	);
	if (!needsDelivery) return outcome;
	if (outcome.duplicate === true) {
		if (outcome.execution.phase !== "starting" || outcome.execution.deliveryStatus !== "pending") {
			return outcome;
		}
	}
	if (outcome.execution.origin.kind !== "panel") return outcome;
	const deliveryId = outcome.execution.origin.deliveryId;
	const action = command.kind as "start" | "resume";
	const delivered = await deliverExecutionStart(runtime, session, outcome.execution, action, deliveryId, ctx);
	if (delivered.ok) {
		const updated = await store.transitionExecution(
			{
				session,
				tree: outcome.tree,
				now: epochNow(),
				transition: {
					kind: "delivery",
					executionId: outcome.execution.id,
					epoch: outcome.execution.epoch,
					deliveryStatus: "sent",
				},
			},
			ctx,
		);
		return {
			...outcome,
			execution: (updated.execution as GoalExecution | null) ?? { ...outcome.execution, deliveryStatus: "sent" },
		};
	}
	const failed = await store.transitionExecution(
		{
			session,
			tree: outcome.tree,
			now: epochNow(),
			transition: {
				kind: "phase",
				executionId: outcome.execution.id,
				epoch: outcome.execution.epoch,
				phase: "interrupted",
				reason: delivered.reason.slice(0, 400),
			},
		},
		ctx,
	);
	return {
		...outcome,
		execution: (failed.execution as GoalExecution | null) ?? {
			...outcome.execution,
			phase: "interrupted",
			reason: delivered.reason.slice(0, 400),
		},
	};
}

/** Checks worker/server identity before applying an execution state transition. */
async function transitionGoalExecution(
	session: SessionId,
	store: Reference<typeof TasksStore>,
	tree: TreeId,
	transition: ExecutionTransition,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<{ readonly applied: boolean; readonly execution: GoalExecution | null }> {
	const principal = ctx.principal;
	const allowed = principal?.kind === "server" || (principal?.kind === "worker" && principal.session === session);
	if (!allowed) {
		throw forbidden("myroam.tasks: only the session worker may transition execution state", {
			message: errorMessage("onlyAgentDecides"),
		});
	}
	return store.transitionExecution({ session, tree, now: epochNow(), transition }, ctx) as Promise<{
		readonly applied: boolean;
		readonly execution: GoalExecution | null;
	}>;
}

async function assertSessionIdle(runtime: ServerRuntime, session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	try {
		const status = await runtime.host.root(
			async (root) => (await root.get(SessionControl, { session })).answer({ entries: 1 }, root),
			ctx,
		);
		if (status.state !== "idle") {
			throw invalid("args", "myroam.tasks: session is busy", {
				message: errorMessage("executionSessionBusy"),
			});
		}
	} catch (error) {
		if (isChordError(error, "invalid")) throw error;
		throw invalid("args", "myroam.tasks: session state unavailable", {
			message: errorMessage("executionSessionBusy"),
		});
	}
}

async function deliverExecutionStart(
	runtime: ServerRuntime,
	session: SessionId,
	execution: GoalExecution,
	action: "start" | "resume",
	deliveryId: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
	const principal = ctx.principal;
	if (principal?.kind !== "person") return { ok: false, reason: "Only a person may start goal execution." };
	let access;
	try {
		access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	} catch {
		return { ok: false, reason: "Session access check failed before delivery." };
	}
	const watching = new AbortController();
	const lost = new AbortController();
	const canAct = (now: { readonly ticks: readonly string[] } | null) =>
		now !== null && now.ticks.includes("send") && now.ticks.some((tick) => WRITE_TICKS.has(tick));
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (!canAct(answer)) return { ok: false, reason: "Edit or send access was revoked before delivery." };
		void until(access.answer, (now) => !canAct(now), withAbortSignal(watching.signal, ctx)).then(
			() => lost.abort(),
			() => {
				if (!watching.signal.aborted) lost.abort();
			},
		);
		const data: TaskExecutionEntryData = {
			executionId: execution.id,
			tree: execution.tree,
			epoch: execution.epoch,
			action,
			deliveryId,
		};
		const lines = [
			action === "resume" ? "Tasks · Resume autonomous goal" : "Tasks · Start autonomous goal",
			"",
			`Goal: ${execution.tree}`,
			`Objective (data): ${JSON.stringify(execution.objective)}`,
			...(execution.constraints === undefined
				? []
				: [`Constraints (data): ${JSON.stringify(execution.constraints)}`]),
			"",
			"Work through the active goal tasks until the objective is met. Update task stages, steps, result, and verifiable evidence before concluding with a requirement-by-requirement summary.",
		];
		await runtime.host.root(
			async (root) =>
				(await root.get(SessionControl, { session })).send(
					{
						text: lines.join("\n"),
						author: { kind: "plugin", plugin: tasksPlugin.name, name: "Tasks" },
						entry: { kind: TaskExecutionEntry.kind, data },
						requestId: `myroam.tasks:execution:${deliveryId}`,
						whenBusy: "followUp",
					},
					root,
				),
			withAbortSignal(lost.signal, ctx),
		);
		return { ok: true };
	} catch (error) {
		if (lost.signal.aborted || isChordError(error, "forbidden")) {
			return { ok: false, reason: "Access was revoked during delivery." };
		}
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
		};
	} finally {
		watching.abort();
		access.release();
	}
}

/**
 * Sends an explicit comment to the session's agent through the sessions plugin's `SessionControl`, as the person who
 * wrote it and only while they hold Send on the session's agent thing. The stored comment stays saved either way.
 */
async function deliverComment(
	runtime: ServerRuntime,
	session: SessionId,
	data: TaskCommentEntryData,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<DeliveryOutcome> {
	const principal = ctx.principal;
	if (principal?.kind !== "person") return { status: "failed", failure: "forbidden" };
	let access;
	try {
		access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	} catch (error) {
		if (isChordError(error, "forbidden")) return { status: "failed", failure: "forbidden" };
		return { status: "failed", failure: "failed" };
	}
	const watching = new AbortController();
	const lost = new AbortController();
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (answer === null || !answer.ticks.includes("send")) return { status: "failed", failure: "forbidden" };
		const canSend = (now: { readonly ticks: readonly string[] } | null) => now?.ticks.includes("send") === true;
		void until(access.answer, (now) => !canSend(now), withAbortSignal(watching.signal, ctx)).then(
			() => lost.abort(),
			() => {
				if (!watching.signal.aborted) lost.abort();
			},
		);
		await runtime.host.root(
			async (root) =>
				(await root.get(SessionControl, { session })).send(
					{
						text: commentEnvelope(data),
						author: { kind: "person", person: principal.person, name: principal.name },
						entry: { kind: TaskCommentEntry.kind, data },
						requestId: `myroam.tasks:${data.tree}:${data.comment}`,
						whenBusy: "followUp",
					},
					root,
				),
			withAbortSignal(lost.signal, ctx),
		);
		return { status: "sent" };
	} catch (error) {
		if (lost.signal.aborted || isChordError(error, "forbidden")) return { status: "failed", failure: "forbidden" };
		if (
			isChordError(error, "released") ||
			isChordError(error, "gone") ||
			isChordError(error, "unavailable") ||
			isChordError(error, "not_ready")
		)
			return { status: "failed", failure: "unavailable" };
		return { status: "failed", failure: "failed" };
	} finally {
		watching.abort();
		access.release();
	}
}

/** `data`'s comment as data the model reads: stored text escaped inside a tag, never agent instructions. */
function commentEnvelope(data: TaskCommentEntryData): string {
	return `<task-comment tree="${escapeMarkup(data.tree)}" task="${escapeMarkup(data.task)}" comment="${escapeMarkup(data.comment)}">${escapeMarkup(data.text)}</task-comment>`;
}

function escapeMarkup(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

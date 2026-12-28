// Goal execution state, schemas, pure progress fingerprinting, stall accounting, and person-only execution command
// transitions. Execution lives beside each task tree on `SessionBoard`, strictly separate from weighted task progress.

import {
	arr,
	bool,
	type Brand,
	type EpochMs,
	EpochMs as EpochMsSchema,
	int,
	lit,
	nul,
	obj,
	oneOf,
	opt,
	str,
	type Static,
	union,
} from "@earendil-works/pi-roam/v1";
import {
	CommandId as CommandIdSchema,
	DEFAULT_TREE_TITLE,
	fail,
	ReviewerRef,
	type Task,
	TreeId as TreeIdSchema,
	type TreeId,
	VerificationMode,
} from "./task.ts";

export type ExecutionId = Brand<string, "myroam.tasks.execution">;
export const ExecutionId = str<ExecutionId>({ min: 1, max: 120, pattern: "^[A-Za-z0-9_.:-]+$" });

export const ExecutionPhase = oneOf(
	"starting",
	"running",
	"evaluating",
	"paused",
	"blocked",
	"interrupted",
	"stopped",
	"completed",
);
export type ExecutionPhase = Static<typeof ExecutionPhase>;

export const LIVE_EXECUTION_PHASES: ReadonlySet<ExecutionPhase> = new Set(["starting", "running", "evaluating"]);
export const RESUMABLE_EXECUTION_PHASES: ReadonlySet<ExecutionPhase> = new Set(["paused", "blocked", "interrupted"]);
export const STALL_LIMIT = 3;
export const EXECUTION_RECEIPTS_MAX = 200;

export const ExecutionSource = oneOf("panel", "goal_create", "control");
export type ExecutionSource = Static<typeof ExecutionSource>;

export const ExecutionInitiator = obj({
	person: str({ min: 1, max: 120 }),
	name: str({ max: 120 }),
});
export type ExecutionInitiator = Static<typeof ExecutionInitiator>;

export const ExecutionOrigin = union([
	obj({ kind: lit("control"), request: str({ min: 1, max: 160 }) }),
	obj({ kind: lit("panel"), deliveryId: str({ min: 1, max: 160 }) }),
	obj({
		kind: lit("goal_create"),
		entryId: str({ min: 1, max: 160 }),
		callId: str({ min: 1, max: 200 }),
	}),
]);
export type ExecutionOrigin = Static<typeof ExecutionOrigin>;

export const ExecutionBinding = obj({
	conversationKey: opt(str({ min: 1, max: 64 })),
	entryId: opt(str({ min: 1, max: 160 })),
	submissionId: opt(str({ min: 1, max: 160 })),
	runTaskId: opt(str({ min: 1, max: 160 })),
});
export type ExecutionBinding = Static<typeof ExecutionBinding>;

export const EvaluationVerdict = obj({
	verdict: oneOf("met", "not_met", "blocked"),
	reason: str({ max: 400 }),
	missing: arr(str({ max: 300 }), { max: 20 }),
});
export type EvaluationVerdict = Static<typeof EvaluationVerdict>;

export const EvaluationAttempt = obj({
	key: str({ min: 1, max: 240 }),
	answerId: str({ min: 1, max: 160 }),
	claim: str({ max: 2000 }),
	evidenceRevision: int({ min: 0 }),
	startedAt: EpochMsSchema,
	status: oneOf("pending", "done"),
	result: opt(EvaluationVerdict),
	reviewer: opt(ReviewerRef),
	usageRecorded: opt(bool()),
});
export type EvaluationAttempt = Static<typeof EvaluationAttempt>;

export const GoalExecution = obj({
	id: ExecutionId,
	tree: TreeIdSchema,
	epoch: int({ min: 1 }),
	initiatedBy: ExecutionInitiator,
	source: ExecutionSource,
	origin: ExecutionOrigin,
	objective: str({ min: 1, max: 2000 }),
	constraints: opt(str({ max: 2000 })),
	phase: ExecutionPhase,
	binding: opt(ExecutionBinding),
	lastDecisionKey: opt(str({ max: 240 })),
	progressFingerprint: opt(str({ max: 128 })),
	consecutiveStalls: int({ min: 0 }),
	reason: opt(str({ max: 400 })),
	verification: opt(VerificationMode),
	reviewer: opt(ReviewerRef),
	evaluationAttempt: opt(EvaluationAttempt),
	deliveryStatus: opt(oneOf("pending", "sent", "failed")),
	startedAt: EpochMsSchema,
	updatedAt: EpochMsSchema,
});
export type GoalExecution = Static<typeof GoalExecution>;

export const ExecutionAction = oneOf("start", "pause", "resume", "stop");
export type ExecutionAction = Static<typeof ExecutionAction>;

export const ExecutionCommand = obj({
	kind: ExecutionAction,
	commandId: CommandIdSchema,
	tree: TreeIdSchema,
	expectedBoardRevision: int({ min: 0 }),
	expectedTreeRevision: int({ min: 0 }),
	expectedEpoch: opt(int({ min: 1 })),
});
export type ExecutionCommand = Static<typeof ExecutionCommand>;

export const ExecutionReceipt = obj({
	command: CommandIdSchema,
	action: ExecutionAction,
	tree: TreeIdSchema,
	expectedEpoch: opt(int({ min: 1 })),
	boardRevision: int({ min: 0 }),
	at: EpochMsSchema,
	execution: GoalExecution,
});
export type ExecutionReceipt = Static<typeof ExecutionReceipt>;

export const ExecutionOutcome = obj({
	tree: TreeIdSchema,
	boardRevision: int({ min: 0 }),
	execution: GoalExecution,
	duplicate: opt(bool()),
});
export type ExecutionOutcome = Static<typeof ExecutionOutcome>;

export const ExecutionTransition = union([
	obj({
		kind: lit("bind-running"),
		executionId: ExecutionId,
		epoch: int({ min: 1 }),
		binding: ExecutionBinding,
		deliveryStatus: opt(oneOf("pending", "sent", "failed")),
	}),
	obj({
		kind: lit("delivery"),
		executionId: ExecutionId,
		epoch: int({ min: 1 }),
		deliveryStatus: oneOf("pending", "sent", "failed"),
		reason: opt(str({ max: 400 })),
	}),
	obj({
		kind: lit("phase"),
		executionId: ExecutionId,
		epoch: int({ min: 1 }),
		phase: oneOf("running", "evaluating", "paused", "blocked", "interrupted", "completed"),
		reason: opt(str({ max: 400 })),
		lastDecisionKey: opt(str({ max: 240 })),
		progressFingerprint: opt(str({ max: 128 })),
		consecutiveStalls: opt(int({ min: 0 })),
		verification: opt(VerificationMode),
		reviewer: opt(ReviewerRef),
		binding: opt(ExecutionBinding),
		evaluationAttempt: opt(union([EvaluationAttempt, nul()])),
	}),
	obj({
		kind: lit("begin-evaluation"),
		executionId: ExecutionId,
		epoch: int({ min: 1 }),
		attempt: EvaluationAttempt,
		verification: VerificationMode,
		reviewer: opt(ReviewerRef),
	}),
	obj({
		kind: lit("finish-evaluation"),
		executionId: ExecutionId,
		epoch: int({ min: 1 }),
		attemptKey: str({ min: 1, max: 240 }),
		result: EvaluationVerdict,
		usageRecorded: bool(),
		nextPhase: oneOf("running", "blocked", "completed"),
		reason: opt(str({ max: 400 })),
		lastDecisionKey: opt(str({ max: 240 })),
		progressFingerprint: opt(str({ max: 128 })),
		consecutiveStalls: opt(int({ min: 0 })),
	}),
]);
export type ExecutionTransition = Static<typeof ExecutionTransition>;

/** Older goals and autonomous goal_create have an execution but no explicit mode yet. */
export function autoMode(setting: boolean | undefined, execution: GoalExecution | undefined): boolean {
	return setting ?? (execution !== undefined && execution.phase !== "stopped");
}

export function isLiveExecution(execution: Pick<GoalExecution, "phase"> | undefined): boolean {
	return execution !== undefined && LIVE_EXECUTION_PHASES.has(execution.phase);
}

export function hasLiveExecution(executions: Readonly<Record<string, GoalExecution>> | undefined): boolean {
	if (executions === undefined) return false;
	return Object.values(executions).some(isLiveExecution);
}

export function activeExecutionOf(
	active: TreeId,
	executions: Readonly<Record<string, GoalExecution>> | undefined,
): GoalExecution | undefined {
	return executions?.[active];
}

/** Freeze a nonempty execution objective from `expectedOutcome`, `description`, or a meaningful title. */
export function freezeObjective(tree: {
	readonly title: string;
	readonly description?: string;
	readonly expectedOutcome?: string;
}): string {
	const outcome = tree.expectedOutcome?.trim() ?? "";
	if (outcome !== "") return outcome.slice(0, 2000);
	const description = tree.description?.trim() ?? "";
	if (description !== "") return description.slice(0, 2000);
	const title = tree.title.trim();
	if (title === "" || title === DEFAULT_TREE_TITLE) {
		fail(
			"invalid",
			"executionObjectiveRequired",
			"myroam.tasks: autonomous execution requires a nonempty expectedOutcome, description, or meaningful title",
		);
	}
	return title.slice(0, 2000);
}

/** Pure 64-bit FNV-1a hex digest (host-independent; no node:crypto dependency). */
function fnv1a64(input: string): string {
	let hash = 0xcbf29ce484222325n;
	const prime = 0x100000001b3n;
	const mask = 0xffffffffffffffffn;
	for (let i = 0; i < input.length; i++) {
		hash ^= BigInt(input.charCodeAt(i));
		hash = (hash * prime) & mask;
	}
	return hash.toString(16).padStart(16, "0");
}

/**
 * Deterministic fingerprint of material task progress. Deliberately excludes timestamps, active timers,
 * receipts, comments, events and chatter so idle updates do not reset no-progress stall detection.
 */
export function progressFingerprintOf(tasks: readonly Task[]): string {
	const material = tasks
		.filter((task) => !task.archived)
		.map((task) => ({
			id: task.id,
			parentId: task.parentId,
			stage: task.stage,
			execution: task.execution,
			blockReason: task.blockReason ?? "",
			requiresReview: task.requiresReview,
			steps: task.steps.map((step) => ({ id: step.id, done: step.done })),
			evidence: task.evidence,
			result: task.result,
		}))
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return fnv1a64(JSON.stringify(material));
}

export function nextStallOutcome(
	execution: Pick<GoalExecution, "progressFingerprint" | "lastDecisionKey" | "consecutiveStalls">,
	nextFingerprint: string,
	decisionKey: string,
	hasVerifiedLiveWork: boolean,
): { readonly consecutiveStalls: number; readonly blocked: boolean } {
	if (
		hasVerifiedLiveWork ||
		(execution.progressFingerprint !== undefined && nextFingerprint !== execution.progressFingerprint)
	) {
		return { consecutiveStalls: 0, blocked: false };
	}
	const consecutiveStalls =
		execution.lastDecisionKey === decisionKey || execution.progressFingerprint === nextFingerprint
			? execution.consecutiveStalls + 1
			: 1;
	return { consecutiveStalls, blocked: consecutiveStalls >= STALL_LIMIT };
}

export type ExecutionBoardSlice = {
	readonly active: TreeId;
	readonly revision: number;
	readonly trees: Readonly<
		Record<
			string,
			{
				readonly id: TreeId;
				readonly title: string;
				readonly description?: string;
				readonly expectedOutcome?: string;
				readonly revision: number;
				readonly tasks: readonly Task[];
			}
		>
	>;
	readonly executions?: Readonly<Record<string, GoalExecution>>;
	readonly executionReceipts?: readonly ExecutionReceipt[];
};

export function createRunningExecution(input: {
	readonly id: ExecutionId;
	readonly tree: {
		readonly id: TreeId;
		readonly title: string;
		readonly description?: string;
		readonly expectedOutcome?: string;
		readonly tasks: readonly Task[];
	};
	readonly initiatedBy: ExecutionInitiator;
	readonly source: ExecutionSource;
	readonly origin: ExecutionOrigin;
	readonly binding?: ExecutionBinding;
	readonly phase: "starting" | "running";
	readonly deliveryStatus?: "pending" | "sent" | "failed";
	readonly now: EpochMs;
}): GoalExecution {
	const objective = freezeObjective(input.tree);
	const constraints = input.tree.description?.trim() || undefined;
	return {
		id: input.id,
		tree: input.tree.id,
		epoch: 1,
		initiatedBy: input.initiatedBy,
		source: input.source,
		origin: input.origin,
		objective,
		...(constraints === undefined ? {} : { constraints: constraints.slice(0, 2000) }),
		phase: input.phase,
		...(input.binding === undefined ? {} : { binding: input.binding }),
		progressFingerprint: progressFingerprintOf(input.tree.tasks),
		consecutiveStalls: 0,
		...(input.deliveryStatus === undefined ? {} : { deliveryStatus: input.deliveryStatus }),
		startedAt: input.now,
		updatedAt: input.now,
	};
}

/**
 * Apply one person-only `ExecutionCommand` to a plain copy of the board slice.
 * Never mutates input; idempotent on `commandId`.
 */
export function applyExecutionCommand<T extends ExecutionBoardSlice>(
	board: T,
	command: ExecutionCommand,
	meta: {
		readonly actor: { readonly kind: "person" | "agent" | "plugin"; readonly name: string };
		readonly initiator?: ExecutionInitiator;
		readonly now: EpochMs;
		readonly newExecutionId: () => ExecutionId;
		readonly newDeliveryId: () => string;
	},
): { readonly board: T; readonly outcome: ExecutionOutcome } {
	if (meta.actor.kind !== "person" || meta.initiator === undefined) {
		fail(
			"forbidden",
			"executionOnlyPerson",
			"myroam.tasks: only an authorized person may control goal execution here",
		);
	}
	const receipts = board.executionReceipts ?? [];
	const existingReceipt = receipts.find((entry) => entry.command === command.commandId);
	if (existingReceipt !== undefined) {
		const same =
			existingReceipt.action === command.kind &&
			existingReceipt.tree === command.tree &&
			existingReceipt.expectedEpoch === command.expectedEpoch;
		if (!same) {
			fail(
				"invalid",
				"planCommandConflict",
				"myroam.tasks: this execution command id was already used for a different request",
			);
		}
		return {
			board,
			outcome: {
				tree: existingReceipt.tree,
				boardRevision: existingReceipt.boardRevision,
				execution: existingReceipt.execution,
				duplicate: true,
			},
		};
	}

	if (command.tree !== board.active) {
		fail("invalid", "planNotActive", `myroam.tasks: goal ${command.tree} is not active`);
	}
	const tree = board.trees[command.tree];
	if (tree === undefined) {
		fail("not-found", "planNotFound", `myroam.tasks: goal ${command.tree} does not exist`);
	}
	if (command.expectedBoardRevision !== board.revision || command.expectedTreeRevision !== tree.revision) {
		fail("stale", "staleRevision", "myroam.tasks: the goal changed before this execution command ran");
	}

	const executions = board.executions ?? {};
	const current = executions[command.tree];
	let nextExecution: GoalExecution;

	switch (command.kind) {
		case "start": {
			if (!tree.tasks.some((task) => !task.archived)) {
				fail("invalid", "emptyBatch", "myroam.tasks: add at least one task before starting autonomous execution");
			}
			if (hasLiveExecution(executions)) {
				fail("invalid", "executionLive", "myroam.tasks: another goal execution is already running in this session");
			}
			if (current !== undefined && RESUMABLE_EXECUTION_PHASES.has(current.phase)) {
				fail(
					"invalid",
					"executionStateInvalid",
					`myroam.tasks: goal execution is ${current.phase}; resume or stop it instead of starting a new one`,
				);
			}
			nextExecution = createRunningExecution({
				id: meta.newExecutionId(),
				tree,
				initiatedBy: meta.initiator,
				source: "panel",
				origin: { kind: "panel", deliveryId: meta.newDeliveryId() },
				phase: "starting",
				deliveryStatus: "pending",
				now: meta.now,
			});
			break;
		}
		case "pause": {
			if (current === undefined || !isLiveExecution(current)) {
				fail("invalid", "executionStateInvalid", "myroam.tasks: only a live execution can be paused");
			}
			if (command.expectedEpoch !== undefined && command.expectedEpoch !== current.epoch) {
				fail("stale", "staleRevision", "myroam.tasks: execution epoch is stale");
			}
			nextExecution = {
				...current,
				epoch: current.epoch + 1,
				phase: "paused",
				reason: "Paused by user",
				updatedAt: meta.now,
			};
			break;
		}
		case "resume": {
			if (current === undefined || !RESUMABLE_EXECUTION_PHASES.has(current.phase)) {
				fail(
					"invalid",
					"executionStateInvalid",
					"myroam.tasks: only a paused, blocked, or interrupted execution can resume",
				);
			}
			if (hasLiveExecution(executions)) {
				fail("invalid", "executionLive", "myroam.tasks: another goal execution is already running in this session");
			}
			if (command.expectedEpoch !== undefined && command.expectedEpoch !== current.epoch) {
				fail("stale", "staleRevision", "myroam.tasks: execution epoch is stale");
			}
			const { reason: _r, evaluationAttempt: _e, lastDecisionKey: _d, binding: _b, ...base } = current;
			nextExecution = {
				...base,
				epoch: current.epoch + 1,
				initiatedBy: meta.initiator,
				origin: { kind: "panel", deliveryId: meta.newDeliveryId() },
				phase: "starting",
				deliveryStatus: "pending",
				progressFingerprint: progressFingerprintOf(tree.tasks),
				consecutiveStalls: 0,
				updatedAt: meta.now,
			};
			break;
		}
		case "stop": {
			if (current === undefined || (!isLiveExecution(current) && !RESUMABLE_EXECUTION_PHASES.has(current.phase))) {
				fail("invalid", "executionStateInvalid", "myroam.tasks: there is no active or paused execution to stop");
			}
			if (command.expectedEpoch !== undefined && command.expectedEpoch !== current.epoch) {
				fail("stale", "staleRevision", "myroam.tasks: execution epoch is stale");
			}
			const { evaluationAttempt: _e, ...base } = current;
			nextExecution = {
				...base,
				epoch: current.epoch + 1,
				phase: "stopped",
				reason: "Stopped by user",
				updatedAt: meta.now,
			};
			break;
		}
	}

	const boardRevision = board.revision + 1;
	const receipt: ExecutionReceipt = {
		command: command.commandId,
		action: command.kind,
		tree: command.tree,
		...(command.expectedEpoch === undefined ? {} : { expectedEpoch: command.expectedEpoch }),
		boardRevision,
		at: meta.now,
		execution: nextExecution,
	};
	const nextBoard: T = {
		...board,
		revision: boardRevision,
		executions: { ...executions, [command.tree]: nextExecution },
		executionReceipts: [...receipts, receipt].slice(-EXECUTION_RECEIPTS_MAX),
	};
	return {
		board: nextBoard,
		outcome: {
			tree: command.tree,
			boardRevision,
			execution: nextExecution,
		},
	};
}

/**
 * Apply one worker/server execution state transition guarded by `(executionId, epoch)`.
 * Stale epochs or mismatched execution IDs are ignored (`applied: false`) without error or mutation.
 */
export function applyExecutionTransition(
	execution: GoalExecution | undefined,
	transition: ExecutionTransition,
	now: EpochMs,
): { readonly applied: boolean; readonly execution: GoalExecution | undefined } {
	if (execution === undefined || execution.id !== transition.executionId || execution.epoch !== transition.epoch) {
		return { applied: false, execution };
	}
	switch (transition.kind) {
		case "bind-running": {
			if (execution.phase !== "starting" && execution.phase !== "running") {
				return { applied: false, execution };
			}
			return {
				applied: true,
				execution: {
					...execution,
					phase: "running",
					binding: { ...execution.binding, ...transition.binding },
					...(transition.deliveryStatus === undefined ? {} : { deliveryStatus: transition.deliveryStatus }),
					updatedAt: now,
				},
			};
		}
		case "delivery": {
			if (execution.phase !== "starting" && execution.phase !== "running") {
				return { applied: false, execution };
			}
			return {
				applied: true,
				execution: {
					...execution,
					deliveryStatus: transition.deliveryStatus,
					...(transition.reason === undefined ? {} : { reason: transition.reason }),
					updatedAt: now,
				},
			};
		}
		case "phase": {
			if (!isLiveExecution(execution) && transition.phase !== "interrupted") {
				return { applied: false, execution };
			}
			const { reason: oldReason, evaluationAttempt: oldAttempt, ...base } = execution;
			const nextReason = transition.reason ?? (transition.phase === "running" ? undefined : oldReason);
			const nextAttempt =
				transition.evaluationAttempt === null ? undefined : (transition.evaluationAttempt ?? oldAttempt);
			const nextEpoch =
				transition.phase === "paused" ||
				transition.phase === "blocked" ||
				transition.phase === "interrupted" ||
				transition.phase === "completed"
					? execution.epoch + 1
					: execution.epoch;
			return {
				applied: true,
				execution: {
					...base,
					epoch: nextEpoch,
					phase: transition.phase,
					...(nextReason === undefined ? {} : { reason: nextReason }),
					...(transition.lastDecisionKey === undefined ? {} : { lastDecisionKey: transition.lastDecisionKey }),
					...(transition.progressFingerprint === undefined
						? {}
						: { progressFingerprint: transition.progressFingerprint }),
					...(transition.consecutiveStalls === undefined
						? {}
						: { consecutiveStalls: transition.consecutiveStalls }),
					...(transition.verification === undefined ? {} : { verification: transition.verification }),
					...(transition.reviewer === undefined ? {} : { reviewer: transition.reviewer }),
					...(transition.binding === undefined
						? {}
						: { binding: { ...execution.binding, ...transition.binding } }),
					...(nextAttempt === undefined ? {} : { evaluationAttempt: nextAttempt }),
					updatedAt: now,
				},
			};
		}
		case "begin-evaluation": {
			if (execution.phase !== "running" && execution.phase !== "evaluating") {
				return { applied: false, execution };
			}
			return {
				applied: true,
				execution: {
					...execution,
					phase: "evaluating",
					verification: transition.verification,
					...(transition.reviewer === undefined ? {} : { reviewer: transition.reviewer }),
					evaluationAttempt: transition.attempt,
					updatedAt: now,
				},
			};
		}
		case "finish-evaluation": {
			if (execution.phase !== "evaluating") {
				return { applied: false, execution };
			}
			if (execution.evaluationAttempt?.key !== transition.attemptKey) {
				return { applied: false, execution };
			}
			const nextEpoch =
				transition.nextPhase === "blocked" || transition.nextPhase === "completed"
					? execution.epoch + 1
					: execution.epoch;
			return {
				applied: true,
				execution: {
					...execution,
					epoch: nextEpoch,
					phase: transition.nextPhase,
					...(transition.reason === undefined ? {} : { reason: transition.reason }),
					...(transition.lastDecisionKey === undefined ? {} : { lastDecisionKey: transition.lastDecisionKey }),
					...(transition.progressFingerprint === undefined
						? {}
						: { progressFingerprint: transition.progressFingerprint }),
					...(transition.consecutiveStalls === undefined
						? {}
						: { consecutiveStalls: transition.consecutiveStalls }),
					evaluationAttempt: {
						...execution.evaluationAttempt,
						status: "done",
						result: transition.result,
						usageRecorded: transition.usageRecorded,
					},
					updatedAt: now,
				},
			};
		}
	}
}

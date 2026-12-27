// Autonomous goal evaluation: reads the global verification policy without silently defaulting to self-check,
// applies deterministic checks (pending control requests, human review, paused/blocked tasks, empty goals, objective
// evidence claims, and non-progress stall accounting), and executes as a Durable `onYield` hook task so decisions are
// recoverable and re-check run/epoch authority before returning a continuation.

import type { Context } from "@earendil-works/pi-roam/v1";
import { withTicks } from "@earendil-works/pi-roam/v1";
import type { HeldThing } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	defineTask,
	type EntryRecord,
	LiveDoc,
	type TaskRuntime,
	type UserInput,
	type YieldDecision,
} from "@earendil-works/pi-roam/v1/worker";
import {
	type ExecutionTransition,
	type GoalExecution,
	isLiveExecution,
	nextStallOutcome,
	progressFingerprintOf,
	type ReviewerRef,
	type Task,
	type TasksSettingsKind,
	type TasksSnapshot,
	type TaskTree,
	type TreeId,
	type VerificationMode,
} from "./contract.ts";
import { tasksPlugin } from "./plugin.ts";

/** Result of reading the global verification policy for autonomous evaluation (never coerces unavailable to `self`). */
export type VerificationPolicyRead =
	| { readonly kind: "ok"; readonly verification: VerificationMode; readonly reviewer?: ReviewerRef }
	| { readonly kind: "unavailable"; readonly reason: string };

/** Reads the live global verification policy from the held `TasksSettingsKind` thing without silent defaults. */
export function readVerificationPolicyFromThing(
	settingsThing: HeldThing<typeof TasksSettingsKind> | undefined,
): VerificationPolicyRead {
	if (settingsThing === undefined) {
		return { kind: "unavailable", reason: "Verification settings are unavailable." };
	}
	if (settingsThing.ref.state.value.kind !== "live") {
		return { kind: "unavailable", reason: "Verification settings are not ready." };
	}
	const read = withTicks(settingsThing.ref, "read");
	if (read === undefined) {
		return { kind: "unavailable", reason: "Verification settings read access is unavailable." };
	}
	const verification = read.verification.value;
	if (verification !== "self" && verification !== "independent") {
		return { kind: "unavailable", reason: "Verification policy value is invalid." };
	}
	const reviewer = read.reviewer.value;
	if (verification === "independent") {
		if (reviewer === null || reviewer.provider.trim() === "" || reviewer.model.trim() === "") {
			return { kind: "unavailable", reason: "Independent verification requires a configured reviewer model." };
		}
		return {
			kind: "ok",
			verification: "independent",
			reviewer: { provider: reviewer.provider.trim(), model: reviewer.model.trim() },
		};
	}
	return {
		kind: "ok",
		verification: "self",
		...(reviewer === null ? {} : { reviewer }),
	};
}

/** Input passed from `onYield` to the durable evaluation task. */
export type EvaluateTaskInput = {
	readonly executionId: string;
	readonly tree: TreeId;
	readonly epoch: number;
	readonly originEntryId: string;
};

type EvaluateTaskState = { readonly phase: "evaluate" };

export type EvaluateTaskDeps = {
	readonly readSnapshot: (context: Context) => Promise<TasksSnapshot>;
	readonly transitionExecution: (
		tree: TreeId,
		transition: ExecutionTransition,
		context: Context,
	) => Promise<{ readonly applied: boolean; readonly execution: GoalExecution | null }>;
	readonly readVerificationPolicy: () => VerificationPolicyRead;
};

const BARE_COMPLETION_RE = /^(all\s+)?(done|complete[d]?|finished|ok|ready|lgtm)[.!\s]*$/i;
const EVIDENCE_SIGNAL_RE =
	/\b(evidence|verified|verify|verification|passed|pass(?:es|ed)?|tested|tests?|checked|checks?|summary|requirements?|outcome|confirmed|results?)\b/i;

/** Extracts plain assistant text from a committed entry. */
export function extractAnswerText(entry: EntryRecord | undefined): string {
	if (entry?.model === undefined) return "";
	const parts: string[] = [];
	for (const message of entry.model) {
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			if (block.type === "text" && block.text.trim() !== "") parts.push(block.text.trim());
		}
	}
	return parts.join("\n").trim();
}

/**
 * Checks whether a final claim contains objective-level evidence instead of a bare completion phrase.
 * Accepts answers that are substantive and either reference actual task evidence/results or clearly summarize
 * verification against the goal's outcome.
 */
export function hasObjectiveEvidenceClaim(answerText: string, tree: Pick<TaskTree, "tasks">): boolean {
	const trimmed = answerText.trim();
	if (trimmed.length < 24 || BARE_COMPLETION_RE.test(trimmed)) return false;
	const lower = trimmed.toLowerCase();
	const refsStoredEvidence = tree.tasks
		.filter((task) => !task.archived)
		.some((task) => {
			for (const item of task.evidence) {
				const snippet = item.trim().toLowerCase();
				if (snippet.length >= 6 && lower.includes(snippet.slice(0, Math.min(snippet.length, 48)))) return true;
			}
			const result = task.result.trim().toLowerCase();
			if (result.length >= 6 && lower.includes(result.slice(0, Math.min(result.length, 48)))) return true;
			return false;
		});
	if (refsStoredEvidence) return true;
	return trimmed.length >= 32 && EVIDENCE_SIGNAL_RE.test(trimmed);
}

/** Deterministic pre-evaluation decision before any self-check completion or independent reviewer call. */
export type DeterministicDecision =
	| { readonly kind: "pause"; readonly reason: string }
	| { readonly kind: "block"; readonly reason: string }
	| { readonly kind: "continue"; readonly decisionKey: string; readonly text: string }
	| { readonly kind: "ready-to-verify" };

function taskLabel(task: Task): string {
	return `${JSON.stringify(task.title)} [${task.stage}${task.execution === "normal" ? "" : `, ${task.execution}`}]`;
}

function continuationText(lines: readonly string[]): UserInput {
	return [{ type: "text", text: `<goal-continuation>\n${lines.join("\n")}\n</goal-continuation>` }];
}

/**
 * Pure deterministic checks run on every bound `onYield` answer.
 * Never approves human-review tasks and never fabricates missing evidence.
 */
export function evaluateDeterministic(
	execution: Pick<GoalExecution, "objective" | "constraints">,
	tree: Pick<TaskTree, "tasks" | "controlRequests">,
	answerText: string,
): DeterministicDecision {
	if (tree.controlRequests.some((request) => request.status === "pending")) {
		return { kind: "pause", reason: "Pending task control request requires attention." };
	}
	const active = tree.tasks.filter((task) => !task.archived);
	if (active.length === 0) {
		return { kind: "block", reason: "No active tasks remain in this goal." };
	}
	const open = active.filter((task) => task.stage !== "done");
	if (open.length > 0) {
		const workable = open.filter((task) => task.stage !== "review" && task.execution === "normal");
		const reviewWaiting = open.filter((task) => task.stage === "review");
		if (reviewWaiting.length > 0 && workable.length === 0) {
			return { kind: "pause", reason: "Human review is required before continuing." };
		}
		const paused = open.filter((task) => task.execution === "paused");
		if (paused.length > 0 && workable.length === 0 && reviewWaiting.length === 0) {
			return { kind: "pause", reason: "Remaining tasks are paused." };
		}
		const blocked = open.filter((task) => task.execution === "blocked");
		if (workable.length === 0 && blocked.length > 0) {
			const detail = blocked
				.map((task) => task.blockReason?.trim() || task.title)
				.filter((s) => s !== "")
				.slice(0, 3)
				.join("; ");
			return { kind: "block", reason: `Remaining tasks are blocked: ${detail}`.slice(0, 400) };
		}
		const listed = (workable.length > 0 ? workable : open)
			.slice(0, 8)
			.map((task) => `- ${taskLabel(task)}`);
		const decisionKey = `incomplete:${open
			.map((task) => `${task.id}:${task.stage}:${task.execution}`)
			.sort()
			.join(",")}`;
		return {
			kind: "continue",
			decisionKey,
			text: [
				"Goal execution is not complete yet.",
				`Objective (data): ${JSON.stringify(execution.objective)}`,
				"Open tasks (data):",
				...listed,
				"Continue with the next safe step, update task stage and evidence on the board, and do not claim completion until all required work is verified.",
			].join("\n"),
		};
	}
	const missingEvidence = active.filter((task) => task.evidence.length === 0);
	if (missingEvidence.length > 0) {
		const decisionKey = `task-evidence:${missingEvidence
			.map((task) => task.id)
			.sort()
			.join(",")}`;
		return {
			kind: "continue",
			decisionKey,
			text: [
				"All tasks are marked done, but some lack recorded evidence.",
				`Tasks missing evidence (data): ${missingEvidence.map((task) => JSON.stringify(task.title)).join(", ")}`,
				"Record verifiable evidence with task_update, then provide a requirement-by-requirement summary.",
			].join("\n"),
		};
	}
	if (!hasObjectiveEvidenceClaim(answerText, tree)) {
		return {
			kind: "continue",
			decisionKey: `missing-claim:${progressFingerprintOf(tree.tasks)}`,
			text: [
				"All tasks are marked done, but the final answer does not summarize objective-level evidence.",
				`Objective (data): ${JSON.stringify(execution.objective)}`,
				"Provide a concise requirement-by-requirement summary citing the verifiable evidence before completing this goal.",
			].join("\n"),
		};
	}
	return { kind: "ready-to-verify" };
}

async function finishTask(
	runtime: TaskRuntime<EvaluateTaskInput, EvaluateTaskState, YieldDecision, object>,
	decision: YieldDecision,
	context: Context,
): Promise<void> {
	await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: decision } }), context);
}

/** Creates the Durable `onYield` evaluation task bound to the session worker's dependencies. */
export function createGoalEvaluateTask(deps: EvaluateTaskDeps) {
	return defineTask<EvaluateTaskInput, EvaluateTaskState, YieldDecision>({
		name: tasksPlugin.id("evaluate"),
		version: 1,
		initial: () => ({ phase: "evaluate" }),
		phases: {
			evaluate: async (task, runtime, context) => {
				const live = await runtime.snapshot(LiveDoc, runtime.conversationId, context);
				const run = live?.run;
				if (run === undefined || run.first === undefined) {
					await finishTask(runtime, {}, context);
					return;
				}
				if (String(run.first) !== task.input.originEntryId) {
					await finishTask(runtime, {}, context);
					return;
				}
				if (live?.runFailure?.first !== undefined && live.runFailure.first === run.first) {
					await finishTask(runtime, {}, context);
					return;
				}
				const answerEntryId = run.yield?.answer;
				if (answerEntryId === undefined) {
					await finishTask(runtime, {}, context);
					return;
				}
				const snapshot = await deps.readSnapshot(context);
				const exec = snapshot.execution;
				if (
					exec === undefined ||
					exec.id !== task.input.executionId ||
					exec.tree !== task.input.tree ||
					exec.epoch !== task.input.epoch ||
					snapshot.tree.id !== task.input.tree ||
					!isLiveExecution(exec)
				) {
					await finishTask(runtime, {}, context);
					return;
				}
				if (exec.binding?.entryId !== undefined && exec.binding.entryId !== task.input.originEntryId) {
					await finishTask(runtime, {}, context);
					return;
				}
				const answerEntry = await runtime.entry(answerEntryId, context);
				const answerText = extractAnswerText(answerEntry);
				const policy = deps.readVerificationPolicy();
				const deterministic = evaluateDeterministic(exec, snapshot.tree, answerText);

				if (deterministic.kind === "pause") {
					await deps.transitionExecution(
						exec.tree,
						{
							kind: "phase",
							executionId: exec.id,
							epoch: exec.epoch,
							phase: "paused",
							reason: deterministic.reason,
						},
						context,
					);
					await finishTask(runtime, {}, context);
					return;
				}
				if (deterministic.kind === "block") {
					await deps.transitionExecution(
						exec.tree,
						{
							kind: "phase",
							executionId: exec.id,
							epoch: exec.epoch,
							phase: "blocked",
							reason: deterministic.reason,
						},
						context,
					);
					await finishTask(runtime, {}, context);
					return;
				}
				// Missing, not-ready, or revoked settings must block explicitly instead of assuming self-check.
				if (policy.kind !== "ok") {
					await deps.transitionExecution(
						exec.tree,
						{
							kind: "phase",
							executionId: exec.id,
							epoch: exec.epoch,
							phase: "blocked",
							reason: policy.reason,
						},
						context,
					);
					await finishTask(runtime, {}, context);
					return;
				}

				const nextFingerprint = progressFingerprintOf(snapshot.tree.tasks);
				if (deterministic.kind === "continue") {
					const stall = nextStallOutcome(exec, nextFingerprint, deterministic.decisionKey, false);
					if (stall.blocked) {
						await deps.transitionExecution(
							exec.tree,
							{
								kind: "phase",
								executionId: exec.id,
								epoch: exec.epoch,
								phase: "blocked",
								reason: "No material progress after 3 consecutive checks. Review the goal and resume manually.",
								lastDecisionKey: deterministic.decisionKey,
								progressFingerprint: nextFingerprint,
								consecutiveStalls: stall.consecutiveStalls,
								verification: policy.verification,
								...(policy.reviewer === undefined ? {} : { reviewer: policy.reviewer }),
							},
							context,
						);
						await finishTask(runtime, {}, context);
						return;
					}
					const updated = await deps.transitionExecution(
						exec.tree,
						{
							kind: "phase",
							executionId: exec.id,
							epoch: exec.epoch,
							phase: "running",
							lastDecisionKey: deterministic.decisionKey,
							progressFingerprint: nextFingerprint,
							consecutiveStalls: stall.consecutiveStalls,
							verification: policy.verification,
							...(policy.reviewer === undefined ? {} : { reviewer: policy.reviewer }),
						},
						context,
					);
					if (!updated.applied) {
						await finishTask(runtime, {}, context);
						return;
					}
					await finishTask(runtime, { continue: continuationText([deterministic.text]) }, context);
					return;
				}

				if (policy.verification === "self") {
					await deps.transitionExecution(
						exec.tree,
						{
							kind: "phase",
							executionId: exec.id,
							epoch: exec.epoch,
							phase: "completed",
							reason: "Self-check passed with objective evidence summary.",
							lastDecisionKey: `completed:${String(answerEntryId)}`,
							progressFingerprint: nextFingerprint,
							consecutiveStalls: 0,
							verification: "self",
						},
						context,
					);
					await finishTask(runtime, {}, context);
					return;
				}

				await deps.transitionExecution(
					exec.tree,
					{
						kind: "phase",
						executionId: exec.id,
						epoch: exec.epoch,
						phase: "blocked",
						reason: "Independent model verification is not available yet.",
						verification: "independent",
						...(policy.reviewer === undefined ? {} : { reviewer: policy.reviewer }),
					},
					context,
				);
				await finishTask(runtime, {}, context);
			},
		},
		abort: async (_task, runtime, context) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
		},
	});
}

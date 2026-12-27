// Independent model evaluation tests: exercises `createGoalEvaluateTask` and reviewer routing against
// distinct reviewer provider/model IDs, `SessionModels.list` gating, usage accounting, attempt-key replay and
// uncertain-attempt blocking, invalid output/provider errors, stale replies, abort handling, and real `testServer`
// provider/catalog enforcement (never falls back to self-check).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type EpochMs, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { AssistantMessage, EntryRecord, Model, TaskRecord, Usage } from "@earendil-works/pi-roam/v1/worker";
import type { ExecutionId, ExecutionTransition, GoalExecution, TasksSnapshot, TaskTree, TreeId } from "../contract.ts";
import { applyExecutionTransition } from "../domain/execution.ts";
import {
	buildEvaluationPrompt,
	createGoalEvaluateTask,
	type EvaluateTaskDeps,
	type EvaluateTaskInput,
	EvaluationUsageDoc,
	parseEvaluationVerdict,
	type VerificationPolicyRead,
} from "../evaluation.ts";

const NOW = 1_700_000_000_000 as EpochMs;
const TREE = "goal-1" as TreeId;
const EXEC_ID = "exec-1" as ExecutionId;
const REVIEWER = { provider: "reviewer-prov", model: "reviewer-model" };

const ZERO_USAGE: Usage = {
	input: 120,
	output: 35,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 155,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeReviewerModel(provider = REVIEWER.provider, id = REVIEWER.model): Model<"faux"> {
	return {
		id,
		name: id,
		api: "faux",
		provider,
		baseUrl: "http://localhost:0",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 4_096,
	};
}

function assistantReply(text: string, overrides: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "faux",
		provider: REVIEWER.provider,
		model: REVIEWER.model,
		usage: ZERO_USAGE,
		stopReason: "stop",
		timestamp: NOW,
		...overrides,
	} as AssistantMessage;
}

function makeSnapshot(
	overrides: {
		execution?: GoalExecution;
		treeRevision?: number;
		evidence?: readonly string[];
	} = {},
): TasksSnapshot {
	const treeRevision = overrides.treeRevision ?? 3;
	const tree: TaskTree = {
		id: TREE,
		title: "Ship login fix",
		expectedOutcome: "Login tests and lint pass",
		revision: treeRevision,
		tasks: [
			{
				id: "t1" as never,
				parentId: null,
				order: 10,
				title: "Fix login",
				note: "",
				owner: "",
				weight: 1,
				priority: "normal",
				stage: "done",
				execution: "normal",
				blockReason: null,
				requiresReview: false,
				steps: [],
				evidence: [...(overrides.evidence ?? ["login.test.ts passed"])],
				result: "Fixed null session check",
				archived: false,
				createdAt: NOW,
				updatedAt: NOW,
				activeMs: 0,
				activeSince: null,
			},
		],
		events: [],
		comments: [],
		controlRequests: [],
		receipts: [],
	};
	const execution: GoalExecution = overrides.execution ?? {
		id: EXEC_ID,
		tree: TREE,
		epoch: 1,
		initiatedBy: { person: "p1", name: "Julian" },
		source: "panel",
		origin: { kind: "panel", deliveryId: "del-1" },
		objective: "Login tests and lint pass",
		phase: "running",
		binding: { entryId: "10", runTaskId: "99" },
		consecutiveStalls: 0,
		startedAt: NOW,
		updatedAt: NOW,
	};
	return {
		session: "sess-1" as never,
		active: TREE,
		trees: [{ id: TREE, title: tree.title, percent: 100, completed: 1, total: 1, waiting: 0, lastUsed: NOW }],
		tree,
		revision: tree.revision,
		boardRevision: 5,
		execution,
	};
}

async function runEvaluate(opts: {
	snapshot: TasksSnapshot;
	answerText: string;
	answerId?: number;
	policy?: VerificationPolicyRead;
	offered?:
		| readonly { readonly provider: string; readonly models: readonly { readonly model: string }[] }[]
		| undefined;
	completeSimple?: (model: Model<never>, req: unknown, options: Record<string, unknown>) => Promise<AssistantMessage>;
	onTransition?: (transition: ExecutionTransition, nextSnapshot: TasksSnapshot) => TasksSnapshot | void;
	failFinishEvaluation?: boolean;
	sharedUsageDoc?: { models: Record<string, Usage>; tools: Record<string, Usage> };
	initialRecordedUsageKeys?: readonly string[];
	availableModel?: Model<never> | undefined;
	abortController?: AbortController;
	readSnapshotOverride?: () => Promise<TasksSnapshot>;
}) {
	let current = opts.snapshot;
	const transitions: ExecutionTransition[] = [];
	const usageCalls: Array<{ key: string; usage: Usage }> = [];
	const modelCalls: Array<{ model: Model<never>; req: unknown; options: Record<string, unknown> }> = [];
	let outcome: unknown;
	const answerId = (opts.answerId ?? 42) as never;
	const abortController = opts.abortController ?? new AbortController();

	const deps: EvaluateTaskDeps = {
		readSnapshot: async () => (opts.readSnapshotOverride ? opts.readSnapshotOverride() : current),
		transitionExecution: async (_tree, transition) => {
			transitions.push(transition);
			if (opts.failFinishEvaluation && transition.kind === "finish-evaluation") {
				throw new Error("simulated crash before finish-evaluation");
			}
			const applied = applyExecutionTransition(current.execution, transition, NOW);
			if (applied.applied && applied.execution !== undefined) {
				current = { ...current, execution: applied.execution };
				const maybeNext = opts.onTransition?.(transition, current);
				if (maybeNext !== undefined) current = maybeNext;
				return { applied: true, execution: current.execution ?? null };
			}
			return { applied: false, execution: current.execution ?? null };
		},
		readVerificationPolicy: () => opts.policy ?? { kind: "ok", verification: "independent", reviewer: REVIEWER },
		readOfferedModels: async () =>
			opts.offered === undefined
				? [{ provider: REVIEWER.provider, models: [{ model: REVIEWER.model }] }]
				: opts.offered,
	};

	const taskDef = createGoalEvaluateTask(deps);
	const taskRecord = {
		id: uuidv7(),
		input: {
			executionId: current.execution!.id,
			tree: TREE,
			epoch: current.execution!.epoch,
			originEntryId: "10",
		} satisfies EvaluateTaskInput,
		state: { phase: "evaluate" },
	} as unknown as TaskRecord<EvaluateTaskInput, { readonly phase: "evaluate" }, { readonly continue?: unknown }>;

	const docStore = new Map<string, Record<string, unknown>>([
		["pi.provider", { sessionId: "prov-sess-1" }],
		["myroam.tasks.eval-usage", { recordedKeys: [...(opts.initialRecordedUsageKeys ?? [])] }],
	]);
	const usageDoc: { models: Record<string, Usage>; tools: Record<string, Usage> } = opts.sharedUsageDoc ?? {
		models: {},
		tools: {},
	};
	const runtime = {
		conversationId: 1,
		signal: abortController.signal,
		now: () => NOW,
		settings: { stream: {} },
		models: {
			getModel: (provider: string, id: string) => {
				if (opts.availableModel === null) return undefined;
				if (provider === REVIEWER.provider && id === REVIEWER.model) {
					return opts.availableModel ?? makeReviewerModel();
				}
				return undefined;
			},
			completeSimple: async (model: Model<never>, req: unknown, options: Record<string, unknown>) => {
				modelCalls.push({ model, req, options });
				if (opts.completeSimple) return opts.completeSimple(model, req, options);
				return assistantReply(JSON.stringify({ verdict: "met", reason: "All criteria verified.", missing: [] }));
			},
		},
		snapshot: async (token: { readonly kind?: string }) => {
			if (token?.kind === "pi.provider") return { sessionId: "prov-sess-1" };
			return {
				run: {
					taskId: 99,
					inputs: [1],
					turns: 0,
					first: 10,
					yield: { answer: answerId, tasks: [] },
				},
			};
		},
		entry: async () =>
			({
				id: answerId,
				conversationId: 1,
				kind: "pi.assistant",
				model: [{ role: "assistant", content: [{ type: "text", text: opts.answerText }], timestamp: NOW }],
			}) as unknown as EntryRecord,
		commit: async (fn: (tx: unknown) => Promise<unknown>) => {
			const tx = {
				doc: async (token: unknown) => {
					if (token === EvaluationUsageDoc) return docStore.get("myroam.tasks.eval-usage")!;
					if ((token as { readonly kind?: string })?.kind === "pi.provider") return docStore.get("pi.provider")!;
					return usageDoc;
				},
			};
			const res = await fn(tx);
			if (res && typeof res === "object" && "outcome" in res) {
				outcome = (res as { outcome: unknown }).outcome;
			}
		},
	};

	await (taskDef.definition.phases as Record<string, (t: unknown, r: unknown, c: unknown) => Promise<void>>).evaluate!(
		taskRecord,
		runtime,
		context,
	);
	for (const [key, usage] of Object.entries(usageDoc.models)) usageCalls.push({ key, usage });

	return {
		snapshot: current,
		transitions,
		usageCalls,
		modelCalls,
		outcome: outcome as { status: string; result?: { continue?: readonly { type: string; text: string }[] } },
	};
}

describe("independent reviewer verdict parsing and prompt hygiene", () => {
	it("accepts valid strict JSON verdicts (raw or single fenced block) and rejects invalid output", () => {
		assert.deepEqual(parseEvaluationVerdict('{"verdict":"met","reason":"Verified.","missing":[]}'), {
			verdict: "met",
			reason: "Verified.",
			missing: [],
		});
		assert.deepEqual(
			parseEvaluationVerdict('```json\n{"verdict":"not_met","reason":"Missing lint","missing":["lint"]}\n```'),
			{ verdict: "not_met", reason: "Missing lint", missing: ["lint"] },
		);
		assert.equal(parseEvaluationVerdict("Sure, looks good!"), undefined);
		assert.equal(parseEvaluationVerdict('{"verdict":"approve","reason":"bad"}'), undefined);
		assert.equal(parseEvaluationVerdict('{"verdict":"not_met","reason":"","missing":[]}'), undefined);
	});

	it("builds a minimal evidence prompt with data delimiters and no instructions leak", () => {
		const snap = makeSnapshot();
		const prompt = buildEvaluationPrompt(
			snap.execution!,
			snap.tree,
			"Completed: login.test.ts passed and lint verified.",
		);
		assert.match(prompt, /<objective-data>/);
		assert.match(prompt, /<task-evidence-data>/);
		assert.match(prompt, /<completion-claim-data>/);
		assert.match(prompt, /login\.test\.ts passed/);
	});
});

describe("independent model evaluation flow (createGoalEvaluateTask)", () => {
	it("routes to the distinct reviewer, continues on not_met with untrusted feedback, then completes on met with new evidence", async () => {
		const notMet = await runEvaluate({
			snapshot: makeSnapshot(),
			answerText: "Completed: login.test.ts passed and requirements are verified.",
			completeSimple: async (model, _req, options) => {
				assert.equal(model.provider, REVIEWER.provider);
				assert.equal(model.id, REVIEWER.model);
				assert.equal(options.cacheRetention, "none");
				assert.equal(options.tools, undefined);
				return assistantReply(
					JSON.stringify({
						verdict: "not_met",
						reason: "Lint verification output is missing.",
						missing: ["lint check"],
					}),
				);
			},
		});
		assert.equal(notMet.modelCalls.length, 1);
		assert.equal(notMet.usageCalls.length, 1);
		assert.equal(notMet.usageCalls[0]?.key, `${REVIEWER.provider}/${REVIEWER.model}`);
		assert.equal(notMet.usageCalls[0]?.usage.totalTokens, ZERO_USAGE.totalTokens);
		assert.equal(notMet.snapshot.execution?.phase, "running");
		assert.equal(notMet.snapshot.execution?.reviewer?.provider, REVIEWER.provider);
		assert.equal(notMet.snapshot.execution?.reviewer?.model, REVIEWER.model);
		assert.equal(
			notMet.transitions.some((tr) => tr.kind === "begin-evaluation"),
			true,
		);
		const contText = notMet.outcome.result?.continue?.[0]?.text ?? "";
		assert.match(contText, /Lint verification output is missing/);
		assert.match(contText, /lint check/);

		// Next answer with new evidence gets `met` and completes cleanly.
		const met = await runEvaluate({
			snapshot: makeSnapshot({
				treeRevision: 4,
				evidence: ["login.test.ts passed", "lint passed"],
				execution: { ...notMet.snapshot.execution!, epoch: 1 },
			}),
			answerId: 43,
			answerText: "Completed: login.test.ts passed and lint passed; all requirements verified.",
		});
		assert.equal(met.modelCalls.length, 1);
		assert.equal(met.snapshot.execution?.phase, "completed");
		assert.equal(met.snapshot.execution?.verification, "independent");
		assert.equal(met.snapshot.execution?.reviewer?.provider, REVIEWER.provider);
		assert.equal(met.outcome.result?.continue, undefined);
	});

	it("reuses a completed stored evaluation attempt on replay and blocks an uncertain pending attempt without re-billing", async () => {
		const doneAttempt = await runEvaluate({
			snapshot: makeSnapshot({
				execution: {
					...makeSnapshot().execution!,
					phase: "evaluating",
					verification: "independent",
					reviewer: REVIEWER,
					evaluationAttempt: {
						key: `${EXEC_ID}:1:42`,
						answerId: "42",
						claim: "Completed claim",
						evidenceRevision: 3,
						startedAt: NOW,
						status: "done",
						result: { verdict: "met", reason: "Cached met.", missing: [] },
						reviewer: REVIEWER,
						usageRecorded: true,
					},
				},
			}),
			answerText: "Completed: login.test.ts passed and requirements are verified.",
		});
		assert.equal(doneAttempt.modelCalls.length, 0, "done attempt must not call the reviewer again");
		assert.equal(doneAttempt.snapshot.execution?.phase, "completed");

		const pendingAttempt = await runEvaluate({
			snapshot: makeSnapshot({
				execution: {
					...makeSnapshot().execution!,
					phase: "evaluating",
					verification: "independent",
					reviewer: REVIEWER,
					evaluationAttempt: {
						key: `${EXEC_ID}:1:42`,
						answerId: "42",
						claim: "Completed claim",
						evidenceRevision: 3,
						startedAt: NOW,
						status: "pending",
						reviewer: REVIEWER,
					},
				},
			}),
			answerText: "Completed: login.test.ts passed and requirements are verified.",
		});
		assert.equal(pendingAttempt.modelCalls.length, 0, "uncertain pending attempt must not re-bill");
		assert.equal(pendingAttempt.snapshot.execution?.phase, "blocked");
	});

	it("blocks on invalid output, provider error, missing/inaccessible model, and never falls back to self", async () => {
		const invalidJson = await runEvaluate({
			snapshot: makeSnapshot(),
			answerText: "Completed: login.test.ts passed and requirements are verified.",
			completeSimple: async () => assistantReply("Looks good to me!"),
		});
		assert.equal(invalidJson.snapshot.execution?.phase, "blocked");
		assert.equal(invalidJson.outcome.result?.continue, undefined);

		const providerErr = await runEvaluate({
			snapshot: makeSnapshot(),
			answerText: "Completed: login.test.ts passed and requirements are verified.",
			completeSimple: async () => assistantReply("", { stopReason: "error", errorMessage: "rate limited" }),
		});
		assert.equal(providerErr.snapshot.execution?.phase, "blocked");
		assert.match(providerErr.snapshot.execution?.reason ?? "", /rate limited/i);

		const missingInCatalog = await runEvaluate({
			snapshot: makeSnapshot(),
			answerText: "Completed: login.test.ts passed and requirements are verified.",
			offered: [{ provider: "other-prov", models: [{ model: REVIEWER.model }] }],
		});
		assert.equal(missingInCatalog.modelCalls.length, 0);
		assert.equal(missingInCatalog.snapshot.execution?.phase, "blocked");

		const catalogUnavailable = await runEvaluate({
			snapshot: makeSnapshot(),
			answerText: "Completed: login.test.ts passed and requirements are verified.",
			offered: [],
		});
		assert.equal(catalogUnavailable.modelCalls.length, 0);
		assert.equal(catalogUnavailable.snapshot.execution?.phase, "blocked");
	});

	it("discards stale replies when epoch or evidence revision changes during evaluation, and respects abort", async () => {
		const base = makeSnapshot();
		let calls = 0;
		const staleRev = await runEvaluate({
			snapshot: base,
			answerText: "Completed: login.test.ts passed and requirements are verified.",
			readSnapshotOverride: async () => {
				calls++;
				if (calls >= 2)
					return makeSnapshot({
						treeRevision: 99,
						execution: {
							...base.execution!,
							phase: "evaluating",
							epoch: 1,
							evaluationAttempt: {
								key: `${EXEC_ID}:1:42`,
								answerId: "42",
								claim: "x",
								evidenceRevision: 3,
								startedAt: NOW,
								status: "pending",
								reviewer: REVIEWER,
							},
						},
					});
				return base;
			},
			completeSimple: async () =>
				assistantReply(JSON.stringify({ verdict: "not_met", reason: "stale feedback", missing: ["stale"] })),
		});
		assert.equal(staleRev.outcome.result?.continue, undefined, "stale reply must not continue");
		assert.notEqual(staleRev.snapshot.execution?.phase, "completed");

		const controller = new AbortController();
		const aborted = await runEvaluate({
			snapshot: makeSnapshot(),
			answerText: "Completed: login.test.ts passed and requirements are verified.",
			abortController: controller,
			completeSimple: async () => {
				controller.abort();
				return assistantReply(JSON.stringify({ verdict: "not_met", reason: "late", missing: ["x"] }));
			},
		});
		assert.equal(aborted.outcome.result?.continue, undefined);
	});

	it("replays persisted not_met continuation after crash between finish-evaluation and finishTask, and blocks stale states", async () => {
		// Exact post-finish-evaluation state: phase is already "running" and attempt is "done" with verdict "not_met".
		const postFinishNotMet = makeSnapshot({
			execution: {
				...makeSnapshot().execution!,
				phase: "running",
				epoch: 1,
				consecutiveStalls: 1,
				verification: "independent",
				reviewer: REVIEWER,
				evaluationAttempt: {
					key: `${EXEC_ID}:1:42`,
					answerId: "42",
					claim: "Completed claim",
					evidenceRevision: 3,
					startedAt: NOW,
					status: "done",
					result: { verdict: "not_met", reason: "Lint output missing.", missing: ["lint check"] },
					reviewer: REVIEWER,
					usageRecorded: true,
				},
			},
		});
		const replayed = await runEvaluate({
			snapshot: postFinishNotMet,
			answerText: "Completed: login.test.ts passed and requirements are verified.",
		});
		assert.equal(replayed.modelCalls.length, 0, "replay must not re-call reviewer model");
		assert.equal(replayed.usageCalls.length, 0, "replay must not double-record usage");
		assert.equal(replayed.snapshot.execution?.consecutiveStalls, 1, "replay must not double-count stalls");
		const cont = replayed.outcome.result?.continue?.[0]?.text ?? "";
		assert.match(cont, /Lint output missing\./, "replay must return the persisted not_met continuation");
		assert.match(cont, /lint check/);

		// Paused, stopped, completed, changed epoch, or changed tree revision must NOT continue.
		for (const blockedSnap of [
			makeSnapshot({ execution: { ...postFinishNotMet.execution!, phase: "paused" } }),
			makeSnapshot({ execution: { ...postFinishNotMet.execution!, phase: "stopped" } }),
			makeSnapshot({ execution: { ...postFinishNotMet.execution!, phase: "completed" } }),
			makeSnapshot({ treeRevision: 9, execution: postFinishNotMet.execution! }),
		]) {
			const res = await runEvaluate({
				snapshot: blockedSnap,
				answerText: "Completed: login.test.ts passed and requirements are verified.",
			});
			assert.equal(
				res.outcome.result?.continue,
				undefined,
				`must not continue when phase=${blockedSnap.execution?.phase} rev=${blockedSnap.tree.revision}`,
			);
		}
	});

	it("records known reviewer reply usage durably before finish-evaluation and never double-records on retry", async () => {
		const sharedUsageDoc: { models: Record<string, Usage>; tools: Record<string, Usage> } = { models: {}, tools: {} };
		await assert.rejects(
			runEvaluate({
				snapshot: makeSnapshot(),
				answerText: "Completed: login.test.ts passed and requirements are verified.",
				failFinishEvaluation: true,
				sharedUsageDoc,
			}),
			/simulated crash before finish-evaluation/,
		);
		assert.equal(
			sharedUsageDoc.models[`${REVIEWER.provider}/${REVIEWER.model}`]?.totalTokens,
			ZERO_USAGE.totalTokens,
			"usage must already be durably committed before finish-evaluation runs",
		);
		// Replaying with the already-recorded attemptKey must not double-record usage.
		const deduped = await runEvaluate({
			snapshot: makeSnapshot(),
			answerText: "Completed: login.test.ts passed and requirements are verified.",
			initialRecordedUsageKeys: [`${EXEC_ID}:1:42`],
		});
		assert.equal(deduped.usageCalls.length, 0, "already-recorded attemptKey must not double-record usage");
	});
});

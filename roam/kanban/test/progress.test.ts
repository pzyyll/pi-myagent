// M3b: Weighted progress (3:1 = 75%, 1/2), pinned goal tracking when active goal switches,
// task requiresReview not equating to card Review, 100% -> Review with evidence, reopen rollback,
// sync error blocking acceptance, and permission-stripped summary.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { Task, TaskId, TaskTree, TreeId } from "../../tasks/contract.ts";
import { type EpochMs, emptyBoardState } from "../contract.ts";
import { applyAcceptCard, applyCreateCard, applyUpsertBinding, KanbanDomainError } from "../store.server.ts";
import { applyQueueDispatch } from "../dispatch.server.ts";
import {
	applyBindGoal,
	applySyncGoalError,
	applySyncGoalTree,
	redactCardForReader,
} from "../integrations/tasks.server.ts";

function task(overrides: Partial<Task> & Pick<Task, "id" | "title" | "weight" | "stage">): Task {
	return {
		parentId: null,
		order: 10,
		note: "",
		owner: "",
		priority: "normal",
		execution: "normal",
		blockReason: null,
		requiresReview: false,
		steps: [],
		evidence: [],
		result: "",
		archived: false,
		activeMs: 0,
		activeSince: null,
		updatedAt: 1000 as EpochMs,
		createdAt: 1000 as EpochMs,
		...overrides,
	};
}

function makeMeta() {
	let n = 0;
	return (now = 1000) => ({ now, actor: "tasks-sync", actorKind: "system" as const, newId: () => `p-${++n}` });
}

describe("M3b Tasks progress sync and rules", () => {
	it("computes 3:1 weighted progress as 75% and 1/2, keeps review task in_progress, moves 100% with evidence to Review, and reopens cleanly", () => {
		const meta = makeMeta();
		const sA = "sess-a" as SessionId;
		const s = applyUpsertBinding(emptyBoardState(), { projectId: "p-a", label: "A", sessionId: sA }, meta(100)).state;
		const created = applyCreateCard(s, { title: "Fix dup delivery", projectId: "p-a" }, meta(110));
		const queued = applyQueueDispatch(created.state, { cardId: created.card.id, expectedVersion: 1 }, meta(120));
		const bound = applyBindGoal(
			queued.state,
			{
				cardId: created.card.id,
				sessionId: sA,
				goalId: "g-208",
				dispatchId: queued.dispatch.dispatchId,
				callerSessionId: sA,
			},
			meta(130),
		);

		const tree75: TaskTree = {
			id: "g-208" as TreeId,
			title: "Fix dup delivery",
			revision: 2,
			tasks: [
				task({ id: "t-1" as TaskId, title: "Repro", weight: 3, stage: "done", evidence: ["repro.log"] }),
				task({ id: "t-2" as TaskId, title: "Regression", weight: 1, stage: "review", requiresReview: true }),
			],
			events: [],
			comments: [],
			controlRequests: [],
			receipts: [],
		};
		const synced75 = applySyncGoalTree(bound.state, created.card.id, tree75, meta(200));
		assert.equal(synced75.card.goalSummary?.percent, 75);
		assert.equal(synced75.card.goalSummary?.completed, 1);
		assert.equal(synced75.card.goalSummary?.total, 2);
		assert.equal(synced75.card.goalSummary?.waitingReview, 1);
		// Task in Review (requiresReview) does NOT move whole card to Review!
		assert.equal(synced75.card.stage, "in_progress");

		// Unrelated tree id cannot overwrite the bound card.
		assert.throws(
			() => applySyncGoalTree(synced75.state, created.card.id, { ...tree75, id: "g-other" as TreeId }, meta(210)),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "goalMismatch",
		);

		// 100% with evidence moves card to Review.
		const tree100: TaskTree = {
			...tree75,
			revision: 3,
			tasks: [
				task({ id: "t-1" as TaskId, title: "Repro", weight: 3, stage: "done", evidence: ["repro.log"] }),
				task({ id: "t-2" as TaskId, title: "Regression", weight: 1, stage: "done", evidence: ["test-ok.log"] }),
			],
		};
		const synced100 = applySyncGoalTree(synced75.state, created.card.id, tree100, meta(300));
		assert.equal(synced100.card.goalSummary?.percent, 100);
		assert.equal(synced100.card.stage, "review");

		// Accept to Done, then reopen goal -> card rolls back to in_progress and clears acceptance.
		const accepted = applyAcceptCard(
			synced100.state,
			{ cardId: created.card.id, expectedVersion: synced100.card.version },
			{ ...meta(350), actor: "person:owner", actorKind: "person" },
		);
		assert.equal(accepted.card.stage, "done");

		const reopened = applySyncGoalTree(
			accepted.state,
			created.card.id,
			{
				...tree100,
				revision: 4,
				tasks: [
					task({ id: "t-1" as TaskId, title: "Repro", weight: 3, stage: "done", evidence: ["repro.log"] }),
					task({ id: "t-2" as TaskId, title: "Regression", weight: 1, stage: "in_progress" }),
				],
			},
			meta(400),
		);
		assert.equal(reopened.card.stage, "in_progress");
		assert.equal(reopened.card.acceptedAt, undefined);
	});

	it("blocks acceptance on sync error and strips private goal/evidence for unauthorized readers", () => {
		const meta = makeMeta();
		const sA = "sess-a" as SessionId;
		const s = applyUpsertBinding(emptyBoardState(), { projectId: "p-a", label: "A", sessionId: sA }, meta(100)).state;
		const created = applyCreateCard(s, { title: "Secret work", projectId: "p-a" }, meta(110));
		const queued = applyQueueDispatch(created.state, { cardId: created.card.id, expectedVersion: 1 }, meta(120));
		const bound = applyBindGoal(
			queued.state,
			{
				cardId: created.card.id,
				sessionId: sA,
				goalId: "g-secret",
				dispatchId: queued.dispatch.dispatchId,
				callerSessionId: sA,
			},
			meta(130),
		);
		const synced = applySyncGoalTree(
			bound.state,
			created.card.id,
			{
				id: "g-secret" as TreeId,
				title: "Private goal title",
				revision: 2,
				tasks: [task({ id: "t-1" as TaskId, title: "Only", weight: 1, stage: "done", evidence: ["secret.log"] })],
				events: [],
				comments: [],
				controlRequests: [],
				receipts: [],
			},
			meta(140),
		);
		const redacted = redactCardForReader(synced.card, false);
		assert.equal(redacted.goalSummary, undefined);
		assert.equal(redacted.workerSessionId, undefined);
		assert.equal(redacted.evidence.length, 0);

		const broken = applySyncGoalError(synced.state, created.card.id, "Session inaccessible", meta(150));
		assert.equal(broken.card.flags.syncError, "Session inaccessible");
		assert.throws(
			() =>
				applyAcceptCard(
					broken.state,
					{ cardId: created.card.id, expectedVersion: broken.card.version },
					{ ...meta(160), actor: "person:owner", actorKind: "person" },
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "syncErrorBlocksAccept",
		);
	});
});

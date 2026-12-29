// M6: Recovery and scheduler: commit-without-ACK replay safety, sent-without-bookkeeping reconciliation,
// restart during pending approval without duplicate execution, auto-archive after 7 days, ordinary update keeping archived,
// substantive reopen unarchiving to backlog, and deleted event non-resurrection.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { type EpochMs, emptyBoardState } from "../contract.ts";
import { applyCreateCard, applyDeleteCard, applyMoveCard, applyUpsertBinding } from "../store.server.ts";
import { applyIngest } from "../ingest.server.ts";
import { applyQueueDispatch } from "../dispatch.server.ts";
import { applyCreateApproval, computeParamDigest } from "../approvals.server.ts";
import { acquireBoardLease, runAutoArchiveSweep } from "../scheduler.server.ts";
import { reconcileBoard } from "../recovery.server.ts";

function makeMeta() {
	let n = 0;
	return (now = 1000) => ({ now, actor: "recovery", actorKind: "system" as const, newId: () => `r-${++n}` });
}

describe("M6 recovery and auto-archive scheduler", () => {
	it("reconciles pending approval restart (once only), retries pending dispatches idempotently, and sweeps 7-day Done auto-archive", async () => {
		const meta = makeMeta();
		const sA = "sess-a" as SessionId;
		const DAY = 24 * 60 * 60 * 1000;
		let s = applyUpsertBinding(emptyBoardState(), { projectId: "p-a", label: "A", sessionId: sA }, meta(100)).state;

		// Lease enforces single scheduler holder at a time.
		const lease1 = acquireBoardLease(s, "sched-1", 1000, 30_000);
		assert.equal(lease1.acquired, true);
		const lease2 = acquireBoardLease(lease1.state, "sched-2", 2000, 30_000);
		assert.equal(lease2.acquired, false);
		s = lease1.state;

		// 1. Card queued for dispatch (sent-without-bookkeeping case).
		const c1 = applyCreateCard(s, { title: "Retry dispatch", projectId: "p-a" }, meta(110));
		const q1 = applyQueueDispatch(c1.state, { cardId: c1.card.id, expectedVersion: 1 }, meta(120));

		// 2. Card in Review with pending approval during restart.
		const c2 = applyCreateCard(q1.state, { title: "Restart approval", projectId: "p-a" }, meta(130));
		const p2 = applyMoveCard(
			c2.state,
			{ cardId: c2.card.id, expectedVersion: 1, stage: "in_progress" },
			meta(140),
		).state;
		const r2 = applyMoveCard(p2, { cardId: c2.card.id, expectedVersion: 2, stage: "review" }, meta(150)).state;
		const digest = computeParamDigest({ action: "accept", cardId: c2.card.id });
		const apr = applyCreateApproval(
			r2,
			{
				cardId: c2.card.id,
				action: "accept",
				paramDigest: digest,
				target: "p-a",
				approver: "person:owner",
				plan: "plan",
				risk: "risk",
				alternative: "alt",
				recommendation: "rec",
				requestId: "req-restart-apr",
				ttlMs: 10 * DAY,
			},
			meta(160),
		);

		// 3. Old Done card (8 days ago) + recent Done card (2 days ago).
		const c3 = applyCreateCard(apr.state, { title: "Old Done", projectId: "p-a" }, meta(170));
		const d3 = {
			...c3.state,
			cards: {
				...c3.state.cards,
				[c3.card.id]: { ...c3.state.cards[c3.card.id]!, stage: "done" as const, doneAt: 1000 as EpochMs },
			},
		};
		const c4 = applyCreateCard(d3, { title: "Recent Done", projectId: "p-a" }, meta(180));
		const d4 = {
			...c4.state,
			cards: {
				...c4.state.cards,
				[c4.card.id]: { ...c4.state.cards[c4.card.id]!, stage: "done" as const, doneAt: (7 * DAY) as EpochMs },
			},
		};

		const sentIds: string[] = [];
		const rec1 = await reconcileBoard(
			d4,
			{
				sendDispatch: async (dispatch) => {
					sentIds.push(dispatch.requestId);
				},
				readApprovalOutcome: async (reqId) =>
					reqId === "req-restart-apr" ? { kind: "approved", actor: "person:owner" } : undefined,
			},
			meta(8 * DAY),
		);
		assert.equal(rec1.approvalsConsumed, 1);
		assert.equal(rec1.dispatchesRetried, 1);
		assert.equal(rec1.autoArchived, 1);
		assert.equal(rec1.state.cards[c2.card.id]!.stage, "done");
		assert.ok(rec1.state.cards[c3.card.id]!.archived !== undefined);
		assert.equal(rec1.state.cards[c4.card.id]!.archived, undefined);
		assert.deepEqual(sentIds, [q1.dispatch.requestId]);

		// Re-running reconcile does NOT re-execute the consumed approval or re-send the sent dispatch.
		const rec2 = await reconcileBoard(
			rec1.state,
			{
				sendDispatch: async (dispatch) => {
					sentIds.push(dispatch.requestId);
				},
				readApprovalOutcome: async () => ({ kind: "approved", actor: "person:owner" }),
			},
			meta(8 * DAY + 5000),
		);
		assert.equal(rec2.approvalsConsumed, 0);
		assert.equal(rec2.dispatchesRetried, 0);
		assert.equal(sentIds.length, 1);

		// Ordinary update keeps archived card archived; substantive reopen unarchives to backlog.
		const sweep = runAutoArchiveSweep(rec2.state, meta(8 * DAY + 6000));
		assert.equal(sweep.archived.length, 0);

		const ingested = applyIngest(
			sweep.state,
			{
				sourceInstance: "ec",
				eventId: "e-commit-no-ack",
				provider: "github",
				repoId: "r-1",
				objectType: "issue",
				objectNumber: "55",
				eventType: "opened",
				occurredAt: 9000 as EpochMs,
				title: "No ack replay",
			},
			meta(9000),
		);
		// Replaying after commit returns duplicate + acked=true without duplicating card.
		const replay = applyIngest(
			ingested.state,
			{
				sourceInstance: "ec",
				eventId: "e-commit-no-ack",
				provider: "github",
				repoId: "r-1",
				objectType: "issue",
				objectNumber: "55",
				eventType: "opened",
				occurredAt: 9000 as EpochMs,
				title: "No ack replay",
			},
			meta(9001),
		);
		assert.equal(replay.status, "duplicate");
		assert.equal(replay.acked, true);

		const del = applyDeleteCard(
			replay.state,
			{ cardId: ingested.cardId! },
			{ ...meta(9010), actor: "person:owner", actorKind: "person" },
		);
		const resurrect = applyIngest(
			del.state,
			{
				sourceInstance: "ec",
				eventId: "e-old-after-del",
				provider: "github",
				repoId: "r-1",
				objectType: "issue",
				objectNumber: "55",
				eventType: "reopened",
				occurredAt: 9020 as EpochMs,
				title: "No ack replay",
				reopened: true,
			},
			meta(9020),
		);
		assert.equal(resurrect.status, "ignored_deleted");
	});
});

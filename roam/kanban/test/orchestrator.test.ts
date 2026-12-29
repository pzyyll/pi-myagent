// M5: Orchestrator & Worker tool boundaries: orchestrator triages, follows up blockers or returns insufficient evidence;
// acceptance and archiving need a human decision. Workers report only against their active dispatch.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { type EpochMs, emptyBoardState } from "../contract.ts";
import {
	applyCreateCard,
	applyMoveCard,
	applyUpdateConfig,
	applyUpsertBinding,
	KanbanDomainError,
} from "../store.server.ts";
import { applyQueueDispatch } from "../dispatch.server.ts";
import { applyBindGoal } from "../integrations/tasks.server.ts";
import { applyWorkerReportBlocker, applyWorkerSubmitEvidence, runOrchestratorAction } from "../tools.ts";

function makeMeta() {
	let n = 0;
	return (now = 1000) => ({ now, actor: "orchestrator", actorKind: "ai" as const, newId: () => `o-${++n}` });
}

describe("M5 orchestrator and worker boundaries", () => {
	it("enforces worker boundaries: can submit evidence/block on own card, cannot accept or modify another card", () => {
		const meta = makeMeta();
		const sA = "sess-a" as SessionId;
		const sB = "sess-b" as SessionId;
		let s = applyUpsertBinding(
			emptyBoardState(),
			{ projectId: "p-a", label: "A", sessionId: sA },
			{ ...meta(100), actor: "person:owner", actorKind: "person" },
		).state;
		s = applyUpsertBinding(
			s,
			{ projectId: "p-b", label: "B", sessionId: sB },
			{ ...meta(110), actor: "person:owner", actorKind: "person" },
		).state;

		const cA = applyCreateCard(
			s,
			{ title: "Card A", projectId: "p-a" },
			{ ...meta(120), actor: "person:owner", actorKind: "person" },
		);
		const cB = applyCreateCard(
			cA.state,
			{ title: "Card B", projectId: "p-b" },
			{ ...meta(130), actor: "person:owner", actorKind: "person" },
		);
		const qA = applyQueueDispatch(
			cB.state,
			{ cardId: cA.card.id, expectedVersion: 1 },
			{ ...meta(140), actor: "person:owner", actorKind: "person" },
		);
		const bA = applyBindGoal(
			qA.state,
			{
				cardId: cA.card.id,
				sessionId: sA,
				goalId: "g-a",
				dispatchId: qA.dispatch.dispatchId,
				callerSessionId: sA,
			},
			{ ...meta(150), actor: "server", actorKind: "system" },
		);

		// Worker A can submit evidence and block reason on its own card.
		const evi = applyWorkerSubmitEvidence(
			bA.state,
			{
				cardId: cA.card.id,
				dispatchId: qA.dispatch.dispatchId,
				callerSessionId: sA,
				label: "tests passed",
			},
			meta(200),
		);
		assert.equal(evi.card.evidence.length, 1);

		const blk = applyWorkerReportBlocker(
			evi.state,
			{
				cardId: cA.card.id,
				dispatchId: qA.dispatch.dispatchId,
				callerSessionId: sA,
				reason: "Missing log",
			},
			meta(210),
		);
		assert.equal(blk.card.flags.blockedReason, "Missing log");
		assert.throws(
			() =>
				applyWorkerSubmitEvidence(
					blk.state,
					{ cardId: cA.card.id, dispatchId: "old-dispatch", callerSessionId: sA, label: "stale" },
					meta(215),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "workerForbidden",
		);
		assert.throws(
			() =>
				applyWorkerReportBlocker(
					blk.state,
					{ cardId: cA.card.id, dispatchId: "old-dispatch", callerSessionId: sA, reason: "stale" },
					meta(216),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "workerForbidden",
		);

		const cancelled = {
			...blk.state,
			dispatches: {
				...blk.state.dispatches,
				[qA.dispatch.dispatchId]: { ...qA.dispatch, status: "cancelled" as const },
			},
		};
		assert.throws(
			() =>
				applyWorkerSubmitEvidence(
					cancelled,
					{ cardId: cA.card.id, dispatchId: qA.dispatch.dispatchId, callerSessionId: sA, label: "late" },
					meta(217),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "workerForbidden",
		);

		// Worker B cannot touch Worker A's card.
		assert.throws(
			() =>
				applyWorkerSubmitEvidence(
					blk.state,
					{
						cardId: cA.card.id,
						dispatchId: qA.dispatch.dispatchId,
						callerSessionId: sB,
						label: "forged",
					},
					meta(220),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "workerForbidden",
		);

		// Worker A cannot accept card A or modify card B or delete card A.
		const revA = applyMoveCard(
			blk.state,
			{ cardId: cA.card.id, expectedVersion: blk.card.version, stage: "review" },
			{ ...meta(230), actor: "person:owner", actorKind: "person" },
		);
		assert.throws(
			() =>
				runOrchestratorAction(
					revA.state,
					{ kind: "accept", cardId: cA.card.id, expectedVersion: revA.card.version },
					{ ...meta(240), actor: "worker:a", actorKind: "worker" },
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "workerForbidden",
		);
	});

	it("lets orchestrator triage and return evidence, but refuses acceptance, archiving, deleting and clearing review", () => {
		const meta = makeMeta();
		const sA = "sess-a" as SessionId;
		let s = applyUpsertBinding(
			emptyBoardState(),
			{ projectId: "p-a", label: "A", sessionId: sA },
			{ ...meta(100), actor: "person:owner", actorKind: "person" },
		).state;
		s = applyUpdateConfig(
			s,
			{ runMode: "limited", allowedAutoActions: ["prioritize", "return"] },
			{ ...meta(105), actor: "person:owner", actorKind: "person" },
		).state;
		const c = applyCreateCard(
			s,
			{ title: "Update docs", projectId: "p-a" },
			{ ...meta(110), actor: "person:owner", actorKind: "person" },
		);

		// Triage sets priority.
		const triaged = runOrchestratorAction(
			c.state,
			{ kind: "prioritize", cardId: c.card.id, expectedVersion: 1, priority: "low" },
			meta(120),
		);
		assert.equal(triaged.state.cards[c.card.id]!.priority, "low");

		// Move to Review without evidence -> orchestrator returns it.
		const p = applyMoveCard(
			triaged.state,
			{ cardId: c.card.id, expectedVersion: 2, stage: "in_progress" },
			{ ...meta(130), actor: "person:owner", actorKind: "person" },
		);
		const rev = applyMoveCard(
			p.state,
			{ cardId: c.card.id, expectedVersion: 3, stage: "review" },
			{ ...meta(140), actor: "person:owner", actorKind: "person" },
		);
		const returned = runOrchestratorAction(
			rev.state,
			{ kind: "return", cardId: c.card.id, expectedVersion: 4, reason: "Missing diff evidence" },
			meta(150),
		);
		assert.equal(returned.state.cards[c.card.id]!.stage, "in_progress");

		// Orchestrator cannot delete cards or clear Tasks requiresReview.
		assert.throws(
			() => runOrchestratorAction(returned.state, { kind: "delete", cardId: c.card.id }, meta(160)),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "orchestratorCannotDelete",
		);
		assert.throws(
			() => runOrchestratorAction(returned.state, { kind: "clear_review", cardId: c.card.id }, meta(170)),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "orchestratorCannotClearReview",
		);

		// Acceptance and duplicate archiving need a human decision even with evidence present.
		const withEvi = {
			...returned.state,
			cards: {
				...returned.state.cards,
				[c.card.id]: {
					...returned.state.cards[c.card.id]!,
					stage: "review" as const,
					version: 6,
					evidence: [{ id: "e-1", label: "readme.diff", stale: false, at: 180 as EpochMs }],
				},
			},
		};
		for (const action of [
			{ kind: "accept", cardId: c.card.id, expectedVersion: 6 },
			{ kind: "archive_duplicate", cardId: c.card.id, reason: "dup" },
		] as const) {
			assert.throws(
				() => runOrchestratorAction(withEvi, action, meta(190)),
				(err: unknown) => err instanceof KanbanDomainError && err.code === "forbidden",
			);
		}
		// An administrator can explicitly grant acceptance; archiving remains denied unless also granted.
		const acceptGranted = {
			...withEvi,
			config: { ...withEvi.config, allowedAutoActions: ["accept" as const] },
		};
		const accepted = runOrchestratorAction(
			acceptGranted,
			{ kind: "accept", cardId: c.card.id, expectedVersion: 6 },
			meta(191),
		);
		assert.equal(accepted.state.cards[c.card.id]!.stage, "done");
	});

	it("R07: strictly distinguishes manual, suggest, and limited run modes", () => {
		const meta = makeMeta();
		const sA = "sess-a" as SessionId;
		const base = applyUpsertBinding(
			emptyBoardState(),
			{ projectId: "p-a", label: "A", sessionId: sA },
			{ ...meta(100), actor: "person:owner", actorKind: "person" },
		).state;
		const created = applyCreateCard(
			base,
			{ title: "Mode test card", projectId: "p-a" },
			{ ...meta(110), actor: "person:owner", actorKind: "person" },
		);

		// manual: denies all AI actions (even followup_blocked).
		assert.throws(
			() =>
				runOrchestratorAction(
					created.state,
					{ kind: "followup_blocked", cardId: created.card.id, note: "check" },
					meta(120),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "paused",
		);

		// suggest: allows followup_blocked note, refuses prioritize/archive/accept/return.
		const suggestState = applyUpdateConfig(
			created.state,
			{ runMode: "suggest" },
			{ ...meta(125), actor: "person:owner", actorKind: "person" },
		).state;
		const note = runOrchestratorAction(
			suggestState,
			{ kind: "followup_blocked", cardId: created.card.id, note: "Suggestion only" },
			meta(130),
		);
		assert.ok(note.state.cards[created.card.id]!.activities[0]!.text.includes("Suggestion only"));
		assert.throws(
			() =>
				runOrchestratorAction(
					suggestState,
					{ kind: "prioritize", cardId: created.card.id, expectedVersion: 1, priority: "high" },
					meta(135),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "forbidden",
		);
		assert.throws(
			() =>
				runOrchestratorAction(
					suggestState,
					{ kind: "archive_duplicate", cardId: created.card.id, reason: "dup" },
					meta(140),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "forbidden",
		);

		// limited: triage is allowed, but acceptance and duplicate archiving still require a human decision.
		const limitedState = applyUpdateConfig(
			created.state,
			{ runMode: "limited", allowedAutoActions: ["prioritize"] },
			{ ...meta(145), actor: "person:owner", actorKind: "person" },
		).state;
		assert.equal(
			runOrchestratorAction(
				limitedState,
				{ kind: "prioritize", cardId: created.card.id, expectedVersion: 1, priority: "high" },
				meta(146),
			).state.cards[created.card.id]!.priority,
			"high",
		);
		for (const action of [
			{ kind: "accept", cardId: created.card.id, expectedVersion: 1 },
			{ kind: "archive_duplicate", cardId: created.card.id, reason: "dup" },
		] as const) {
			assert.throws(
				() => runOrchestratorAction(limitedState, action, meta(147)),
				(err: unknown) => err instanceof KanbanDomainError && err.code === "forbidden",
			);
		}
	});
});

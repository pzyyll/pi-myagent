// M3a: Binding Kanban cards to existing Tasks goals, idempotency, uniqueness, busy-session check,
// forged goal rejection, and revoked access refusal.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { emptyBoardState } from "../contract.ts";
import { applyCreateCard, applyUpsertBinding, KanbanDomainError } from "../store.server.ts";
import { applyQueueDispatch } from "../dispatch.server.ts";
import { applyBindGoal, checkSessionBusy } from "../integrations/tasks.server.ts";

function makeMeta() {
	let n = 0;
	return (now = 1000) => ({ now, actor: "server", actorKind: "system" as const, newId: () => `b-${++n}` });
}

describe("M3a Tasks goal bindings", () => {
	it("binds two cards to two distinct sessions/goals idempotently and rejects duplicate goal ownership", () => {
		const meta = makeMeta();
		const sA = "sess-a" as SessionId;
		const sB = "sess-b" as SessionId;
		let s = applyUpsertBinding(
			emptyBoardState(),
			{ projectId: "p-a", label: "A", sessionId: sA, maxConcurrent: 2 },
			meta(100),
		).state;
		s = applyUpsertBinding(s, { projectId: "p-b", label: "B", sessionId: sB }, meta(110)).state;

		const c1 = applyCreateCard(s, { title: "Card A", projectId: "p-a" }, meta(120));
		const c2 = applyCreateCard(c1.state, { title: "Card B", projectId: "p-b" }, meta(130));
		const q1 = applyQueueDispatch(c2.state, { cardId: c1.card.id, expectedVersion: 1 }, meta(140));
		const q2 = applyQueueDispatch(q1.state, { cardId: c2.card.id, expectedVersion: 1 }, meta(145));

		// Stale or mismatched dispatchId is rejected.
		assert.throws(
			() =>
				applyBindGoal(
					q2.state,
					{ cardId: c1.card.id, sessionId: sA, goalId: "g-a", dispatchId: "dsp-stale", callerSessionId: sA },
					meta(155),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "goalMismatch",
		);

		const b1 = applyBindGoal(
			q2.state,
			{ cardId: c1.card.id, sessionId: sA, goalId: "g-a", dispatchId: q1.dispatch.dispatchId, callerSessionId: sA },
			meta(160),
		);
		assert.equal(b1.card.binding?.goalId, "g-a");

		// Idempotent repeat binding.
		const b1Repeat = applyBindGoal(
			b1.state,
			{ cardId: c1.card.id, sessionId: sA, goalId: "g-a", dispatchId: q1.dispatch.dispatchId, callerSessionId: sA },
			meta(165),
		);
		assert.equal(b1Repeat.duplicate, true);

		// Different session trying to forge the binding is refused.
		assert.throws(
			() =>
				applyBindGoal(
					b1Repeat.state,
					{
						cardId: c2.card.id,
						sessionId: sB,
						goalId: "g-b",
						dispatchId: q2.dispatch.dispatchId,
						callerSessionId: sA,
					},
					meta(170),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "forbidden",
		);

		// Binding a wrong session to project p-b is refused.
		assert.throws(
			() =>
				applyBindGoal(
					b1Repeat.state,
					{
						cardId: c2.card.id,
						sessionId: sA,
						goalId: "g-a",
						dispatchId: q2.dispatch.dispatchId,
						callerSessionId: sA,
					},
					meta(180),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "forbidden",
		);

		// Binding the same (session, goal) to another active card in the same project is refused as goalAlreadyBound.
		const c3 = applyCreateCard(b1Repeat.state, { title: "Card A2", projectId: "p-a" }, meta(182));
		const q3 = applyQueueDispatch(c3.state, { cardId: c3.card.id, expectedVersion: 1 }, meta(184));
		assert.throws(
			() =>
				applyBindGoal(
					q3.state,
					{
						cardId: c3.card.id,
						sessionId: sA,
						goalId: "g-a",
						dispatchId: q3.dispatch.dispatchId,
						callerSessionId: sA,
					},
					meta(186),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "goalAlreadyBound",
		);

		// Valid second binding on session B succeeds.
		const b2 = applyBindGoal(
			b1Repeat.state,
			{ cardId: c2.card.id, sessionId: sB, goalId: "g-b", dispatchId: q2.dispatch.dispatchId, callerSessionId: sB },
			meta(190),
		);
		assert.equal(b2.card.binding?.goalId, "g-b");
	});

	it("reports busy when a session has another unfinished goal or pending control request", () => {
		const busyGoal = checkSessionBusy({
			activeTreeId: "g-other",
			targetGoalId: "g-new",
			unfinishedTaskCount: 2,
			pendingControlCount: 0,
			pendingReviewCount: 0,
		});
		assert.equal(busyGoal.busy, true);

		const busyControl = checkSessionBusy({
			activeTreeId: "g-new",
			targetGoalId: "g-new",
			unfinishedTaskCount: 0,
			pendingControlCount: 1,
			pendingReviewCount: 0,
		});
		assert.equal(busyControl.busy, true);

		const free = checkSessionBusy({
			activeTreeId: "g-done",
			targetGoalId: "g-new",
			unfinishedTaskCount: 0,
			pendingControlCount: 0,
			pendingReviewCount: 0,
		});
		assert.equal(free.busy, false);
	});
});

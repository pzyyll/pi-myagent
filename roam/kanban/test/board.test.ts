// M1a: Native global Kanban board, manual card creation without Event Center, persistence, and stale-version refusal.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyBoardState, formatCardNumber } from "../contract.ts";
import { applyCreateCard, applyMoveCard, applyUpdateCard, KanbanDomainError } from "../store.server.ts";

describe("M1 board domain", () => {
	it("creates cards in backlog by default with # 101 numbering without Event Center", () => {
		const initial = emptyBoardState();
		const r1 = applyCreateCard(
			initial,
			{ title: "Fix retry ACK" },
			{ now: 1000, actor: "person:owner", newId: () => "c-1" },
		);
		assert.equal(r1.card.number, 101);
		assert.equal(formatCardNumber(r1.card.number), "# 101");
		assert.equal(r1.card.stage, "backlog");
		assert.equal(r1.card.source, "manual");
		assert.equal(r1.card.flags.unassigned, true);

		const r2 = applyCreateCard(
			r1.state,
			{ title: "Add unit test", projectId: "pi-myagent", priority: "high" },
			{ now: 2000, actor: "person:owner", newId: () => "c-2" },
		);
		assert.equal(r2.card.number, 102);
		assert.equal(r2.card.flags.unassigned, false);
		assert.equal(r2.card.priority, "high");
	});

	it("rejects blank titles and stale-version moves without mutating state", () => {
		const { state: s1, card } = applyCreateCard(
			emptyBoardState(),
			{ title: "Initial card" },
			{ now: 1000, actor: "person:owner", newId: () => "c-1" },
		);
		assert.throws(
			() => applyCreateCard(s1, { title: "   " }, { now: 1100, actor: "person:owner", newId: () => "c-2" }),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "titleRequired",
		);

		const moved = applyMoveCard(
			s1,
			{ cardId: card.id, expectedVersion: 1, stage: "in_progress" },
			{ now: 1200, actor: "person:owner", newId: () => "act-1" },
		);
		assert.equal(moved.card.stage, "in_progress");
		assert.equal(moved.card.version, 2);

		assert.throws(
			() =>
				applyMoveCard(
					moved.state,
					{ cardId: card.id, expectedVersion: 1, stage: "review" },
					{ now: 1300, actor: "person:owner", newId: () => "act-2" },
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "staleVersion",
		);
	});

	it("rejects moving an empty card directly from backlog or in_progress into done without evidence or explicit reason", () => {
		const { state: s1, card } = applyCreateCard(
			emptyBoardState(),
			{ title: "Empty card" },
			{ now: 1000, actor: "person:owner", newId: () => "c-1" },
		);
		assert.throws(
			() =>
				applyMoveCard(
					s1,
					{ cardId: card.id, expectedVersion: 1, stage: "done" },
					{ now: 1100, actor: "person:owner", newId: () => "act-1" },
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "invalidTransition",
		);
		const inProg = applyMoveCard(
			s1,
			{ cardId: card.id, expectedVersion: 1, stage: "in_progress" },
			{ now: 1150, actor: "person:owner", newId: () => "act-2" },
		);
		assert.throws(
			() =>
				applyMoveCard(
					inProg.state,
					{ cardId: card.id, expectedVersion: 2, stage: "done" },
					{ now: 1200, actor: "person:owner", newId: () => "act-3" },
				),
			(err: unknown) =>
				err instanceof KanbanDomainError && (err.code === "invalidTransition" || err.code === "evidenceRequired"),
		);
		assert.equal(inProg.state.cards[card.id]!.acceptedAt, undefined);
		assert.equal(inProg.state.cards[card.id]!.doneAt, undefined);
	});

	it("locks manual overrides so older AI updates cannot overwrite them", () => {
		const { state: s1, card } = applyCreateCard(
			emptyBoardState(),
			{ title: "Check priority lock", priority: "normal" },
			{ now: 1000, actor: "person:owner", newId: () => "c-1" },
		);
		const human = applyUpdateCard(
			s1,
			{ cardId: card.id, expectedVersion: 1, priority: "high" },
			{ now: 1100, actor: "person:owner", actorKind: "person", newId: () => "act-1" },
		);
		assert.equal(human.card.manualOverride, true);
		assert.equal(human.card.priority, "high");
		assert.equal(human.card.version, 2);

		assert.throws(
			() =>
				applyUpdateCard(
					human.state,
					{ cardId: card.id, expectedVersion: 1, priority: "low" },
					{ now: 1200, actor: "orchestrator", actorKind: "ai", newId: () => "act-2" },
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "manualOverrideLocked",
		);
	});
});

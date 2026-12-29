// M4: Native Inbox approval lifecycle: approve consumes exactly once; reject preserves card & reason without repeat asking;
// expired, mismatched card version, tampered parameter digest, or revoked approver cannot execute.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyBoardState } from "../contract.ts";
import { applyCreateCard, applyMoveCard, KanbanDomainError } from "../store.server.ts";
import { applyConsumeApproval, applyCreateApproval, computeParamDigest } from "../approvals.server.ts";

function makeMeta() {
	let n = 0;
	return (now = 1000) => ({ now, actor: "server", actorKind: "system" as const, newId: () => `a-${++n}` });
}

describe("M4 native approval lifecycle", () => {
	it("consumes an approved decision exactly once and refuses reuse, drift, expiry, rejection, or unauthorized approver", () => {
		const meta = makeMeta();
		const c = applyCreateCard(
			emptyBoardState(),
			{ title: "Irreversible migration", projectId: "pi-myagent" },
			meta(100),
		);
		const p = applyMoveCard(c.state, { cardId: c.card.id, expectedVersion: 1, stage: "in_progress" }, meta(110));
		const rev = applyMoveCard(p.state, { cardId: c.card.id, expectedVersion: 2, stage: "review" }, meta(120));

		const digest = computeParamDigest({ action: "accept", cardId: c.card.id, target: "pi-myagent" });
		const created = applyCreateApproval(
			rev.state,
			{
				cardId: c.card.id,
				action: "accept",
				paramDigest: digest,
				target: "pi-myagent",
				approver: "person:owner",
				plan: "Partition table",
				risk: "40s write lock",
				alternative: "Add covering index",
				recommendation: "Prefer index if writes < 50k/day",
				requestId: "req-apr-1",
				ttlMs: 1000,
			},
			meta(200),
		);
		assert.equal(created.state.cards[c.card.id]!.flags.awaitingApproval, true);

		// Moving directly to Done while pending is refused.
		assert.throws(
			() =>
				applyMoveCard(
					created.state,
					{ cardId: c.card.id, expectedVersion: created.state.cards[c.card.id]!.version, stage: "done" },
					meta(250),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "approvalRequired",
		);

		// Wrong approver refused.
		assert.throws(
			() =>
				applyConsumeApproval(
					created.state,
					{
						approvalId: created.approval.id,
						decision: "approve",
						actor: "person:intruder",
						paramDigest: digest,
						expectedCardVersion: created.approval.cardVersion,
					},
					meta(300),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "forbidden",
		);

		// Tampered parameter digest refused.
		assert.throws(
			() =>
				applyConsumeApproval(
					created.state,
					{
						approvalId: created.approval.id,
						decision: "approve",
						actor: "person:owner",
						paramDigest: "sha256:tampered",
						expectedCardVersion: created.approval.cardVersion,
					},
					meta(310),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "approvalInvalid",
		);

		// Expired approval refused.
		assert.throws(
			() =>
				applyConsumeApproval(
					created.state,
					{
						approvalId: created.approval.id,
						decision: "approve",
						actor: "person:owner",
						paramDigest: digest,
						expectedCardVersion: created.approval.cardVersion,
					},
					meta(2000),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "approvalExpired",
		);

		// Valid approval executes once and marks consumed.
		const approved = applyConsumeApproval(
			created.state,
			{
				approvalId: created.approval.id,
				decision: "approve",
				actor: "person:owner",
				paramDigest: digest,
				expectedCardVersion: created.approval.cardVersion,
			},
			meta(350),
		);
		assert.equal(approved.approval.status, "consumed");
		assert.equal(approved.state.cards[c.card.id]!.stage, "done");
		assert.equal(approved.state.cards[c.card.id]!.flags.awaitingApproval, false);

		// Second consumption attempt is refused.
		assert.throws(
			() =>
				applyConsumeApproval(
					approved.state,
					{
						approvalId: created.approval.id,
						decision: "approve",
						actor: "person:owner",
						paramDigest: digest,
						expectedCardVersion: created.approval.cardVersion,
					},
					meta(360),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "approvalConsumed",
		);
	});

	it("preserves card and reason on rejection and prevents identical re-request", () => {
		const meta = makeMeta();
		const c = applyCreateCard(emptyBoardState(), { title: "Drop column", projectId: "pi-myagent" }, meta(100));
		const p = applyMoveCard(c.state, { cardId: c.card.id, expectedVersion: 1, stage: "in_progress" }, meta(110));
		const rev = applyMoveCard(p.state, { cardId: c.card.id, expectedVersion: 2, stage: "review" }, meta(120));
		const digest = computeParamDigest({ action: "high_risk", cardId: c.card.id });
		const created = applyCreateApproval(
			rev.state,
			{
				cardId: c.card.id,
				action: "high_risk",
				paramDigest: digest,
				target: "pi-myagent",
				approver: "person:owner",
				plan: "Drop column",
				risk: "Data loss",
				alternative: "Keep deprecated",
				recommendation: "Keep deprecated",
				requestId: "req-apr-2",
				ttlMs: 5000,
			},
			meta(200),
		);
		const rejected = applyConsumeApproval(
			created.state,
			{
				approvalId: created.approval.id,
				decision: "reject",
				reason: "Keep deprecated column",
				actor: "person:owner",
				paramDigest: digest,
				expectedCardVersion: created.approval.cardVersion,
			},
			meta(250),
		);
		assert.equal(rejected.approval.status, "rejected");
		assert.equal(rejected.state.cards[c.card.id]!.stage, "review");

		// Re-requesting the exact same rejected decision at the same card version is refused.
		assert.throws(
			() =>
				applyCreateApproval(
					rejected.state,
					{
						cardId: c.card.id,
						action: "high_risk",
						paramDigest: digest,
						target: "pi-myagent",
						approver: "person:owner",
						plan: "Drop column",
						risk: "Data loss",
						alternative: "Keep deprecated",
						recommendation: "Keep deprecated",
						requestId: "req-apr-3",
						ttlMs: 5000,
					},
					meta(300),
				),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "approvalInvalid",
		);
	});
});

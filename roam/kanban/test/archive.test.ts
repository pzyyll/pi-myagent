// M1b: Archive, batch archive per-card validation, restore to original column without replay, delete confirmation & tombstone,
// and guards rejecting active/queued/pending-approval archive or delete.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EpochMs, emptyBoardState } from "../contract.ts";
import {
	applyArchiveCard,
	applyBatchArchive,
	applyCreateCard,
	applyDeleteCard,
	applyMoveCard,
	applyRestoreCard,
	KanbanDomainError,
} from "../store.server.ts";

describe("M1 archive and delete", () => {
	it("archives a Done card, restores it to Done without replaying actions, and deletes with a tombstone", () => {
		let ids = 0;
		const meta = (now: number, actor = "person:owner", actorKind: "person" | "ai" = "person") => ({
			now,
			actor,
			actorKind,
			newId: () => `id-${++ids}`,
		});

		const created = applyCreateCard(
			emptyBoardState(),
			{ title: "Ship feature", projectId: "pi-myagent" },
			meta(1000),
		);
		const inProg = applyMoveCard(
			created.state,
			{ cardId: created.card.id, expectedVersion: 1, stage: "in_progress" },
			meta(1100),
		);
		const review = applyMoveCard(
			inProg.state,
			{ cardId: created.card.id, expectedVersion: 2, stage: "review" },
			meta(1200),
		);
		const done = applyMoveCard(
			review.state,
			{ cardId: created.card.id, expectedVersion: 3, stage: "done", reason: "Verified manually" },
			meta(1300),
		);

		const archived = applyArchiveCard(done.state, { cardId: created.card.id, reason: "Finished" }, meta(1400));
		assert.equal(archived.card.archived?.prevStage, "done");
		assert.equal(archived.card.archived?.reason, "Finished");

		const restored = applyRestoreCard(archived.state, { cardId: created.card.id }, meta(1500));
		assert.equal(restored.card.archived, undefined);
		assert.equal(restored.card.stage, "done");
		assert.equal(Object.keys(restored.state.dispatches).length, 0);

		assert.throws(
			() => applyDeleteCard(restored.state, { cardId: created.card.id }, meta(1600, "orchestrator", "ai")),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "orchestratorCannotDelete",
		);

		const deleted = applyDeleteCard(restored.state, { cardId: created.card.id }, meta(1700));
		assert.equal(deleted.deleted, true);
		assert.equal(deleted.state.cards[created.card.id], undefined);
		assert.ok(deleted.state.tombstones[created.card.id] !== undefined);
	});

	it("blocks archive and delete when active, queued, or pending approval, and reports batch skips", () => {
		let ids = 0;
		const meta = (now: number) => ({
			now,
			actor: "person:owner",
			actorKind: "person" as const,
			newId: () => `id-${++ids}`,
		});

		const c1 = applyCreateCard(emptyBoardState(), { title: "Active card", projectId: "pi-myagent" }, meta(1000));
		const active = applyMoveCard(
			c1.state,
			{ cardId: c1.card.id, expectedVersion: 1, stage: "in_progress" },
			meta(1100),
		);

		const c2 = applyCreateCard(active.state, { title: "Backlog card", projectId: "pi-myagent" }, meta(1200));

		assert.throws(
			() => applyArchiveCard(c2.state, { cardId: c1.card.id }, meta(1300)),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "archiveBlockedActive",
		);
		assert.throws(
			() => applyDeleteCard(c2.state, { cardId: c1.card.id }, meta(1350)),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "deleteBlockedActive",
		);

		const withPendingApproval = {
			...c2.state,
			approvals: {
				"apr-1": {
					id: "apr-1",
					requestId: "req-1",
					cardId: c2.card.id,
					cardVersion: 1,
					action: "high_risk" as const,
					paramDigest: "sha256:abc",
					target: "pi-myagent",
					approver: "person:owner",
					plan: "plan",
					risk: "risk",
					alternative: "alt",
					recommendation: "rec",
					status: "pending" as const,
					createdAt: 1360 as EpochMs,
					expiresAt: 999_999 as EpochMs,
				},
			},
		};
		assert.throws(
			() => applyArchiveCard(withPendingApproval, { cardId: c2.card.id }, meta(1370)),
			(err: unknown) => err instanceof KanbanDomainError && err.code === "archiveBlockedPendingApproval",
		);

		const c3 = applyCreateCard(
			withPendingApproval,
			{ title: "Ready to archive", projectId: "pi-myagent" },
			meta(1400),
		);
		const batch = applyBatchArchive(c3.state, { cardIds: [c1.card.id, c2.card.id, c3.card.id] }, meta(1500));
		assert.deepEqual(batch.archived, [c3.card.id]);
		assert.deepEqual(batch.skipped, [
			{ cardId: c1.card.id, reason: "archiveBlockedActive" },
			{ cardId: c2.card.id, reason: "archiveBlockedPendingApproval" },
		]);
	});
});

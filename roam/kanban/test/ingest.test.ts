// M2: Unified ingest(envelope), deduplication, PR push merging with evidence invalidation, unassigned fallback,
// tombstone non-resurrection, archived reopen on substantive changes, dead-letter quarantine, and no-ACK on commit failure.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EpochMs, emptyBoardState, type EventEnvelope } from "../contract.ts";
import { applyArchiveCard, applyDeleteCard, applyUpsertBinding } from "../store.server.ts";
import { applyIngest } from "../ingest.server.ts";
import { createEventCenterConsumer } from "../integrations/event-center.server.ts";

function makeMeta() {
	let n = 0;
	return (now = 1000) => ({ now, actor: "event-center", actorKind: "system" as const, newId: () => `ev-${++n}` });
}

describe("M2 unified ingest and Event Center consumer", () => {
	it("deduplicates repeated events, merges PR pushes, and invalidates stale evidence on new commits", () => {
		const meta = makeMeta();
		const bound = applyUpsertBinding(
			emptyBoardState(),
			{
				projectId: "pi-myagent",
				label: "pi-myagent",
				provider: "github",
				repoId: "repo-42",
				sessionId: "s-a" as never,
			},
			meta(900),
		);

		const open: EventEnvelope = {
			sourceInstance: "ec-main",
			eventId: "e-1",
			provider: "github",
			repoId: "repo-42",
			objectType: "pr",
			objectNumber: "412",
			eventType: "opened",
			occurredAt: 1000 as EpochMs,
			sourceVersion: "sha-1",
			title: "PR #412: fix retry ACK",
			link: "https://github.com/czll/pi-myagent/pull/412",
		};
		const r1 = applyIngest(bound.state, open, meta(1000));
		assert.equal(r1.status, "created");
		assert.equal(r1.acked, true);
		assert.ok(r1.cardId);

		// Duplicate event is ignored without creating a second activity or card.
		const dup = applyIngest(r1.state, open, meta(1001));
		assert.equal(dup.status, "duplicate");
		assert.equal(dup.acked, true);
		assert.equal(Object.keys(dup.state.cards).length, 1);
		assert.equal(dup.state.cards[r1.cardId!]!.activities.length, 1);

		// Add evidence tied to sha-1, then push sha-2..sha-4 -> same card, old evidence marked stale.
		const withEvidence = {
			...dup.state,
			cards: {
				...dup.state.cards,
				[r1.cardId!]: {
					...dup.state.cards[r1.cardId!]!,
					evidence: [
						{ id: "evi-1", label: "review sha-1", sourceVersion: "sha-1", stale: false, at: 1010 as EpochMs },
					],
				},
			},
		};
		let cur = withEvidence;
		for (const i of [2, 3, 4]) {
			const res = applyIngest(
				cur,
				{
					...open,
					eventId: `e-${i}`,
					eventType: "synchronize",
					sourceVersion: `sha-${i}`,
					occurredAt: (1000 + i * 10) as EpochMs,
				},
				meta(1000 + i * 10),
			);
			assert.equal(res.status, "updated");
			assert.equal(res.cardId, r1.cardId);
			cur = res.state;
		}
		assert.equal(Object.keys(cur.cards).length, 1);
		assert.equal(cur.cards[r1.cardId!]!.activities.length, 4);
		assert.equal(cur.cards[r1.cardId!]!.evidence[0]!.stale, true);
		assert.equal(cur.cards[r1.cardId!]!.sourceVersion, "sha-4");
	});

	it("marks missing repo mapping as unassigned, keeps archived cards on ordinary updates, reopens on substantive change, and never resurrects deleted cards", () => {
		const meta = makeMeta();
		const unknown = applyIngest(
			emptyBoardState(),
			{
				sourceInstance: "ec-main",
				eventId: "e-unmapped",
				provider: "github",
				repoId: "unknown-repo",
				objectType: "issue",
				objectNumber: "9",
				eventType: "opened",
				occurredAt: 1000 as EpochMs,
				title: "Mention pi-myagent in body",
				summary: "Mentions pi-myagent but has no trusted mapping",
			},
			meta(1000),
		);
		assert.equal(unknown.status, "created");
		const card = unknown.state.cards[unknown.cardId!]!;
		assert.equal(card.flags.unassigned, true);
		assert.equal(card.projectId, undefined);

		const archived = applyArchiveCard(unknown.state, { cardId: card.id, reason: "Noise" }, meta(1100));
		const ordinary = applyIngest(
			archived.state,
			{
				sourceInstance: "ec-main",
				eventId: "e-comment",
				provider: "github",
				repoId: "unknown-repo",
				objectType: "issue",
				objectNumber: "9",
				eventType: "commented",
				occurredAt: 1200 as EpochMs,
				title: "Mention pi-myagent in body",
				substantive: false,
			},
			meta(1200),
		);
		assert.equal(ordinary.status, "updated");
		assert.ok(ordinary.state.cards[card.id]!.archived !== undefined);

		const reopened = applyIngest(
			ordinary.state,
			{
				sourceInstance: "ec-main",
				eventId: "e-reopen",
				provider: "github",
				repoId: "unknown-repo",
				objectType: "issue",
				objectNumber: "9",
				eventType: "reopened",
				occurredAt: 1300 as EpochMs,
				title: "Mention pi-myagent in body",
				reopened: true,
				substantive: true,
			},
			meta(1300),
		);
		assert.equal(reopened.status, "reopened");
		assert.equal(reopened.state.cards[card.id]!.archived, undefined);
		assert.equal(reopened.state.cards[card.id]!.stage, "backlog");

		const deleted = applyDeleteCard(
			reopened.state,
			{ cardId: card.id },
			{ ...meta(1400), actor: "person:owner", actorKind: "person" },
		);
		const replay = applyIngest(
			deleted.state,
			{
				sourceInstance: "ec-main",
				eventId: "e-after-delete",
				provider: "github",
				repoId: "unknown-repo",
				objectType: "issue",
				objectNumber: "9",
				eventType: "reopened",
				occurredAt: 1500 as EpochMs,
				title: "Should stay deleted",
				reopened: true,
			},
			meta(1500),
		);
		assert.equal(replay.status, "ignored_deleted");
		assert.equal(replay.state.cards[card.id], undefined);
	});

	it("quarantines malformed input and refuses to ACK when persistence commit fails", async () => {
		const meta = makeMeta();
		const bad = applyIngest(emptyBoardState(), { eventId: "" } as unknown as EventEnvelope, meta(1000));
		assert.equal(bad.status, "quarantined");
		assert.equal(bad.state.deadLetters.length, 1);

		let acked = false;
		const consumer = createEventCenterConsumer({
			commit: async () => {
				throw new Error("disk full");
			},
		});
		const delivery = await consumer.handle(
			{
				sourceInstance: "ec-main",
				eventId: "e-fail",
				objectType: "issue",
				objectNumber: "1",
				eventType: "opened",
				occurredAt: 1000 as EpochMs,
				title: "Fail commit",
			},
			async () => {
				acked = true;
			},
		);
		assert.equal(delivery.acked, false);
		assert.equal(acked, false);
	});
});

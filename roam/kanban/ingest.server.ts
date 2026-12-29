// Unified `ingest(envelope)` pipeline: schema validation & dead-letter quarantine, `(sourceInstance, eventId)` dedup,
// trusted `(provider, repoId, objectType, objectNumber)` correlation, stale-evidence invalidation on newer source versions,
// archived reopen on substantive changes, and deleted-tombstone protection.

import {
	type BoardState,
	CARD_LIMITS,
	type EpochMs,
	type EventEnvelope,
	type KanbanCard,
	correlationKeyOf,
	eventDedupKey,
	formatCardNumber,
} from "./contract.ts";
import { addActivity, addAudit, nextOrderInStage, type TransitionMeta } from "./store.server.ts";

export type IngestStatus = "created" | "updated" | "reopened" | "duplicate" | "ignored_deleted" | "quarantined";

export type IngestResult = {
	readonly state: BoardState;
	readonly status: IngestStatus;
	readonly cardId?: string;
	readonly acked: boolean;
	readonly wake: boolean;
};

function isValidEnvelope(value: unknown): value is EventEnvelope {
	if (value === null || typeof value !== "object") return false;
	const row = value as Record<string, unknown>;
	return (
		typeof row.sourceInstance === "string" &&
		row.sourceInstance.trim().length > 0 &&
		typeof row.eventId === "string" &&
		row.eventId.trim().length > 0 &&
		typeof row.objectType === "string" &&
		["issue", "pr", "manual", "alert", "other"].includes(row.objectType) &&
		typeof row.objectNumber === "string" &&
		row.objectNumber.trim().length > 0 &&
		typeof row.eventType === "string" &&
		row.eventType.trim().length > 0 &&
		typeof row.occurredAt === "number" &&
		Number.isFinite(row.occurredAt) &&
		typeof row.title === "string" &&
		row.title.trim().length > 0
	);
}

function resolveTrustedProject(state: BoardState, envelope: EventEnvelope): string | undefined {
	if (!envelope.provider || !envelope.repoId) return undefined;
	for (const binding of Object.values(state.bindings)) {
		if (!binding.authorized) continue;
		if (binding.provider === envelope.provider && binding.repoId === envelope.repoId) {
			return binding.projectId;
		}
	}
	return undefined;
}

function recordSeen(seenEvents: readonly string[], key: string): string[] {
	const next = [...seenEvents, key];
	return next.length <= CARD_LIMITS.events ? next : next.slice(next.length - CARD_LIMITS.events);
}

function markPendingWake(state: BoardState, now: number): BoardState {
	if (state.lease === undefined) {
		return {
			...state,
			lease: { holder: "pending", expiresAt: 0 as EpochMs, pendingWake: true, lastWakeAt: now as EpochMs },
		};
	}
	return { ...state, lease: { ...state.lease, pendingWake: true } };
}

function quarantine(state: BoardState, raw: unknown, meta: TransitionMeta, reason: string): IngestResult {
	const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const deadLetter = {
		id: meta.newId(),
		reason: reason.slice(0, 400),
		...(typeof row.sourceInstance === "string" && row.sourceInstance.trim()
			? { sourceInstance: row.sourceInstance.trim().slice(0, 120) }
			: {}),
		...(typeof row.eventId === "string" && row.eventId.trim() ? { eventId: row.eventId.trim().slice(0, 160) } : {}),
		at: meta.now as EpochMs,
	};
	const nextLetters = [deadLetter, ...state.deadLetters].slice(0, CARD_LIMITS.deadLetters);
	const next = addAudit(
		{ ...state, revision: state.revision + 1, deadLetters: nextLetters },
		meta,
		"ingest.quarantine",
		reason,
		"failed",
	);
	return { state: next, status: "quarantined", acked: true, wake: false };
}

/** Applies one event envelope purely to `state`; commits dedup key, card, activity and wake flag together. */
export function applyIngest(state: BoardState, raw: unknown, meta: TransitionMeta): IngestResult {
	if (!isValidEnvelope(raw)) {
		return quarantine(state, raw, meta, "Malformed event envelope");
	}
	const envelope = raw;
	const dedupKey = eventDedupKey(envelope);
	if (state.seenEvents.includes(dedupKey)) {
		return { state, status: "duplicate", acked: true, wake: false };
	}

	const correlationKey = correlationKeyOf(envelope);
	const seenEvents = recordSeen(state.seenEvents, dedupKey);

	// Deleted cards never resurrect on replayed or follow-up events.
	if (correlationKey !== undefined && Object.hasOwn(state.tombstoneByCorrelation, correlationKey)) {
		const next = addAudit(
			{ ...state, revision: state.revision + 1, seenEvents },
			meta,
			"ingest.ignored_deleted",
			`Ignored event ${envelope.eventId} for deleted card`,
			"ok",
		);
		return { state: next, status: "ignored_deleted", acked: true, wake: false };
	}

	const existingId = correlationKey === undefined ? undefined : state.cardByCorrelation[correlationKey];
	const existing = existingId === undefined ? undefined : state.cards[existingId];
	const now = meta.now as EpochMs;
	const summaryNote = `${envelope.eventType}${envelope.sourceVersion ? ` (${envelope.sourceVersion})` : ""}`;

	if (existing !== undefined) {
		const versionChanged =
			envelope.sourceVersion !== undefined &&
			existing.sourceVersion !== undefined &&
			envelope.sourceVersion !== existing.sourceVersion;
		const substantive = envelope.reopened === true || envelope.substantive === true || versionChanged;

		const nextEvidence = versionChanged
			? existing.evidence.map((item) =>
					item.sourceVersion !== undefined && item.sourceVersion !== envelope.sourceVersion
						? { ...item, stale: true }
						: item,
				)
			: existing.evidence;

		let updated: KanbanCard = {
			...existing,
			version: existing.version + 1,
			...(envelope.sourceVersion === undefined ? {} : { sourceVersion: envelope.sourceVersion }),
			...(envelope.link === undefined ? {} : { sourceLink: envelope.link.slice(0, 500) }),
			evidence: nextEvidence,
			updatedAt: now,
		};

		let status: IngestStatus = "updated";
		if (existing.archived !== undefined && substantive) {
			delete (updated as { archived?: KanbanCard["archived"] }).archived;
			updated = { ...updated, stage: "backlog", order: nextOrderInStage(state, "backlog") };
			status = "reopened";
			updated = addActivity(updated, meta, `Reopened from Archive on ${summaryNote}`);
		} else if (existing.stage === "done" && substantive) {
			delete (updated as { doneAt?: EpochMs }).doneAt;
			updated = { ...updated, stage: "backlog", order: nextOrderInStage(state, "backlog") };
			status = "reopened";
			updated = addActivity(updated, meta, `Reopened Done card on ${summaryNote}`);
		} else {
			const staleNote = versionChanged ? "; previous evidence marked stale" : "";
			updated = addActivity(updated, meta, `Event ${summaryNote}${staleNote}`);
		}

		let nextState = addAudit(
			{
				...state,
				revision: state.revision + 1,
				seenEvents,
				cards: { ...state.cards, [updated.id]: updated },
			},
			meta,
			`ingest.${status}`,
			`${formatCardNumber(updated.number)} ${summaryNote}`,
			"ok",
			updated.id,
		);
		const wake = status === "reopened" || versionChanged;
		if (wake) nextState = markPendingWake(nextState, meta.now);
		return { state: nextState, status, cardId: updated.id, acked: true, wake };
	}

	// Create a new Backlog card; never infer target project from untrusted body text.
	const projectId = resolveTrustedProject(state, envelope);
	const binding = projectId === undefined ? undefined : state.bindings[projectId];
	const id = meta.newId();
	const number = state.nextNumber;
	const card: KanbanCard = {
		id,
		number,
		stage: "backlog",
		order: nextOrderInStage(state, "backlog"),
		version: 1,
		title: envelope.title.trim().slice(0, 200),
		...(projectId === undefined ? {} : { projectId }),
		...((binding?.repoId ?? envelope.repoId) ? { repoId: binding?.repoId ?? envelope.repoId } : {}),
		source: "event_center",
		sourceInstance: envelope.sourceInstance,
		...(correlationKey === undefined ? {} : { correlationKey }),
		...(envelope.sourceVersion === undefined ? {} : { sourceVersion: envelope.sourceVersion }),
		...(envelope.link === undefined ? {} : { sourceLink: envelope.link.slice(0, 500) }),
		priority: "normal",
		owner: projectId === undefined ? "Unassigned" : "Orchestrator",
		criteria: envelope.summary?.trim().slice(0, 1500) || "",
		flags: {
			unassigned: projectId === undefined,
			queued: false,
			paused: false,
			deliveryFailed: false,
			awaitingApproval: false,
		},
		manualOverride: false,
		evidence: [],
		activities: [{ id: meta.newId(), at: now, actor: meta.actor, text: `Ingested ${summaryNote}` }],
		dispatchGen: 0,
		updatedAt: now,
		createdAt: now,
	};
	const nextCorr =
		correlationKey === undefined ? state.cardByCorrelation : { ...state.cardByCorrelation, [correlationKey]: id };
	const nextState = markPendingWake(
		addAudit(
			{
				...state,
				revision: state.revision + 1,
				nextNumber: number + 1,
				seenEvents,
				cardByCorrelation: nextCorr,
				cards: { ...state.cards, [id]: card },
			},
			meta,
			"ingest.created",
			`Created ${formatCardNumber(number)} from ${envelope.sourceInstance}`,
			"ok",
			id,
		),
		meta.now,
	);
	return { state: nextState, status: "created", cardId: id, acked: true, wake: true };
}

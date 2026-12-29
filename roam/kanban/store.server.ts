// Server-side Kanban state store: one persisted document (`myroam.kanban.board`) for single-transaction atomicity
// across cards, tombstones, event dedup keys, dispatches, bindings, approvals, decisions and audit entries.

import {
	type AutonomousAction,
	type BoardConfig,
	type BoardState,
	CARD_LIMITS,
	type EpochMs,
	type KanbanCard,
	type KanbanPriority,
	type KanbanStage,
	type ProjectBinding,
	archiveBlockOf,
	BoardState as BoardStateSchema,
	emptyBoardState,
	formatCardNumber,
} from "./contract.ts";
import type { KanbanErrorKey } from "./messages.ts";
import { kanbanPlugin } from "./plugin.ts";

/** V2 adds explicit AI grants and drops self-declared isolation; v3 adds authorized Event Center source IDs. */
export function migrateKanbanBoard(old: unknown, from: number): BoardState {
	if (from !== 1 && from !== 2) throw new Error(`myroam.kanban: unsupported board version ${from}`);
	const previous = old as BoardState;
	const bindings: Record<string, ProjectBinding> = {};
	for (const [projectId, raw] of Object.entries(previous.bindings)) {
		const { toolIsolationVerified: _legacyIgnored, ...binding } = raw as ProjectBinding & {
			toolIsolationVerified?: boolean;
		};
		bindings[projectId] = binding;
	}
	return { ...previous, bindings };
}

/** Persisted single-document store providing atomic updates and restart recovery. */
export const KanbanBoardDoc = kanbanPlugin.document("board", {
	schema: BoardStateSchema,
	version: 3,
	persist: true,
	initial: () => emptyBoardState(),
	migrate: (old, from) => migrateKanbanBoard(old, from),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});

export class KanbanDomainError extends Error {
	readonly code: KanbanErrorKey;
	constructor(code: KanbanErrorKey, message: string) {
		super(message);
		this.name = "KanbanDomainError";
		this.code = code;
	}
}

export function failDomain(code: KanbanErrorKey, detail?: string): never {
	throw new KanbanDomainError(code, detail ?? `myroam.kanban: ${code}`);
}

export type TransitionMeta = {
	readonly now: number;
	readonly actor: string;
	readonly actorKind?: "person" | "ai" | "worker" | "system";
	readonly newId: () => string;
};

function capList<T>(items: readonly T[], max: number): T[] {
	return items.length <= max ? [...items] : items.slice(0, max);
}

/** Persists a coalesced Orchestrator wakeup request atomically alongside the state mutation. */
export function markPendingWake(state: BoardState, reason: string, _now: number): BoardState {
	const prev = state.lease;
	const nextVersion = (prev?.wakeVersion ?? 0) + 1;
	return {
		...state,
		lease: {
			holder: prev?.holder ?? "pending",
			expiresAt: prev?.expiresAt ?? (0 as EpochMs),
			...(prev?.lastWakeAt === undefined ? {} : { lastWakeAt: prev.lastWakeAt }),
			pendingWake: true,
			wakeVersion: nextVersion,
			ackedWakeVersion: prev?.ackedWakeVersion ?? 0,
			wakeReason: reason.slice(0, 200),
			wakeAttempts: prev?.pendingWake ? (prev.wakeAttempts ?? 0) : 0,
			...(prev?.pendingWake && prev.wakeNextAttemptAt !== undefined
				? { wakeNextAttemptAt: prev.wakeNextAttemptAt }
				: {}),
			...(prev?.wakeLastError === undefined ? {} : { wakeLastError: prev.wakeLastError }),
		},
	};
}

export function addActivity(card: KanbanCard, meta: TransitionMeta, text: string): KanbanCard {
	const entry = { id: meta.newId(), at: meta.now as EpochMs, actor: meta.actor, text: text.slice(0, 500) };
	return { ...card, activities: capList([entry, ...card.activities], CARD_LIMITS.activities) };
}

export function addAudit(
	state: BoardState,
	meta: TransitionMeta,
	action: string,
	summary: string,
	result: "ok" | "refused" | "failed",
	cardId?: string,
): BoardState {
	const entry = {
		id: meta.newId(),
		action: action.slice(0, 120),
		actor: meta.actor.slice(0, 120),
		...(cardId === undefined ? {} : { cardId: cardId.slice(0, 120) }),
		summary: summary.slice(0, 500),
		result,
		at: meta.now as EpochMs,
	};
	return { ...state, audit: capList([entry, ...state.audit], CARD_LIMITS.audit) };
}

export function addDecision(
	state: BoardState,
	meta: TransitionMeta,
	cardId: string,
	basedOnVersion: number,
	summary: string,
	outcome: "applied" | "rejected_stale" | "rejected_override" | "rejected_policy",
): BoardState {
	const entry = {
		id: meta.newId(),
		cardId,
		basedOnVersion,
		actor: meta.actor.slice(0, 120),
		summary: summary.slice(0, 500),
		outcome,
		at: meta.now as EpochMs,
	};
	return { ...state, decisions: capList([entry, ...state.decisions], CARD_LIMITS.audit) };
}

export function nextOrderInStage(state: BoardState, stage: KanbanStage): number {
	let max = 0;
	for (const card of Object.values(state.cards)) {
		if (card.archived === undefined && card.stage === stage && card.order > max) max = card.order;
	}
	return max + 10;
}

export function requireCard(state: BoardState, cardId: string): KanbanCard {
	if (Object.hasOwn(state.tombstones, cardId)) failDomain("cardDeleted");
	const card = state.cards[cardId];
	if (card === undefined) failDomain("cardNotFound");
	return card;
}

export function hasPendingApproval(state: BoardState, cardId: string): boolean {
	return Object.values(state.approvals).some((row) => row.cardId === cardId && row.status === "pending");
}

function invalidatePendingForCard(state: BoardState, cardId: string, reason: string, meta: TransitionMeta): BoardState {
	let changed = 0;
	const nextApprovals = { ...state.approvals };
	for (const [id, row] of Object.entries(state.approvals)) {
		if (row.cardId === cardId && row.status === "pending") {
			nextApprovals[id] = { ...row, status: "invalidated", reason };
			changed++;
		}
	}
	if (changed === 0) return state;
	const card = state.cards[cardId];
	const nextCards =
		card === undefined
			? state.cards
			: {
					...state.cards,
					[cardId]: addActivity(
						{ ...card, flags: { ...card.flags, awaitingApproval: false }, updatedAt: meta.now as EpochMs },
						meta,
						`Invalidated ${changed} pending approval(s): ${reason}`,
					),
				};
	return { ...state, cards: nextCards, approvals: nextApprovals };
}

export function hasValidEvidence(card: KanbanCard): boolean {
	return card.evidence.some((item) => !item.stale);
}

/** Shared invariant enforced across `applyMoveCard` and `applyAcceptCard` before entering `done`. */
export function assertCanEnterDone(state: BoardState, card: KanbanCard, reason?: string): void {
	if (hasPendingApproval(state, card.id) || card.flags.awaitingApproval) {
		failDomain("approvalRequired");
	}
	if (card.flags.syncError || card.goalSummary?.syncError) {
		failDomain("syncErrorBlocksAccept");
	}
	if (!hasValidEvidence(card) && !reason?.trim()) {
		failDomain("evidenceRequired");
	}
}

/** Creates a manual card in Backlog with sequential `# 101` numbering. */
export function applyCreateCard(
	state: BoardState,
	input: {
		readonly title: string;
		readonly projectId?: string;
		readonly priority?: KanbanPriority;
		readonly criteria?: string;
		readonly sourceLink?: string;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	const title = input.title.trim();
	if (title === "") failDomain("titleRequired");
	const projectId = input.projectId?.trim() || undefined;
	const binding = projectId === undefined ? undefined : state.bindings[projectId];
	const id = meta.newId();
	const number = state.nextNumber;
	const now = meta.now as EpochMs;
	const card: KanbanCard = {
		id,
		number,
		stage: "backlog",
		order: nextOrderInStage(state, "backlog"),
		version: 1,
		title: title.slice(0, 200),
		...(projectId === undefined ? {} : { projectId }),
		...(binding?.repoId === undefined ? {} : { repoId: binding.repoId }),
		source: "manual",
		...(input.sourceLink?.trim() ? { sourceLink: input.sourceLink.trim().slice(0, 500) } : {}),
		priority: input.priority ?? "normal",
		owner: projectId === undefined ? "Unassigned" : "Orchestrator",
		criteria: input.criteria?.trim().slice(0, 1500) || "",
		flags: {
			unassigned: projectId === undefined,
			queued: false,
			paused: false,
			deliveryFailed: false,
			awaitingApproval: false,
		},
		manualOverride: false,
		evidence: [],
		activities: [
			{ id: meta.newId(), at: now, actor: meta.actor, text: `Created ${formatCardNumber(number)} in Backlog` },
		],
		dispatchGen: 0,
		updatedAt: now,
		createdAt: now,
	};
	const next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			nextNumber: number + 1,
			cards: { ...state.cards, [id]: card },
		},
		meta,
		"card.create",
		`Created ${formatCardNumber(number)}`,
		"ok",
		id,
	);
	return { state: next, card };
}

/** Updates card metadata; human edits set `manualOverride` so older AI decisions are refused. */
export function applyUpdateCard(
	state: BoardState,
	input: {
		readonly cardId: string;
		readonly expectedVersion: number;
		readonly title?: string;
		readonly projectId?: string | null;
		readonly priority?: KanbanPriority;
		readonly criteria?: string;
		readonly sourceLink?: string;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	const existing = requireCard(state, input.cardId);
	if (existing.archived !== undefined) failDomain("cardArchived");
	if (meta.actorKind === "ai" && existing.manualOverride && existing.manualOverrideVersion !== undefined) {
		if (input.expectedVersion < existing.manualOverrideVersion) {
			failDomain("manualOverrideLocked");
		}
	}
	if (existing.version !== input.expectedVersion) {
		failDomain("staleVersion");
	}
	const title = input.title === undefined ? existing.title : input.title.trim();
	if (title === "") failDomain("titleRequired");
	const nextProjectId =
		input.projectId === undefined
			? existing.projectId
			: input.projectId === null
				? undefined
				: input.projectId.trim() || undefined;
	const binding = nextProjectId === undefined ? undefined : state.bindings[nextProjectId];
	const nextVersion = existing.version + 1;
	const isPerson = meta.actorKind === "person" || (meta.actorKind === undefined && meta.actor.startsWith("person:"));
	const touchedOverride = isPerson && (input.projectId !== undefined || input.priority !== undefined);
	const base: KanbanCard = {
		...existing,
		title: title.slice(0, 200),
		priority: input.priority ?? existing.priority,
		criteria: input.criteria === undefined ? existing.criteria : input.criteria.trim().slice(0, 1500),
		...(input.sourceLink === undefined ? {} : { sourceLink: input.sourceLink.trim().slice(0, 500) }),
		flags: { ...existing.flags, unassigned: nextProjectId === undefined },
		version: nextVersion,
		updatedAt: meta.now as EpochMs,
		manualOverride: touchedOverride ? true : existing.manualOverride,
		...(touchedOverride
			? { manualOverrideVersion: nextVersion }
			: existing.manualOverrideVersion === undefined
				? {}
				: { manualOverrideVersion: existing.manualOverrideVersion }),
	};
	if (nextProjectId === undefined) {
		delete (base as { projectId?: string }).projectId;
		delete (base as { repoId?: string }).repoId;
	} else {
		base.projectId = nextProjectId;
		if (binding?.repoId !== undefined) base.repoId = binding.repoId;
	}
	const updated = addActivity(
		base,
		meta,
		touchedOverride
			? `Updated manually (v${nextVersion}); older AI decisions locked`
			: `Updated card (v${nextVersion})`,
	);
	let next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [updated.id]: updated },
		},
		meta,
		"card.update",
		`Updated ${formatCardNumber(updated.number)} to v${nextVersion}`,
		"ok",
		updated.id,
	);
	if (nextProjectId !== existing.projectId) {
		next = invalidatePendingForCard(next, updated.id, "Project assignment changed", meta);
	}
	return { state: next, card: next.cards[updated.id]! };
}

/** Moves or reorders a card with optimistic version locking and unified Review/Done guards. */
export function applyMoveCard(
	state: BoardState,
	input: {
		readonly cardId: string;
		readonly expectedVersion: number;
		readonly stage?: KanbanStage;
		readonly order?: number;
		readonly reason?: string;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	const existing = requireCard(state, input.cardId);
	if (existing.archived !== undefined) failDomain("cardArchived");
	if (meta.actorKind === "ai" && existing.manualOverride && existing.manualOverrideVersion !== undefined) {
		if (input.expectedVersion < existing.manualOverrideVersion) {
			failDomain("manualOverrideLocked");
		}
	}
	if (existing.version !== input.expectedVersion) failDomain("staleVersion");
	const targetStage = input.stage ?? existing.stage;
	const targetOrder =
		input.order ?? (targetStage === existing.stage ? existing.order : nextOrderInStage(state, targetStage));
	if (!Number.isFinite(targetOrder)) failDomain("invalidTransition");

	if (targetStage === "review" && existing.stage === "backlog" && !hasValidEvidence(existing)) {
		failDomain("invalidTransition");
	}

	if (targetStage === "done" && existing.stage !== "done") {
		if (existing.stage !== "review") {
			if (hasPendingApproval(state, existing.id) || existing.flags.awaitingApproval) {
				failDomain("approvalRequired");
			}
			if (existing.flags.syncError || existing.goalSummary?.syncError) {
				failDomain("syncErrorBlocksAccept");
			}
			failDomain("invalidTransition");
		}
		assertCanEnterDone(state, existing, input.reason);
	}

	const stageChanged = targetStage !== existing.stage;
	if (!stageChanged && targetOrder === existing.order) {
		return { state, card: existing };
	}

	const nextVersion = existing.version + 1;
	const now = meta.now as EpochMs;
	const moved: KanbanCard = {
		...existing,
		stage: targetStage,
		order: targetOrder,
		version: nextVersion,
		updatedAt: now,
		...(targetStage === "done" && stageChanged ? { doneAt: now, acceptedAt: now } : {}),
	};
	if (targetStage !== "done") {
		delete (moved as { doneAt?: EpochMs }).doneAt;
	}
	const updated = stageChanged
		? addActivity(moved, meta, `Moved ${existing.stage} -> ${targetStage} (v${nextVersion})`)
		: moved;
	let next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [updated.id]: updated },
		},
		meta,
		"card.move",
		stageChanged
			? `Moved ${formatCardNumber(updated.number)} ${existing.stage} -> ${targetStage}`
			: `Reordered ${formatCardNumber(updated.number)}`,
		"ok",
		updated.id,
	);
	if (stageChanged && existing.stage === "review" && targetStage !== "done") {
		next = invalidatePendingForCard(next, updated.id, `Moved from review to ${targetStage}`, meta);
	}
	return { state: next, card: next.cards[updated.id]! };
}

/** Archives one card while refusing active, queued, or pending-approval cards. */
export function applyArchiveCard(
	state: BoardState,
	input: { readonly cardId: string; readonly reason?: string },
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	const existing = requireCard(state, input.cardId);
	if (existing.archived !== undefined) failDomain("cardArchived");
	const block = archiveBlockOf(existing, state.approvals);
	if (block === "pendingApproval") failDomain("archiveBlockedPendingApproval");
	if (block === "queued") failDomain("archiveBlockedQueued");
	if (block === "active") failDomain("archiveBlockedActive");
	const reason = input.reason?.trim().slice(0, 300) || "Archived";
	const updated = addActivity(
		{
			...existing,
			version: existing.version + 1,
			updatedAt: meta.now as EpochMs,
			archived: {
				at: meta.now as EpochMs,
				by: meta.actor,
				reason,
				prevStage: existing.stage,
			},
		},
		meta,
		`Archived (${reason})`,
	);
	const next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [updated.id]: updated },
		},
		meta,
		"card.archive",
		`Archived ${formatCardNumber(updated.number)}: ${reason}`,
		"ok",
		updated.id,
	);
	return { state: next, card: updated };
}

/** Batch-archives cards, checking each card individually and reporting skipped reasons. */
export function applyBatchArchive(
	state: BoardState,
	input: { readonly cardIds: readonly string[]; readonly reason?: string },
	meta: TransitionMeta,
): {
	readonly state: BoardState;
	readonly archived: string[];
	readonly skipped: Array<{ readonly cardId: string; readonly reason: string }>;
} {
	let current = state;
	const archived: string[] = [];
	const skipped: Array<{ readonly cardId: string; readonly reason: string }> = [];
	for (const cardId of new Set(input.cardIds)) {
		try {
			const res = applyArchiveCard(current, { cardId, reason: input.reason ?? "Batch archive" }, meta);
			current = res.state;
			archived.push(cardId);
		} catch (error) {
			const code = error instanceof KanbanDomainError ? error.code : "invalidTransition";
			skipped.push({ cardId, reason: code });
		}
	}
	return { state: current, archived, skipped };
}

/** Restores an archived card back to its original stage without replaying executed actions. */
export function applyRestoreCard(
	state: BoardState,
	input: { readonly cardId: string },
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	const existing = requireCard(state, input.cardId);
	if (existing.archived === undefined) failDomain("cardNotArchived");
	const prevStage = existing.archived.prevStage;
	const copy: KanbanCard = {
		...existing,
		stage: prevStage,
		order: nextOrderInStage(state, prevStage),
		version: existing.version + 1,
		updatedAt: meta.now as EpochMs,
	};
	delete (copy as { archived?: KanbanCard["archived"] }).archived;
	const updated = addActivity(copy, meta, `Restored from Archive to ${prevStage} (no actions replayed)`);
	const next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [updated.id]: updated },
		},
		meta,
		"card.restore",
		`Restored ${formatCardNumber(updated.number)} to ${prevStage}`,
		"ok",
		updated.id,
	);
	return { state: next, card: updated };
}

/** Deletes a local card with a tombstone so replayed events never resurrect it; AI cannot delete autonomously. */
export function applyDeleteCard(
	state: BoardState,
	input: { readonly cardId: string },
	meta: TransitionMeta,
): { readonly state: BoardState; readonly deleted: true; readonly cardId: string } {
	if (meta.actorKind === "ai" || meta.actorKind === "worker") failDomain("orchestratorCannotDelete");
	const existing = requireCard(state, input.cardId);
	const block = archiveBlockOf(existing, state.approvals);
	if (block === "pendingApproval") failDomain("deleteBlockedPendingApproval");
	if (block === "queued") failDomain("deleteBlockedQueued");
	if (block === "active") failDomain("deleteBlockedActive");

	const nextCards = { ...state.cards };
	delete nextCards[existing.id];
	const nextCorr = { ...state.cardByCorrelation };
	const nextTombstoneCorr = { ...state.tombstoneByCorrelation };
	if (existing.correlationKey !== undefined) {
		delete nextCorr[existing.correlationKey];
		nextTombstoneCorr[existing.correlationKey] = existing.id;
	}
	const tombstone = {
		cardId: existing.id,
		...(existing.correlationKey === undefined ? {} : { correlationKey: existing.correlationKey }),
		deletedAt: meta.now as EpochMs,
		deletedBy: meta.actor,
	};
	const next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: nextCards,
			cardByCorrelation: nextCorr,
			tombstones: { ...state.tombstones, [existing.id]: tombstone },
			tombstoneByCorrelation: nextTombstoneCorr,
		},
		meta,
		"card.delete",
		`Deleted local card ${formatCardNumber(existing.number)}`,
		"ok",
		existing.id,
	);
	return { state: next, deleted: true, cardId: existing.id };
}

/** Accepts a card in Review once evidence is valid, sync is healthy, and no approval is still pending. */
export function applyAcceptCard(
	state: BoardState,
	input: { readonly cardId: string; readonly expectedVersion: number; readonly reason?: string },
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	if (meta.actorKind === "worker") failDomain("workerForbidden");
	const existing = requireCard(state, input.cardId);
	if (existing.archived !== undefined) failDomain("cardArchived");
	if (existing.version !== input.expectedVersion) failDomain("staleVersion");
	if (existing.stage !== "review") failDomain("invalidTransition");
	assertCanEnterDone(state, existing, input.reason);
	const now = meta.now as EpochMs;
	const note = input.reason?.trim() ? `Accepted (${input.reason.trim()})` : "Accepted into Done";
	const updated = addActivity(
		{
			...existing,
			stage: "done",
			order: nextOrderInStage(state, "done"),
			version: existing.version + 1,
			doneAt: now,
			acceptedAt: now,
			...(existing.sourceVersion === undefined ? {} : { acceptedSourceVersion: existing.sourceVersion }),
			updatedAt: now,
		},
		meta,
		note,
	);
	const next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [updated.id]: updated },
		},
		meta,
		"card.accept",
		`Accepted ${formatCardNumber(updated.number)}`,
		"ok",
		updated.id,
	);
	return { state: next, card: updated };
}

/** Returns a Review card to In Progress when evidence is insufficient or changes are requested. */
export function applyReturnCard(
	state: BoardState,
	input: { readonly cardId: string; readonly expectedVersion: number; readonly reason: string },
	meta: TransitionMeta,
): { readonly state: BoardState; readonly card: KanbanCard } {
	if (meta.actorKind === "worker") failDomain("workerForbidden");
	const existing = requireCard(state, input.cardId);
	if (existing.archived !== undefined) failDomain("cardArchived");
	if (existing.version !== input.expectedVersion) failDomain("staleVersion");
	if (existing.stage !== "review") failDomain("invalidTransition");
	const updated = addActivity(
		{
			...existing,
			stage: "in_progress",
			order: nextOrderInStage(state, "in_progress"),
			version: existing.version + 1,
			updatedAt: meta.now as EpochMs,
		},
		meta,
		`Returned to In Progress: ${input.reason.trim()}`,
	);
	let next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [updated.id]: updated },
		},
		meta,
		"card.return",
		`Returned ${formatCardNumber(updated.number)}`,
		"ok",
		updated.id,
	);
	next = invalidatePendingForCard(next, updated.id, "Card returned to In Progress", meta);
	return { state: next, card: next.cards[updated.id]! };
}

/** Updates board-level configuration (`runMode`, `paused`, `autoArchiveDays`, `orchestratorSessionId`, `approverPersonId`). */
export function applyUpdateConfig(
	state: BoardState,
	patch: {
		readonly runMode?: BoardConfig["runMode"];
		readonly paused?: boolean;
		readonly autoArchiveDays?: number;
		readonly orchestratorSessionId?: BoardConfig["orchestratorSessionId"] | null;
		readonly approverPersonId?: string | null;
		readonly allowedAutoActions?: readonly AutonomousAction[];
		readonly eventCenterSourceIds?: readonly string[];
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly config: BoardConfig } {
	const nextConfig: BoardConfig = {
		...state.config,
		...(patch.runMode === undefined ? {} : { runMode: patch.runMode }),
		...(patch.paused === undefined ? {} : { paused: patch.paused }),
		...(patch.autoArchiveDays === undefined
			? {}
			: { autoArchiveDays: Math.max(0, Math.min(365, patch.autoArchiveDays)) }),
	};
	if (patch.orchestratorSessionId === null) {
		delete (nextConfig as { orchestratorSessionId?: BoardConfig["orchestratorSessionId"] }).orchestratorSessionId;
	} else if (patch.orchestratorSessionId !== undefined) {
		nextConfig.orchestratorSessionId = patch.orchestratorSessionId;
	}
	if (patch.allowedAutoActions !== undefined) {
		nextConfig.allowedAutoActions = [...new Set(patch.allowedAutoActions)];
	}
	if (patch.eventCenterSourceIds !== undefined) {
		nextConfig.eventCenterSourceIds = [...new Set(patch.eventCenterSourceIds.map((id) => id.trim()).filter(Boolean))];
	}
	if (patch.approverPersonId === null) {
		delete (nextConfig as { approverPersonId?: string }).approverPersonId;
	} else if (patch.approverPersonId !== undefined) {
		const trimmed = patch.approverPersonId.trim();
		if (trimmed === "") delete (nextConfig as { approverPersonId?: string }).approverPersonId;
		else nextConfig.approverPersonId = trimmed;
	}
	const next = addAudit(
		{ ...state, revision: state.revision + 1, config: nextConfig },
		meta,
		"config.update",
		`Updated config (mode=${nextConfig.runMode}, paused=${nextConfig.paused}, autoArchiveDays=${nextConfig.autoArchiveDays})`,
		"ok",
	);
	return { state: next, config: nextConfig };
}

function detachProjectExecutions(
	state: BoardState,
	projectId: string,
	status: "detached" | "revoked",
	reason: string,
	meta: TransitionMeta,
): BoardState {
	const now = meta.now as EpochMs;
	let current = state;
	const nextCards = { ...current.cards };
	const affectedCardIds: string[] = [];
	for (const [id, card] of Object.entries(current.cards)) {
		if (card.projectId !== projectId) continue;
		const hasActiveBinding = card.binding?.status === "active";
		const hasDispatch = card.activeDispatchId !== undefined || card.flags.queued;
		const hasWorker = card.workerSessionId !== undefined;
		if (!hasActiveBinding && !hasDispatch && !hasWorker) continue;
		const updated: KanbanCard = {
			...card,
			version: card.version + 1,
			owner: "Orchestrator",
			flags: { ...card.flags, queued: false },
			...(card.binding === undefined
				? {}
				: { binding: { ...card.binding, status: hasActiveBinding ? status : card.binding.status } }),
			updatedAt: now,
		};
		delete (updated as { activeDispatchId?: string }).activeDispatchId;
		delete (updated as { workerSessionId?: KanbanCard["workerSessionId"] }).workerSessionId;
		nextCards[id] = addActivity(updated, meta, `Detached prior execution (${status}): ${reason}`);
		affectedCardIds.push(id);
	}
	const nextDispatches = { ...current.dispatches };
	for (const [dispatchId, dispatch] of Object.entries(current.dispatches)) {
		if (dispatch.projectId !== projectId) continue;
		if (dispatch.status === "pending" || dispatch.status === "failed") {
			nextDispatches[dispatchId] = { ...dispatch, status: "cancelled", lastError: reason, updatedAt: now };
		}
	}
	current = { ...current, cards: nextCards, dispatches: nextDispatches };
	for (const cardId of affectedCardIds) {
		current = invalidatePendingForCard(current, cardId, reason, meta);
	}
	return current;
}

/** Upserts an authorized project/repo -> Worker session binding. */
export function applyUpsertBinding(
	state: BoardState,
	input: {
		readonly projectId: string;
		readonly label: string;
		readonly provider?: string;
		readonly repoId?: string;
		readonly sessionId: ProjectBinding["sessionId"];
		readonly readOnly?: boolean;
		readonly authorized?: boolean;
		readonly maxConcurrent?: number;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly binding: ProjectBinding } {
	const projectId = input.projectId.trim();
	const prev = state.bindings[projectId];
	const nextGen = (prev?.bindingGen ?? 0) + 1;
	const authorized = input.authorized ?? true;
	const binding: ProjectBinding = {
		projectId,
		label: input.label.trim(),
		...(input.provider === undefined ? {} : { provider: input.provider.trim() }),
		...(input.repoId === undefined ? {} : { repoId: input.repoId.trim() }),
		sessionId: input.sessionId,
		readOnly: input.readOnly ?? false,
		authorized,
		bindingGen: nextGen,
		...(authorized ? { authorizedBy: meta.actor, authorizedAt: meta.now as EpochMs } : {}),
		maxConcurrent: Math.max(1, Math.min(10, input.maxConcurrent ?? 1)),
	};
	let working: BoardState = {
		...state,
		revision: state.revision + 1,
		bindings: { ...state.bindings, [binding.projectId]: binding },
	};
	if (
		prev !== undefined &&
		(prev.sessionId !== binding.sessionId || prev.authorized !== binding.authorized || !authorized)
	) {
		working = detachProjectExecutions(
			working,
			projectId,
			authorized ? "detached" : "revoked",
			authorized ? `Binding changed to gen ${nextGen}` : "Binding revoked",
			meta,
		);
	}
	const next = addAudit(
		working,
		meta,
		"binding.upsert",
		`Bound project ${binding.projectId} -> ${binding.sessionId} (gen ${nextGen})`,
		"ok",
	);
	return { state: next, binding };
}

export function applyRemoveBinding(
	state: BoardState,
	projectId: string,
	meta: TransitionMeta,
): { readonly state: BoardState; readonly removed: boolean } {
	if (!Object.hasOwn(state.bindings, projectId)) return { state, removed: false };
	const bindings = { ...state.bindings };
	delete bindings[projectId];
	const detached = detachProjectExecutions(
		{ ...state, revision: state.revision + 1, bindings },
		projectId,
		"revoked",
		"Binding removed",
		meta,
	);
	const next = addAudit(detached, meta, "binding.remove", `Removed binding for ${projectId}`, "ok");
	return { state: next, removed: true };
}

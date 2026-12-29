// Native Pi Roam Inbox approval integration (`KanbanApprovalRequest`): binds each approval to
// `(cardId, cardVersion, paramDigest, target, approver, expiresAt)`, consumes at most once, rejects stale/expired/
// tampered/duplicate-rejected requests, and never replaces Tasks `requiresReview` sign-off.

import { createHash } from "node:crypto";
import type { Ctx, PersonId, PiRoamPrincipal, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { raiseAsServer, RequestOutcomeOf, Things } from "@earendil-works/pi-roam/v1/server";
import {
	type ApprovalRecord,
	type BoardState,
	DEFAULT_APPROVAL_TTL_MS,
	type EpochMs,
	type EvidenceItem,
	KanbanApprovalRequest,
	formatCardNumber,
} from "./contract.ts";
import { kanbanPlugin } from "./plugin.ts";
import {
	addActivity,
	addAudit,
	failDomain,
	markPendingWake,
	nextOrderInStage,
	requireCard,
	type TransitionMeta,
} from "./store.server.ts";

const APPROVAL_AUTHOR = { kind: "plugin" as const, plugin: kanbanPlugin.name, name: "Kanban" };

/** Computes a deterministic SHA-256 digest of approval parameters for integrity verification on settlement. */
export function computeParamDigest(params: Record<string, unknown>): string {
	const canonical = JSON.stringify(params, (_key, value: unknown) => {
		if (!value || typeof value !== "object" || Array.isArray(value)) return value;
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map((key) => [key, (value as Record<string, unknown>)[key]]),
		);
	});
	return `sha256:${createHash("sha256").update(canonical).digest("hex").slice(0, 24)}`;
}

/** Computes a deterministic SHA-256 digest of non-stale evidence entries for invalidating stale approvals. */
export function computeEvidenceDigest(evidence: readonly EvidenceItem[]): string {
	const items = evidence
		.filter((item) => !item.stale)
		.map((item) => ({ label: item.label, sourceVersion: item.sourceVersion ?? null }))
		.sort((a, b) => a.label.localeCompare(b.label) || String(a.sourceVersion).localeCompare(String(b.sourceVersion)));
	return computeParamDigest({ evidence: items });
}

/** Marks all pending approvals on `cardId` as invalidated and clears `flags.awaitingApproval`. */
export function applyInvalidateCardApprovals(
	state: BoardState,
	cardId: string,
	reason: string,
	meta: TransitionMeta,
): { readonly state: BoardState; readonly invalidated: number } {
	const now = meta.now as EpochMs;
	const clean = reason.trim().slice(0, 400) || "Card state changed";
	let changed = 0;
	const nextApprovals = { ...state.approvals };
	for (const [id, row] of Object.entries(state.approvals)) {
		if (row.cardId === cardId && row.status === "pending") {
			nextApprovals[id] = { ...row, status: "invalidated", reason: clean };
			changed++;
		}
	}
	if (changed === 0) return { state, invalidated: 0 };
	const card = state.cards[cardId];
	const nextCards =
		card === undefined
			? state.cards
			: {
					...state.cards,
					[cardId]: addActivity(
						{ ...card, flags: { ...card.flags, awaitingApproval: false }, updatedAt: now },
						meta,
						`Invalidated ${changed} pending approval(s): ${clean}`,
					),
				};
	return {
		state: addAudit(
			{ ...state, revision: state.revision + 1, cards: nextCards, approvals: nextApprovals },
			meta,
			"approval.invalidated",
			`Invalidated ${changed} pending approval(s): ${clean}`,
			"ok",
			cardId,
		),
		invalidated: changed,
	};
}

/** Marks a single pending approval as invalidated and refreshes the card's `awaitingApproval` flag. */
export function applyInvalidateApprovalById(
	state: BoardState,
	approvalId: string,
	reason: string,
	meta: TransitionMeta,
): BoardState {
	const row = state.approvals[approvalId];
	if (row === undefined || row.status !== "pending") return state;
	const now = meta.now as EpochMs;
	const clean = reason.trim().slice(0, 400) || "Approval invalidated";
	const nextApprovals = {
		...state.approvals,
		[approvalId]: { ...row, status: "invalidated" as const, reason: clean },
	};
	const stillPending = Object.values(nextApprovals).some(
		(item) => item.cardId === row.cardId && item.status === "pending",
	);
	const card = state.cards[row.cardId];
	const nextCards =
		card === undefined
			? state.cards
			: {
					...state.cards,
					[row.cardId]: addActivity(
						{ ...card, flags: { ...card.flags, awaitingApproval: stillPending }, updatedAt: now },
						meta,
						`Approval ${approvalId} invalidated: ${clean}`,
					),
				};
	return markPendingWake(
		addAudit(
			{ ...state, revision: state.revision + 1, cards: nextCards, approvals: nextApprovals },
			meta,
			"approval.invalidated",
			`${approvalId}: ${clean}`,
			"refused",
			row.cardId,
		),
		"approval.invalidated",
		meta.now,
	);
}

/** Creates a pending approval record on the board, refusing re-requests identical to an already-rejected decision. */
export function applyCreateApproval(
	state: BoardState,
	input: {
		readonly id?: string;
		readonly cardId: string;
		readonly action: ApprovalRecord["action"];
		readonly paramDigest: string;
		readonly target: string;
		readonly approver: string;
		readonly approverPersonId?: string;
		readonly plan: string;
		readonly risk: string;
		readonly alternative: string;
		readonly recommendation: string;
		readonly requestId: string;
		readonly dispatchId?: string;
		readonly goalId?: string;
		readonly goalRevision?: number;
		readonly evidenceDigest?: string;
		readonly expectedCardVersion?: number;
		readonly ttlMs?: number;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly approval: ApprovalRecord } {
	const card = requireCard(state, input.cardId);
	if (card.archived !== undefined) failDomain("cardArchived");
	if (input.expectedCardVersion !== undefined && card.version !== input.expectedCardVersion) {
		failDomain("staleVersion");
	}

	// Do not re-request the exact same decision while pending or after rejection at the same card state.
	for (const existing of Object.values(state.approvals)) {
		if (
			existing.cardId === card.id &&
			existing.paramDigest === input.paramDigest &&
			existing.action === input.action &&
			(existing.status === "pending" || existing.status === "rejected")
		) {
			failDomain("approvalInvalid", "Identical approval request already pending or rejected");
		}
	}

	const id = input.id ?? meta.newId();
	const now = meta.now as EpochMs;
	const expiresAt = (meta.now + (input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS)) as EpochMs;
	const approval: ApprovalRecord = {
		id,
		requestId: input.requestId,
		cardId: card.id,
		cardVersion: card.version,
		...(input.dispatchId === undefined ? {} : { dispatchId: input.dispatchId }),
		...(input.goalId === undefined ? {} : { goalId: input.goalId }),
		...(input.goalRevision === undefined ? {} : { goalRevision: input.goalRevision }),
		...(input.evidenceDigest === undefined ? {} : { evidenceDigest: input.evidenceDigest }),
		action: input.action,
		paramDigest: input.paramDigest,
		target: input.target,
		approver: input.approver,
		...(input.approverPersonId === undefined ? {} : { approverPersonId: input.approverPersonId }),
		plan: input.plan.slice(0, 1000),
		risk: input.risk.slice(0, 1000),
		alternative: input.alternative.slice(0, 1000),
		recommendation: input.recommendation.slice(0, 1000),
		status: "pending",
		createdAt: now,
		expiresAt,
	};

	const updatedCard = addActivity(
		{
			...card,
			flags: { ...card.flags, awaitingApproval: true },
			updatedAt: now,
		},
		meta,
		`Requested approval ${id} in Inbox`,
	);
	const next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [updatedCard.id]: updatedCard },
			approvals: { ...state.approvals, [id]: approval },
		},
		meta,
		"approval.create",
		`Raised ${id} for ${formatCardNumber(updatedCard.number)}`,
		"ok",
		updatedCard.id,
	);
	return { state: next, approval };
}

/**
 * Settles and consumes an approval at most once after re-checking approver identity, expiry, parameter digest,
 * card version, and sync state.
 */
export function applyConsumeApproval(
	state: BoardState,
	input: {
		readonly approvalId: string;
		readonly decision: "approve" | "reject";
		readonly actor: string;
		readonly paramDigest: string;
		readonly expectedCardVersion: number;
		readonly reason?: string;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly approval: ApprovalRecord } {
	const existing = state.approvals[input.approvalId];
	if (existing === undefined) failDomain("approvalInvalid", "Approval not found");
	if (existing.status === "consumed" || existing.consumedAt !== undefined) failDomain("approvalConsumed");
	if (existing.status !== "pending") failDomain("approvalInvalid", `Approval already ${existing.status}`);
	if (meta.now > existing.expiresAt) failDomain("approvalExpired");
	if (input.actor !== existing.approver) failDomain("forbidden", "Caller is not the designated approver");
	if (input.paramDigest !== existing.paramDigest) failDomain("approvalInvalid", "Approval parameter digest mismatch");
	if (input.expectedCardVersion !== existing.cardVersion) failDomain("approvalInvalid", "Card version changed");

	const card = requireCard(state, existing.cardId);
	if (card.version !== existing.cardVersion) failDomain("approvalInvalid", "Card version drifted since request");
	if (existing.dispatchId !== undefined && card.activeDispatchId !== existing.dispatchId) {
		failDomain("approvalInvalid", "Dispatch changed since approval request");
	}
	if (existing.goalId !== undefined && card.binding?.goalId !== existing.goalId) {
		failDomain("approvalInvalid", "Bound Goal changed since approval request");
	}
	if (existing.goalRevision !== undefined && card.goalSummary?.syncVersion !== existing.goalRevision) {
		failDomain("approvalInvalid", "Tasks Goal revision drifted since approval request");
	}
	if (existing.evidenceDigest !== undefined && computeEvidenceDigest(card.evidence) !== existing.evidenceDigest) {
		failDomain("approvalInvalid", "Card evidence changed since approval request");
	}
	if (input.decision === "approve" && (card.flags.syncError || card.goalSummary?.syncError)) {
		failDomain("syncErrorBlocksAccept");
	}
	if (
		input.decision === "approve" &&
		(existing.action === "accept" || existing.action === "transition_done") &&
		(card.goalSummary?.waitingReview ?? 0) > 0
	) {
		failDomain("approvalInvalid", "Tasks human sign-off (requiresReview) is still pending");
	}

	const now = meta.now as EpochMs;
	const cleanReason = input.reason?.trim().slice(0, 400);
	const settled: ApprovalRecord = {
		...existing,
		status: input.decision === "approve" ? "consumed" : "rejected",
		consumedAt: now,
		...(cleanReason === undefined ? {} : { reason: cleanReason }),
	};

	const nextCardBase = {
		...card,
		version: card.version + 1,
		flags: { ...card.flags, awaitingApproval: false },
		updatedAt: now,
	};
	const nextCard =
		input.decision === "approve" && (existing.action === "accept" || existing.action === "transition_done")
			? addActivity(
					{
						...nextCardBase,
						stage: "done" as const,
						order: nextOrderInStage(state, "done"),
						doneAt: now,
						acceptedAt: now,
					},
					meta,
					`Approval ${existing.id} approved and consumed once; moved to Done`,
				)
			: addActivity(
					nextCardBase,
					meta,
					input.decision === "approve"
						? `Approval ${existing.id} approved and consumed once`
						: `Approval ${existing.id} rejected${cleanReason ? `: ${cleanReason}` : ""}`,
				);

	const next = markPendingWake(
		addAudit(
			{
				...state,
				revision: state.revision + 1,
				cards: { ...state.cards, [nextCard.id]: nextCard },
				approvals: { ...state.approvals, [settled.id]: settled },
			},
			meta,
			input.decision === "approve" ? "approval.consumed" : "approval.rejected",
			`${existing.id} (${input.decision}) for ${formatCardNumber(nextCard.number)}`,
			"ok",
			nextCard.id,
		),
		"approval.settled",
		meta.now,
	);
	return { state: next, approval: settled };
}

/** Raises the approval request in Pi Roam's native Inbox via `raiseAsServer`. */
export async function raiseNativeApproval(
	ctx: Ctx<PiRoamPrincipal>,
	workspace: WorkspaceId,
	approval: ApprovalRecord,
	cardNumber: number,
	title: string,
	to?: PersonId[],
): Promise<string> {
	const things = await ctx.get(Things, {});
	try {
		const raised = await raiseAsServer(
			things,
			KanbanApprovalRequest,
			{
				workspace,
				by: APPROVAL_AUTHOR,
				...(to === undefined ? {} : { to }),
				input: {
					approvalId: approval.id,
					cardId: approval.cardId,
					cardNumber,
					cardVersion: approval.cardVersion,
					title,
					paramDigest: approval.paramDigest,
					target: approval.target,
					expiresAt: approval.expiresAt,
					plan: approval.plan,
					risk: approval.risk,
					alternative: approval.alternative,
					recommendation: approval.recommendation,
				},
				why: approval.recommendation || approval.risk,
				key: `kanban-${approval.id}`,
			},
			ctx,
		);
		return raised.request;
	} finally {
		things.release();
	}
}

/** Reads the settled outcome of a native Inbox approval request (used during restart recovery). */
export async function readNativeApprovalOutcome(
	ctx: Ctx<PiRoamPrincipal>,
	requestId: string,
): Promise<{ readonly kind: "approved" | "rejected"; readonly actor: string; readonly reason?: string } | undefined> {
	const ref = await ctx.get(RequestOutcomeOf, { request: requestId as never });
	try {
		const outcome = ref.outcome.value;
		if (outcome?.kind !== "resolved") return undefined;
		for (const ans of outcome.answers) {
			const decision = (ans.answer as { readonly decision?: string; readonly reason?: string } | null)?.decision;
			const reason = (ans.answer as { readonly reason?: string } | null)?.reason;
			if (decision === "approve") return { kind: "approved", actor: `person:${ans.person}`, reason };
			if (decision === "reject") return { kind: "rejected", actor: `person:${ans.person}`, reason };
		}
		return undefined;
	} finally {
		ref.release();
	}
}

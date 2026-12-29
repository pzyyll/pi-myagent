// Server-side background dispatch queue: transactional dispatch intent creation, stable requestIds,
// exponential backoff retries escalating to manual handling, and `SessionControl.send` execution decoupled from page requests.

import type { Ctx, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	type BoardState,
	DEFAULT_DISPATCH_MAX_ATTEMPTS,
	type DispatchRecord,
	type EpochMs,
	dispatchRequestId,
	formatCardNumber,
} from "./contract.ts";
import { kanbanPlugin } from "./plugin.ts";
import { resolveDispatchTarget } from "./policy.server.ts";
import { addActivity, addAudit, failDomain, nextOrderInStage, type TransitionMeta } from "./store.server.ts";

const DISPATCH_AUTHOR = { kind: "plugin" as const, plugin: kanbanPlugin.name, name: "Kanban" };
const BASE_BACKOFF_MS = 2_000;

/**
 * Records a dispatch intent inside the same board transaction that moves the card to `in_progress` (queued state).
 * Uses `cardId:g<gen>:<sessionId>` as the stable idempotent `requestId`.
 */
export function applyQueueDispatch(
	state: BoardState,
	input: {
		readonly cardId: string;
		readonly expectedVersion: number;
		readonly prompt?: string;
		readonly maxAttempts?: number;
	},
	meta: TransitionMeta,
): { readonly state: BoardState; readonly dispatch: DispatchRecord } {
	const { card, binding } = resolveDispatchTarget(state, input.cardId);
	if (card.version !== input.expectedVersion) failDomain("staleVersion");

	const gen = card.dispatchGen + 1;
	const dispatchId = `dsp-${card.number}-g${gen}`;
	const requestId = dispatchRequestId(card.id, gen, binding.sessionId);
	const now = meta.now as EpochMs;
	const prompt =
		input.prompt?.trim().slice(0, 4000) ||
		`Kanban ${formatCardNumber(card.number)}: ${card.title}\nAcceptance criteria: ${card.criteria || "Report evidence or blockers."}\nCreate or reuse a Goal in Tasks and report its stable Goal ID.`;

	const dispatch: DispatchRecord = {
		dispatchId,
		requestId,
		cardId: card.id,
		cardVersion: card.version + 1,
		projectId: binding.projectId,
		sessionId: binding.sessionId,
		gen,
		prompt,
		status: "pending",
		attempts: 0,
		maxAttempts: Math.max(1, Math.min(10, input.maxAttempts ?? DEFAULT_DISPATCH_MAX_ATTEMPTS)),
		nextAttemptAt: now,
		createdAt: now,
		updatedAt: now,
	};

	const movedCard = addActivity(
		{
			...card,
			stage: "in_progress",
			order: card.stage === "in_progress" ? card.order : nextOrderInStage(state, "in_progress"),
			version: card.version + 1,
			owner: binding.sessionId,
			workerSessionId: binding.sessionId,
			dispatchGen: gen,
			activeDispatchId: dispatchId,
			flags: { ...card.flags, queued: true, deliveryFailed: false },
			updatedAt: now,
		},
		meta,
		`Queued dispatch ${dispatchId} -> ${binding.sessionId}`,
	);
	delete (movedCard.flags as { deliveryError?: string }).deliveryError;

	const next = addAudit(
		{
			...state,
			revision: state.revision + 1,
			cards: { ...state.cards, [movedCard.id]: movedCard },
			dispatches: { ...state.dispatches, [dispatchId]: dispatch },
		},
		meta,
		"dispatch.queue",
		`Queued ${formatCardNumber(movedCard.number)} -> ${binding.sessionId} (${requestId})`,
		"ok",
		movedCard.id,
	);
	return { state: next, dispatch };
}

/**
 * Re-validates authorization, pause, archive and version right before sending, executes `sender(dispatch)`,
 * and updates delivery status with exponential backoff or escalation on failure.
 */
export async function runDispatchAttempt(
	state: BoardState,
	dispatchId: string,
	sender: (dispatch: DispatchRecord) => Promise<void>,
	meta: TransitionMeta,
): Promise<{ readonly state: BoardState; readonly dispatch: DispatchRecord }> {
	const existing = state.dispatches[dispatchId];
	if (existing === undefined) failDomain("cardNotFound", `Dispatch ${dispatchId} not found`);
	if (existing.status === "sent" || existing.status === "cancelled" || existing.status === "escalated") {
		return { state, dispatch: existing };
	}

	const card = state.cards[existing.cardId];
	const binding = state.bindings[existing.projectId];
	const now = meta.now as EpochMs;
	if (
		card === undefined ||
		card.archived !== undefined ||
		state.config.paused ||
		binding === undefined ||
		!binding.authorized ||
		binding.sessionId !== existing.sessionId
	) {
		const reason =
			card === undefined
				? "Card removed"
				: card.archived !== undefined
					? "Card archived"
					: state.config.paused
						? "Board paused"
						: "Binding revoked or changed";
		const cancelled: DispatchRecord = { ...existing, status: "cancelled", lastError: reason, updatedAt: now };
		return {
			state: addAudit(
				{ ...state, revision: state.revision + 1, dispatches: { ...state.dispatches, [dispatchId]: cancelled } },
				meta,
				"dispatch.cancelled",
				reason,
				"refused",
				existing.cardId,
			),
			dispatch: cancelled,
		};
	}

	const attempts = existing.attempts + 1;
	try {
		await sender(existing);
		const sent: DispatchRecord = { ...existing, status: "sent", attempts, updatedAt: now };
		const nextCard = addActivity(
			{
				...card,
				flags: { ...card.flags, deliveryFailed: false },
				updatedAt: now,
			},
			meta,
			`Dispatched to ${existing.sessionId} (requestId=${existing.requestId})`,
		);
		delete (nextCard.flags as { deliveryError?: string }).deliveryError;
		return {
			state: addAudit(
				{
					...state,
					revision: state.revision + 1,
					cards: { ...state.cards, [nextCard.id]: nextCard },
					dispatches: { ...state.dispatches, [dispatchId]: sent },
				},
				meta,
				"dispatch.sent",
				`Sent ${existing.requestId}`,
				"ok",
				existing.cardId,
			),
			dispatch: sent,
		};
	} catch (error) {
		const message = (error instanceof Error ? error.message : String(error)).slice(0, 400);
		const exhausted = attempts >= existing.maxAttempts;
		const nextDispatch: DispatchRecord = {
			...existing,
			status: exhausted ? "escalated" : "failed",
			attempts,
			lastError: message,
			nextAttemptAt: (meta.now + BASE_BACKOFF_MS * 2 ** (attempts - 1)) as EpochMs,
			updatedAt: now,
		};
		const nextCard = addActivity(
			{
				...card,
				flags: { ...card.flags, deliveryFailed: true, deliveryError: message },
				updatedAt: now,
			},
			meta,
			exhausted
				? `Dispatch failed after ${attempts}/${existing.maxAttempts} attempts; escalated for manual handling`
				: `Dispatch attempt ${attempts}/${existing.maxAttempts} failed: ${message}`,
		);
		return {
			state: addAudit(
				{
					...state,
					revision: state.revision + 1,
					cards: { ...state.cards, [nextCard.id]: nextCard },
					dispatches: { ...state.dispatches, [dispatchId]: nextDispatch },
				},
				meta,
				exhausted ? "dispatch.escalated" : "dispatch.failed",
				message,
				"failed",
				existing.cardId,
			),
			dispatch: nextDispatch,
		};
	}
}

/** Sends a dispatch record to the target session through Pi Roam's native `SessionControl`. */
export async function deliverDispatchViaSessionControl(
	ctx: Ctx<PiRoamPrincipal>,
	dispatch: DispatchRecord,
): Promise<void> {
	const control = await ctx.get(SessionControl, { session: dispatch.sessionId });
	try {
		await control.send(
			{
				text: dispatch.prompt,
				author: DISPATCH_AUTHOR,
				requestId: dispatch.requestId,
				whenBusy: "followUp",
			},
			ctx,
		);
	} finally {
		control.release();
	}
}

// Crash/restart recovery reconciliation: consumes settled pending approvals at most once, retries unsent dispatches
// with stable requestIds (never re-sending already sent dispatches), and runs the model-free auto-archive sweep.

import type { BoardState, DispatchRecord } from "./contract.ts";
import { applyConsumeApproval } from "./approvals.server.ts";
import { type DispatchGuardResult, runDispatchAttempt } from "./dispatch.server.ts";
import { runAutoArchiveSweep } from "./scheduler.server.ts";
import type { TransitionMeta } from "./store.server.ts";

export type RecoveryPorts = {
	readonly sendDispatch: (dispatch: DispatchRecord) => Promise<void>;
	readonly guardDispatch?: (state: BoardState, dispatch: DispatchRecord) => Promise<DispatchGuardResult>;
	readonly readApprovalOutcome: (
		requestId: string,
	) => Promise<
		{ readonly kind: "approved" | "rejected"; readonly actor: string; readonly reason?: string } | undefined
	>;
};

export async function reconcileBoard(
	state: BoardState,
	ports: RecoveryPorts,
	meta: TransitionMeta,
): Promise<{
	readonly state: BoardState;
	readonly approvalsConsumed: number;
	readonly dispatchesRetried: number;
	readonly autoArchived: number;
}> {
	let current = state;
	let approvalsConsumed = 0;
	let dispatchesRetried = 0;

	// 1. Settle pending approvals that completed across a restart (consumed at most once).
	for (const approval of Object.values(current.approvals)) {
		if (approval.status !== "pending") continue;
		const outcome = await ports.readApprovalOutcome(approval.requestId);
		if (outcome === undefined) continue;
		try {
			const settled = applyConsumeApproval(
				current,
				{
					approvalId: approval.id,
					decision: outcome.kind === "approved" ? "approve" : "reject",
					actor: outcome.actor,
					paramDigest: approval.paramDigest,
					expectedCardVersion: approval.cardVersion,
					reason: outcome.reason,
				},
				meta,
			);
			current = settled.state;
			approvalsConsumed++;
		} catch {
			// Leave approval pending/audit untouched if version drifted, expired, or approver mismatched.
		}
	}

	// 2. Retry pending or backoff-eligible failed dispatches (already sent dispatches are never re-sent).
	if (!current.config.paused) {
		for (const dispatch of Object.values(current.dispatches)) {
			if (dispatch.status !== "pending" && dispatch.status !== "failed") continue;
			if (dispatch.nextAttemptAt > meta.now) continue;
			const attempted = await runDispatchAttempt(
				current,
				dispatch.dispatchId,
				ports.sendDispatch,
				meta,
				ports.guardDispatch,
			);
			current = attempted.state;
			if (attempted.dispatch.status === "sent") dispatchesRetried++;
		}
	}

	// 3. Run model-free Done auto-archive sweep.
	const swept = runAutoArchiveSweep(current, meta);
	current = swept.state;

	return {
		state: current,
		approvalsConsumed,
		dispatchesRetried,
		autoArchived: swept.archived.length,
	};
}

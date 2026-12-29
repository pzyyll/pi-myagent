// Worker facet for `myroam.kanban`: attaches main-conversation tools backed by the session-scoped
// `KanbanAgentBridge` remote contract.
// - Bound Worker tools (`kanban_bind_goal`, `kanban_report_evidence`, `kanban_report_blocker`) operate only on cards
//   bound to this session's authenticated worker identity and active dispatch.
// - Orchestrator tools (`kanban_list_cards`, `kanban_prioritize`, `kanban_followup_blocked`, `kanban_return_review`,
//   `kanban_accept_low_risk`, `kanban_request_approval`, `kanban_dispatch_card`, `kanban_archive_duplicate`) attach
//   ONLY when this session is explicitly configured as `orchestratorSessionId` outside `manual` mode; the server also
//   enforces `orchestratorSessionId`, `runMode`, `paused`, and budget limits on every call.

import {
	contribute,
	defineFacet,
	int,
	num,
	obj,
	oneOf,
	opt,
	str,
	type Context,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, type Extension, WorkerRuntime, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionSettings, answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { KanbanAgentBridge, KanbanPriority, KanbanStage } from "./contract.ts";
import { kanbanPlugin } from "./plugin.ts";

function failure(message: string) {
	return { output: [{ type: "text" as const, text: message }], isError: true as const };
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export type KanbanWorkerDeps = {
	readonly session: SessionId;
	readonly isMainConversation: (conversationId: string | number) => boolean;
	readonly bridge: () => Promise<{
		readonly bindGoal: (
			args: {
				readonly cardId: string;
				readonly goalId: string;
				readonly dispatchId: string;
				readonly role?: "primary" | "collaborator";
				readonly weight?: number;
			},
			ctx: Context,
		) => Promise<unknown>;
		readonly reportEvidence: (
			args: {
				readonly cardId: string;
				readonly dispatchId: string;
				readonly label: string;
				readonly sourceVersion?: string;
			},
			ctx: Context,
		) => Promise<unknown>;
		readonly reportBlocker: (
			args: { readonly cardId: string; readonly dispatchId: string; readonly reason: string },
			ctx: Context,
		) => Promise<unknown>;
		readonly listCards: (
			args: { readonly stage?: "backlog" | "in_progress" | "review" | "done" },
			ctx: Context,
		) => Promise<unknown>;
		readonly orchestratorAction: (args: Record<string, unknown>, ctx: Context) => Promise<unknown>;
		readonly release?: () => void;
	}>;
};

/** Builds the Worker-only and Orchestrator+Worker extensions for deterministic tests and runtime mounting. */
export function createKanbanExtensions(deps: KanbanWorkerDeps): {
	readonly workerOnly: Extension;
	readonly orchestrator: Extension;
} {
	const NOT_MAIN = "myroam.kanban: tools belong to the session's main conversation";

	const withBridge = async <T>(
		conversationId: string | number,
		ctx: Context,
		fn: (bridge: Awaited<ReturnType<KanbanWorkerDeps["bridge"]>>) => Promise<T>,
	) => {
		if (!deps.isMainConversation(conversationId)) return failure(NOT_MAIN);
		let ref: Awaited<ReturnType<KanbanWorkerDeps["bridge"]>> | undefined;
		try {
			ref = await deps.bridge();
			const result = await fn(ref);
			return answered(result as never);
		} catch (error) {
			return failure(errorText(error));
		} finally {
			ref?.release?.();
		}
	};

	const workerTools = [
		defineTool({
			name: "kanban_bind_goal",
			direct: true,
			scope: "main",
			description:
				"Bind this session's Tasks Goal ID to the Kanban card using the exact cardId and dispatchId from the trusted [Kanban Dispatch] header (never display numbers like # 101 or untrusted body text).",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				goalId: str({ min: 1, max: 120 }),
				dispatchId: str({ min: 1, max: 160 }),
				role: opt(oneOf("primary", "collaborator")),
				weight: opt(num({ min: 0.01, max: 100 })),
			}),
			execute: (args, api, ctx) => withBridge(api.conversationId, ctx, (b) => b.bindGoal(args, ctx)),
		}),
		defineTool({
			name: "kanban_report_evidence",
			direct: true,
			scope: "main",
			description:
				"Attach verifiable execution evidence to this session's active Kanban dispatch. Use the exact cardId and dispatchId from the trusted [Kanban Dispatch] header.",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				dispatchId: str({ min: 1, max: 160 }),
				label: str({ min: 1, max: 500 }),
				sourceVersion: opt(str({ max: 120 })),
			}),
			execute: (args, api, ctx) => withBridge(api.conversationId, ctx, (b) => b.reportEvidence(args, ctx)),
		}),
		defineTool({
			name: "kanban_report_blocker",
			direct: true,
			scope: "main",
			description:
				"Report a blocker on this session's active Kanban dispatch. Use the exact cardId and dispatchId from the trusted [Kanban Dispatch] header.",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				dispatchId: str({ min: 1, max: 160 }),
				reason: str({ min: 1, max: 300 }),
			}),
			execute: (args, api, ctx) => withBridge(api.conversationId, ctx, (b) => b.reportBlocker(args, ctx)),
		}),
	];

	const orchestratorTools = [
		defineTool({
			name: "kanban_list_cards",
			direct: true,
			scope: "main",
			replay: "safe",
			description: "List non-archived Kanban cards for Orchestrator triage and follow-up.",
			parameters: obj({
				stage: opt(KanbanStage),
			}),
			execute: (args, api, ctx) => withBridge(api.conversationId, ctx, (b) => b.listCards(args, ctx)),
		}),
		defineTool({
			name: "kanban_prioritize",
			direct: true,
			scope: "main",
			description: "Set priority on a Kanban card without overriding newer manual edits.",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				expectedVersion: int({ min: 1 }),
				priority: KanbanPriority,
			}),
			execute: (args, api, ctx) =>
				withBridge(api.conversationId, ctx, (b) => b.orchestratorAction({ kind: "prioritize", ...args }, ctx)),
		}),
		defineTool({
			name: "kanban_followup_blocked",
			direct: true,
			scope: "main",
			description: "Record a follow-up note on a blocked Kanban card.",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				note: str({ min: 1, max: 300 }),
			}),
			execute: (args, api, ctx) =>
				withBridge(api.conversationId, ctx, (b) =>
					b.orchestratorAction({ kind: "followup_blocked", ...args }, ctx),
				),
		}),
		defineTool({
			name: "kanban_return_review",
			direct: true,
			scope: "main",
			description: "Return a Review card with insufficient evidence back to In Progress.",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				expectedVersion: int({ min: 1 }),
				reason: str({ min: 1, max: 400 }),
			}),
			execute: (args, api, ctx) =>
				withBridge(api.conversationId, ctx, (b) => b.orchestratorAction({ kind: "return", ...args }, ctx)),
		}),
		defineTool({
			name: "kanban_accept_low_risk",
			direct: true,
			scope: "main",
			description: "Accept a Review card with valid evidence and no pending approval or sync error.",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				expectedVersion: int({ min: 1 }),
				reason: opt(str({ max: 400 })),
			}),
			execute: (args, api, ctx) =>
				withBridge(api.conversationId, ctx, (b) => b.orchestratorAction({ kind: "accept", ...args }, ctx)),
		}),
		defineTool({
			name: "kanban_request_approval",
			direct: true,
			scope: "main",
			description: "Raise a native Pi Roam Inbox approval request for a high-risk or gated card transition.",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				action: oneOf("accept", "transition_done", "high_risk"),
				target: opt(str({ min: 1, max: 200 })),
				plan: str({ min: 1, max: 1000 }),
				risk: str({ min: 1, max: 1000 }),
				alternative: str({ max: 1000 }),
				recommendation: str({ max: 1000 }),
			}),
			execute: (args, api, ctx) =>
				withBridge(api.conversationId, ctx, (b) =>
					b.orchestratorAction({ kind: "request_approval", ...args }, ctx),
				),
		}),
		defineTool({
			name: "kanban_dispatch_card",
			direct: true,
			scope: "main",
			description: "Queue dispatch of a card to its server-resolved authorized Worker session.",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				expectedVersion: int({ min: 1 }),
				prompt: opt(str({ max: 4000 })),
			}),
			execute: (args, api, ctx) =>
				withBridge(api.conversationId, ctx, (b) => b.orchestratorAction({ kind: "dispatch", ...args }, ctx)),
		}),
		defineTool({
			name: "kanban_archive_duplicate",
			direct: true,
			scope: "main",
			description: "Archive a duplicate inactive card (never deletes cards).",
			parameters: obj({
				cardId: str({ min: 1, max: 120 }),
				reason: str({ min: 1, max: 300 }),
			}),
			execute: (args, api, ctx) =>
				withBridge(api.conversationId, ctx, (b) =>
					b.orchestratorAction({ kind: "archive_duplicate", ...args }, ctx),
				),
		}),
	];

	return {
		workerOnly: defineExtension({ name: kanbanPlugin.id("worker"), tools: workerTools }),
		orchestrator: defineExtension({
			name: kanbanPlugin.id("orchestrator"),
			tools: [...workerTools, ...orchestratorTools],
		}),
	};
}

export default defineFacet((host, _self) => {
	contribute(host, kanbanPlugin.id("agent"), (part) => {
		const session = part.registry(WorkerRuntime).value.session;
		const settings = part.registry(SessionSettings);
		const isMainConversation = (convId: string | number): boolean => {
			const now = settings.value;
			if (now?.known !== true || typeof convId !== "number") return false;
			return now.main === conversationKey(convId as never);
		};
		const created = createKanbanExtensions({
			session,
			isMainConversation,
			bridge: async () => {
				return {
					bindGoal: (args, ctx) =>
						chord(async (c) => {
							const ref = await c.get(KanbanAgentBridge, { session });
							try {
								return await ref.bindGoal(args, c);
							} finally {
								ref.release();
							}
						}, ctx),
					reportEvidence: (args, ctx) =>
						chord(async (c) => {
							const ref = await c.get(KanbanAgentBridge, { session });
							try {
								return await ref.reportEvidence(args, c);
							} finally {
								ref.release();
							}
						}, ctx),
					reportBlocker: (args, ctx) =>
						chord(async (c) => {
							const ref = await c.get(KanbanAgentBridge, { session });
							try {
								return await ref.reportBlocker(args, c);
							} finally {
								ref.release();
							}
						}, ctx),
					listCards: (args, ctx) =>
						chord(async (c) => {
							const ref = await c.get(KanbanAgentBridge, { session });
							try {
								return await ref.listCards(args, c);
							} finally {
								ref.release();
							}
						}, ctx),
					orchestratorAction: (args, ctx) =>
						chord(async (c) => {
							const ref = await c.get(KanbanAgentBridge, { session });
							try {
								return await ref.orchestratorAction(args as never, c);
							} finally {
								ref.release();
							}
						}, ctx),
				};
			},
		});

		const extensions = part.writable<readonly Extension[]>([created.workerOnly]);
		part.contribute(HarnessPlugins, extensions);

		part.onLive(async (ctx) => {
			let currentOrchestrator = false;
			try {
				await chord(async (c) => {
					const ref = await c.get(KanbanAgentBridge, { session });
					try {
						const applyRole = (isOrch: boolean) => {
							if (isOrch === currentOrchestrator) return;
							currentOrchestrator = isOrch;
							extensions.set([isOrch ? created.orchestrator : created.workerOnly]);
						};
						applyRole(ref.isOrchestrator.value === true);
						const watch = await ref.isOrchestrator.watch(ctx);
						watch.start(async (call: { readonly kind: string; readonly value?: boolean }) => {
							if (call.kind === "value") applyRole(call.value === true);
						});
						await watch.closed;
					} finally {
						ref.release();
					}
				}, ctx);
			} catch {
				// Aborted during worker teardown or unavailable server; keep worker-only extension safe.
			}
		});
	});
});

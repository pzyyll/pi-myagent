// Public contract for `myroam.kanban`: persisted board state, four workflow stages, unified event envelopes,
// project/session bindings, Tasks goal links, dispatch queue, native Inbox approval request, and pure helpers.

import {
	arr,
	bool,
	editor,
	type EpochMs,
	EpochMs as EpochMsSchema,
	type IdOf,
	int,
	map,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	type SessionId,
	SessionId as SessionIdSchema,
	type Static,
	str,
	union,
	viewer,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { kanbanPlugin } from "./plugin.ts";

/** Strictly four workflow stages. Archive and delete are card operations, never columns. */
export const KANBAN_STAGES = ["backlog", "in_progress", "review", "done"] as const;
export const KanbanStage = oneOf(...KANBAN_STAGES);
export type KanbanStage = Static<typeof KanbanStage>;

export const KanbanPriority = oneOf("low", "normal", "high");
export type KanbanPriority = Static<typeof KanbanPriority>;

export const KanbanSource = oneOf("manual", "event_center");
export type KanbanSource = Static<typeof KanbanSource>;

export const RunMode = oneOf("manual", "suggest", "limited");
export type RunMode = Static<typeof RunMode>;

export const DEFAULT_AUTO_ARCHIVE_DAYS = 7;
export const DEFAULT_DISPATCH_MAX_ATTEMPTS = 3;
export const DEFAULT_PROJECT_CONCURRENCY = 1;
export const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_LEASE_TTL_MS = 30_000;
export const FIRST_CARD_NUMBER = 101;
export const CARD_LIMITS = {
	cards: 500,
	activities: 200,
	evidence: 50,
	events: 2000,
	deadLetters: 200,
	audit: 1000,
	approvals: 500,
	dispatches: 500,
} as const;

/** Formats a card's display label as `# 101` (no `KB-` prefix). */
export function formatCardNumber(number: number): string {
	return `# ${number}`;
}

/** Accepts only `http:` and `https:` URLs for rendered source links; rejects `javascript:` and malformed strings. */
export function sanitizeHttpUrl(raw: string | undefined): string | undefined {
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;
	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : undefined;
	} catch {
		return undefined;
	}
}

export const ActivityEntry = obj({
	id: str({ min: 1, max: 120 }),
	at: EpochMsSchema,
	actor: str({ min: 1, max: 120 }),
	text: str({ min: 1, max: 500 }),
});
export type ActivityEntry = Static<typeof ActivityEntry>;

export const EvidenceItem = obj({
	id: str({ min: 1, max: 120 }),
	label: str({ min: 1, max: 500 }),
	sourceVersion: opt(str({ max: 120 })),
	stale: bool(),
	at: EpochMsSchema,
});
export type EvidenceItem = Static<typeof EvidenceItem>;

export const ArchiveInfo = obj({
	at: EpochMsSchema,
	by: str({ min: 1, max: 120 }),
	reason: str({ min: 1, max: 300 }),
	prevStage: KanbanStage,
});
export type ArchiveInfo = Static<typeof ArchiveInfo>;

export const ProgressSegments = obj({
	done: num({ min: 0, max: 1 }),
	in_progress: num({ min: 0, max: 1 }),
	review: num({ min: 0, max: 1 }),
	paused: num({ min: 0, max: 1 }),
	blocked: num({ min: 0, max: 1 }),
	todo: num({ min: 0, max: 1 }),
});
export type ProgressSegments = Static<typeof ProgressSegments>;

export const GoalSummary = obj({
	goalId: str({ min: 1, max: 120 }),
	title: str({ max: 200 }),
	sessionId: SessionIdSchema,
	percent: num({ min: 0, max: 100 }),
	completed: int({ min: 0 }),
	total: int({ min: 0 }),
	waitingReview: int({ min: 0 }),
	currentStep: str({ max: 200 }),
	blockedReason: opt(str({ max: 300 })),
	paused: bool(),
	syncVersion: int({ min: 0 }),
	lastSyncAt: EpochMsSchema,
	syncError: opt(str({ max: 300 })),
	segments: ProgressSegments,
});
export type GoalSummary = Static<typeof GoalSummary>;

export const GoalBinding = obj({
	cardId: str({ min: 1, max: 120 }),
	projectId: str({ min: 1, max: 120 }),
	sessionId: SessionIdSchema,
	goalId: str({ min: 1, max: 120 }),
	dispatchId: str({ min: 1, max: 160 }),
	bindingGen: opt(int({ min: 0 })),
	role: oneOf("primary", "collaborator"),
	weight: num({ min: 0.01, max: 100 }),
	lastSyncVersion: int({ min: 0 }),
	status: oneOf("active", "detached", "historical", "revoked"),
});
export type GoalBinding = Static<typeof GoalBinding>;

export const CardFlags = obj({
	unassigned: bool(),
	queued: bool(),
	blockedReason: opt(str({ max: 300 })),
	paused: bool(),
	deliveryFailed: bool(),
	deliveryError: opt(str({ max: 300 })),
	syncError: opt(str({ max: 300 })),
	awaitingApproval: bool(),
});
export type CardFlags = Static<typeof CardFlags>;

export const KanbanCard = obj({
	id: str({ min: 1, max: 120 }),
	number: int({ min: 1 }),
	stage: KanbanStage,
	order: num(),
	version: int({ min: 1 }),
	title: str({ min: 1, max: 200 }),
	projectId: opt(str({ min: 1, max: 120 })),
	repoId: opt(str({ max: 200 })),
	source: KanbanSource,
	sourceInstance: opt(str({ max: 120 })),
	correlationKey: opt(str({ max: 300 })),
	sourceVersion: opt(str({ max: 120 })),
	sourceLink: opt(str({ max: 500 })),
	priority: KanbanPriority,
	owner: str({ max: 120 }),
	workerSessionId: opt(SessionIdSchema),
	criteria: str({ max: 1500 }),
	flags: CardFlags,
	manualOverride: bool(),
	manualOverrideVersion: opt(int({ min: 1 })),
	evidence: arr(EvidenceItem, { max: CARD_LIMITS.evidence }),
	activities: arr(ActivityEntry, { max: CARD_LIMITS.activities }),
	binding: opt(GoalBinding),
	goalSummary: opt(GoalSummary),
	dispatchGen: int({ min: 0 }),
	activeDispatchId: opt(str({ max: 160 })),
	acceptedAt: opt(EpochMsSchema),
	acceptedSourceVersion: opt(str({ max: 120 })),
	doneAt: opt(EpochMsSchema),
	updatedAt: EpochMsSchema,
	createdAt: EpochMsSchema,
	archived: opt(ArchiveInfo),
});
export type KanbanCard = Static<typeof KanbanCard>;

export const ProjectBinding = obj({
	projectId: str({ min: 1, max: 120 }),
	label: str({ min: 1, max: 120 }),
	provider: opt(str({ max: 64 })),
	repoId: opt(str({ max: 200 })),
	sessionId: SessionIdSchema,
	readOnly: bool(),
	authorized: bool(),
	bindingGen: opt(int({ min: 0 })),
	authorizedBy: opt(str({ max: 120 })),
	authorizedAt: opt(EpochMsSchema),
	maxConcurrent: int({ min: 1, max: 10 }),
});
export type ProjectBinding = Static<typeof ProjectBinding>;

export const DispatchRecord = obj({
	dispatchId: str({ min: 1, max: 160 }),
	requestId: str({ min: 1, max: 220 }),
	cardId: str({ min: 1, max: 120 }),
	cardVersion: int({ min: 1 }),
	projectId: str({ min: 1, max: 120 }),
	sessionId: SessionIdSchema,
	gen: int({ min: 1 }),
	bindingGen: opt(int({ min: 0 })),
	authorizedBy: opt(str({ max: 120 })),
	authorizedAt: opt(EpochMsSchema),
	readOnly: opt(bool()),
	auto: opt(bool()),
	prompt: str({ max: 4000 }),
	status: oneOf("pending", "sending", "sent", "failed", "escalated", "cancelled"),
	attempts: int({ min: 0 }),
	maxAttempts: int({ min: 1, max: 10 }),
	nextAttemptAt: EpochMsSchema,
	lastError: opt(str({ max: 400 })),
	createdAt: EpochMsSchema,
	updatedAt: EpochMsSchema,
});
export type DispatchRecord = Static<typeof DispatchRecord>;

export const ApprovalRecord = obj({
	id: str({ min: 1, max: 120 }),
	requestId: str({ min: 1, max: 200 }),
	cardId: str({ min: 1, max: 120 }),
	cardVersion: int({ min: 1 }),
	dispatchId: opt(str({ max: 160 })),
	goalId: opt(str({ max: 120 })),
	goalRevision: opt(int({ min: 0 })),
	evidenceDigest: opt(str({ max: 128 })),
	approverPersonId: opt(str({ max: 120 })),
	action: oneOf("accept", "transition_done", "high_risk"),
	paramDigest: str({ min: 1, max: 128 }),
	target: str({ min: 1, max: 200 }),
	approver: str({ min: 1, max: 120 }),
	plan: str({ max: 1000 }),
	risk: str({ max: 1000 }),
	alternative: str({ max: 1000 }),
	recommendation: str({ max: 1000 }),
	status: oneOf("pending", "approved", "rejected", "expired", "consumed", "invalidated"),
	reason: opt(str({ max: 400 })),
	createdAt: EpochMsSchema,
	expiresAt: EpochMsSchema,
	consumedAt: opt(EpochMsSchema),
});
export type ApprovalRecord = Static<typeof ApprovalRecord>;

export const DecisionRecord = obj({
	id: str({ min: 1, max: 120 }),
	cardId: str({ min: 1, max: 120 }),
	basedOnVersion: int({ min: 1 }),
	actor: str({ min: 1, max: 120 }),
	summary: str({ max: 500 }),
	outcome: oneOf("applied", "rejected_stale", "rejected_override", "rejected_policy"),
	at: EpochMsSchema,
});
export type DecisionRecord = Static<typeof DecisionRecord>;

export const AuditRecord = obj({
	id: str({ min: 1, max: 120 }),
	action: str({ min: 1, max: 120 }),
	actor: str({ min: 1, max: 120 }),
	cardId: opt(str({ max: 120 })),
	summary: str({ max: 500 }),
	result: oneOf("ok", "refused", "failed"),
	at: EpochMsSchema,
});
export type AuditRecord = Static<typeof AuditRecord>;

export const DeadLetterRecord = obj({
	id: str({ min: 1, max: 120 }),
	reason: str({ max: 400 }),
	sourceInstance: opt(str({ max: 120 })),
	eventId: opt(str({ max: 160 })),
	at: EpochMsSchema,
});
export type DeadLetterRecord = Static<typeof DeadLetterRecord>;

export const DeletedTombstone = obj({
	cardId: str({ min: 1, max: 120 }),
	correlationKey: opt(str({ max: 300 })),
	deletedAt: EpochMsSchema,
	deletedBy: str({ min: 1, max: 120 }),
});
export type DeletedTombstone = Static<typeof DeletedTombstone>;

export const AutonomousAction = oneOf(
	"prioritize",
	"return",
	"followup_blocked",
	"accept",
	"archive_duplicate",
	"dispatch",
	"request_approval",
);
export type AutonomousAction = Static<typeof AutonomousAction>;

export const BoardConfig = obj({
	runMode: RunMode,
	paused: bool(),
	autoArchiveDays: int({ min: 0, max: 365 }),
	orchestratorSessionId: opt(SessionIdSchema),
	dailyBudgetExhausted: bool(),
	modelUnavailableReason: opt(str({ max: 300 })),
	approverPersonId: opt(str({ max: 120 })),
	allowedAutoActions: opt(arr(AutonomousAction)),
	eventCenterSourceIds: opt(arr(str({ min: 1, max: 120 }), { max: 100 })),
});
export type BoardConfig = Static<typeof BoardConfig>;

export const BoardLease = obj({
	holder: str({ min: 1, max: 120 }),
	expiresAt: EpochMsSchema,
	lastWakeAt: opt(EpochMsSchema),
	pendingWake: bool(),
	wakeVersion: opt(int({ min: 0 })),
	ackedWakeVersion: opt(int({ min: 0 })),
	wakeReason: opt(str({ max: 200 })),
	wakeAttempts: opt(int({ min: 0 })),
	wakeNextAttemptAt: opt(EpochMsSchema),
	wakeLastError: opt(str({ max: 300 })),
});
export type BoardLease = Static<typeof BoardLease>;

export const EventEnvelope = obj({
	sourceInstance: str({ min: 1, max: 120 }),
	eventId: str({ min: 1, max: 160 }),
	provider: opt(str({ max: 64 })),
	repoId: opt(str({ max: 200 })),
	objectType: oneOf("issue", "pr", "manual", "alert", "other"),
	objectNumber: str({ min: 1, max: 64 }),
	eventType: str({ min: 1, max: 80 }),
	occurredAt: EpochMsSchema,
	sourceVersion: opt(str({ max: 120 })),
	title: str({ min: 1, max: 200 }),
	summary: opt(str({ max: 1000 })),
	link: opt(str({ max: 500 })),
	substantive: opt(bool()),
	reopened: opt(bool()),
	archiveReason: opt(str({ max: 300 })),
});
export type EventEnvelope = Static<typeof EventEnvelope>;

export const BoardState = obj({
	revision: int({ min: 0 }),
	nextNumber: int({ min: 1 }),
	config: BoardConfig,
	bindings: map(ProjectBinding),
	cards: map(KanbanCard),
	tombstones: map(DeletedTombstone),
	tombstoneByCorrelation: map(str()),
	cardByCorrelation: map(str()),
	seenEvents: arr(str(), { max: CARD_LIMITS.events }),
	dispatches: map(DispatchRecord),
	approvals: map(ApprovalRecord),
	decisions: arr(DecisionRecord, { max: CARD_LIMITS.audit }),
	audit: arr(AuditRecord, { max: CARD_LIMITS.audit }),
	deadLetters: arr(DeadLetterRecord, { max: CARD_LIMITS.deadLetters }),
	lease: opt(BoardLease),
});
export type BoardState = Static<typeof BoardState>;

export function emptyBoardState(): BoardState {
	return {
		revision: 0,
		nextNumber: FIRST_CARD_NUMBER,
		config: {
			runMode: "manual",
			paused: false,
			autoArchiveDays: DEFAULT_AUTO_ARCHIVE_DAYS,
			dailyBudgetExhausted: false,
		},
		bindings: {},
		cards: {},
		tombstones: {},
		tombstoneByCorrelation: {},
		cardByCorrelation: {},
		seenEvents: [],
		dispatches: {},
		approvals: {},
		decisions: [],
		audit: [],
		deadLetters: [],
	};
}

/** Counts items requiring human decision (sidebar badge default): pending approvals, waiting Tasks sign-offs, unassigned cards. */
export function decisionCountOf(state: Pick<BoardState, "cards" | "approvals">): {
	readonly approvals: number;
	readonly signOffs: number;
	readonly unassigned: number;
	readonly total: number;
} {
	const approvals = Object.values(state.approvals).filter((row) => row.status === "pending").length;
	let signOffs = 0;
	let unassigned = 0;
	for (const card of Object.values(state.cards)) {
		if (card.archived !== undefined) continue;
		if (card.flags.unassigned) unassigned++;
		if ((card.goalSummary?.waitingReview ?? 0) > 0) signOffs++;
	}
	return { approvals, signOffs, unassigned, total: approvals + signOffs + unassigned };
}

/** Checks whether a card can be archived or deleted; rejects when queued, active in progress, or awaiting approval. */
export function archiveBlockOf(
	card: KanbanCard,
	approvals: Readonly<Record<string, ApprovalRecord>>,
): "active" | "pendingApproval" | "queued" | undefined {
	if (card.archived !== undefined) return undefined;
	if (Object.values(approvals).some((row) => row.cardId === card.id && row.status === "pending")) {
		return "pendingApproval";
	}
	if (card.flags.queued) return "queued";
	if (card.stage === "in_progress") return "active";
	return undefined;
}

/** Builds a correlation key from trusted object identity fields (never inferred from free text). */
export function correlationKeyOf(
	envelope: Pick<EventEnvelope, "provider" | "repoId" | "objectType" | "objectNumber">,
): string | undefined {
	if (!envelope.provider || !envelope.repoId) return undefined;
	return `${envelope.provider}:${envelope.repoId}:${envelope.objectType}:${envelope.objectNumber}`;
}

/** Deduplication key for ingest idempotency. */
export function eventDedupKey(envelope: Pick<EventEnvelope, "sourceInstance" | "eventId">): string {
	return `${envelope.sourceInstance}:${envelope.eventId}`;
}

/** Builds a stable idempotent dispatch requestId from card, dispatch generation, and target session. */
export function dispatchRequestId(cardId: string, gen: number, sessionId: string): string {
	return `${cardId}:g${gen}:${sessionId}`;
}

/** Native Pi Roam approval request raised into Inbox via `raiseAsServer`. */
export const KanbanApprovalRequest = kanbanPlugin.request("approval", {
	version: 1,
	input: obj({
		approvalId: str({ min: 1, max: 120 }),
		cardId: str({ min: 1, max: 120 }),
		cardNumber: int({ min: 1 }),
		cardVersion: int({ min: 1 }),
		title: str({ min: 1, max: 200 }),
		paramDigest: str({ min: 1, max: 128 }),
		target: str({ min: 1, max: 200 }),
		expiresAt: EpochMsSchema,
		plan: str({ max: 1000 }),
		risk: str({ max: 1000 }),
		alternative: str({ max: 1000 }),
		recommendation: str({ max: 1000 }),
	}),
	answer: obj({
		decision: oneOf("approve", "reject"),
		reason: opt(str({ max: 400 })),
	}),
	answeredBy: { atLeast: editor },
	describe: (input) => `${formatCardNumber(input.cardNumber)} · ${input.title}`,
});

// Board commands exposed via the `KanbanBoardKind` thing.
export const CreateCardInput = obj({
	title: str({ min: 1, max: 200 }),
	projectId: opt(str({ min: 1, max: 120 })),
	priority: opt(KanbanPriority),
	criteria: opt(str({ max: 1500 })),
	sourceLink: opt(str({ max: 500 })),
});
export const MoveCardInput = obj({
	cardId: str({ min: 1, max: 120 }),
	expectedVersion: int({ min: 1 }),
	stage: opt(KanbanStage),
	order: opt(num()),
	reason: opt(str({ max: 400 })),
});
export const UpdateCardInput = obj({
	cardId: str({ min: 1, max: 120 }),
	expectedVersion: int({ min: 1 }),
	title: opt(str({ min: 1, max: 200 })),
	projectId: opt(union([str({ min: 1, max: 120 }), nul()])),
	priority: opt(KanbanPriority),
	criteria: opt(str({ max: 1500 })),
	sourceLink: opt(str({ max: 500 })),
});
export const ArchiveCardInput = obj({
	cardId: str({ min: 1, max: 120 }),
	reason: opt(str({ max: 300 })),
});
export const BatchArchiveInput = obj({
	cardIds: arr(str({ min: 1, max: 120 }), { min: 1, max: 200 }),
	reason: opt(str({ max: 300 })),
});
export const BatchArchiveResult = obj({
	archived: arr(str()),
	skipped: arr(obj({ cardId: str(), reason: str() })),
});
export const ReturnCardInput = obj({
	cardId: str({ min: 1, max: 120 }),
	expectedVersion: int({ min: 1 }),
	reason: str({ min: 1, max: 400 }),
});
export const AcceptCardInput = obj({
	cardId: str({ min: 1, max: 120 }),
	expectedVersion: int({ min: 1 }),
	reason: opt(str({ max: 400 })),
});
export const ConfigPatchInput = obj({
	runMode: opt(RunMode),
	paused: opt(bool()),
	autoArchiveDays: opt(int({ min: 0, max: 365 })),
	orchestratorSessionId: opt(union([SessionIdSchema, nul()])),
	approverPersonId: opt(union([str({ min: 1, max: 120 }), nul()])),
	allowedAutoActions: opt(arr(AutonomousAction)),
	eventCenterSourceIds: opt(arr(str({ min: 1, max: 120 }), { max: 100 })),
});
export const BindingInput = obj({
	projectId: str({ min: 1, max: 120 }),
	label: str({ min: 1, max: 120 }),
	provider: opt(str({ max: 64 })),
	repoId: opt(str({ max: 200 })),
	sessionId: SessionIdSchema,
	readOnly: opt(bool()),
	authorized: opt(bool()),
	maxConcurrent: opt(int({ min: 1, max: 10 })),
});
export const BindGoalInput = obj({
	cardId: str({ min: 1, max: 120 }),
	sessionId: SessionIdSchema,
	goalId: str({ min: 1, max: 120 }),
	dispatchId: str({ min: 1, max: 160 }),
	role: opt(oneOf("primary", "collaborator")),
	weight: opt(num({ min: 0.01, max: 100 })),
});
export const RequestApprovalInput = obj({
	cardId: str({ min: 1, max: 120 }),
	action: oneOf("accept", "transition_done", "high_risk"),
	target: opt(str({ min: 1, max: 200 })),
	approver: opt(str({ min: 1, max: 120 })),
	plan: str({ min: 1, max: 1000 }),
	risk: str({ min: 1, max: 1000 }),
	alternative: str({ max: 1000 }),
	recommendation: str({ max: 1000 }),
	ttlMs: opt(int({ min: 1_000, max: 30 * 24 * 60 * 60 * 1000 })),
});
export const WorkerEvidenceInput = obj({
	cardId: str({ min: 1, max: 120 }),
	dispatchId: str({ min: 1, max: 160 }),
	label: str({ min: 1, max: 500 }),
	sourceVersion: opt(str({ max: 120 })),
});
export const WorkerBlockerInput = obj({
	cardId: str({ min: 1, max: 120 }),
	dispatchId: str({ min: 1, max: 160 }),
	reason: str({ min: 1, max: 300 }),
});
export const OrchestratorCommandInput = union([
	obj({
		kind: oneOf("prioritize"),
		cardId: str({ min: 1, max: 120 }),
		expectedVersion: int({ min: 1 }),
		priority: KanbanPriority,
	}),
	obj({
		kind: oneOf("accept"),
		cardId: str({ min: 1, max: 120 }),
		expectedVersion: int({ min: 1 }),
		reason: opt(str({ max: 400 })),
	}),
	obj({
		kind: oneOf("return"),
		cardId: str({ min: 1, max: 120 }),
		expectedVersion: int({ min: 1 }),
		reason: str({ min: 1, max: 400 }),
	}),
	obj({
		kind: oneOf("followup_blocked"),
		cardId: str({ min: 1, max: 120 }),
		note: str({ min: 1, max: 300 }),
	}),
	obj({
		kind: oneOf("archive_duplicate"),
		cardId: str({ min: 1, max: 120 }),
		reason: str({ min: 1, max: 300 }),
	}),
	obj({
		kind: oneOf("dispatch"),
		cardId: str({ min: 1, max: 120 }),
		expectedVersion: int({ min: 1 }),
		prompt: opt(str({ max: 4000 })),
	}),
	obj({
		kind: oneOf("request_approval"),
		cardId: str({ min: 1, max: 120 }),
		action: oneOf("accept", "transition_done", "high_risk"),
		target: opt(str({ min: 1, max: 200 })),
		plan: str({ min: 1, max: 1000 }),
		risk: str({ min: 1, max: 1000 }),
		alternative: str({ max: 1000 }),
		recommendation: str({ max: 1000 }),
		ttlMs: opt(int({ min: 1_000, max: 30 * 24 * 60 * 60 * 1000 })),
	}),
]);
export const AgentCardSummary = obj({
	id: str(),
	number: int({ min: 1 }),
	stage: KanbanStage,
	version: int({ min: 1 }),
	title: str(),
	projectId: opt(str()),
	repoId: opt(str()),
	priority: KanbanPriority,
	unassigned: bool(),
	queued: bool(),
	paused: bool(),
	awaitingApproval: bool(),
	deliveryFailed: bool(),
	blockedReason: opt(str()),
	syncError: opt(str()),
	goalId: opt(str()),
	percent: opt(num({ min: 0, max: 100 })),
	waitingReview: opt(int({ min: 0 })),
	evidenceCount: int({ min: 0 }),
});
export type AgentCardSummary = Static<typeof AgentCardSummary>;

/**
 * Worker-facing remote contract scoped strictly to one session (`admit` allows only `server` or that session's own
 * `worker`). Enforces bound-card checks for Worker calls and `orchestratorSessionId` + `runMode` checks on the server.
 */
export const KanbanAgentBridge = kanbanPlugin.remote("agent-bridge", {
	version: 1,
	params: {
		session: SessionIdSchema,
	},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		isOrchestrator: bool(),
	},
	methods: {
		bindGoal: method(
			obj({
				cardId: str({ min: 1, max: 120 }),
				goalId: str({ min: 1, max: 120 }),
				dispatchId: str({ min: 1, max: 160 }),
				role: opt(oneOf("primary", "collaborator")),
				weight: opt(num({ min: 0.01, max: 100 })),
			}),
			obj({ card: KanbanCard, duplicate: bool() }),
		),
		reportEvidence: method(WorkerEvidenceInput, KanbanCard),
		reportBlocker: method(WorkerBlockerInput, KanbanCard),
		listCards: method(obj({ stage: opt(KanbanStage) }), obj({ cards: arr(AgentCardSummary) })),
		orchestratorAction: method(
			OrchestratorCommandInput,
			obj({ ok: bool(), cardId: str(), summary: str(), dispatchId: opt(str()), approvalId: opt(str()) }),
		),
	},
});

export const KanbanBoardView = kanbanPlugin.view("board");

/** Global Kanban thing (seeded once in Pi; opened in main area from CodingRailSections). */
export const KanbanBoardKind = kanbanPlugin.thing("board", {
	version: 1,
	seed: { name: "Kanban", input: {} },
	input: obj({}),
	state: {
		board: BoardState,
	},
	methods: {
		createCard: method(CreateCardInput, KanbanCard),
		updateCard: method(UpdateCardInput, KanbanCard),
		moveCard: method(MoveCardInput, KanbanCard),
		archiveCard: method(ArchiveCardInput, KanbanCard),
		batchArchive: method(BatchArchiveInput, BatchArchiveResult),
		restoreCard: method(obj({ cardId: str({ min: 1, max: 120 }) }), KanbanCard),
		deleteCard: method(obj({ cardId: str({ min: 1, max: 120 }) }), obj({ deleted: bool(), cardId: str() })),
		acceptCard: method(AcceptCardInput, KanbanCard),
		returnCard: method(ReturnCardInput, KanbanCard),
		updateConfig: method(ConfigPatchInput, BoardConfig),
		upsertBinding: method(BindingInput, ProjectBinding),
		removeBinding: method(obj({ projectId: str({ min: 1, max: 120 }) }), obj({ removed: bool() })),
		ingestEvent: method(
			EventEnvelope,
			obj({
				status: oneOf("created", "updated", "reopened", "duplicate", "ignored_deleted", "quarantined"),
				cardId: opt(str()),
				acked: bool(),
			}),
		),
		dispatchCard: method(
			obj({ cardId: str({ min: 1, max: 120 }), expectedVersion: int({ min: 1 }), prompt: opt(str({ max: 4000 })) }),
			DispatchRecord,
		),
		bindGoal: method(BindGoalInput, obj({ card: KanbanCard, duplicate: bool() })),
		requestApproval: method(RequestApprovalInput, ApprovalRecord),
		syncGoals: method(obj({}), obj({ synced: int({ min: 0 }) })),
		reconcile: method(
			obj({}),
			obj({ approvalsConsumed: int({ min: 0 }), dispatchesRetried: int({ min: 0 }), autoArchived: int({ min: 0 }) }),
		),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["board"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: [
				"read",
				"createCard",
				"updateCard",
				"moveCard",
				"archiveCard",
				"batchArchive",
				"restoreCard",
				"deleteCard",
				"acceptCard",
				"returnCard",
				"updateConfig",
				"upsertBinding",
				"removeBinding",
				"ingestEvent",
				"dispatchCard",
				"bindGoal",
				"requestApproval",
				"syncGoals",
				"reconcile",
			],
			atLeast: editor,
		},
	},
});
export type KanbanBoardId = IdOf<typeof KanbanBoardKind>;
export type { EpochMs, SessionId, WorkspaceId };

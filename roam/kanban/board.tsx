// Global Kanban main view matching the approved minimal prototype and Pi Roam / Elanor primitives:
// single-line header (`Board | Archive`, search, Filters popover, More menu, New), strictly four workflow columns,
// `# 101` card numbers, Option A inline progress row (`[4px bar] 75%`), top-right Worker chip (`SmartToyIcon`),
// hover/focus keyboard move buttons, drag-and-drop, and full metadata inside the card detail modal.

import { Button, IconButton, Input, Modal, SegmentedControl, TextArea } from "@earendil-works/elanor-react";
import {
	DndContext,
	PointerSensor,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
	type DragEndEvent,
} from "@dnd-kit/core";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	ErrorLine,
	Menu,
	MoreHorizIcon,
	Popover,
	SearchIcon,
	SmartToyIcon,
	useLinks,
	useMessages,
	usePopup,
	type ThingViewProps,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { ArchiveView } from "./archive.tsx";
import {
	type ApprovalRecord,
	type BoardState,
	KANBAN_STAGES,
	type KanbanBoardKind,
	type KanbanCard,
	type KanbanPriority,
	type KanbanSource,
	type KanbanStage,
	type SessionId,
	archiveBlockOf,
	formatCardNumber,
	sanitizeHttpUrl,
} from "./contract.ts";
import { GoalSummaryBox, ProgressLine } from "./goal-summary.tsx";
import { KANBAN_ERROR_KEYS, type KanbanErrorKey, messages } from "./messages.ts";
import styles from "./board.module.css";

type SubView = "board" | "archive";

const STAGE_GLYPHS: Record<KanbanStage, string> = {
	backlog: "○",
	in_progress: "◉",
	review: "◇",
	done: "✓",
};

type StageKey = "stageBacklog" | "stageInProgress" | "stageReview" | "stageDone";
type BadgeKey =
	| "badgeApproval"
	| "badgeSyncError"
	| "badgeBlocked"
	| "badgeDeliveryFailed"
	| "badgeSignOff"
	| "badgeUnassigned"
	| "badgeQueued";

function KanbanModal({
	open,
	title,
	onOpenChange,
	children,
}: {
	readonly open: boolean;
	readonly title: string;
	readonly onOpenChange: (open: boolean) => void;
	readonly children: React.ReactNode;
}) {
	return (
		<Modal.Root onOpenChange={onOpenChange} open={open}>
			<Modal.Portal>
				<Modal.Backdrop />
				<Modal.Viewport>
					<Modal.Popup>
						<Modal.Title>{title}</Modal.Title>
						<Modal.Body>{children}</Modal.Body>
					</Modal.Popup>
				</Modal.Viewport>
			</Modal.Portal>
		</Modal.Root>
	);
}

function stageLabel(stage: KanbanStage, t: (key: StageKey) => string): string {
	if (stage === "backlog") return t("stageBacklog");
	if (stage === "in_progress") return t("stageInProgress");
	if (stage === "review") return t("stageReview");
	return t("stageDone");
}

function primaryBadgeOf(
	card: KanbanCard,
	board: BoardState,
	t: (key: BadgeKey) => string,
): { readonly label: string; readonly tone: "warning" | "negative" | "neutral" } | undefined {
	if (Object.values(board.approvals).some((a) => a.cardId === card.id && a.status === "pending")) {
		return { label: t("badgeApproval"), tone: "warning" };
	}
	if (card.flags.syncError || card.goalSummary?.syncError) {
		return { label: t("badgeSyncError"), tone: "negative" };
	}
	if (card.flags.blockedReason) {
		return { label: t("badgeBlocked"), tone: "negative" };
	}
	if (card.flags.deliveryFailed) {
		return { label: t("badgeDeliveryFailed"), tone: "negative" };
	}
	if ((card.goalSummary?.waitingReview ?? 0) > 0) {
		return { label: t("badgeSignOff"), tone: "warning" };
	}
	if (card.flags.unassigned) {
		return { label: t("badgeUnassigned"), tone: "warning" };
	}
	if (card.flags.queued) {
		return { label: t("badgeQueued"), tone: "neutral" };
	}
	return undefined;
}

function isDecisionCard(card: KanbanCard, board: BoardState): boolean {
	if (card.archived !== undefined) return false;
	if (card.flags.unassigned) return true;
	if ((card.goalSummary?.waitingReview ?? 0) > 0) return true;
	return Object.values(board.approvals).some((a) => a.cardId === card.id && a.status === "pending");
}

export const BOARD_READ = ["board"] as const;

export function KanbanBoardPage({ held, workspace, thing }: ThingViewProps<typeof KanbanBoardKind, typeof BOARD_READ>) {
	const board = held.data.board as BoardState;
	const edit = held.can.edit;
	return (
		<KanbanBoardSurface
			board={board}
			onAccept={edit ? (args) => edit.acceptCard(args, BACKGROUND_CONTEXT) : undefined}
			onArchive={edit ? (args) => edit.archiveCard(args, BACKGROUND_CONTEXT) : undefined}
			onBatchArchive={edit ? (args) => edit.batchArchive(args, BACKGROUND_CONTEXT) : undefined}
			onCreate={edit ? (args) => edit.createCard(args, BACKGROUND_CONTEXT) : undefined}
			onDelete={edit ? (args) => edit.deleteCard(args, BACKGROUND_CONTEXT) : undefined}
			onDispatch={edit ? (args) => edit.dispatchCard(args, BACKGROUND_CONTEXT) : undefined}
			onMove={edit ? (args) => edit.moveCard(args, BACKGROUND_CONTEXT) : undefined}
			onRequestApproval={edit ? (args) => edit.requestApproval(args, BACKGROUND_CONTEXT) : undefined}
			onRestore={edit ? (args) => edit.restoreCard(args, BACKGROUND_CONTEXT) : undefined}
			onReturn={edit ? (args) => edit.returnCard(args, BACKGROUND_CONTEXT) : undefined}
			onTogglePause={edit ? (paused) => edit.updateConfig({ paused }, BACKGROUND_CONTEXT) : undefined}
			onUpdate={edit ? (args) => edit.updateCard(args, BACKGROUND_CONTEXT) : undefined}
			settingsTarget={{ kind: "thing", workspace, thing }}
		/>
	);
}

export type BatchArchiveOutcome = {
	readonly archived: readonly string[];
	readonly skipped: readonly { readonly cardId: string; readonly reason: string }[];
};

export type KanbanBoardSurfaceProps = {
	readonly board: BoardState;
	readonly restricted?: boolean;
	readonly settingsTarget?: { readonly kind: "thing"; readonly workspace: string; readonly thing: string };
	readonly onCreate?: (input: {
		readonly title: string;
		readonly projectId?: string;
		readonly priority?: KanbanPriority;
		readonly criteria?: string;
	}) => Promise<unknown>;
	readonly onUpdate?: (input: {
		readonly cardId: string;
		readonly expectedVersion: number;
		readonly projectId?: string | null;
		readonly priority?: KanbanPriority;
	}) => Promise<unknown>;
	readonly onMove?: (input: {
		readonly cardId: string;
		readonly expectedVersion: number;
		readonly stage?: KanbanStage;
		readonly order?: number;
	}) => Promise<unknown>;
	readonly onArchive?: (input: { readonly cardId: string; readonly reason?: string }) => Promise<unknown>;
	readonly onBatchArchive?: (input: {
		readonly cardIds: string[];
		readonly reason?: string;
	}) => Promise<BatchArchiveOutcome | unknown>;
	readonly onRestore?: (input: { readonly cardId: string }) => Promise<unknown>;
	readonly onDelete?: (input: { readonly cardId: string }) => Promise<unknown>;
	readonly onAccept?: (input: { readonly cardId: string; readonly expectedVersion: number }) => Promise<unknown>;
	readonly onReturn?: (input: {
		readonly cardId: string;
		readonly expectedVersion: number;
		readonly reason: string;
	}) => Promise<unknown>;
	readonly onDispatch?: (input: {
		readonly cardId: string;
		readonly expectedVersion: number;
		readonly prompt?: string;
	}) => Promise<unknown>;
	readonly onRequestApproval?: (input: {
		readonly cardId: string;
		readonly action: ApprovalRecord["action"];
		readonly plan: string;
		readonly risk: string;
		readonly alternative: string;
		readonly recommendation: string;
	}) => Promise<unknown>;
	readonly onTogglePause?: (paused: boolean) => Promise<unknown>;
	readonly onOpenSession?: (sessionId: SessionId) => void;
};

/** Pure renderable board surface used by both the live `thingPage` and Chromium `componentPage` tests. */
export function KanbanBoardSurface({
	board,
	restricted = false,
	settingsTarget,
	onCreate,
	onUpdate,
	onMove,
	onArchive,
	onBatchArchive,
	onRestore,
	onDelete,
	onAccept,
	onReturn,
	onDispatch,
	onRequestApproval,
	onTogglePause,
	onOpenSession,
}: KanbanBoardSurfaceProps) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const filtersPopup = usePopup();
	const morePopup = usePopup();
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

	const [subView, setSubView] = useState<SubView>("board");
	const [search, setSearch] = useState("");
	const [projectFilter, setProjectFilter] = useState("all");
	const [repoFilter, setRepoFilter] = useState("all");
	const [sourceFilter, setSourceFilter] = useState<"all" | KanbanSource>("all");
	const [priorityFilter, setPriorityFilter] = useState<"all" | KanbanPriority>("all");
	const [decisionOnly, setDecisionOnly] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [batchMode, setBatchMode] = useState(false);
	const [batchSelected, setBatchSelected] = useState<ReadonlySet<string>>(() => new Set());
	const [batchResult, setBatchResult] = useState<string | undefined>(undefined);
	const [creating, setCreating] = useState(false);
	const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
	const [error, setError] = useState<string | undefined>(undefined);

	// New card form fields
	const [newTitle, setNewTitle] = useState("");
	const [newProject, setNewProject] = useState("");
	const [newPriority, setNewPriority] = useState<KanbanPriority>("normal");
	const [newCriteria, setNewCriteria] = useState("");

	// Request approval inline form fields (inside card detail modal)
	const [approvalOpen, setApprovalOpen] = useState(false);
	const [approvalAction, setApprovalAction] = useState<ApprovalRecord["action"]>("accept");
	const [approvalPlan, setApprovalPlan] = useState("");
	const [approvalRisk, setApprovalRisk] = useState("");
	const [approvalAlt, setApprovalAlt] = useState("");
	const [approvalRec, setApprovalRec] = useState("");

	const readOnly = onCreate === undefined;
	const projectList = Object.values(board.bindings);
	const repoList = Array.from(
		new Set([
			...Object.values(board.cards)
				.map((c) => c.repoId)
				.filter((v): v is string => Boolean(v)),
			...projectList.map((b) => b.repoId).filter((v): v is string => Boolean(v)),
		]),
	).sort();

	const run = async (fn: () => Promise<unknown>) => {
		setError(undefined);
		try {
			await fn();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	const matches = (card: KanbanCard): boolean => {
		if (projectFilter === "unassigned" && card.projectId !== undefined) return false;
		if (projectFilter !== "all" && projectFilter !== "unassigned" && card.projectId !== projectFilter) return false;
		if (repoFilter !== "all" && card.repoId !== repoFilter) return false;
		if (sourceFilter !== "all" && card.source !== sourceFilter) return false;
		if (priorityFilter !== "all" && card.priority !== priorityFilter) return false;
		if (decisionOnly && !isDecisionCard(card, board)) return false;
		const q = search.trim().toLowerCase();
		if (q) {
			const hay =
				`${formatCardNumber(card.number)} ${card.number} ${card.title} ${card.projectId ?? ""} ${card.repoId ?? ""}`.toLowerCase();
			if (!hay.includes(q)) return false;
		}
		return true;
	};

	const allCards = Object.values(board.cards);
	const activeCards = allCards.filter((c) => c.archived === undefined && matches(c));
	const archivedCards = allCards.filter((c) => c.archived !== undefined && matches(c));
	const selectedCard = selectedId === null ? undefined : board.cards[selectedId];
	const deleteCard = deleteTargetId === null ? undefined : board.cards[deleteTargetId];

	const openSession = (sessionId: SessionId) => {
		if (onOpenSession !== undefined) {
			onOpenSession(sessionId);
			return;
		}
		links.open({ kind: "workspace", workspace: sessionId });
	};

	const handleDragEnd = (event: DragEndEvent) => {
		if (!onMove || event.over === null) return;
		const cardId = String(event.active.id);
		const stage = String(event.over.id) as KanbanStage;
		const card = board.cards[cardId];
		if (!card || card.archived !== undefined || card.stage === stage) return;
		void run(() => onMove({ cardId, expectedVersion: card.version, stage }));
	};

	const submitCreate = () => {
		const trimmed = newTitle.trim();
		if (!trimmed || !onCreate) return;
		void run(async () => {
			await onCreate({
				title: trimmed,
				...(newProject ? { projectId: newProject } : {}),
				priority: newPriority,
				...(newCriteria.trim() ? { criteria: newCriteria.trim() } : {}),
			});
			setNewTitle("");
			setNewProject("");
			setNewPriority("normal");
			setNewCriteria("");
			setCreating(false);
		});
	};

	const toggleBatch = (cardId: string) => {
		setBatchSelected((prev) => {
			const next = new Set(prev);
			if (next.has(cardId)) next.delete(cardId);
			else next.add(cardId);
			return next;
		});
	};

	const hasActiveFilter =
		projectFilter !== "all" ||
		repoFilter !== "all" ||
		sourceFilter !== "all" ||
		priorityFilter !== "all" ||
		decisionOnly;

	const selectedApprovals =
		selectedCard === undefined
			? []
			: Object.values(board.approvals)
					.filter((row) => row.cardId === selectedCard.id)
					.sort((a, b) => b.createdAt - a.createdAt);
	const safeSourceLink = selectedCard === undefined ? undefined : sanitizeHttpUrl(selectedCard.sourceLink);
	const selectedBinding = selectedCard?.projectId === undefined ? undefined : board.bindings[selectedCard.projectId];
	const dispatchDisabledReason =
		selectedCard === undefined
			? undefined
			: board.config.paused
				? t("dispatchDisabledPaused")
				: selectedBinding === undefined || !selectedBinding.authorized
					? t("dispatchDisabledUnbound")
					: selectedCard.flags.queued || selectedCard.stage === "in_progress"
						? t("dispatchDisabledActive")
						: undefined;

	const approvalStatusText = (status: ApprovalRecord["status"]): string => {
		if (status === "pending") return t("approvalStatusPending");
		if (status === "approved") return t("approvalStatusApproved");
		if (status === "consumed") return t("approvalStatusConsumed");
		if (status === "rejected") return t("approvalStatusRejected");
		if (status === "expired") return t("approvalStatusExpired");
		return t("approvalStatusInvalidated");
	};

	const approvalActionText = (action: ApprovalRecord["action"]): string => {
		if (action === "accept") return t("approvalActionAccept");
		if (action === "transition_done") return t("approvalActionTransitionDone");
		return t("approvalActionHighRisk");
	};

	return (
		<div className={styles.panel} data-kanban-panel="">
			<header className={styles.head}>
				<div className={styles.headStart}>
					<h1 className={styles.title}>{t("title")}</h1>
					<SegmentedControl.Root<SubView>
						aria-label={t("title")}
						className={styles.viewTabs}
						density="compact"
						onValueChange={([next]) => {
							if (next !== undefined) setSubView(next);
						}}
						value={[subView]}
					>
						<SegmentedControl.Item value="board">{t("viewBoard")}</SegmentedControl.Item>
						<SegmentedControl.Item value="archive">{t("viewArchive")}</SegmentedControl.Item>
					</SegmentedControl.Root>
					{board.config.paused ? (
						<span className={`${styles.badge} ${styles.badgeWarning}`} data-kanban-paused="">
							{t("pausedPill")}
						</span>
					) : null}
				</div>

				<div className={styles.headEnd}>
					<div className={styles.searchWrap}>
						<SearchIcon aria-hidden="true" className={styles.searchIcon} />
						<Input
							aria-label={t("searchLabel")}
							className={styles.searchInput}
							onChange={(event) => setSearch(event.currentTarget.value)}
							placeholder={t("searchPlaceholder")}
							value={search}
						/>
					</div>

					<Popover.Root popup={filtersPopup}>
						<Popover.Trigger
							render={
								<IconButton
									aria-label={t("filtersButton")}
									data-filters-active={hasActiveFilter ? "true" : "false"}
									density="compact"
									hierarchy="tertiary"
									title={t("filtersButton")}
								/>
							}
						>
							<svg aria-hidden="true" className={styles.inlineIcon} fill="none" viewBox="0 0 16 16">
								<path
									d="M2.5 4h11M4.5 8h7M6.5 12h3"
									stroke="currentColor"
									strokeLinecap="round"
									strokeWidth="1.5"
								/>
							</svg>
						</Popover.Trigger>
						<Popover.Portal>
							<Popover.Positioner align="end" sideOffset={6}>
								<Popover.Popup aria-label={t("filtersButton")} className={styles.popup}>
									<label className={styles.field}>
										<span>{t("projectLabel")}</span>
										<select
											className={styles.select}
											onChange={(e) => setProjectFilter(e.currentTarget.value)}
											value={projectFilter}
										>
											<option value="all">{t("projectLabel")}</option>
											<option value="unassigned">{t("unassigned")}</option>
											{projectList.map((p) => (
												<option key={p.projectId} value={p.projectId}>
													{p.label}
												</option>
											))}
										</select>
									</label>
									{repoList.length > 0 ? (
										<label className={styles.field}>
											<span>{t("repoLabel")}</span>
											<select
												className={styles.select}
												data-kanban-filter-repo=""
												onChange={(e) => setRepoFilter(e.currentTarget.value)}
												value={repoFilter}
											>
												<option value="all">{t("repoLabel")}</option>
												{repoList.map((repo) => (
													<option key={repo} value={repo}>
														{repo}
													</option>
												))}
											</select>
										</label>
									) : null}
									<label className={styles.field}>
										<span>{t("sourceLabel")}</span>
										<select
											className={styles.select}
											onChange={(e) => setSourceFilter(e.currentTarget.value as "all" | KanbanSource)}
											value={sourceFilter}
										>
											<option value="all">{t("sourceLabel")}</option>
											<option value="event_center">{t("sourceEventCenter")}</option>
											<option value="manual">{t("sourceManual")}</option>
										</select>
									</label>
									<label className={styles.field}>
										<span>{t("priorityLabel")}</span>
										<select
											className={styles.select}
											onChange={(e) => setPriorityFilter(e.currentTarget.value as "all" | KanbanPriority)}
											value={priorityFilter}
										>
											<option value="all">{t("priorityLabel")}</option>
											<option value="high">{t("priorityHigh")}</option>
											<option value="normal">{t("priorityNormal")}</option>
											<option value="low">{t("priorityLow")}</option>
										</select>
									</label>
									<label>
										<input
											checked={decisionOnly}
											onChange={(e) => setDecisionOnly(e.currentTarget.checked)}
											type="checkbox"
										/>{" "}
										{t("decisionOnly")}
									</label>
									{hasActiveFilter ? (
										<Button
											density="compact"
											hierarchy="tertiary"
											onClick={() => {
												setProjectFilter("all");
												setRepoFilter("all");
												setSourceFilter("all");
												setPriorityFilter("all");
												setDecisionOnly(false);
												filtersPopup.onOpenChange(false);
											}}
											type="button"
										>
											{t("clearFilters")}
										</Button>
									) : null}
								</Popover.Popup>
							</Popover.Positioner>
						</Popover.Portal>
					</Popover.Root>

					<Menu.Root popup={morePopup}>
						<Menu.Trigger
							render={
								<IconButton
									aria-label={t("moreActions")}
									density="compact"
									hierarchy="tertiary"
									title={t("moreActions")}
								/>
							}
						>
							<MoreHorizIcon />
						</Menu.Trigger>
						<Menu.Portal>
							<Menu.Positioner align="end" sideOffset={6}>
								<Menu.Popup aria-label={t("moreActions")}>
									<Menu.Item
										disabled={onTogglePause === undefined}
										onClick={() => {
											morePopup.onOpenChange(false);
											if (onTogglePause) void run(() => onTogglePause(!board.config.paused));
										}}
									>
										{board.config.paused ? t("resumeScheduling") : t("pauseScheduling")}
									</Menu.Item>
									<Menu.Item
										disabled={onBatchArchive === undefined}
										onClick={() => {
											morePopup.onOpenChange(false);
											setBatchMode((prev) => !prev);
											setBatchSelected(new Set());
											setBatchResult(undefined);
											setSubView("board");
										}}
									>
										{t("batchArchive")}
									</Menu.Item>
									{settingsTarget === undefined ? null : (
										<Menu.Item
											onClick={() => {
												morePopup.onOpenChange(false);
												links.open(settingsTarget as never, { kind: "settings" });
											}}
										>
											{t("settings")}
										</Menu.Item>
									)}
								</Menu.Popup>
							</Menu.Positioner>
						</Menu.Portal>
					</Menu.Root>

					<Button
						data-kanban-new=""
						disabled={readOnly}
						hierarchy="primary"
						iconStart={<AddIcon aria-hidden="true" />}
						onClick={() => setCreating(true)}
						type="button"
					>
						{t("newCard")}
					</Button>
				</div>
			</header>

			{error === undefined ? null : <ErrorLine text={error} />}
			{batchResult === undefined ? null : (
				<div className={styles.contextBar} data-kanban-batch-result="" role="status">
					<span>{batchResult}</span>
					<Button density="compact" hierarchy="tertiary" onClick={() => setBatchResult(undefined)} type="button">
						{t("close")}
					</Button>
				</div>
			)}

			{batchMode ? (
				<div className={`${styles.contextBar} ${styles.contextBarBatch}`}>
					<span>{t("batchSelected", batchSelected.size)}</span>
					<div className={styles.goalLinks}>
						<Button
							density="compact"
							hierarchy="secondary"
							onClick={() => {
								setBatchSelected(new Set(activeCards.filter((c) => c.stage === "done").map((c) => c.id)));
							}}
							type="button"
						>
							{t("selectAllDone")}
						</Button>
						<Button
							density="compact"
							disabled={batchSelected.size === 0 || !onBatchArchive}
							hierarchy="primary"
							onClick={() => {
								if (!onBatchArchive) return;
								void run(async () => {
									const res = (await onBatchArchive({
										cardIds: [...batchSelected],
									})) as BatchArchiveOutcome | undefined;
									if (res !== undefined && Array.isArray(res.skipped) && res.skipped.length > 0) {
										const details = res.skipped
											.map((item) => {
												const skippedCard = board.cards[item.cardId];
												const label = skippedCard ? formatCardNumber(skippedCard.number) : item.cardId;
												const reasonKey = item.reason as KanbanErrorKey;
												const reasonText = (KANBAN_ERROR_KEYS as readonly string[]).includes(reasonKey)
													? t(reasonKey)
													: item.reason;
												return `${label}: ${reasonText}`;
											})
											.join("; ");
										setBatchResult(t("batchResultSummary", res.archived.length, details));
									} else {
										setBatchResult(undefined);
									}
									setBatchMode(false);
									setBatchSelected(new Set());
								});
							}}
							type="button"
						>
							{t("archiveSelected")}
						</Button>
						<Button
							density="compact"
							hierarchy="tertiary"
							onClick={() => {
								setBatchMode(false);
								setBatchSelected(new Set());
							}}
							type="button"
						>
							{t("cancel")}
						</Button>
					</div>
				</div>
			) : board.config.paused ? (
				<div className={styles.contextBar} role="status">
					<span>{t("pausedBanner")}</span>
				</div>
			) : null}

			{subView === "archive" ? (
				<ArchiveView
					cards={archivedCards}
					onOpen={setSelectedId}
					onRequestDelete={setDeleteTargetId}
					onRestore={(cardId) => onRestore && void run(() => onRestore({ cardId }))}
					readOnly={readOnly}
				/>
			) : (
				<DndContext onDragEnd={handleDragEnd} sensors={sensors}>
					<div className={styles.board} data-kanban-board="">
						{KANBAN_STAGES.map((stage) => {
							const laneCards = activeCards
								.filter((card) => card.stage === stage)
								.sort((a, b) => a.order - b.order || a.number - b.number);
							return (
								<KanbanLane count={laneCards.length} key={stage} stage={stage}>
									{laneCards.map((card, index) => (
										<KanbanCardTile
											batchChecked={batchSelected.has(card.id)}
											batchMode={batchMode}
											board={board}
											card={card}
											key={card.id}
											laneCards={laneCards}
											laneIndex={index}
											onMove={onMove ? (input) => void run(() => onMove(input)) : undefined}
											onOpen={() => {
												if (batchMode) toggleBatch(card.id);
												else setSelectedId(card.id);
											}}
											onOpenSession={openSession}
											onToggleBatch={() => toggleBatch(card.id)}
											restricted={restricted}
											selected={selectedId === card.id}
										/>
									))}
								</KanbanLane>
							);
						})}
					</div>
				</DndContext>
			)}

			{/* Card Detail Modal */}
			{selectedCard === undefined ? null : (
				<KanbanModal
					onOpenChange={(open) => {
						if (!open) {
							setSelectedId(null);
							setApprovalOpen(false);
						}
					}}
					open
					title={`${formatCardNumber(selectedCard.number)} · ${selectedCard.title}`}
				>
					<div className={styles.drawerBody} data-kanban-detail={selectedCard.id}>
						<div className={styles.drawerGrid}>
							<label className={styles.field}>
								<span>{t("projectLabel")}</span>
								<select
									className={styles.select}
									disabled={readOnly || selectedCard.archived !== undefined || !onUpdate}
									onChange={(e) =>
										onUpdate &&
										void run(() =>
											onUpdate({
												cardId: selectedCard.id,
												expectedVersion: selectedCard.version,
												projectId: e.currentTarget.value || null,
											}),
										)
									}
									value={selectedCard.projectId ?? ""}
								>
									<option value="">{t("unassigned")}</option>
									{projectList.map((p) => (
										<option key={p.projectId} value={p.projectId}>
											{p.label}
										</option>
									))}
								</select>
							</label>
							<label className={styles.field}>
								<span>{t("priorityLabel")}</span>
								<select
									className={styles.select}
									disabled={readOnly || selectedCard.archived !== undefined || !onUpdate}
									onChange={(e) =>
										onUpdate &&
										void run(() =>
											onUpdate({
												cardId: selectedCard.id,
												expectedVersion: selectedCard.version,
												priority: e.currentTarget.value as KanbanPriority,
											}),
										)
									}
									value={selectedCard.priority}
								>
									<option value="high">{t("priorityHigh")}</option>
									<option value="normal">{t("priorityNormal")}</option>
									<option value="low">{t("priorityLow")}</option>
								</select>
							</label>
							<div>
								<div className={styles.muted}>{t("ownerLabel")}</div>
								<div>{restricted ? t("restrictedOwner") : selectedCard.owner}</div>
							</div>
							<div>
								<div className={styles.muted}>{t("sourceLabel")}</div>
								<div>{selectedCard.source === "event_center" ? t("sourceEventCenter") : t("sourceManual")}</div>
							</div>
							{selectedCard.repoId ? (
								<div>
									<div className={styles.muted}>{t("repoLabel")}</div>
									<div>{selectedCard.repoId}</div>
								</div>
							) : null}
							{safeSourceLink !== undefined ? (
								<div>
									<div className={styles.muted}>{t("linkLabel")}</div>
									<a
										className={styles.sourceLink}
										data-kanban-source-link=""
										href={safeSourceLink}
										rel="noopener noreferrer"
										target="_blank"
									>
										{safeSourceLink}
									</a>
								</div>
							) : null}
						</div>

						{selectedCard.manualOverride ? <div className={styles.muted}>{t("manualOverrideNote")}</div> : null}

						{selectedCard.goalSummary === undefined ? null : (
							<GoalSummaryBox
								canReadSession={!restricted}
								onOpenSession={openSession}
								summary={selectedCard.goalSummary}
							/>
						)}

						{selectedCard.criteria ? (
							<div>
								<div className={styles.muted}>{t("criteriaLabel")}</div>
								<div>{selectedCard.criteria}</div>
							</div>
						) : null}

						<div>
							<div
								className={styles.muted}
							>{`${t("evidenceHeading")} (${restricted ? 0 : selectedCard.evidence.length})`}</div>
							{restricted || selectedCard.evidence.length === 0 ? (
								<div className={styles.muted}>{t("evidenceEmpty")}</div>
							) : (
								<ul className={styles.activityList}>
									{selectedCard.evidence.map((item) => (
										<li key={item.id}>
											{item.label} {item.stale ? `(${t("evidenceStale")})` : ""}
										</li>
									))}
								</ul>
							)}
						</div>

						<div>
							<div className={styles.muted}>{`${t("activityHeading")} (${selectedCard.activities.length})`}</div>
							<ul className={styles.activityList}>
								{selectedCard.activities.map((entry) => (
									<li key={entry.id}>{`${entry.actor}: ${entry.text}`}</li>
								))}
							</ul>
						</div>

						<div>
							<div
								className={styles.muted}
							>{`${t("approvalHistoryHeading")} (${selectedApprovals.length})`}</div>
							{selectedApprovals.length === 0 ? (
								<div className={styles.muted}>{t("approvalHistoryEmpty")}</div>
							) : (
								<ul className={styles.activityList} data-kanban-approval-history="">
									{selectedApprovals.map((apr) => (
										<li className={styles.approvalHistoryRow} key={apr.id}>
											<span>{`${approvalActionText(apr.action)} · ${approvalStatusText(apr.status)} · ${apr.paramDigest}`}</span>
											{apr.reason ? <span className={styles.muted}>{apr.reason}</span> : null}
										</li>
									))}
								</ul>
							)}
						</div>

						{approvalOpen && onRequestApproval !== undefined ? (
							<div className={styles.approvalInlineForm} data-kanban-request-approval-form="">
								<label className={styles.field}>
									<span>{t("approvalFormAction")}</span>
									<select
										className={styles.select}
										onChange={(e) => setApprovalAction(e.currentTarget.value as ApprovalRecord["action"])}
										value={approvalAction}
									>
										<option value="accept">{t("approvalActionAccept")}</option>
										<option value="transition_done">{t("approvalActionTransitionDone")}</option>
										<option value="high_risk">{t("approvalActionHighRisk")}</option>
									</select>
								</label>
								<label className={styles.field}>
									<span>{t("approvalFormPlan")}</span>
									<TextArea
										data-kanban-approval-plan=""
										onChange={(e) => setApprovalPlan(e.currentTarget.value)}
										value={approvalPlan}
									/>
								</label>
								<label className={styles.field}>
									<span>{t("approvalFormRisk")}</span>
									<TextArea
										data-kanban-approval-risk=""
										onChange={(e) => setApprovalRisk(e.currentTarget.value)}
										value={approvalRisk}
									/>
								</label>
								<label className={styles.field}>
									<span>{t("approvalFormAlternative")}</span>
									<Input onChange={(e) => setApprovalAlt(e.currentTarget.value)} value={approvalAlt} />
								</label>
								<label className={styles.field}>
									<span>{t("approvalFormRecommendation")}</span>
									<Input onChange={(e) => setApprovalRec(e.currentTarget.value)} value={approvalRec} />
								</label>
								<div className={styles.approvalActions}>
									<Button
										density="compact"
										hierarchy="secondary"
										onClick={() => setApprovalOpen(false)}
										type="button"
									>
										{t("cancel")}
									</Button>
									<Button
										density="compact"
										disabled={!approvalPlan.trim() || !approvalRisk.trim()}
										hierarchy="primary"
										onClick={() =>
											void run(async () => {
												await onRequestApproval({
													cardId: selectedCard.id,
													action: approvalAction,
													plan: approvalPlan.trim(),
													risk: approvalRisk.trim(),
													alternative: approvalAlt.trim(),
													recommendation: approvalRec.trim(),
												});
												setApprovalOpen(false);
												setApprovalPlan("");
												setApprovalRisk("");
												setApprovalAlt("");
												setApprovalRec("");
											})
										}
										type="button"
									>
										{t("approvalFormSubmit")}
									</Button>
								</div>
							</div>
						) : null}

						<div className={styles.goalLinks}>
							{selectedCard.archived !== undefined ? (
								<Button
									disabled={readOnly || !onRestore}
									hierarchy="primary"
									onClick={() => onRestore && void run(() => onRestore({ cardId: selectedCard.id }))}
									type="button"
								>
									{t("restoreCard")}
								</Button>
							) : (
								<>
									{onDispatch !== undefined ? (
										<Button
											data-kanban-dispatch-btn=""
											disabled={readOnly || dispatchDisabledReason !== undefined}
											hierarchy="secondary"
											onClick={() =>
												void run(() =>
													onDispatch({ cardId: selectedCard.id, expectedVersion: selectedCard.version }),
												)
											}
											title={dispatchDisabledReason}
											type="button"
										>
											{t("dispatchCard")}
										</Button>
									) : null}
									{onRequestApproval !== undefined && !approvalOpen ? (
										<Button
											data-kanban-request-approval-btn=""
											disabled={readOnly}
											hierarchy="secondary"
											onClick={() => setApprovalOpen(true)}
											type="button"
										>
											{t("requestApproval")}
										</Button>
									) : null}
									{selectedCard.stage === "review" &&
									!selectedCard.flags.awaitingApproval &&
									!selectedCard.flags.syncError ? (
										<>
											<Button
												disabled={readOnly || !onAccept}
												hierarchy="primary"
												onClick={() =>
													onAccept &&
													void run(() =>
														onAccept({ cardId: selectedCard.id, expectedVersion: selectedCard.version }),
													)
												}
												type="button"
											>
												{t("acceptCard")}
											</Button>
											<Button
												disabled={readOnly || !onReturn}
												hierarchy="secondary"
												onClick={() =>
													onReturn &&
													void run(() =>
														onReturn({
															cardId: selectedCard.id,
															expectedVersion: selectedCard.version,
															reason: "Returned for more evidence",
														}),
													)
												}
												type="button"
											>
												{t("returnCard")}
											</Button>
										</>
									) : null}
									<Button
										disabled={
											readOnly || !onArchive || archiveBlockOf(selectedCard, board.approvals) !== undefined
										}
										hierarchy="secondary"
										onClick={() =>
											onArchive &&
											void run(async () => {
												await onArchive({ cardId: selectedCard.id });
												setSelectedId(null);
											})
										}
										type="button"
									>
										{t("archiveCard")}
									</Button>
								</>
							)}
							<Button
								disabled={readOnly || !onDelete || archiveBlockOf(selectedCard, board.approvals) !== undefined}
								hierarchy="tertiary"
								onClick={() => setDeleteTargetId(selectedCard.id)}
								type="button"
							>
								{t("deleteCard")}
							</Button>
						</div>
						{selectedCard.archived === undefined &&
						onDispatch !== undefined &&
						dispatchDisabledReason !== undefined ? (
							<div className={styles.muted} data-kanban-dispatch-reason="">
								{dispatchDisabledReason}
							</div>
						) : null}
					</div>
				</KanbanModal>
			)}

			{/* New Card Modal */}
			<KanbanModal onOpenChange={setCreating} open={creating} title={t("createCardTitle")}>
				<div className={styles.drawerBody}>
					<label className={styles.field}>
						<span>{t("cardTitleLabel")}</span>
						<Input
							data-kanban-new-title=""
							onChange={(event) => setNewTitle(event.currentTarget.value)}
							value={newTitle}
						/>
					</label>
					<label className={styles.field}>
						<span>{t("projectLabel")}</span>
						<select
							className={styles.select}
							onChange={(e) => setNewProject(e.currentTarget.value)}
							value={newProject}
						>
							<option value="">{t("unassigned")}</option>
							{projectList.map((p) => (
								<option key={p.projectId} value={p.projectId}>
									{p.label}
								</option>
							))}
						</select>
					</label>
					<label className={styles.field}>
						<span>{t("priorityLabel")}</span>
						<select
							className={styles.select}
							onChange={(e) => setNewPriority(e.currentTarget.value as KanbanPriority)}
							value={newPriority}
						>
							<option value="high">{t("priorityHigh")}</option>
							<option value="normal">{t("priorityNormal")}</option>
							<option value="low">{t("priorityLow")}</option>
						</select>
					</label>
					<label className={styles.field}>
						<span>{t("criteriaLabel")}</span>
						<TextArea onChange={(event) => setNewCriteria(event.currentTarget.value)} value={newCriteria} />
					</label>
					<div className={styles.approvalActions}>
						<Button hierarchy="secondary" onClick={() => setCreating(false)} type="button">
							{t("cancel")}
						</Button>
						<Button disabled={newTitle.trim() === ""} hierarchy="primary" onClick={submitCreate} type="button">
							{t("createSubmit")}
						</Button>
					</div>
				</div>
			</KanbanModal>

			{/* Delete Confirm Modal */}
			<KanbanModal
				onOpenChange={(open) => {
					if (!open) setDeleteTargetId(null);
				}}
				open={deleteCard !== undefined}
				title={t("deleteConfirmTitle")}
			>
				<div className={styles.drawerBody}>
					<div>{t("deleteConfirmBody")}</div>
					<div className={styles.approvalActions}>
						<Button hierarchy="secondary" onClick={() => setDeleteTargetId(null)} type="button">
							{t("cancel")}
						</Button>
						<Button
							hierarchy="primary"
							onClick={() => {
								if (!deleteCard || !onDelete) return;
								void run(async () => {
									await onDelete({ cardId: deleteCard.id });
									if (selectedId === deleteCard.id) setSelectedId(null);
									setDeleteTargetId(null);
								});
							}}
							type="button"
						>
							{t("deleteConfirmAction")}
						</Button>
					</div>
				</div>
			</KanbanModal>
		</div>
	);
}

function KanbanLane({
	stage,
	count,
	children,
}: {
	readonly stage: KanbanStage;
	readonly count: number;
	readonly children: React.ReactNode;
}) {
	const { t } = useMessages(messages);
	const { isOver, setNodeRef } = useDroppable({ id: stage });
	return (
		<section
			className={isOver ? `${styles.lane} ${styles.laneOver}` : styles.lane}
			data-kanban-lane={stage}
			ref={setNodeRef}
		>
			<h2 className={styles.laneHead}>
				<span aria-hidden="true" className={styles.laneGlyph} data-stage={stage}>
					{STAGE_GLYPHS[stage]}
				</span>
				<span>{stageLabel(stage, t)}</span>
				<span className={styles.laneCount}>{count}</span>
			</h2>
			{children}
		</section>
	);
}

function KanbanCardTile({
	board,
	card,
	laneCards,
	laneIndex,
	selected,
	restricted,
	batchMode,
	batchChecked,
	onOpen,
	onToggleBatch,
	onOpenSession,
	onMove,
}: {
	readonly board: BoardState;
	readonly card: KanbanCard;
	readonly laneCards: readonly KanbanCard[];
	readonly laneIndex: number;
	readonly selected: boolean;
	readonly restricted: boolean;
	readonly batchMode: boolean;
	readonly batchChecked: boolean;
	readonly onOpen: () => void;
	readonly onToggleBatch: () => void;
	readonly onOpenSession: (sessionId: SessionId) => void;
	readonly onMove?: (input: {
		readonly cardId: string;
		readonly expectedVersion: number;
		readonly stage?: KanbanStage;
		readonly order?: number;
	}) => void;
}) {
	const { t } = useMessages(messages);
	const { attributes, listeners, setNodeRef } = useDraggable({ id: card.id, disabled: batchMode });
	const badge = primaryBadgeOf(card, board, t);
	const stageIndex = KANBAN_STAGES.indexOf(card.stage);
	const prevStage = stageIndex > 0 ? KANBAN_STAGES[stageIndex - 1] : undefined;
	const nextStage = stageIndex < KANBAN_STAGES.length - 1 ? KANBAN_STAGES[stageIndex + 1] : undefined;

	const workerSession = !restricted ? card.workerSessionId : undefined;
	const projectLabel = card.projectId ? (board.bindings[card.projectId]?.label ?? card.projectId) : t("unassigned");
	const showProgress =
		!restricted && card.goalSummary !== undefined && (card.stage === "in_progress" || card.stage === "review");
	const isStaleSync = Boolean(card.flags.syncError || card.goalSummary?.syncError);

	return (
		<article
			className={[styles.card, card.priority === "high" ? styles.cardHigh : "", selected ? styles.cardSelected : ""]
				.filter(Boolean)
				.join(" ")}
			data-kanban-card={card.id}
			data-stage={card.stage}
			onClick={(event) => {
				if ((event.target as HTMLElement).closest("button,input,select,a") !== null) return;
				onOpen();
			}}
			ref={setNodeRef}
			{...attributes}
			{...listeners}
		>
			<div className={styles.cardTop}>
				<span className={styles.cardNumberWrap}>
					{batchMode ? <input checked={batchChecked} onChange={onToggleBatch} type="checkbox" /> : null}
					<span data-kanban-card-number="">{formatCardNumber(card.number)}</span>
				</span>
				<span style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", minInlineSize: 0 }}>
					{workerSession === undefined ? null : (
						<button
							className={styles.workerChip}
							data-kanban-worker-chip={workerSession}
							onClick={() => onOpenSession(workerSession)}
							title={t("openWorkerSession", workerSession)}
							type="button"
						>
							<SmartToyIcon aria-hidden="true" className={styles.workerIcon} />
							<span className={styles.workerName}>{workerSession}</span>
						</button>
					)}
					{card.stage === "done" ? <CheckIcon aria-label={t("stageDone")} className={styles.inlineIcon} /> : null}
				</span>
			</div>

			<button
				className={card.stage === "done" ? `${styles.cardTitle} ${styles.cardTitleDone}` : styles.cardTitle}
				onClick={onOpen}
				type="button"
			>
				{card.title}
			</button>

			{showProgress && card.goalSummary !== undefined ? (
				<ProgressLine stale={isStaleSync} summary={card.goalSummary} />
			) : null}

			<div className={styles.cardFoot}>
				<div className={styles.cardSignals}>
					<span className={styles.priorityDot} data-priority={card.priority} />
					{badge === undefined ? null : (
						<span
							className={[
								styles.badge,
								badge.tone === "warning" ? styles.badgeWarning : "",
								badge.tone === "negative" ? styles.badgeNegative : "",
							]
								.filter(Boolean)
								.join(" ")}
						>
							{badge.label}
						</span>
					)}
					<span className={styles.projectLabel}>{projectLabel}</span>
				</div>
				<span className={styles.cardStats}>{card.activities.length}</span>
				<div className={styles.cardActions}>
					<IconButton
						aria-label={t("movePrev")}
						density="compact"
						disabled={!onMove || prevStage === undefined}
						hierarchy="tertiary"
						onClick={() =>
							onMove &&
							prevStage !== undefined &&
							onMove({ cardId: card.id, expectedVersion: card.version, stage: prevStage })
						}
					>
						<ChevronLeftIcon />
					</IconButton>
					<IconButton
						aria-label={t("moveNext")}
						density="compact"
						disabled={!onMove || nextStage === undefined}
						hierarchy="tertiary"
						onClick={() =>
							onMove &&
							nextStage !== undefined &&
							onMove({ cardId: card.id, expectedVersion: card.version, stage: nextStage })
						}
					>
						<ChevronRightIcon />
					</IconButton>
					<IconButton
						aria-label={t("moveUp")}
						density="compact"
						disabled={!onMove || laneIndex <= 0}
						hierarchy="tertiary"
						onClick={() => {
							if (!onMove || laneIndex <= 0) return;
							const prev = laneCards[laneIndex - 1]!;
							onMove({ cardId: card.id, expectedVersion: card.version, order: prev.order - 10 });
						}}
					>
						<ArrowUpwardIcon />
					</IconButton>
					<IconButton
						aria-label={t("moveDown")}
						density="compact"
						disabled={!onMove || laneIndex >= laneCards.length - 1}
						hierarchy="tertiary"
						onClick={() => {
							if (!onMove || laneIndex >= laneCards.length - 1) return;
							const next = laneCards[laneIndex + 1]!;
							onMove({ cardId: card.id, expectedVersion: card.version, order: next.order + 10 });
						}}
					>
						<ArrowDownwardIcon />
					</IconButton>
				</div>
			</div>
		</article>
	);
}

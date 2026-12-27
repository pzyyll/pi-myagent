// The session's Tasks pane: one active plan read through `TasksBoard`'s live snapshot, with the header's unified
// progress (summary row and full-width segmented bar) above the view tabs, the local view choice (Timeline by
// default), filters behind a compact toolbar and popover, folded nodes, the three views, the detail drawer and the
// plan settings in a secondary footer popover. All writes go through the shared `execute` command; filters never
// change the stored tree or the progress measure and never hide the header progress.

import { Button, IconButton, Input, SegmentedControl } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ErrorLine,
	HistoryIcon,
	MenuIcon,
	NotAvailable,
	Popover,
	SearchIcon,
	ViewColumn2Icon,
	plugin as webPlugin,
	useAction,
	useHeld,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef, useState } from "react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	type CommandId,
	type PlanCommand,
	STAGES,
	type TaskId,
	type TaskTree,
	TasksBoard,
	type TasksSnapshot,
	type TreeId,
} from "../contract.ts";
import { measureTree } from "../domain/progress.ts";
import { pendingReviewCount } from "../domain/task.ts";
import { messages } from "../messages.ts";
import { useGoalControl } from "./GoalControl.tsx";
import { Kanban } from "./Kanban.tsx";
import { PlanControl } from "./PlanControl.tsx";
import { PlanPicker } from "./PlanPicker.tsx";
import { List } from "./List.tsx";
import {
	type BoardPlain,
	type TaskFilter,
	filterEvents,
	filterTasks,
	formatElapsed,
	NO_FILTER,
	ownersOf,
	priorityLabel,
	stageLabel,
	taskNumbers,
	numberText,
} from "./projection.ts";
import { ProgressBar } from "./ProgressBar.tsx";
import { SelectMenu } from "./SelectMenu.tsx";
import { TaskDetails } from "./TaskDetails.tsx";
import { TasksEmpty } from "./TasksEmpty.tsx";
import { Timeline } from "./Timeline.tsx";
import styles from "./tasks.module.css";

const tasksWeb = webPlugin("myroam.tasks");

/** The side pane's token: the address names it (`~side/myroam.tasks.pane`). */
export const TasksPane = tasksWeb.sidePart<undefined>("pane");

type View = "timeline" | "kanban" | "list";

/** The session view: holds the board and renders the task panel for the session. */
export function TasksPanel({ session }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const hold = useHeld(TasksBoard, { session }, ["snapshot"]);
	if (hold.kind === "loading")
		return (
			<div className={styles.panel} data-tasks-loading="" data-tasks-panel="">
				<div className={styles.emptyPanel}>
					<TasksEmpty title={t("loading")} />
				</div>
			</div>
		);
	if (hold.kind === "unavailable")
		return (
			<div className={styles.panel} data-tasks-panel="">
				<NotAvailable />
			</div>
		);
	if (hold.kind === "failed")
		return (
			<div className={styles.panel} data-tasks-error="" data-tasks-panel="">
				<ErrorLine text={hold.error} />
			</div>
		);
	return <Panel key={session} plain={hold.held.plain} snapshot={hold.held.data.snapshot} />;
}

function Panel({ plain, snapshot }: { readonly plain: BoardPlain; readonly snapshot: TasksSnapshot }) {
	const { t } = useMessages(messages);
	const [view, setView] = useState<View>("timeline");
	const [timelineMode, setTimelineMode] = useState<"tree" | "activity">("tree");
	const [search, setSearch] = useState("");
	const [stage, setStage] = useState<TaskFilter["stage"]>("all");
	const [owner, setOwner] = useState("");
	const [priority, setPriority] = useState<TaskFilter["priority"]>("");
	const [folded, setFolded] = useState<ReadonlySet<TaskId>>(() => new Set());
	const [detail, setDetail] = useState<
		{ readonly kind: "new" } | { readonly kind: "task"; readonly id: TaskId } | null
	>(null);
	const [staleMinutes, setStaleMinutes] = useState(30);
	const [now, setNow] = useState(() => Date.now());
	const [selectedTask, setSelectedTask] = useState<TaskId | null>(null);
	const filtersPopup = usePopup();
	const controlAction = useAction(plain);

	// Plan navigation: the panel follows the live active plan by default and keeps a viewed history id locally.
	const [selectedPlanId, setSelectedPlanId] = useState<TreeId | null>(null);
	const targetId = selectedPlanId ?? snapshot.active;
	const isActiveView = targetId === snapshot.active;
	const [historyState, setHistoryState] = useState<
		{ readonly id: TreeId; readonly loading: boolean; readonly tree?: TaskTree; readonly error?: string } | undefined
	>(undefined);
	const [historyReload, setHistoryReload] = useState(0);
	const historySeq = useRef(0);
	const readTreeAction = useAction(plain);
	const readTreeOverlap = useRef(readTreeAction.overlap);
	readTreeOverlap.current = readTreeAction.overlap;
	const plainRef = useRef(plain);
	plainRef.current = plain;
	const snapshotRef = useRef(snapshot);
	snapshotRef.current = snapshot;
	const [confirmPlan, setConfirmPlan] = useState<
		| { readonly kind: "create"; readonly title: string }
		| { readonly kind: "activate"; readonly id: TreeId; readonly title: string }
		| null
	>(null);
	const [planError, setPlanError] = useState<string | undefined>(undefined);
	const planAction = useAction(plain);
	const goalExecution = useGoalControl({ plain, snapshot, activeView: isActiveView });

	useEffect(() => {
		if (isActiveView) {
			historySeq.current++;
			setHistoryState(undefined);
			return;
		}
		const seq = ++historySeq.current;
		setHistoryState({ id: targetId, loading: true });
		void readTreeOverlap
			.current((ctx) => plainRef.current.readTree({ tree: targetId }, ctx))
			.then((result) => {
				if (seq !== historySeq.current) return;
				if (result.kind === "done") {
					setHistoryState({ id: targetId, loading: false, tree: result.value as TaskTree });
				} else {
					setHistoryState({
						id: targetId,
						loading: false,
						error: result.kind === "failed" ? result.error : t("planHistoryError"),
					});
				}
			});
		return () => {
			if (historySeq.current === seq) historySeq.current++;
		};
	}, [targetId, snapshot.active, historyReload]);

	useEffect(() => {
		setSelectedTask(null);
		setDetail(null);
		setFolded(new Set());
		setSearch("");
		setStage("all");
		setOwner("");
		setPriority("");
	}, [targetId]);

	const viewedSummary = snapshot.trees.find((row) => row.id === targetId);
	const history = historyState?.id === targetId ? historyState : undefined;
	const historyReady = !isActiveView && history !== undefined && !history.loading && history.tree !== undefined;
	const tree = isActiveView ? snapshot.tree : historyReady ? history!.tree! : undefined;
	const viewedTitle = tree?.title ?? viewedSummary?.title ?? "";
	const activeTitle = snapshot.tree.title || snapshot.trees.find((row) => row.id === snapshot.active)?.title || "";
	const activeHasUnfinishedWork = snapshot.tree.tasks.some((task) => !task.archived && task.stage !== "done");
	const historyLoading = !isActiveView && tree === undefined && history?.error === undefined;
	const historyError = !isActiveView && tree === undefined ? history?.error : undefined;

	useEffect(() => {
		setNow(Date.now());
	}, [tree?.revision, targetId]);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);

	const runPlan = async (command: PlanCommand, onSuccess: () => void): Promise<void> => {
		setPlanError(undefined);
		const result = await planAction.run((ctx) => plainRef.current.plan({ command }, ctx));
		if (result.kind === "done") {
			setConfirmPlan(null);
			onSuccess();
		} else if (result.kind === "failed") {
			setConfirmPlan(null);
			setPlanError(result.error);
		}
	};

	const runPlanCreate = (title: string) =>
		runPlan(
			{
				kind: "plan-create",
				commandId: uuidv7() as CommandId,
				expectedBoardRevision: snapshotRef.current.boardRevision,
				title,
			},
			() => setSelectedPlanId(null),
		);

	const runPlanActivate = (id: TreeId) =>
		runPlan(
			{
				kind: "plan-activate",
				commandId: uuidv7() as CommandId,
				expectedBoardRevision: snapshotRef.current.boardRevision,
				tree: id,
			},
			() => setSelectedPlanId(null),
		);

	const requestCreate = (title: string) => {
		const trimmed = title.trim();
		if (trimmed === "") return;
		setPlanError(undefined);
		if (activeHasUnfinishedWork) {
			setConfirmPlan({ kind: "create", title: trimmed });
			return;
		}
		void runPlanCreate(trimmed);
	};

	const requestActivate = (id: TreeId, title: string) => {
		if (id === snapshot.active) {
			setSelectedPlanId(null);
			return;
		}
		setPlanError(undefined);
		if (activeHasUnfinishedWork) {
			setConfirmPlan({ kind: "activate", id, title });
			return;
		}
		void runPlanActivate(id);
	};

	const refreshPlanView = () => {
		setPlanError(undefined);
		setHistoryReload((value) => value + 1);
	};

	const header = (
		<header className={styles.head}>
			<span aria-hidden="true" className={styles.logo} data-tasks-logo="">
				<span className={styles.logoBar} />
				<span className={styles.logoBar} />
				<span className={styles.logoBar} />
			</span>
			<h2 className={styles.title}>{t("brand")}</h2>
			<PlanPicker
				activeId={snapshot.active}
				currentTitle={viewedTitle}
				onBrowse={(id) => {
					setPlanError(undefined);
					setSelectedPlanId(id === snapshot.active ? null : id);
				}}
				onRequestCreate={requestCreate}
				onReturnActive={() => {
					setPlanError(undefined);
					setSelectedPlanId(null);
				}}
				plans={snapshot.trees}
				viewedId={targetId}
			/>
			<div className={styles.grow} />
			<div className={styles.headActions}>
				{goalExecution.controls}
				<Button
					className={styles.newTaskButton}
					data-tasks-new-task=""
					disabled={!isActiveView}
					hierarchy="primary"
					iconStart={<AddIcon aria-hidden="true" />}
					onClick={() => {
						setSelectedTask(null);
						setDetail({ kind: "new" });
					}}
					type="button"
				>
					{t("newTask")}
				</Button>
			</div>
		</header>
	);

	const historyBanner = isActiveView ? null : (
		<div className={styles.planHistoryBanner} data-tasks-history-banner="" role="status">
			<span className={styles.planHistoryText}>{t("planHistoryLabel")}</span>
			<div className={styles.planHistoryActions}>
				<Button
					data-plan-return-active=""
					density="compact"
					hierarchy="tertiary"
					onClick={() => {
						setPlanError(undefined);
						setSelectedPlanId(null);
					}}
					type="button"
				>
					{t("planReturnActive")}
				</Button>
				<Button
					className={styles.planConfirmAct}
					data-plan-make-active=""
					density="compact"
					disabled={planAction.pending}
					hierarchy="secondary"
					onClick={() => requestActivate(targetId, viewedTitle)}
					type="button"
				>
					{t("planMakeActive")}
				</Button>
			</div>
		</div>
	);

	const planErrorBanner =
		planError === undefined ? null : (
			<div className={styles.planError} data-plan-error="" role="alert">
				<div className={styles.planErrorText}>
					<ErrorLine text={planError} />
				</div>
				<Button
					data-plan-refresh=""
					density="compact"
					hierarchy="secondary"
					onClick={refreshPlanView}
					type="button"
				>
					{t("planRefresh")}
				</Button>
			</div>
		);

	const confirmTitle =
		confirmPlan === null
			? ""
			: confirmPlan.kind === "create"
				? t("planConfirmCreateTitle", confirmPlan.title)
				: t("planConfirmSwitchTitle", confirmPlan.title);
	const confirmText = confirmPlan === null ? "" : t("planConfirmSwitchText", activeTitle, confirmPlan.title);
	const confirmAct =
		confirmPlan === null ? "" : confirmPlan.kind === "create" ? t("planCreateSubmit") : t("planConfirmSwitchAct");
	const confirmBanner =
		confirmPlan === null ? null : (
			<div aria-label={confirmTitle} className={styles.planConfirm} data-plan-confirm="" role="alertdialog">
				<b className={styles.planConfirmTitle}>{confirmTitle}</b>
				<span className={styles.planConfirmText}>{confirmText}</span>
				<div className={styles.planConfirmActions}>
					<Button
						data-plan-keep-current=""
						density="compact"
						disabled={planAction.pending}
						hierarchy="tertiary"
						onClick={() => setConfirmPlan(null)}
						type="button"
					>
						{t("planKeepCurrent")}
					</Button>
					<Button
						className={styles.planConfirmAct}
						data-plan-confirm-act=""
						density="compact"
						disabled={planAction.pending}
						hierarchy="secondary"
						onClick={() => {
							if (confirmPlan.kind === "create") void runPlanCreate(confirmPlan.title);
							else void runPlanActivate(confirmPlan.id);
						}}
						type="button"
					>
						{confirmAct}
					</Button>
				</div>
			</div>
		);

	if (tree === undefined) {
		return (
			<div className={styles.panel} data-tasks-panel="">
				{header}
				{historyBanner}
				{planErrorBanner}
				{confirmBanner}
				<div
					className={styles.planHistoryState}
					data-tasks-history-error={historyError !== undefined ? "" : undefined}
					data-tasks-history-loading={historyLoading ? "" : undefined}
				>
					{historyError === undefined ? (
						<TasksEmpty title={t("planHistoryLoading")} />
					) : (
						<>
							<ErrorLine text={historyError} />
							<div className={styles.planHistoryActions}>
								<Button
									data-plan-retry=""
									density="compact"
									hierarchy="secondary"
									onClick={refreshPlanView}
									type="button"
								>
									{t("planRetry")}
								</Button>
							</div>
						</>
					)}
				</div>
			</div>
		);
	}

	const filter: TaskFilter = { ...NO_FILTER, search, stage, owner, priority };
	const numbers = taskNumbers(tree);
	const measure = measureTree(tree);
	const tasks = filterTasks(tree, filter);
	const events = filterEvents(tree, filter, numbers);
	const waiting = pendingReviewCount(tree.tasks);
	const activeCount = tree.tasks.filter(
		(task) => !task.archived && task.stage === "in_progress" && task.execution === "normal",
	).length;
	const owners = ownersOf(tree);
	const ownerChoices = owners.includes(owner) || owner === "" ? owners : [owner, ...owners];
	const filterOptions: { value: TaskFilter["stage"]; label: string }[] = [
		{ value: "all", label: t("filterAll") },
		{ value: "open", label: t("filterOpen") },
		...STAGES.map((value) => ({ value, label: stageLabel(value, t) })),
		{ value: "archived", label: t("filterArchived") },
	];
	const ownerOptions = [
		{ value: "", label: t("ownerAny") },
		...ownerChoices.map((name) => ({ value: name, label: name })),
	];
	const priorityOptions: { value: TaskFilter["priority"]; label: string }[] = [
		{ value: "", label: t("priorityAny") },
		...(["low", "normal", "high"] as const).map((value) => ({ value, label: priorityLabel(value, t) })),
	];
	const timelineOptions: { value: "tree" | "activity"; label: string }[] = [
		{ value: "tree", label: t("timelineTree") },
		{ value: "activity", label: t("timelineActivity") },
	];
	const staleOptions = ([0, 15, 30, 60] as const).map((value) => ({
		value: String(value),
		label: value === 0 ? t("staleOff") : t("staleInterval", value),
	}));
	const staleTasks =
		staleMinutes > 0
			? tree.tasks
					.filter(
						(task) =>
							!task.archived &&
							task.stage === "in_progress" &&
							task.execution === "normal" &&
							now - task.updatedAt >= staleMinutes * 60_000,
					)
					.map((task) => ({
						task,
						minutes: Math.floor(Math.max(0, now - task.updatedAt) / 60_000),
					}))
			: [];
	const openTask = (id: TaskId) => {
		setSelectedTask(id);
		setDetail({ kind: "task", id });
	};
	const activeFilterCount = (stage !== "all" ? 1 : 0) + (owner !== "" ? 1 : 0) + (priority !== "" ? 1 : 0);
	const clearFilters = () => {
		setStage("all");
		setOwner("");
		setPriority("");
	};

	const pendingTreeRequest = isActiveView
		? tree.controlRequests.find((request) => request.status === "pending" && request.scope.task === undefined)
		: undefined;
	const hasActive = activeCount > 0;
	const hasPaused = tree.tasks.some((task) => !task.archived && task.execution === "paused");
	const requestTreeControl = async (action: "pause" | "resume") => {
		const command = {
			kind: "request-control",
			commandId: uuidv7() as CommandId,
			tree: tree.id,
			expectedRevision: tree.revision,
			action,
		} as Command;
		await controlAction.run((ctx) => plain.execute({ command }, ctx));
	};
	const actionError = controlAction.error;
	const planControlAction: "pause" | "resume" = pendingTreeRequest?.action ?? (hasPaused ? "resume" : "pause");
	const planControl =
		!isActiveView || (pendingTreeRequest === undefined && !hasActive && !hasPaused) ? undefined : (
			<PlanControl
				action={planControlAction}
				busy={controlAction.pending}
				onRequest={(action) => void requestTreeControl(action)}
				pending={pendingTreeRequest !== undefined}
			/>
		);
	const detailTask = detail?.kind === "task" ? tree.tasks.find((task) => task.id === detail.id) : null;
	const showingDetail = detail !== null && detailTask !== undefined;
	if (showingDetail) {
		return (
			<div className={`${styles.panel} ${styles.panelDetail}`} data-tasks-panel="">
				<TaskDetails
					key={detail.kind === "new" ? "new" : detail.id}
					measure={measure}
					numbers={numbers}
					onClose={() => setDetail(null)}
					plain={plain}
					readOnly={!isActiveView}
					task={detailTask}
					tree={tree}
				/>
			</div>
		);
	}
	const summary =
		view === "timeline"
			? timelineMode === "tree"
				? t("treeLegend")
				: t("eventsSummary", events.length)
			: t("tasksSummary", tasks.length, activeCount);

	return (
		<div className={styles.panel} data-tasks-panel="">
			{header}
			<ProgressBar control={planControl} measure={measure} waiting={waiting} />
			{goalExecution.notice}
			{historyBanner}
			{planErrorBanner}
			{confirmBanner}
			<div className={styles.tools} data-tasks-toolbar="">
				<SegmentedControl.Root<View>
					aria-label={t("viewsLabel")}
					className={styles.viewTabs}
					density="compact"
					onValueChange={([next]) => {
						if (next !== undefined) setView(next);
					}}
					value={[view]}
				>
					<SegmentedControl.Item value="timeline">
						<span className={styles.tabLabel}>
							<span aria-hidden="true" className={styles.tabIcon}>
								<HistoryIcon />
							</span>
							{t("viewTimeline")}
						</span>
					</SegmentedControl.Item>
					<SegmentedControl.Item value="list">
						<span className={styles.tabLabel}>
							<span aria-hidden="true" className={styles.tabIcon}>
								<MenuIcon />
							</span>
							{t("viewList")}
						</span>
					</SegmentedControl.Item>
					<SegmentedControl.Item value="kanban">
						<span className={styles.tabLabel}>
							<span aria-hidden="true" className={styles.tabIcon}>
								<ViewColumn2Icon />
							</span>
							{t("viewKanban")}
						</span>
					</SegmentedControl.Item>
				</SegmentedControl.Root>
				<div className={styles.toolbarEnd}>
					<div className={styles.searchWrap}>
						<SearchIcon aria-hidden="true" className={styles.searchIcon} />
						<Input
							aria-label={t("searchLabel")}
							className={styles.search}
							onChange={(event) => setSearch(event.currentTarget.value)}
							placeholder={t("searchPlaceholder")}
							value={search}
						/>
					</div>
					{view === "timeline" ? (
						<SelectMenu
							className={styles.toolSelect}
							label={t("timelineViewLabel")}
							onChange={setTimelineMode}
							options={timelineOptions}
							value={timelineMode}
						/>
					) : (
						<SelectMenu
							className={styles.toolSelect}
							label={t("filterLabel")}
							onChange={setStage}
							options={filterOptions}
							value={stage}
						/>
					)}
					<Popover.Root popup={filtersPopup}>
						<Popover.Trigger
							render={
								<IconButton
									aria-label={t("filtersButton")}
									className={
										activeFilterCount > 0
											? `${styles.filterButton} ${styles.filterButtonActive}`
											: styles.filterButton
									}
									data-filters-active={activeFilterCount}
									data-tasks-filters-trigger=""
									density="compact"
									hierarchy="tertiary"
									title={t("filtersButton")}
								/>
							}
						>
							<svg
								aria-hidden="true"
								className={styles.filterIcon}
								fill="none"
								focusable="false"
								viewBox="0 0 16 16"
							>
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
								<Popover.Popup
									aria-label={t("filtersButton")}
									className={`${styles.popup} ${styles.filterPopup}`}
									data-tasks-filters-popup=""
								>
									<b className={styles.popupTitle}>{t("filtersButton")}</b>
									<label className={styles.popupField}>
										<span>{t("stageFilterLabel")}</span>
										<SelectMenu
											className={styles.popupSelect}
											label={t("stageFilterLabel")}
											onChange={setStage}
											options={filterOptions}
											value={stage}
										/>
									</label>
									<label className={styles.popupField}>
										<span>{t("ownerFilterLabel")}</span>
										<SelectMenu
											className={styles.popupSelect}
											label={t("ownerFilterLabel")}
											onChange={setOwner}
											options={ownerOptions}
											value={owner}
										/>
									</label>
									<label className={styles.popupField}>
										<span>{t("priorityLabel")}</span>
										<SelectMenu
											className={styles.popupSelect}
											label={t("priorityLabel")}
											onChange={setPriority}
											options={priorityOptions}
											value={priority}
										/>
									</label>
									{activeFilterCount > 0 ? (
										<Button
											className={styles.clearFilters}
											density="compact"
											hierarchy="tertiary"
											onClick={() => {
												clearFilters();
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
				</div>
			</div>
			{staleTasks.length === 0 ? null : (
				<div className={styles.alerts} data-tasks-alerts="" role="status">
					{staleTasks.map(({ task, minutes }) => (
						<Button
							className={styles.alertButton}
							data-tasks-alert={task.id}
							density="compact"
							hierarchy="tertiary"
							key={task.id}
							onClick={() => openTask(task.id)}
							type="button"
						>
							<HistoryIcon aria-hidden="true" className={styles.inlineIcon} />
							<span className={styles.alertText}>
								{t("staleTask", numberText(numbers.get(task.id) ?? 0), task.title, formatElapsed(minutes, t))}
							</span>
							<span className={styles.alertCta}>{t("staleViewAction")}</span>
						</Button>
					))}
				</div>
			)}
			{actionError === undefined ? null : (
				<div className={styles.actionError}>
					<ErrorLine text={actionError} />
				</div>
			)}
			<div className={styles.content}>
				{tree.tasks.length === 0 ? (
					<div className={styles.emptyPanel}>
						<TasksEmpty hint={t("emptyHint")} marker="empty" title={t("emptyTitle")} />
					</div>
				) : view !== "timeline" && tasks.length === 0 ? (
					<div className={styles.emptyPanel}>
						<TasksEmpty marker="none" title={t("noMatches")} />
					</div>
				) : view === "timeline" ? (
					<Timeline
						events={events}
						folded={folded}
						measure={measure}
						mode={timelineMode}
						numbers={numbers}
						onOpen={openTask}
						setFolded={setFolded}
						tasks={tasks}
						tree={tree}
					/>
				) : view === "kanban" ? (
					<Kanban
						numbers={numbers}
						readOnly={!isActiveView}
						onOpen={openTask}
						onSelect={setSelectedTask}
						plain={plain}
						selected={selectedTask}
						tasks={tasks}
						tree={tree}
					/>
				) : (
					<List numbers={numbers} onOpen={openTask} tasks={tasks} />
				)}
			</div>
			<footer className={styles.footer} data-tasks-settings="">
				{view === "timeline" && timelineMode === "tree" ? (
					<span aria-label={summary} className={styles.footerLegend} data-tasks-summary="">
						{(
							[
								["done", t("stageDone")],
								["in_progress", t("stageInProgress")],
								["review", t("stageReview")],
								["todo", t("stageTodo")],
							] as const
						).map(([stageKey, label]) => (
							<span className={styles.legendItem} key={stageKey}>
								<span aria-hidden="true" className={styles.statusDot} data-stage={stageKey} />
								<span>{label}</span>
							</span>
						))}
					</span>
				) : (
					<span className={styles.footerSummary} data-tasks-summary="">
						{summary}
					</span>
				)}
				<span className={styles.footerStale} data-tasks-stale-select="">
					<SelectMenu
						className={styles.footerSelect}
						label={t("staleSelectLabel")}
						onChange={(next) => setStaleMinutes(Number(next))}
						options={staleOptions}
						value={String(staleMinutes)}
					/>
				</span>
			</footer>
		</div>
	);
}

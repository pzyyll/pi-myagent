// The session's Tasks pane: one active plan read through `TasksBoard`'s live snapshot, with the local view choice
// (Timeline by default), filters behind a compact toolbar and popover, folded nodes, the three views, the detail
// drawer and the plan settings in a secondary footer popover. All writes go through the shared `execute` command;
// filters never change the stored tree or the progress measure.

import { Button, IconButton, Input, SegmentedControl } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ErrorLine,
	HistoryIcon,
	MenuIcon,
	NotAvailable,
	Popover,
	SearchIcon,
	SettingsIcon,
	ViewColumn2Icon,
	plugin as webPlugin,
	useAction,
	useHeld,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	type CommandId,
	type PlanningMode,
	STAGES,
	type TaskId,
	TasksBoard,
	type TaskToolMode,
	type TasksSnapshot,
} from "../contract.ts";
import { measureTree } from "../domain/progress.ts";
import { messages } from "../messages.ts";
import { Kanban } from "./Kanban.tsx";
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
	const tree = snapshot.tree;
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
	const [intervalText, setIntervalText] = useState(String(tree.settings.reminderInterval));
	const [staleMinutes, setStaleMinutes] = useState(30);
	const [now, setNow] = useState(() => Date.now());
	const [selectedTask, setSelectedTask] = useState<TaskId | null>(null);
	const filtersPopup = usePopup();
	const settingsPopup = usePopup();
	useEffect(() => {
		setIntervalText(String(tree.settings.reminderInterval));
	}, [tree.settings.reminderInterval]);
	useEffect(() => {
		setNow(Date.now());
	}, [tree.revision]);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);

	const settingsAction = useAction(plain);
	const controlAction = useAction(plain);
	const filter: TaskFilter = { ...NO_FILTER, search, stage, owner, priority };
	const numbers = taskNumbers(tree);
	const measure = measureTree(tree);
	const tasks = filterTasks(tree, filter);
	const events = filterEvents(tree, filter, numbers);
	const waiting = tree.tasks.filter((task) => !task.archived && task.stage === "review").length;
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
	const planningOptions: { value: PlanningMode; label: string }[] = [
		{ value: "manual", label: t("planningManual") },
		{ value: "auto", label: t("planningAuto") },
		{ value: "always", label: t("planningAlways") },
	];
	const runModeOptions: { value: TaskToolMode; label: string }[] = [
		{ value: "direct", label: t("runModeDirect") },
		{ value: "codemode", label: t("runModeCodemode") },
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

	const applySettings = async (patch: {
		planning?: PlanningMode;
		reminderInterval?: number;
		toolMode?: TaskToolMode;
	}) => {
		const command = {
			kind: "settings",
			commandId: uuidv7() as CommandId,
			tree: tree.id,
			expectedRevision: tree.revision,
			...patch,
		} as Command;
		await settingsAction.run((ctx) => plain.execute({ command }, ctx));
	};

	const commitInterval = () => {
		const value = Number(intervalText.trim());
		if (!Number.isInteger(value) || value < 1 || value > 1000) {
			setIntervalText(String(tree.settings.reminderInterval));
			return;
		}
		if (value === tree.settings.reminderInterval) return;
		void applySettings({ reminderInterval: value });
	};

	const pendingTreeRequest = tree.controlRequests.find(
		(request) => request.status === "pending" && request.scope.task === undefined,
	);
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
	const actionError = settingsAction.error ?? controlAction.error;
	const detailTask = detail?.kind === "task" ? tree.tasks.find((task) => task.id === detail.id) : null;
	const showSummaryBar = !(view === "timeline" && timelineMode === "tree");
	const summary =
		view === "timeline"
			? timelineMode === "tree"
				? t("treeLegend")
				: t("eventsSummary", events.length)
			: t("tasksSummary", tasks.length, activeCount);

	return (
		<div className={styles.panel} data-tasks-panel="">
			<header className={styles.head}>
				<span aria-hidden="true" className={styles.logo} data-tasks-logo="">
					<span className={styles.logoBar} />
					<span className={styles.logoBar} />
					<span className={styles.logoBar} />
				</span>
				<h2 className={styles.title}>{t("brand")}</h2>
				<span className={styles.context} data-tasks-context="">
					{t("sessionContext")}
				</span>
				<div className={styles.grow} />
				<Button
					className={styles.newTaskButton}
					data-tasks-new-task=""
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
			</header>
			<ProgressBar measure={measure} showBar={showSummaryBar} waiting={waiting} />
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
					<SegmentedControl.Item value="kanban">
						<span className={styles.tabLabel}>
							<span aria-hidden="true" className={styles.tabIcon}>
								<ViewColumn2Icon />
							</span>
							{t("viewKanban")}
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
					<SegmentedControl.Item value="timeline">
						<span className={styles.tabLabel}>
							<span aria-hidden="true" className={styles.tabIcon}>
								<HistoryIcon />
							</span>
							{t("viewTimeline")}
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
				<Popover.Root popup={settingsPopup}>
					<Popover.Trigger
						render={
							<IconButton
								aria-label={t("settingsTitle")}
								className={styles.settingsButton}
								data-tasks-footer-settings=""
								density="compact"
								hierarchy="tertiary"
								title={t("settingsTitle")}
							/>
						}
					>
						<SettingsIcon aria-hidden="true" className={styles.inlineIcon} />
					</Popover.Trigger>
					<Popover.Portal>
						<Popover.Positioner align="start" sideOffset={6}>
							<Popover.Popup
								aria-label={t("settingsTitle")}
								className={`${styles.popup} ${styles.settingsPopup}`}
								data-tasks-settings-popup=""
							>
								<b className={styles.popupTitle}>{t("settingsTitle")}</b>
								<label className={styles.popupField}>
									<span>{t("planningLabel")}</span>
									<SelectMenu
										className={styles.popupSelect}
										label={t("planningLabel")}
										onChange={(next) => void applySettings({ planning: next })}
										options={planningOptions}
										value={tree.settings.planning}
									/>
								</label>
								<label className={styles.popupField}>
									<span>{t("reminderLabel")}</span>
									<Input
										aria-label={t("reminderLabel")}
										className={styles.interval}
										inputMode="numeric"
										onBlur={commitInterval}
										onChange={(event) => {
											setIntervalText(event.currentTarget.value);
										}}
										onKeyDown={(event) => {
											if (event.key === "Enter") commitInterval();
										}}
										value={intervalText}
									/>
								</label>
								<label className={styles.popupField} data-tasks-run-mode="">
									<span>{t("runModeLabel")}</span>
									<SelectMenu
										className={styles.popupSelect}
										label={t("runModeLabel")}
										onChange={(next) => void applySettings({ toolMode: next })}
										options={runModeOptions}
										value={tree.settings.toolMode}
									/>
								</label>
								<p className={styles.hint}>{t("runModeHint")}</p>
								<p className={styles.hint}>{t("planningHint")}</p>
								<div className={styles.popupDivider} />
								<section className={styles.planControl} data-tasks-plan-control="">
									{pendingTreeRequest === undefined ? (
										hasPaused ? (
											<Button
												density="compact"
												disabled={controlAction.pending}
												hierarchy="tertiary"
												onClick={() => void requestTreeControl("resume")}
												type="button"
											>
												{t("resumePlan")}
											</Button>
										) : hasActive ? (
											<Button
												density="compact"
												disabled={controlAction.pending}
												hierarchy="tertiary"
												onClick={() => void requestTreeControl("pause")}
												type="button"
											>
												{t("pausePlan")}
											</Button>
										) : null
									) : (
										<p
											className={styles.pendingRequest}
											data-control-pending={pendingTreeRequest.action}
											role="status"
										>
											{pendingTreeRequest.action === "pause" ? t("pausePending") : t("resumePending")}
										</p>
									)}
									<small className={styles.hint}>{t("pauseHint")}</small>
								</section>
							</Popover.Popup>
						</Popover.Positioner>
					</Popover.Portal>
				</Popover.Root>
				<div className={styles.grow} />
				<span className={styles.synced} data-tasks-synced="">
					<span aria-hidden="true" className={styles.syncedDot} />
					<span>{t("synced")}</span>
				</span>
			</footer>
			{detail === null || detailTask === undefined ? null : (
				<TaskDetails
					key={detail.kind === "new" ? "new" : detail.id}
					numbers={numbers}
					onClose={() => setDetail(null)}
					plain={plain}
					task={detailTask}
					tree={tree}
				/>
			)}
		</div>
	);
}

// The session's Tasks pane: one active plan read through `TasksBoard`'s live snapshot, with the local view choice
// (Timeline by default), filters, search and folded nodes, the three views, the detail drawer and the plan settings.
// All writes go through the shared `execute` command; filters never change the stored tree or the progress measure.

import { Button, Input, SegmentedControl } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	NotAvailable,
	plugin as webPlugin,
	useAction,
	useHeld,
	useMessages,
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
	type TasksSnapshot,
} from "../contract.ts";
import { measureTree } from "../domain/progress.ts";
import { pendingReviewCount } from "../domain/task.ts";
import { messages } from "../messages.ts";
import { Kanban } from "./Kanban.tsx";
import { List } from "./List.tsx";
import {
	type BoardPlain,
	type TaskFilter,
	filterEvents,
	filterTasks,
	NO_FILTER,
	ownersOf,
	priorityLabel,
	stageLabel,
	taskNumbers,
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
	const hold = useHeld(TasksBoard, { session }, ["snapshot"]);
	if (hold.kind === "loading") return null;
	if (hold.kind === "unavailable") return <NotAvailable />;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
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
	useEffect(() => {
		setIntervalText(String(tree.settings.reminderInterval));
	}, [tree.settings.reminderInterval]);

	const settingsAction = useAction(plain);
	const controlAction = useAction(plain);
	const filter: TaskFilter = { ...NO_FILTER, search, stage, owner, priority };
	const numbers = taskNumbers(tree);
	const measure = measureTree(tree);
	const tasks = filterTasks(tree, filter);
	const events = filterEvents(tree, filter, numbers);
	const pendingReviews = pendingReviewCount(tree.tasks);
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
	const openTask = (id: TaskId) => setDetail({ kind: "task", id });

	const applySettings = async (patch: { planning?: PlanningMode; reminderInterval?: number }) => {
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
	const hasActive = tree.tasks.some(
		(task) => !task.archived && task.stage === "in_progress" && task.execution === "normal",
	);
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
	const detailTask = detail?.kind === "task" ? (tree.tasks.find((task) => task.id === detail.id) ?? null) : undefined;

	return (
		<div className={styles.panel} data-tasks-panel="">
			<header className={styles.head}>
				<h2 className={styles.title}>{t("title")}</h2>
				<div className={styles.grow} />
				<Button density="compact" hierarchy="primary" onClick={() => setDetail({ kind: "new" })} type="button">
					{t("newTask")}
				</Button>
			</header>
			<ProgressBar measure={measure} />
			{pendingReviews > 0 ? (
				<p className={styles.pendingReviews} data-tasks-pending-reviews={pendingReviews}>
					{t("pendingReview", pendingReviews)}
				</p>
			) : null}
			<div className={styles.planControls}>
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
					<p className={styles.pendingRequest} data-control-pending={pendingTreeRequest.action} role="status">
						{pendingTreeRequest.action === "pause" ? t("pausePending") : t("resumePending")}
					</p>
				)}
				<div className={styles.grow} />
				<SegmentedControl.Root<View>
					aria-label={t("viewsLabel")}
					density="compact"
					onValueChange={([next]) => {
						if (next !== undefined) setView(next);
					}}
					value={[view]}
				>
					<SegmentedControl.Item value="timeline">{t("viewTimeline")}</SegmentedControl.Item>
					<SegmentedControl.Item value="kanban">{t("viewKanban")}</SegmentedControl.Item>
					<SegmentedControl.Item value="list">{t("viewList")}</SegmentedControl.Item>
				</SegmentedControl.Root>
			</div>
			{view === "timeline" ? (
				<SegmentedControl.Root<"tree" | "activity">
					aria-label={t("viewTimeline")}
					density="compact"
					onValueChange={([next]) => {
						if (next !== undefined) setTimelineMode(next);
					}}
					value={[timelineMode]}
				>
					<SegmentedControl.Item value="tree">{t("timelineTree")}</SegmentedControl.Item>
					<SegmentedControl.Item value="activity">{t("timelineActivity")}</SegmentedControl.Item>
				</SegmentedControl.Root>
			) : null}
			<div className={styles.tools}>
				<Input
					aria-label={t("searchLabel")}
					className={styles.search}
					onChange={(event) => setSearch(event.currentTarget.value)}
					placeholder={t("searchPlaceholder")}
					value={search}
				/>
				<SelectMenu label={t("filterLabel")} onChange={setStage} options={filterOptions} value={stage} />
				<SelectMenu label={t("ownerFilterLabel")} onChange={setOwner} options={ownerOptions} value={owner} />
				<SelectMenu label={t("priorityLabel")} onChange={setPriority} options={priorityOptions} value={priority} />
			</div>
			{actionError === undefined ? null : <ErrorLine text={actionError} />}
			<div className={styles.content}>
				{tree.tasks.length === 0 ? (
					<TasksEmpty hint={t("emptyHint")} marker="empty" title={t("emptyTitle")} />
				) : tasks.length === 0 && view !== "timeline" ? (
					<TasksEmpty marker="none" title={t("noMatches")} />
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
					<Kanban measure={measure} numbers={numbers} onOpen={openTask} plain={plain} tasks={tasks} tree={tree} />
				) : (
					<List measure={measure} numbers={numbers} onOpen={openTask} tasks={tasks} />
				)}
			</div>
			<footer className={styles.footer} data-tasks-settings="">
				<label className={styles.settingsField}>
					<span>{t("planningLabel")}</span>
					<SelectMenu
						label={t("planningLabel")}
						onChange={(next) => void applySettings({ planning: next })}
						options={planningOptions}
						value={tree.settings.planning}
					/>
				</label>
				<label className={styles.settingsField}>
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
				<small className={styles.hint}>{t("planningHint")}</small>
			</footer>
			{detail === null || detailTask === undefined ? null : (
				<TaskDetails
					key={detail.kind === "new" ? "new" : detail.id}
					numbers={numbers}
					onClose={() => setDetail(null)}
					plain={plain}
					task={detail.kind === "new" ? null : detailTask}
					tree={tree}
				/>
			)}
		</div>
	);
}

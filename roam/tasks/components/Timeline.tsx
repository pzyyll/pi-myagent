// The Timeline view: the task tree in a rounded surface card (each task's percent, dots joined by a connector and
// folding children) or the Activity log newest first, grouped by day. Filters only choose which tasks and events show.
// The plan's total progress lives in the pane header, never in the card.

import { Button, IconButton } from "@earendil-works/elanor-react";
import { ChevronRightIcon, ExpandMoreIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { MouseEvent } from "react";
import type { Task, TaskEvent, TaskId, TaskTree } from "../contract.ts";
import type { TreeMeasure } from "../domain/progress.ts";
import { messages } from "../messages.ts";
import { eventDetail, numberText, stageLabel } from "./projection.ts";
import { StageGlyph } from "./StageGlyph.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { TaskBadges } from "./TaskBadges.tsx";
import { TasksEmpty } from "./TasksEmpty.tsx";
import styles from "./tasks.module.css";

// MDI `expand-all` and `collapse-all` (Pictogrammers, Apache-2.0), inlined because the framework's web icon set
// does not export them to plugins.
const EXPAND_ALL_PATH =
	"M18 8H8v10H6V8a2 2 0 0 1 2-2h10zm-4-6H4a2 2 0 0 0-2 2v10h2V4h10zm8 10v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2m-2 3h-3v-3h-2v3h-3v2h3v3h2v-3h3z";
const COLLAPSE_ALL_PATH =
	"M14 4H4v10H2V4a2 2 0 0 1 2-2h10zm4 2H8a2 2 0 0 0-2 2v10h2V8h10zm4 6v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2m-2 3h-8v2h8z";

function FoldAllGlyph({ expanded }: { readonly expanded: boolean }) {
	return (
		<svg
			aria-hidden="true"
			fill="currentColor"
			focusable="false"
			viewBox="0 0 24 24"
			xmlns="http://www.w3.org/2000/svg"
		>
			<path d={expanded ? EXPAND_ALL_PATH : COLLAPSE_ALL_PATH} />
		</svg>
	);
}

export type TimelineProps = {
	readonly tree: TaskTree;
	/** The tasks after the panel's local filters. */
	readonly tasks: readonly Task[];
	/** The activity events after filters, newest first. */
	readonly events: readonly TaskEvent[];
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly measure: TreeMeasure;
	readonly mode: "tree" | "activity";
	readonly folded: ReadonlySet<TaskId>;
	readonly setFolded: (next: ReadonlySet<TaskId>) => void;
	readonly onOpen: (task: TaskId) => void;
};

/** The Timeline: task tree card or Activity. */
export function Timeline({ tree, tasks, events, numbers, measure, mode, folded, setFolded, onOpen }: TimelineProps) {
	const { t } = useMessages(messages);
	if (mode === "activity") return <Activity events={events} tree={tree} numbers={numbers} onOpen={onOpen} />;

	const ids = new Set(tasks.map((task) => task.id));
	const roots: (typeof tasks)[number][] = [];
	const children = new Map<TaskId, (typeof tasks)[number][]>();
	for (const task of tasks) {
		const parent = task.parentId !== null && ids.has(task.parentId) ? task.parentId : null;
		if (parent === null) roots.push(task);
		else {
			const list = children.get(parent) ?? [];
			list.push(task);
			children.set(parent, list);
		}
	}
	const byNumber = (a: (typeof tasks)[number], b: (typeof tasks)[number]) =>
		(numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0);
	roots.sort(byNumber);
	for (const list of children.values()) list.sort(byNumber);
	if (roots.length === 0) return <TasksEmpty marker="none" title={t("noMatches")} />;

	const expandable = tasks.filter((task) => task.steps.length > 0 || children.has(task.id)).map((task) => task.id);
	const allCollapsed = expandable.length > 0 && expandable.every((id) => folded.has(id));
	const toggle = (id: TaskId) => {
		const next = new Set(folded);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setFolded(next);
	};
	const toggleAll = () => setFolded(allCollapsed ? new Set() : new Set(expandable));

	const branch = (task: (typeof tasks)[number]) => {
		const subtasks = children.get(task.id) ?? [];
		const hasChildren = subtasks.length > 0;
		const hasDetails = hasChildren || task.steps.length > 0;
		const collapsed = folded.has(task.id);
		const percent = measure.nodes[task.id]?.percent ?? 0;
		const isWorking = !task.archived && task.stage === "in_progress" && task.execution === "normal";
		const allStepsCheckedUnfinished =
			task.stage !== "done" && task.steps.length > 0 && task.steps.every((step) => step.done);
		const foldFromRow = (event: MouseEvent<HTMLDivElement>) => {
			if (!hasDetails || !(event.target instanceof Element)) return;
			if (event.target.closest("[data-tasks-tree-dot], button, a, input, textarea, select") !== null) return;
			toggle(task.id);
		};
		return (
			<div className={styles.branch} data-tree-task={task.id} key={task.id}>
				<div className={styles.branchRow} data-tasks-tree-row="">
					<StatusDot task={task} />
					<div
						className={styles.branchTarget}
						data-expandable={hasDetails ? "" : undefined}
						data-tasks-tree-target=""
						data-working={isWorking ? "" : undefined}
						onClick={foldFromRow}
					>
						<div className={styles.branchTitleGroup}>
							<Button
								className={styles.branchTitle}
								density="compact"
								hierarchy="tertiary"
								onClick={() => onOpen(task.id)}
								type="button"
							>
								<span className={styles.branchText} data-tasks-tree-title="">
									{task.title}
								</span>
								<TaskBadges task={task} />
							</Button>
							{allStepsCheckedUnfinished ? (
								<span className={`${styles.badge} ${styles.badgeInfo}`} data-badge="stage-hint">
									{stageLabel(task.stage, t)}
								</span>
							) : null}
						</div>
						<span
							className={styles.ratio}
							data-tree-ratio=""
							title={allStepsCheckedUnfinished ? t("allStepsCheckedHint") : undefined}
						>
							{`${percent}%`}
						</span>
						{hasDetails ? (
							<IconButton
								aria-expanded={!collapsed}
								aria-label={`${t("collapseChildren")}: ${task.title}`}
								className={styles.foldButton}
								density="compact"
								hierarchy="tertiary"
								onClick={() => toggle(task.id)}
							>
								{collapsed ? <ChevronRightIcon /> : <ExpandMoreIcon />}
							</IconButton>
						) : null}
					</div>
				</div>
				{hasDetails && !collapsed ? (
					<div className={styles.branchChildren}>
						{task.steps.map((step) => (
							<div className={styles.stepLeaf} data-step-done={step.done} data-tree-step={step.id} key={step.id}>
								<span aria-hidden="true" className={styles.stepLeafMark}>
									{step.done ? "✓" : null}
								</span>
								<Button
									className={styles.stepLeafTarget}
									density="compact"
									hierarchy="tertiary"
									onClick={() => onOpen(task.id)}
									type="button"
								>
									<span className={styles.stepLeafText}>{step.title}</span>
								</Button>
							</div>
						))}
						{subtasks.map((child) => branch(child))}
					</div>
				) : null}
			</div>
		);
	};

	return (
		<div className={styles.treeCard} data-tasks-view="tree" data-tasks-tree-card="">
			<div className={styles.treeHead} data-tasks-tree-head="">
				<b className={styles.treeTitle}>{t("timelineTree")}</b>
				<div className={styles.grow} />
				{expandable.length > 0 ? (
					<IconButton
						aria-label={allCollapsed ? t("expandAll") : t("collapseAll")}
						className={styles.foldAll}
						density="compact"
						hierarchy="tertiary"
						onClick={toggleAll}
						title={allCollapsed ? t("expandAll") : t("collapseAll")}
					>
						<FoldAllGlyph expanded={allCollapsed} />
					</IconButton>
				) : null}
			</div>
			<div className={styles.tree}>{roots.map((task) => branch(task))}</div>
		</div>
	);
}

function Activity({
	events,
	tree,
	numbers,
	onOpen,
}: {
	readonly events: readonly TaskEvent[];
	readonly tree: TaskTree;
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly onOpen: (task: TaskId) => void;
}) {
	const { t } = useMessages(messages);
	if (events.length === 0) return <TasksEmpty marker="none" title={t("noMatches")} />;

	const groups: { readonly day: string; readonly events: TaskEvent[] }[] = [];
	for (const event of events) {
		const day = new Date(event.at).toLocaleDateString(undefined, {
			year: "numeric",
			month: "short",
			day: "numeric",
		});
		const last = groups.at(-1);
		if (last?.day === day) last.events.push(event);
		else groups.push({ day, events: [event] });
	}

	return (
		<div className={styles.activity} data-tasks-view="activity">
			{groups.map((group) => (
				<section className={styles.activityGroup} key={group.day}>
					<h3 className={styles.groupHead} data-event-day="">
						{group.day}
					</h3>
					<ol aria-label={t("timelineActivity")} className={styles.events}>
						{group.events.map((event) => {
							const task =
								event.task === undefined ? undefined : tree.tasks.find((row) => row.id === event.task);
							const detail = eventDetail(event, t);
							const common = {
								"data-event-kind": event.kind,
								"data-event-seq": event.seq,
							} as const;
							const body = (
								<>
									<time
										className={styles.eventTime}
										data-event-time=""
										dateTime={new Date(event.at).toISOString()}
									>
										{new Date(event.at).toLocaleTimeString(undefined, {
											hour: "2-digit",
											minute: "2-digit",
											hour12: false,
										})}
									</time>
									<StageGlyph marker="event" stage={event.to ?? task?.stage} />
									<div className={styles.eventBody}>
										<b className={styles.eventTitle} data-event-title="">
											{task?.title ?? t("settingsTitle")}
										</b>
										<small className={styles.eventDetail}>
											<span data-event-detail="">{detail}</span>
											<span className={styles.eventActor}>
												{" · "}
												<span data-event-actor="">{event.actor.name}</span>
											</span>
										</small>
									</div>
									{task === undefined ? null : (
										<span className={styles.eventNumber} data-event-number="">
											{numberText(numbers.get(task.id) ?? 0)}
										</span>
									)}
								</>
							);
							return (
								<li className={styles.eventItem} key={event.id}>
									{task === undefined ? (
										<div className={styles.eventRow} {...common}>
											{body}
										</div>
									) : (
										<Button
											className={styles.eventRow}
											density="compact"
											hierarchy="tertiary"
											onClick={() => onOpen(task.id)}
											type="button"
											{...common}
										>
											{body}
										</Button>
									)}
								</li>
							);
						})}
					</ol>
				</section>
			))}
		</div>
	);
}

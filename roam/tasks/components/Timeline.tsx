// The Timeline view: the task tree (recursive tasks and ordered siblings, folding children) or the Activity log
// (timestamped events, newest first). Trees keep each level's sibling order; filters only choose which tasks and
// events show.

import { Button, IconButton } from "@earendil-works/elanor-react";
import { ChevronRightIcon, ExpandMoreIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Task, TaskEvent, TaskId, TaskTree } from "../contract.ts";
import type { TreeMeasure } from "../domain/progress.ts";
import { messages } from "../messages.ts";
import { eventSummary, numberText } from "./projection.ts";
import { TaskBadges } from "./TaskBadges.tsx";
import { TasksEmpty } from "./TasksEmpty.tsx";
import styles from "./tasks.module.css";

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

/** The Timeline: task tree or Activity. */
export function Timeline({ tree, tasks, events, numbers, measure, mode, folded, setFolded, onOpen }: TimelineProps) {
	const { t } = useMessages(messages);
	if (mode === "activity") return <Activity events={events} tree={tree} numbers={numbers} />;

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
	const parents = [...children.keys()];
	const allCollapsed = parents.length > 0 && parents.every((id) => folded.has(id));
	const toggle = (id: TaskId) => {
		const next = new Set(folded);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setFolded(next);
	};
	const toggleAll = () => setFolded(allCollapsed ? new Set() : new Set(parents));

	const branch = (task: (typeof tasks)[number]) => {
		const subtasks = children.get(task.id) ?? [];
		const hasChildren = subtasks.length > 0;
		const collapsed = folded.has(task.id);
		const number = numbers.get(task.id) ?? 0;
		const percent = measure.nodes[task.id]?.percent ?? 0;
		return (
			<div
				className={hasChildren ? `${styles.branch} ${styles.branchNested}` : styles.branch}
				data-tree-task={task.id}
				key={task.id}
			>
				<div className={styles.branchRow}>
					<span className={styles.treeDot} data-stage={task.stage} title={t("stageInProgress")} />
					<Button
						className={styles.branchTitle}
						density="compact"
						hierarchy="tertiary"
						onClick={() => onOpen(task.id)}
						type="button"
					>
						<span className={styles.taskNumber}>{numberText(number)}</span> {task.title}
					</Button>
					<TaskBadges task={task} />
					<span className={styles.ratio} data-tree-ratio>
						{`${percent}%`}
					</span>
					{hasChildren ? (
						<IconButton
							aria-expanded={!collapsed}
							aria-label={`${t("collapseChildren")}: ${task.title}`}
							density="compact"
							hierarchy="tertiary"
							onClick={() => toggle(task.id)}
						>
							{collapsed ? <ChevronRightIcon /> : <ExpandMoreIcon />}
						</IconButton>
					) : null}
				</div>
				{hasChildren && !collapsed ? (
					<div className={styles.branchChildren}>{subtasks.map((child) => branch(child))}</div>
				) : null}
			</div>
		);
	};

	return (
		<div className={styles.timeline} data-tasks-view="tree">
			<div className={styles.treeHead}>
				<b>{t("timelineTree")}</b>
				<div className={styles.grow} />
				{parents.length > 0 ? (
					<Button density="compact" hierarchy="tertiary" onClick={toggleAll} type="button">
						{allCollapsed ? t("expandAll") : t("collapseAll")}
					</Button>
				) : null}
			</div>
			<div className={styles.tree}>
				{roots.length === 0 ? (
					<TasksEmpty marker="none" title={t("noMatches")} />
				) : (
					roots.map((task) => branch(task))
				)}
			</div>
		</div>
	);
}

function Activity({
	events,
	tree,
	numbers,
}: {
	readonly events: readonly TaskEvent[];
	readonly tree: TaskTree;
	readonly numbers: ReadonlyMap<TaskId, number>;
}) {
	const { t } = useMessages(messages);
	if (events.length === 0) return <TasksEmpty marker="none" title={t("noMatches")} />;
	return (
		<div className={styles.activity} data-tasks-view="activity">
			<div className={styles.treeHead}>
				<b>{t("timelineActivity")}</b>
				<span className={styles.laneCount}>{events.length}</span>
			</div>
			<ol aria-label={t("timelineActivity")} className={styles.events}>
				{events.map((event) => (
					<li className={styles.eventRow} data-event-kind={event.kind} data-event-seq={event.seq} key={event.id}>
						<time className={styles.eventTime} dateTime={new Date(event.at).toISOString()}>
							{new Date(event.at).toLocaleTimeString(undefined, {
								hour: "2-digit",
								minute: "2-digit",
								hour12: false,
							})}
						</time>
						<div className={styles.eventBody}>
							<p>{eventSummary(event, tree, numbers, t)}</p>
							<span className={styles.eventActor}>{event.actor.name}</span>
							{event.kind === "comment" && event.text !== undefined ? (
								<p className={styles.eventText}>{event.text}</p>
							) : null}
						</div>
					</li>
				))}
			</ol>
		</div>
	);
}

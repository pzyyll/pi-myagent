// The Kanban view: four stage lanes with task cards. A card opens its details on the title; keyboard and touch users
// move a card between stages or reorder it in its lane with the card's buttons; dragging is an alternative that runs
// the same `move` command.

import { Button, IconButton } from "@earendil-works/elanor-react";
import {
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	ErrorLine,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	type CommandId,
	type Task,
	type TaskId,
	type TaskTree,
	STAGES,
	type TaskStage,
} from "../contract.ts";
import type { TreeMeasure } from "../domain/progress.ts";
import { messages } from "../messages.ts";
import { type BoardPlain, byOrder, numberText, stageLabel } from "./projection.ts";
import { TaskBadges } from "./TaskBadges.tsx";
import styles from "./tasks.module.css";

export type KanbanProps = {
	readonly tree: TaskTree;
	/** The tasks after the panel's local filters. */
	readonly tasks: readonly Task[];
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly measure: TreeMeasure;
	readonly plain: BoardPlain;
	readonly onOpen: (task: TaskId) => void;
};

/** The board: one lane per stage, cards ordered by their sibling order. */
export function Kanban({ tree, tasks, numbers, measure, plain, onOpen }: KanbanProps) {
	const { t } = useMessages(messages);
	const [dragging, setDragging] = useState<TaskId | null>(null);
	const [over, setOver] = useState<TaskStage | null>(null);
	const dropAction = useBoardMove(plain);
	const dropped = useRef<TaskId | null>(null);

	const drop = (stage: TaskStage, id: string | null) => {
		const taskId = (id ?? dropped.current) as TaskId | null;
		setOver(null);
		setDragging(null);
		dropped.current = null;
		if (taskId === null) return;
		const task = tasks.find((candidate) => candidate.id === taskId);
		if (task === undefined || task.stage === stage || task.archived) return;
		void dropAction.move(tree, { task: taskId, stage });
	};

	return (
		<div className={styles.board} data-tasks-view="kanban">
			{STAGES.map((stage) => {
				const rows = tasks.filter((task) => task.stage === stage).sort(byOrder);
				return (
					<section
						className={over === stage ? `${styles.lane} ${styles.laneOver}` : styles.lane}
						data-lane={stage}
						key={stage}
						onDragLeave={() => setOver((now) => (now === stage ? null : now))}
						onDragOver={(event) => {
							if (dragging === null) return;
							event.preventDefault();
							setOver(stage);
						}}
						onDrop={(event) => {
							event.preventDefault();
							drop(stage, event.dataTransfer.getData("text/plain"));
						}}
					>
						<h3 className={styles.laneHead} data-lane-count={rows.length}>
							<span>{stageLabel(stage, t)}</span>
							<span className={styles.laneCount}>{rows.length}</span>
						</h3>
						{rows.map((task) => (
							<TaskCard
								key={task.id}
								measure={measure}
								numbers={numbers}
								onOpen={onOpen}
								onDragStart={(id, event) => {
									dropped.current = id;
									setDragging(id);
									event.dataTransfer.setData("text/plain", id);
									event.dataTransfer.effectAllowed = "move";
								}}
								onDragEnd={() => {
									setDragging(null);
									setOver(null);
								}}
								plain={plain}
								task={task}
								tasks={tasks}
								tree={tree}
							/>
						))}
					</section>
				);
			})}
			{dropAction.error === undefined ? null : <ErrorLine text={dropAction.error} />}
		</div>
	);
}

function useBoardMove(plain: BoardPlain) {
	const action = useAction(plain);
	return {
		pending: action.pending,
		error: action.error,
		move: (tree: TaskTree, input: { readonly task: TaskId; readonly stage?: TaskStage; readonly order?: number }) => {
			const command = {
				kind: "move",
				commandId: uuidv7() as CommandId,
				tree: tree.id,
				expectedRevision: tree.revision,
				...input,
			} as Command;
			return action.run((ctx) => plain.execute({ command }, ctx));
		},
	};
}

type TaskCardProps = {
	readonly tree: TaskTree;
	readonly task: Task;
	readonly tasks: readonly Task[];
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly measure: TreeMeasure;
	readonly plain: BoardPlain;
	readonly onOpen: (task: TaskId) => void;
	readonly onDragStart: (task: TaskId, event: React.DragEvent<HTMLElement>) => void;
	readonly onDragEnd: () => void;
};

function TaskCard({ tree, task, tasks, numbers, measure, plain, onOpen, onDragStart, onDragEnd }: TaskCardProps) {
	const { t } = useMessages(messages);
	const action = useAction(plain);
	const number = numbers.get(task.id) ?? 0;
	const lane = tasks.filter((candidate) => candidate.stage === task.stage && !candidate.archived).sort(byOrder);
	const index = lane.findIndex((candidate) => candidate.id === task.id);
	const stageIndex = STAGES.indexOf(task.stage);
	const previousStage = stageIndex > 0 ? STAGES[stageIndex - 1] : undefined;
	const nextStage = stageIndex >= 0 && stageIndex < STAGES.length - 1 ? STAGES[stageIndex + 1] : undefined;
	const runMove = (input: { readonly stage?: TaskStage; readonly order?: number }) => {
		const command = {
			kind: "move",
			commandId: uuidv7() as CommandId,
			tree: tree.id,
			expectedRevision: tree.revision,
			task: task.id,
			...input,
		} as Command;
		void action.run((ctx) => plain.execute({ command }, ctx));
	};
	const moveUp = () => {
		if (index <= 0) return;
		const previous = lane[index - 1]!;
		const before = lane[index - 2];
		const order = before === undefined ? Math.max(0, previous.order - 10) : (before.order + previous.order) / 2;
		if (order === task.order) return;
		runMove({ order });
	};
	const moveDown = () => {
		if (index < 0 || index >= lane.length - 1) return;
		const next = lane[index + 1]!;
		const after = lane[index + 2];
		runMove({ order: after === undefined ? next.order + 10 : (next.order + after.order) / 2 });
	};
	const stepsDone = task.steps.filter((step) => step.done).length;
	const childCount = tasks.filter((candidate) => candidate.parentId === task.id && !candidate.archived).length;
	const percent = measure.nodes[task.id]?.percent ?? 0;
	return (
		<article
			className={styles.card}
			data-task-id={task.id}
			data-task-stage={task.stage}
			draggable={!task.archived}
			onDragEnd={onDragEnd}
			onDragStart={(event) => onDragStart(task.id, event)}
		>
			<div className={styles.cardTop}>
				<Button
					className={styles.cardTitle}
					density="compact"
					hierarchy="tertiary"
					onClick={() => onOpen(task.id)}
					type="button"
				>
					<span className={styles.taskNumber}>{numberText(number)}</span> {task.title}
				</Button>
				<span className={styles.cardPercent}>{`${percent}%`}</span>
			</div>
			<div className={styles.cardBadges}>
				<TaskBadges task={task} />
			</div>
			{task.owner !== "" ? <p className={styles.cardOwner}>{task.owner}</p> : null}
			<div className={styles.cardMeta}>
				{task.steps.length > 0 ? <span>{t("stepsCount", stepsDone, task.steps.length)}</span> : null}
				{childCount > 0 ? <span>{t("childrenCount", childCount)}</span> : null}
			</div>
			<div className={styles.cardActions}>
				<IconButton
					aria-label={`${t("movePrev")}: ${task.title}`}
					density="compact"
					disabled={task.archived || previousStage === undefined || action.pending}
					hierarchy="tertiary"
					onClick={() => previousStage !== undefined && runMove({ stage: previousStage })}
				>
					<ChevronLeftIcon />
				</IconButton>
				<IconButton
					aria-label={`${t("moveNext")}: ${task.title}`}
					density="compact"
					disabled={task.archived || nextStage === undefined || action.pending}
					hierarchy="tertiary"
					onClick={() => nextStage !== undefined && runMove({ stage: nextStage })}
				>
					<ChevronRightIcon />
				</IconButton>
				<IconButton
					aria-label={`${t("moveUp")}: ${task.title}`}
					density="compact"
					disabled={task.archived || index <= 0 || action.pending}
					hierarchy="tertiary"
					onClick={moveUp}
				>
					<ArrowUpwardIcon />
				</IconButton>
				<IconButton
					aria-label={`${t("moveDown")}: ${task.title}`}
					density="compact"
					disabled={task.archived || index < 0 || index >= lane.length - 1 || action.pending}
					hierarchy="tertiary"
					onClick={moveDown}
				>
					<ArrowDownwardIcon />
				</IconButton>
			</div>
			{action.error === undefined ? null : (
				<div className={styles.cardError}>
					<ErrorLine text={action.error} />
				</div>
			)}
		</article>
	);
}

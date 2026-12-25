// The Kanban view: four v5 stage lanes with glyph headers and equal-height columns. Cards are ordered by sibling
// order; dragging moves a card between stages or to a position in a lane, while the move buttons stay available to
// keyboard focus and hover. A selected card keeps the prototype's outline.

import { Button, IconButton, Tooltip } from "@earendil-works/elanor-react";
import {
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	DescriptionIcon,
	ErrorLine,
	HistoryIcon,
	useAction,
	useMessages,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	type CommandId,
	STAGES,
	type Task,
	type TaskId,
	type TaskStage,
	type TaskTree,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { type BoardPlain, byOrder, numberText, stageLabel, taskDuration } from "./projection.ts";
import { StageGlyph } from "./StageGlyph.tsx";
import styles from "./tasks.module.css";

export type KanbanProps = {
	readonly tree: TaskTree;
	/** The tasks after the panel's local filters. */
	readonly tasks: readonly Task[];
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly plain: BoardPlain;
	readonly selected?: TaskId | null;
	readonly onSelect?: (task: TaskId) => void;
	readonly onOpen: (task: TaskId) => void;
};

// Keep adjacent lanes together when the board wraps from four columns to two.
const LANE_PAIRS = [STAGES.slice(0, 2), STAGES.slice(2)];

/** The board: one lane per stage, cards ordered by their sibling order. */
export function Kanban({ tree, tasks, numbers, plain, selected, onSelect, onOpen }: KanbanProps) {
	const { t } = useMessages(messages);
	const [dragging, setDragging] = useState<TaskId | null>(null);
	const [over, setOver] = useState<TaskStage | null>(null);
	const dropAction = useBoardMove(plain);
	const dropped = useRef<TaskId | null>(null);

	const drop = (stage: TaskStage, id: string | null, clientY: number, lane: HTMLElement) => {
		const taskId = (id || dropped.current) as TaskId | null;
		setOver(null);
		setDragging(null);
		dropped.current = null;
		if (taskId === null) return;
		const task = tasks.find((candidate) => candidate.id === taskId);
		if (task === undefined || task.archived) return;
		const cards = [...lane.querySelectorAll<HTMLElement>("[data-task-id]")].filter(
			(element) => element.dataset.taskId !== taskId,
		);
		const index = cards.findIndex((element) => {
			const rect = element.getBoundingClientRect();
			return clientY < rect.top + rect.height / 2;
		});
		const at = index < 0 ? cards.length : index;
		const orderOf = (element: HTMLElement | undefined) =>
			tasks.find((candidate) => candidate.id === element?.dataset.taskId)?.order;
		const before = orderOf(at > 0 ? cards[at - 1] : undefined);
		const after = orderOf(at < cards.length ? cards[at] : undefined);
		const order =
			before === undefined
				? after === undefined
					? task.order
					: Math.max(0, after - 10)
				: after === undefined
					? before + 10
					: (before + after) / 2;
		if (task.stage === stage && order === task.order) return;
		void dropAction.move(tree, { task: taskId, stage, order });
	};

	return (
		<div className={styles.boardWrap} data-tasks-board="">
			<div className={styles.board} data-tasks-view="kanban">
				{LANE_PAIRS.map((pair) => (
					<div className={styles.lanePair} key={pair[0]}>
						{pair.map((stage) => {
							const rows = tasks.filter((task) => task.stage === stage).sort(byOrder);
							return (
								<section
									className={over === stage ? `${styles.lane} ${styles.laneOver}` : styles.lane}
									data-drop-over={over === stage ? "" : undefined}
									data-lane={stage}
									key={stage}
									onDragLeave={() => setOver((now) => (now === stage ? null : now))}
									onDragOver={(event) => {
										if (dragging === null && dropped.current === null) return;
										event.preventDefault();
										setOver(stage);
									}}
									onDrop={(event) => {
										event.preventDefault();
										drop(
											stage,
											event.dataTransfer.getData("text/plain"),
											event.clientY,
											event.currentTarget as HTMLElement,
										);
									}}
								>
									<h3 className={styles.laneHead} data-lane-count={rows.length}>
										<StageGlyph stage={stage} />
										<span>{stageLabel(stage, t)}</span>
										<span className={styles.laneCount} data-tasks-lane-count="">
											{rows.length}
										</span>
									</h3>
									{rows.map((task) => (
										<TaskCard
											key={task.id}
											numbers={numbers}
											onOpen={onOpen}
											onSelect={onSelect}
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
											selected={selected === task.id}
											task={task}
											tasks={tasks}
											tree={tree}
										/>
									))}
								</section>
							);
						})}
					</div>
				))}
			</div>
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
	readonly plain: BoardPlain;
	readonly selected: boolean;
	readonly onSelect?: (task: TaskId) => void;
	readonly onOpen: (task: TaskId) => void;
	readonly onDragStart: (task: TaskId, event: React.DragEvent<HTMLElement>) => void;
	readonly onDragEnd: () => void;
};

const PRIORITY_LABEL = {
	low: "priorityLow",
	normal: "priorityNormal",
	high: "priorityHigh",
} as const;

function PriorityDot({ priority }: { readonly priority: Task["priority"] }) {
	const { t } = useMessages(messages);
	const label = t(PRIORITY_LABEL[priority]);
	return (
		<Tooltip.Root disableHoverablePopup>
			<Tooltip.Trigger
				delay={0}
				render={
					<span
						aria-label={label}
						className={styles.cardPriority}
						data-badge={priority}
						data-priority-dot={priority}
						role="img"
					/>
				}
			/>
			<Tooltip.Portal>
				<Tooltip.Positioner side="top">
					<Tooltip.Popup data-tasks-priority-tip="" role="tooltip">
						{label}
					</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

function ReviewMark() {
	const { t } = useMessages(messages);
	const label = t("reviewBadge");
	return (
		<Tooltip.Root disableHoverablePopup>
			<Tooltip.Trigger
				delay={0}
				render={<span aria-label={label} className={styles.cardReviewMark} data-badge="review" role="img" />}
			>
				<VisibilityIcon aria-hidden="true" className={styles.inlineIcon} />
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner side="top">
					<Tooltip.Popup data-tasks-review-tip="" role="tooltip">
						{label}
					</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

function TaskCard({
	tree,
	task,
	tasks,
	numbers,
	plain,
	selected,
	onSelect,
	onOpen,
	onDragStart,
	onDragEnd,
}: TaskCardProps) {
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
	const duration = taskDuration(task, t);
	const openCard = () => {
		onSelect?.(task.id);
		onOpen(task.id);
	};
	return (
		<article
			className={[styles.card, task.priority === "high" ? styles.cardHigh : "", selected ? styles.cardSelected : ""]
				.filter(Boolean)
				.join(" ")}
			data-priority={task.priority}
			data-selected={selected ? "true" : undefined}
			data-task-id={task.id}
			data-task-stage={task.stage}
			data-tasks-kanban-card=""
			draggable={!task.archived}
			onClick={(event) => {
				if ((event.target as HTMLElement).closest("button,a,input,textarea,select") !== null) return;
				openCard();
			}}
			onDragEnd={onDragEnd}
			onDragStart={(event) => onDragStart(task.id, event)}
		>
			<div className={styles.cardTop} data-tasks-card-meta="">
				<span className={styles.meta}>{numberText(number)}</span>
				<span className={styles.grow} />
				{task.stage === "done" ? (
					<span aria-label={stageLabel("done", t)} className={styles.cardDone} data-tasks-card-done="" role="img">
						<CheckIcon aria-hidden="true" className={styles.inlineIcon} />
					</span>
				) : duration === undefined ? null : (
					<span className={styles.meta}>
						<HistoryIcon aria-hidden="true" className={styles.inlineIcon} /> {duration}
					</span>
				)}
			</div>
			<div className={styles.cardTitleRow}>
				<Button
					aria-label={task.title}
					className={styles.cardTitle}
					density="compact"
					hierarchy="tertiary"
					onClick={openCard}
					type="button"
				>
					{task.title}
				</Button>
			</div>
			{task.note === "" ? null : (
				<p className={styles.cardNote} data-tasks-card-note="">
					{task.note}
				</p>
			)}
			<div className={styles.cardFoot}>
				<div className={styles.cardSignals}>
					{task.execution === "blocked" ? (
						<span className={`${styles.cardSignal} ${styles.badgeNegative}`} data-badge="blocked">
							{t("blockedBadge")}
						</span>
					) : null}
					{task.execution === "paused" ? (
						<span className={`${styles.cardSignal} ${styles.badgeWarning}`} data-badge="paused">
							{t("pausedBadge")}
						</span>
					) : null}
					<PriorityDot priority={task.priority} />
					{task.requiresReview ? <ReviewMark /> : null}
					{task.owner === "" ? null : (
						<small className={styles.cardOwner} data-tasks-card-owner="">
							{task.owner}
						</small>
					)}
				</div>
				<div className={styles.cardStats}>
					{task.steps.length > 0 ? (
						<span
							className={
								stepsDone === task.steps.length
									? `${styles.cardMetric} ${styles.cardMetricDone}`
									: styles.cardMetric
							}
							data-tasks-card-steps=""
							title={t("stepsCount", stepsDone, task.steps.length)}
						>
							<CheckIcon aria-hidden="true" className={styles.inlineIcon} />
							<span>{t("stepRatio", stepsDone, task.steps.length)}</span>
						</span>
					) : null}
					{task.evidence.length > 0 ? (
						<span
							className={styles.cardMetric}
							data-tasks-card-evidence=""
							title={t("evidenceCount", task.evidence.length)}
						>
							<DescriptionIcon aria-hidden="true" className={styles.inlineIcon} />
							<span>{task.evidence.length}</span>
						</span>
					) : null}
				</div>
				<div className={styles.cardActions} data-tasks-card-actions="">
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
			</div>
			{action.error === undefined ? null : (
				<div className={styles.cardError}>
					<ErrorLine text={action.error} />
				</div>
			)}
		</article>
	);
}

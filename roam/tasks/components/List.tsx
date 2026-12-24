// The List view: the same filtered tasks as compact rows grouped by stage (empty stages omitted), in the board's
// sibling order. A row opens its details; each row shows status, number, title, steps, owner and active time.

import { Button } from "@earendil-works/elanor-react";
import { CheckIcon, HistoryIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { STAGES, type Task, type TaskId } from "../contract.ts";
import { messages } from "../messages.ts";
import { byOrder, numberText, stageLabel, taskDuration } from "./projection.ts";
import { StatusDot } from "./StatusDot.tsx";
import { TaskBadges } from "./TaskBadges.tsx";
import styles from "./tasks.module.css";

export type ListProps = {
	readonly tasks: readonly Task[];
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly onOpen: (task: TaskId) => void;
};

/** The compact list: one group per non-empty stage. */
export function List({ tasks, numbers, onOpen }: ListProps) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.list} data-tasks-view="list">
			{STAGES.map((stage) => {
				const rows = tasks.filter((task) => task.stage === stage).sort(byOrder);
				if (rows.length === 0) return null;
				return (
					<section className={styles.listGroup} data-list-stage={stage} key={stage}>
						<h3 className={styles.groupHead} data-list-group={stage}>
							<StatusDot execution="normal" marker="group" stage={stage} />
							<span>{stageLabel(stage, t)}</span>
							<span className={styles.laneCount}>{rows.length}</span>
						</h3>
						{rows.map((task) => {
							const number = numbers.get(task.id) ?? 0;
							const stepsDone = task.steps.filter((step) => step.done).length;
							const duration = taskDuration(task, t);
							return (
								<Button
									className={styles.listRow}
									data-list-number={number}
									data-list-row=""
									data-task-id={task.id}
									data-task-stage={task.stage}
									density="compact"
									hierarchy="tertiary"
									key={task.id}
									onClick={() => onOpen(task.id)}
									type="button"
								>
									<StatusDot marker="list" task={task} />
									<span className={styles.meta} data-tasks-list-number="">
										{numberText(number)}
									</span>
									<span className={styles.rowTitle} data-tasks-list-title="">
										<TaskBadges task={task} />
										<span>{task.title}</span>
									</span>
									{task.steps.length > 0 ? (
										<span className={styles.tag} title={t("stepsCount", stepsDone, task.steps.length)}>
											<CheckIcon aria-hidden="true" className={styles.tagIcon} />
											<span>{t("stepRatio", stepsDone, task.steps.length)}</span>
										</span>
									) : null}
									<span className={styles.rowOwner} data-tasks-list-owner="">
										{task.owner === "" ? t("ownerPlaceholder") : task.owner}
									</span>
									{duration === undefined ? null : (
										<span className={styles.meta} data-tasks-list-time="">
											<HistoryIcon aria-hidden="true" className={styles.inlineIcon} /> {duration}
										</span>
									)}
								</Button>
							);
						})}
					</section>
				);
			})}
		</div>
	);
}

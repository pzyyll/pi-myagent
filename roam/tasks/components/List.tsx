// The List view: the same filtered tasks as compact rows, grouped by stage in the same order as the board. A row opens
// its details; the stage heading counts what it shows.

import { Button } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { STAGES, type Task, type TaskId } from "../contract.ts";
import type { TreeMeasure } from "../domain/progress.ts";
import { messages } from "../messages.ts";
import { byOrder, numberText, stageLabel } from "./projection.ts";
import { TaskBadges } from "./TaskBadges.tsx";
import styles from "./tasks.module.css";

export type ListProps = {
	readonly tasks: readonly Task[];
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly measure: TreeMeasure;
	readonly onOpen: (task: TaskId) => void;
};

/** The compact list: one group per stage. */
export function List({ tasks, numbers, measure, onOpen }: ListProps) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.list} data-tasks-view="list">
			{STAGES.map((stage) => {
				const rows = tasks.filter((task) => task.stage === stage).sort(byOrder);
				return (
					<section className={styles.listGroup} data-list-stage={stage} key={stage}>
						<h3 className={styles.groupHead}>
							<span>{stageLabel(stage, t)}</span>
							<span className={styles.laneCount}>{rows.length}</span>
						</h3>
						{rows.map((task) => {
							const number = numbers.get(task.id) ?? 0;
							const stepsDone = task.steps.filter((step) => step.done).length;
							const percent = measure.nodes[task.id]?.percent ?? 0;
							return (
								<Button
									className={styles.listRow}
									data-task-id={task.id}
									data-task-stage={task.stage}
									key={task.id}
									hierarchy="tertiary"
									onClick={() => onOpen(task.id)}
									type="button"
								>
									<span className={styles.taskNumber}>{numberText(number)}</span>
									<span className={styles.rowTitle}>{task.title}</span>
									<span className={styles.rowBadges}>
										<TaskBadges task={task} />
									</span>
									{task.owner !== "" ? <span className={styles.rowOwner}>{task.owner}</span> : null}
									{task.steps.length > 0 ? (
										<span className={styles.rowSteps}>{t("stepsCount", stepsDone, task.steps.length)}</span>
									) : null}
									<span className={styles.rowPercent}>{`${percent}%`}</span>
								</Button>
							);
						})}
					</section>
				);
			})}
		</div>
	);
}

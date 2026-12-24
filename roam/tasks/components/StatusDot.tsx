// A task's status dot, shared by the tree, board, list and activity: done is positive, in progress uses the primary
// fill, review uses the warning tone and todo stays hollow. Paused and blocked execution override the fill.

import type { ExecutionState, Task, TaskStage } from "../contract.ts";
import styles from "./tasks.module.css";

export function StatusDot({
	task,
	stage,
	execution,
	marker,
}: {
	readonly task?: Task;
	readonly stage?: TaskStage;
	readonly execution?: ExecutionState;
	readonly marker?: "tree" | "event" | "group" | "lane" | "list";
}) {
	return (
		<span
			aria-hidden="true"
			className={styles.statusDot}
			data-execution={task?.execution ?? execution ?? "normal"}
			data-stage={task?.stage ?? stage ?? "todo"}
			{...(marker === "tree" ? { "data-tasks-tree-dot": "" } : {})}
			{...(marker === undefined ? {} : { [`data-tasks-${marker}-dot`]: "" })}
		/>
	);
}

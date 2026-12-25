// The tree uses linked status dots rather than the board's stage glyphs.
import type { Task } from "../contract.ts";
import styles from "./tasks.module.css";

export function StatusDot({ task }: { readonly task: Task }) {
	return (
		<span
			aria-hidden="true"
			className={styles.statusDot}
			data-execution={task.execution}
			data-stage={task.stage}
			data-tasks-tree-dot=""
		/>
	);
}

// The tree uses linked status dots rather than the board's stage glyphs.
import type { Task } from "../contract.ts";
import styles from "./tasks.module.css";

export function StatusDot({ task }: { readonly task: Task }) {
	const isWorking = !task.archived && task.stage === "in_progress" && task.execution === "normal";
	return (
		<span
			aria-hidden="true"
			className={styles.statusDot}
			data-execution={task.execution}
			data-stage={task.stage}
			data-tasks-tree-dot=""
			data-working={isWorking ? "" : undefined}
		>
			{isWorking ? (
				<>
					<span className={styles.statusDotBloom} />
					<span className={styles.statusDotRingShell}>
						<span className={styles.statusDotStream} data-tasks-tree-dot-stream="" />
						<span className={styles.statusDotMask} />
					</span>
					<span className={styles.statusDotCore} />
				</>
			) : null}
		</span>
	);
}

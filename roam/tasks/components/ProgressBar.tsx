// The plan's overall progress: one weighted segmented bar, the percentage capped below 100% until every top-level task
// is done, and the top-level count. Filters never change it; it measures the whole tree.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { TreeMeasure } from "../domain/progress.ts";
import { messages } from "../messages.ts";
import styles from "./tasks.module.css";

/** The weighted bar colours by state. */
const SEGMENTS = [
	{ key: "done", className: styles.segDone, label: "segmentDone" },
	{ key: "in_progress", className: styles.segInProgress, label: "segmentInProgress" },
	{ key: "review", className: styles.segReview, label: "segmentReview" },
	{ key: "paused", className: styles.segPaused, label: "segmentPaused" },
	{ key: "blocked", className: styles.segBlocked, label: "segmentBlocked" },
	{ key: "todo", className: styles.segTodo, label: "segmentTodo" },
] as const;

/** Shows the measure of one tree: the bar and the count. */
export function ProgressBar({ measure }: { readonly measure: TreeMeasure }) {
	const { t } = useMessages(messages);
	const shown = Math.round(measure.percent * 10) / 10;
	return (
		<div className={styles.progress} data-tasks-progress="">
			<div
				aria-label={t("progressLabel")}
				aria-valuemax={100}
				aria-valuemin={0}
				aria-valuenow={shown}
				className={styles.bar}
				data-tasks-percent={shown}
				role="progressbar"
			>
				{SEGMENTS.map(({ key, className, label }) => {
					const share = measure.segments[key];
					if (share <= 0) return null;
					return (
						<span
							className={`${styles.segment} ${className}`}
							data-tasks-segment={key}
							key={key}
							style={{ inlineSize: `${share * 100}%` }}
							title={`${t(label)} ${Math.round(share * 1000) / 10}%`}
						/>
					);
				})}
			</div>
			<div className={styles.progressMeta}>
				<output className={styles.percent} data-tasks-percent-text="">
					{`${shown}%`}
				</output>
				<span className={styles.count} data-tasks-count="">
					{t("doneCount", measure.completed, measure.total)}
				</span>
			</div>
		</div>
	);
}

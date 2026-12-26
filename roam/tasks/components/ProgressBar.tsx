// The plan's weighted progress: a compact summary row (done count, waiting count, and for board/list a compact bar)
// and the segmented bar the Timeline tree card shows. Filters never change it; it measures the whole tree.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import type { TreeMeasure } from "../domain/progress.ts";
import { messages } from "../messages.ts";
import styles from "./tasks.module.css";

/** The weighted bar colours by state: done positive, in-progress primary, review warning, blocked negative. */
const SEGMENTS = [
	{ key: "done", className: styles.segDone, label: "segmentDone" },
	{ key: "in_progress", className: styles.segInProgress, label: "segmentInProgress" },
	{ key: "review", className: styles.segReview, label: "segmentReview" },
	{ key: "paused", className: styles.segPaused, label: "segmentPaused" },
	{ key: "blocked", className: styles.segBlocked, label: "segmentBlocked" },
	{ key: "todo", className: styles.segTodo, label: "segmentTodo" },
] as const;

export function shownPercent(measure: TreeMeasure): number {
	return Math.round(measure.percent * 10) / 10;
}

/** The segmented progress bar alone, for the Timeline tree card. */
export function ProgressSegments({ measure }: { readonly measure: TreeMeasure }) {
	const { t } = useMessages(messages);
	const shown = shownPercent(measure);
	return (
		<div
			aria-label={t("progressLabel")}
			aria-valuemax={100}
			aria-valuemin={0}
			aria-valuenow={shown}
			className={styles.bar}
			data-tasks-percent={shown}
			data-tasks-tree-bar=""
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
	);
}

type ProgressBarProps = {
	readonly measure: TreeMeasure;
	readonly waiting: number;
	/** Whether the summary row also shows the compact bar (board and list; the tree card has its own bar). */
	readonly showBar: boolean;
	/** The plan control icon placed before the bar when the plan can pause, resume or has a pending request. */
	readonly control?: ReactNode;
};

/** The header's summary row: plan control, optional compact bar, done count, waiting count. */
export function ProgressBar({ measure, waiting, showBar, control }: ProgressBarProps) {
	const { t } = useMessages(messages);
	const shown = shownPercent(measure);
	return (
		<div className={styles.progress} data-tasks-progress="">
			{control}
			{showBar ? (
				<div
					aria-label={t("progressLabel")}
					aria-valuemax={100}
					aria-valuemin={0}
					aria-valuenow={shown}
					className={`${styles.bar} ${styles.compactBar}`}
					data-tasks-percent={shown}
					role="progressbar"
				>
					<span className={`${styles.segment} ${styles.segDone}`} style={{ inlineSize: `${shown}%` }} />
				</div>
			) : null}
			<div className={styles.progressMeta}>
				<span className={styles.summaryPercent}>{`${shown}%`}</span>
				<span aria-hidden="true" className={styles.summaryDot}>
					·
				</span>
				<span className={styles.count} data-tasks-count="">
					{t("doneCount", measure.completed, measure.total)}
				</span>
				<span
					className={waiting > 0 ? `${styles.waiting} ${styles.waitingActive}` : styles.waiting}
					data-tasks-pending-reviews={waiting}
					data-tasks-waiting={waiting}
					data-waiting-active={waiting > 0 ? "true" : "false"}
				>
					<span aria-hidden="true">◇</span>
					<span>{t("waitingForYou", waiting)}</span>
				</span>
			</div>
		</div>
	);
}

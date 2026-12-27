// The plan's weighted progress in the pane header: a summary row (plan control, percent and done count on the left,
// waiting count on the right while non-zero) above one full-width segmented bar. Every view shows it; filters never change it.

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

/** The full-width segmented total-progress bar under the header summary. */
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
			data-tasks-progress-bar=""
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
	/** The plan control icon placed before the percent when the plan can pause, resume or has a pending request. */
	readonly control?: ReactNode;
	/** Autonomous goal execution controls placed after the done count on the summary row. */
	readonly execution?: ReactNode;
};

/** The header's unified progress: summary row (plan control, percent, done count, execution controls, waiting count) and the full-width bar. */
export function ProgressBar({ measure, waiting, control, execution }: ProgressBarProps) {
	const { t } = useMessages(messages);
	const shown = shownPercent(measure);
	return (
		<div className={styles.progress} data-tasks-progress="">
			<div className={styles.progressMeta} data-tasks-progress-meta="">
				{control}
				<span className={styles.summaryPercent} data-tasks-summary-percent="">
					{`${shown}%`}
				</span>
				<span aria-hidden="true" className={styles.summaryDot}>
					·
				</span>
				<span className={styles.count} data-tasks-count="">
					{t("doneCount", measure.completed, measure.total)}
				</span>
				{execution ? (
					<>
						<span aria-hidden="true" className={styles.metaDivider} />
						{execution}
					</>
				) : null}
				{waiting > 0 ? (
					<span
						className={`${styles.waiting} ${styles.waitingActive}`}
						data-tasks-pending-reviews={waiting}
						data-tasks-waiting={waiting}
						data-waiting-active="true"
					>
						<span aria-hidden="true">◇</span>
						<span>{t("waitingForYou", waiting)}</span>
					</span>
				) : null}
			</div>
			<ProgressSegments measure={measure} />
		</div>
	);
}

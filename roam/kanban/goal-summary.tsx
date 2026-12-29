// Shared Tasks Goal progress line (Option A: 4px segmented bar + percentage beside it) and card-drawer summary.

import { Button } from "@earendil-works/elanor-react";
import { useLinks, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { GoalSummary, SessionId } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./board.module.css";

const SEGMENTS = [
	{ key: "done", className: styles.segDone },
	{ key: "in_progress", className: styles.segInProgress },
	{ key: "review", className: styles.segReview },
	{ key: "paused", className: styles.segPaused },
	{ key: "blocked", className: styles.segBlocked },
	{ key: "todo", className: styles.segTodo },
] as const;

export function ProgressLine({ summary, stale = false }: { readonly summary: GoalSummary; readonly stale?: boolean }) {
	const { t } = useMessages(messages);
	const percentText = `${Math.round(summary.percent)}%`;
	return (
		<div className={styles.progressRow} data-kanban-progress-row="">
			<div
				aria-label={stale ? t("staleProgress", percentText) : percentText}
				aria-valuemax={100}
				aria-valuemin={0}
				aria-valuenow={Math.round(summary.percent)}
				className={stale ? `${styles.bar} ${styles.barStale}` : styles.bar}
				role="progressbar"
			>
				{SEGMENTS.map(({ key, className }) => {
					const share = summary.segments[key];
					if (share <= 0) return null;
					return (
						<span
							className={`${styles.segment} ${className}`}
							key={key}
							style={{ inlineSize: `${share * 100}%` }}
						/>
					);
				})}
			</div>
			<span className={styles.progressText} data-kanban-progress-text="">
				{stale ? t("staleProgress", percentText) : percentText}
			</span>
		</div>
	);
}

/** Displays the linked Goal summary inside the card detail drawer with Session/Tasks drill-down links. */
export function GoalSummaryBox({
	summary,
	canReadSession = true,
	onOpenSession,
}: {
	readonly summary: GoalSummary;
	readonly canReadSession?: boolean;
	readonly onOpenSession?: (sessionId: SessionId) => void;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();

	if (!canReadSession) {
		return (
			<div className={styles.goalBox} data-kanban-goal-restricted="">
				<span className={styles.muted}>{t("tasksAccessDenied")}</span>
			</div>
		);
	}

	const openSession = () => {
		if (onOpenSession !== undefined) {
			onOpenSession(summary.sessionId);
			return;
		}
		links.open({ kind: "workspace", workspace: summary.sessionId });
	};

	const isStale = summary.syncError !== undefined;

	return (
		<div className={styles.goalBox} data-kanban-goal-summary="">
			<div className={styles.cardTop}>
				<strong>{`${summary.goalId} · ${summary.title}`}</strong>
				<span>{`${summary.completed}/${summary.total}`}</span>
			</div>
			<ProgressLine stale={isStale} summary={summary} />
			<div className={styles.muted}>
				{summary.currentStep}
				{summary.waitingReview > 0 ? ` · ${t("badgeSignOff")} (${summary.waitingReview})` : ""}
				{summary.blockedReason !== undefined ? ` · ${summary.blockedReason}` : ""}
			</div>
			{summary.syncError !== undefined ? <div className={styles.errorText}>{summary.syncError}</div> : null}
			<div className={styles.goalLinks}>
				<Button density="compact" hierarchy="primary" onClick={openSession} type="button">
					{t("viewTasks")}
				</Button>
				<Button density="compact" hierarchy="secondary" onClick={openSession} type="button">
					{t("openSession")}
				</Button>
			</div>
			<div className={styles.muted}>{t("goalPickHint", `${summary.title} (${summary.goalId})`)}</div>
		</div>
	);
}

// A task's small state labels: blocked, paused, review needed, high/low priority and a non-default weight. Shared by
// the Kanban cards, list rows, tree rows and the detail drawer.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Task } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./tasks.module.css";

/** Draws the task's badges, in a stable order. */
export function TaskBadges({ task }: { readonly task: Task }) {
	const { t } = useMessages(messages);
	return (
		<>
			{task.execution === "blocked" ? (
				<span className={`${styles.badge} ${styles.badgeNegative}`} data-badge="blocked">
					{t("blockedBadge")}
				</span>
			) : null}
			{task.execution === "paused" ? (
				<span className={`${styles.badge} ${styles.badgeWarning}`} data-badge="paused">
					{t("pausedBadge")}
				</span>
			) : null}
			{task.priority === "high" ? (
				<span className={`${styles.badge} ${styles.badgeWarning}`} data-badge="high">
					{t("priorityHigh")}
				</span>
			) : null}
			{task.requiresReview ? (
				<span className={`${styles.badge} ${styles.badgeInfo}`} data-badge="review">
					<span aria-hidden="true">◇</span>
					{t("reviewBadge")}
				</span>
			) : null}
			{task.priority === "low" ? (
				<span className={`${styles.badge} ${styles.badgeLow}`} data-badge="low">
					{t("lowBadge")}
				</span>
			) : null}
			{task.weight !== 1 ? (
				<span className={styles.badge} data-badge="weight">
					{t("weightBadge", task.weight)}
				</span>
			) : null}
		</>
	);
}

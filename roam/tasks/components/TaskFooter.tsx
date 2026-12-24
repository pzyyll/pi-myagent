// The composer footer's shortcut to the session's tasks pane: shows the plan's progress and any pending review, opens
// the Tasks side pane of the session area, and stays out of sessions without a plan (and outside a session area).

import { Button } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { TasksBoard } from "../contract.ts";
import { measureTree } from "../domain/progress.ts";
import { pendingReviewCount } from "../domain/task.ts";
import { messages } from "../messages.ts";
import { TasksPane } from "./TasksPanel.tsx";
import styles from "./tasks.module.css";

/** The composer footer part: nothing outside a session, and nothing for a session without tasks. */
export function TaskFooter({ where }: ComposerButtonProps) {
	const session = where.session;
	if (session === undefined) return null;
	return <FooterFigure key={session} session={session} />;
}

function FooterFigure({ session }: { readonly session: SessionId }) {
	const side = useSessionSide();
	const hold = useHeld(TasksBoard, { session }, ["snapshot"]);
	const { t } = useMessages(messages);
	if (side === undefined || hold.kind !== "ready") return null;
	const tree = hold.held.data.snapshot.tree;
	if (tree.tasks.length === 0) return null;
	const measure = measureTree(tree);
	const reviews = pendingReviewCount(tree.tasks);
	const progress = `${measure.percent}% · ${t("doneCount", measure.completed, measure.total)}`;
	const reviewText = reviews > 0 ? t("footerReviews", reviews) : "";
	return (
		<Button
			aria-label={t("footerAria", progress, reviewText)}
			className={styles.footerButton}
			density="compact"
			data-tasks-footer=""
			hierarchy="tertiary"
			onClick={() => side.open(TasksPane)}
			type="button"
		>
			<span>{`${measure.percent}% · ${measure.completed}/${measure.total}`}</span>
			{reviews > 0 ? (
				<span className={styles.footerReviews} data-tasks-footer-reviews={reviews}>
					{reviewText}
				</span>
			) : null}
		</Button>
	);
}

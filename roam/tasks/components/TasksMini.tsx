// The composer bar below the frame: shows the current top-level task's shortened title (full title in tooltip and
// accessible name), the tree's done and in-progress shares, the pane's display percent and an open icon.

import { Button, Tooltip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useRef, useState } from "react";
import { type Task, TasksBoard } from "../contract.ts";
import { measureTree } from "../domain/progress.ts";
import { messages } from "../messages.ts";
import { shownPercent } from "./ProgressBar.tsx";
import { TasksPane } from "./TasksPanel.tsx";
import styles from "./tasks.module.css";

const MAX_TITLE_CHARS = 24;

function selectCurrentTask(tasks: readonly Task[]): Task | undefined {
	const topLevel = tasks.filter((task) => !task.archived && task.parentId === null);
	if (topLevel.length === 0) return undefined;
	return (
		topLevel.find((task) => task.stage === "in_progress") ??
		topLevel.find((task) => task.stage !== "done") ??
		topLevel.at(-1)
	);
}

function shortTitle(title: string): string {
	const chars = Array.from(title);
	if (chars.length <= MAX_TITLE_CHARS) return title;
	return `${chars.slice(0, MAX_TITLE_CHARS).join("").trimEnd()} ...`;
}

/** The composer `below` slot entry: nothing outside a session, and remounts cleanly per session id. */
export function TasksMini({ where }: ComposerButtonProps) {
	const session = where.session;
	if (session === undefined) return null;
	return <MiniBar key={session} session={session} />;
}

function MiniBar({ session }: { readonly session: SessionId }) {
	const side = useSessionSide();
	const hold = useHeld(TasksBoard, { session }, ["snapshot"]);
	const { t } = useMessages(messages);
	const [tooltipOpen, setTooltipOpen] = useState(false);
	const titleRef = useRef<HTMLSpanElement | null>(null);
	if (side === undefined || hold.kind !== "ready") return null;
	const tree = hold.held.data.snapshot.tree;
	const task = selectCurrentTask(tree.tasks);
	if (task === undefined) return null;
	const measure = measureTree(tree);
	const percentText = `${shownPercent(measure)}%`;
	const doneShare = measure.segments.done;
	const inProgressShare = measure.segments.in_progress;
	return (
		<Tooltip.Root onOpenChange={setTooltipOpen} open={tooltipOpen}>
			<Button
				aria-label={t("miniAria", task.title, percentText)}
				className={styles.miniBar}
				data-tasks-mini=""
				density="compact"
				hierarchy="tertiary"
				onBlur={() => setTooltipOpen(false)}
				onClick={() => {
					setTooltipOpen(false);
					side.open(TasksPane);
				}}
				onFocus={(event) => {
					if (event.currentTarget.matches(":focus-visible")) setTooltipOpen(true);
				}}
				onKeyDown={(event) => {
					if (event.key === "Escape") setTooltipOpen(false);
				}}
				type="button"
			>
				<Tooltip.Trigger
					delay={0}
					render={<span className={styles.miniTitle} data-tasks-mini-title="" ref={titleRef} />}
				>
					{shortTitle(task.title)}
				</Tooltip.Trigger>
				<span aria-hidden="true" className={`${styles.bar} ${styles.miniTrack}`} data-tasks-mini-track="">
					{doneShare > 0 ? (
						<span
							className={`${styles.segment} ${styles.segDone}`}
							data-tasks-segment="done"
							style={{ inlineSize: `${doneShare * 100}%` }}
						/>
					) : null}
					{inProgressShare > 0 ? (
						<span
							className={`${styles.segment} ${styles.segInProgress}`}
							data-tasks-segment="in_progress"
							style={{ inlineSize: `${inProgressShare * 100}%` }}
						/>
					) : null}
				</span>
				<span className={styles.miniPercent} data-tasks-mini-percent="">
					{percentText}
				</span>
				<svg
					aria-hidden="true"
					className={styles.miniIcon}
					data-tasks-mini-arrow=""
					fill="none"
					focusable="false"
					viewBox="0 0 16 16"
				>
					<path
						d="M4.5 11.5 11.5 4.5M6 4.5h5.5V10"
						stroke="currentColor"
						strokeLinecap="round"
						strokeLinejoin="round"
						strokeWidth="1.5"
					/>
				</svg>
			</Button>
			<Tooltip.Portal>
				<Tooltip.Positioner anchor={titleRef} side="top">
					<Tooltip.Popup data-tasks-mini-tooltip="" role="tooltip">
						{task.title}
					</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

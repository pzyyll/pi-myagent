// Autonomous goal execution controls: compact actions placed on the progress summary row after the done count
// (`GoalControl`, distinct from the tree-level `PlanControl` pause icon) plus a conditional notice banner below the
// progress bar that appears only when there is an active error, a blocked/paused/interrupted reason, or a reviewer
// model to surface. Idle tracking goals occupy zero extra vertical space.

import { IconButton } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import {
	type CommandId,
	type ExecutionAction,
	type ExecutionPhase,
	isLiveExecution,
	type TasksSnapshot,
} from "../contract.ts";
import { messages } from "../messages.ts";
import type { BoardPlain } from "./projection.ts";
import styles from "./tasks.module.css";

// Material Symbols paths (Apache-2.0, as repackaged by Elanor), matching `PlanControl.tsx`.
const PLAY_PATH = "M336-216v-528l408 264-408 264Zm73-265Zm-1 133 204-132-204-132v264Z";
const PAUSE_PATH =
	"M528-192v-576h240v576H528Zm-336 0v-576h240v576H192Zm408-72h96v-432h-96v432Zm-336 0h96v-432h-96v432Zm0-432v432-432Zm336 0v432-432Z";
const STOP_PATH = "M240-240v-480h480v480H240Zm72-72h336v-336H312v336Zm0 0v-336 336Z";
const CLOSE_PATH = "m256-200-56-56 224-224-224-224 56-56 224 224 224-224 56 56-224 224 224 224-56 56-224-224-224 224Z";

function Glyph({ path }: { readonly path: string }) {
	return (
		<svg
			aria-hidden="true"
			className={styles.goalIcon}
			fill="currentColor"
			focusable="false"
			viewBox="0 -960 960 960"
			xmlns="http://www.w3.org/2000/svg"
		>
			<path d={path} />
		</svg>
	);
}

function phaseLabelKey(phase: ExecutionPhase) {
	switch (phase) {
		case "starting":
			return "goalPhaseStarting" as const;
		case "running":
			return "goalPhaseRunning" as const;
		case "evaluating":
			return "goalPhaseEvaluating" as const;
		case "paused":
			return "goalPhasePaused" as const;
		case "blocked":
			return "goalPhaseBlocked" as const;
		case "interrupted":
			return "goalPhaseInterrupted" as const;
		case "stopped":
			return "goalPhaseStopped" as const;
		case "completed":
			return "goalPhaseCompleted" as const;
	}
}

export type GoalControlProps = {
	readonly plain: BoardPlain;
	readonly snapshot: TasksSnapshot;
	readonly activeView: boolean;
};

/** Shared state and elements for autonomous goal execution: summary-row `controls` and conditional `notice`. */
export function useGoalControl({ plain, snapshot, activeView }: GoalControlProps) {
	const { t } = useMessages(messages);
	const action = useAction(plain);
	const [dismissedError, setDismissedError] = useState<string | undefined>(undefined);

	// Reset dismissal when the user switches goals or the execution state advances.
	useEffect(() => {
		setDismissedError(undefined);
	}, [snapshot.tree.id, snapshot.execution?.epoch, snapshot.execution?.phase]);

	if (!activeView || !snapshot.tree.tasks.some((task) => !task.archived)) {
		return { controls: null, notice: null };
	}

	const exec = snapshot.execution;
	const live = isLiveExecution(exec);
	const resumable =
		exec !== undefined && (exec.phase === "paused" || exec.phase === "blocked" || exec.phase === "interrupted");
	const canStart = exec === undefined || exec.phase === "stopped" || exec.phase === "completed";

	const run = (kind: ExecutionAction) => {
		if (action.pending) return;
		setDismissedError(undefined);
		const command = {
			kind,
			commandId: uuidv7() as CommandId,
			tree: snapshot.tree.id,
			expectedBoardRevision: snapshot.boardRevision,
			expectedTreeRevision: snapshot.tree.revision,
			...(exec !== undefined && kind !== "start" ? { expectedEpoch: exec.epoch } : {}),
		};
		void action.run((ctx) => plain.execution({ command }, ctx));
	};

	const controls = (
		<div className={styles.goalControl} data-tasks-goal-control="">
			{exec !== undefined ? (
				<span className={styles.goalPhase} data-phase={exec.phase} data-tasks-goal-phase={exec.phase}>
					{t(phaseLabelKey(exec.phase))}
				</span>
			) : null}
			{canStart ? (
				<IconButton
					aria-label={t("goalRunUntilComplete")}
					className={styles.goalIconButton}
					data-tasks-goal-start=""
					density="compact"
					disabled={action.pending}
					hierarchy="secondary"
					onClick={() => run("start")}
					title={t("goalRunUntilComplete")}
					type="button"
				>
					<Glyph path={PLAY_PATH} />
				</IconButton>
			) : null}
			{live ? (
				<IconButton
					aria-label={t("goalPause")}
					className={styles.goalIconButton}
					data-tasks-goal-pause=""
					density="compact"
					disabled={action.pending}
					hierarchy="secondary"
					onClick={() => run("pause")}
					title={t("goalPause")}
					type="button"
				>
					<Glyph path={PAUSE_PATH} />
				</IconButton>
			) : null}
			{resumable ? (
				<IconButton
					aria-label={t("goalResume")}
					className={styles.goalIconButton}
					data-tasks-goal-resume=""
					density="compact"
					disabled={action.pending}
					hierarchy="secondary"
					onClick={() => run("resume")}
					title={t("goalResume")}
					type="button"
				>
					<Glyph path={PLAY_PATH} />
				</IconButton>
			) : null}
			{live || resumable ? (
				<IconButton
					aria-label={t("goalStop")}
					className={styles.goalStopIconButton}
					data-tasks-goal-stop=""
					density="compact"
					disabled={action.pending}
					hierarchy="tertiary"
					onClick={() => run("stop")}
					title={t("goalStop")}
					type="button"
				>
					<Glyph path={STOP_PATH} />
				</IconButton>
			) : null}
		</div>
	);

	const reasonText =
		!canStart && exec?.reason !== undefined && exec.reason.trim() !== "" ? exec.reason.trim() : undefined;
	const reviewer = !canStart || exec?.phase === "completed" ? exec?.reviewer : undefined;
	const visibleError = action.error !== undefined && action.error !== dismissedError ? action.error : undefined;

	const showMeta = reasonText !== undefined || reviewer !== undefined;
	const metaTone =
		exec?.phase === "paused"
			? styles.goalNoticeWarning
			: exec?.phase === "blocked" || exec?.phase === "interrupted"
				? styles.goalNoticeError
				: styles.goalNoticeMuted;

	const notice =
		visibleError === undefined && !showMeta ? null : (
			<div className={styles.goalNotices}>
				{showMeta ? (
					<div className={`${styles.goalNotice} ${metaTone}`} role="status">
						<div className={styles.goalNoticeBody}>
							{reasonText !== undefined ? (
								<span className={styles.goalReason} data-tasks-goal-reason="">
									{reasonText}
								</span>
							) : null}
							{reviewer !== undefined ? (
								<span className={styles.goalReviewer} data-tasks-goal-reviewer="">
									{t("goalReviewerUsed", reviewer.provider, reviewer.model)}
								</span>
							) : null}
						</div>
					</div>
				) : null}
				{visibleError !== undefined ? (
					<div className={`${styles.goalNotice} ${styles.goalNoticeError}`} data-tasks-goal-error="" role="alert">
						<div className={styles.goalNoticeBody}>
							<ErrorLine text={visibleError} />
						</div>
						<IconButton
							aria-label={t("close")}
							className={styles.goalNoticeDismiss}
							density="compact"
							hierarchy="tertiary"
							onClick={() => setDismissedError(visibleError)}
							title={t("close")}
							type="button"
						>
							<Glyph path={CLOSE_PATH} />
						</IconButton>
					</div>
				) : null}
			</div>
		);

	return { controls, notice };
}

// Autonomous goal execution controls shown on the active goal beside the progress bar (distinct from `PlanControl`,
// which sends whole-tree pause/resume requests). Sends person-only `TasksBoard.execution` commands (`start`, `pause`,
// `resume`, `stop`), displays the current phase, short blocked/interrupted reason and reviewer model used, and is
// hidden on history views or empty goals.

import { Button } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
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

/** Compact autonomous execution row: Run until complete, or phase status with Pause/Resume and Stop. */
export function GoalControl({ plain, snapshot, activeView }: GoalControlProps) {
	const { t } = useMessages(messages);
	const action = useAction(plain);

	if (!activeView) return null;
	if (!snapshot.tree.tasks.some((task) => !task.archived)) return null;

	const exec = snapshot.execution;
	const live = isLiveExecution(exec);
	const resumable =
		exec !== undefined && (exec.phase === "paused" || exec.phase === "blocked" || exec.phase === "interrupted");
	const canStart = exec === undefined || exec.phase === "stopped" || exec.phase === "completed";

	const run = (kind: ExecutionAction) => {
		if (action.pending) return;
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

	return (
		<div className={styles.goalControl} data-tasks-goal-control="">
			<div className={styles.goalControlRow}>
				{exec !== undefined && !canStart ? (
					<span className={styles.goalPhase} data-phase={exec.phase} data-tasks-goal-phase={exec.phase}>
						{t(phaseLabelKey(exec.phase))}
					</span>
				) : exec !== undefined ? (
					<span className={styles.goalPhase} data-phase={exec.phase} data-tasks-goal-phase={exec.phase}>
						{t(phaseLabelKey(exec.phase))}
					</span>
				) : null}
				{exec?.reviewer !== undefined ? (
					<span className={styles.goalReviewer} data-tasks-goal-reviewer="">
						{t("goalReviewerUsed", exec.reviewer.provider, exec.reviewer.model)}
					</span>
				) : null}
				<div className={styles.goalControlActions}>
					{canStart ? (
						<Button
							data-tasks-goal-start=""
							density="compact"
							disabled={action.pending}
							hierarchy="secondary"
							onClick={() => run("start")}
							type="button"
						>
							{t("goalRunUntilComplete")}
						</Button>
					) : null}
					{live ? (
						<Button
							data-tasks-goal-pause=""
							density="compact"
							disabled={action.pending}
							hierarchy="secondary"
							onClick={() => run("pause")}
							type="button"
						>
							{t("goalPause")}
						</Button>
					) : null}
					{resumable ? (
						<Button
							data-tasks-goal-resume=""
							density="compact"
							disabled={action.pending}
							hierarchy="secondary"
							onClick={() => run("resume")}
							type="button"
						>
							{t("goalResume")}
						</Button>
					) : null}
					{live || resumable ? (
						<Button
							data-tasks-goal-stop=""
							density="compact"
							disabled={action.pending}
							hierarchy="tertiary"
							onClick={() => run("stop")}
							type="button"
						>
							{t("goalStop")}
						</Button>
					) : null}
				</div>
			</div>
			{exec?.reason !== undefined && exec.reason.trim() !== "" && !canStart ? (
				<div className={styles.goalReason} data-tasks-goal-reason="" role="status">
					{exec.reason}
				</div>
			) : null}
			{action.error === undefined ? null : (
				<div className={styles.actionError}>
					<ErrorLine text={action.error} />
				</div>
			)}
		</div>
	);
}

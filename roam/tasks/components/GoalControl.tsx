import { IconButton, Switch } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import {
	autoMode,
	type CommandId,
	type RequestAction,
	RESUMABLE_EXECUTION_PHASES,
	type ExecutionPhase,
	isLiveExecution,
	type TasksSnapshot,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { PlanControl } from "./PlanControl.tsx";
import type { BoardPlain } from "./projection.ts";
import styles from "./tasks.module.css";

// Material Symbols paths (Apache-2.0, as repackaged by Elanor), matching `PlanControl.tsx`.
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

/** Both summary controls share one tree request and one pending state. */
export function useGoalControl({ plain, snapshot, activeView }: GoalControlProps) {
	const { t } = useMessages(messages);
	const action = useAction(plain);
	const [dismissedError, setDismissedError] = useState<string | undefined>(undefined);

	// Reset dismissal when the user switches goals or the execution state advances.
	useEffect(() => {
		setDismissedError(undefined);
	}, [snapshot.tree.id, snapshot.execution?.epoch, snapshot.execution?.phase]);

	if (!activeView || !snapshot.tree.tasks.some((task) => !task.archived)) {
		return { control: null, auto: null, notice: null };
	}

	const { tree, execution: exec } = snapshot;
	const pending = tree.controlRequests.find(
		(request) => request.status === "pending" && request.scope.task === undefined,
	)?.action;
	const pendingRequest = pending !== undefined;
	const disabled = action.pending || pendingRequest;
	const paused =
		tree.goalPaused ||
		(exec !== undefined && RESUMABLE_EXECUTION_PHASES.has(exec.phase)) ||
		tree.tasks.some((task) => !task.archived && task.execution === "paused");
	const active =
		isLiveExecution(exec) ||
		tree.tasks.some((task) => !task.archived && task.stage === "in_progress" && task.execution === "normal");
	const automatic = autoMode(tree.auto, exec);
	const run = (request: RequestAction) => {
		if (disabled) return;
		setDismissedError(undefined);
		const command = {
			kind: "request-control" as const,
			commandId: uuidv7() as CommandId,
			tree: tree.id,
			expectedRevision: tree.revision,
			action: request,
		};
		void action.run((ctx) => plain.execute({ command }, ctx));
	};
	const control = (
		<PlanControl
			action={paused ? "resume" : active ? "pause" : "start"}
			pending={pending}
			busy={action.pending}
			onRequest={run}
		/>
	);
	const auto = (
		<label className={styles.goalControl} data-tasks-goal-auto="">
			<Switch.Root
				aria-busy={action.pending || undefined}
				aria-disabled={disabled || undefined}
				aria-label={t("goalAuto")}
				checked={automatic}
				disabled={pendingRequest}
				onCheckedChange={(checked) => run(checked ? "auto-on" : "auto-off")}
			>
				<Switch.Thumb />
			</Switch.Root>
			{t("goalAuto")}
		</label>
	);

	const canStart = exec === undefined || exec.phase === "stopped" || exec.phase === "completed";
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
							{exec !== undefined ? (
								<span className={styles.goalPhase} data-phase={exec.phase} data-tasks-goal-phase={exec.phase}>
									{t(phaseLabelKey(exec.phase))}
								</span>
							) : null}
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

	return { control, auto, notice };
}

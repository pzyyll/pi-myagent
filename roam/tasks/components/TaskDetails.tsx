// The task detail drawer: fields, steps with real ids, evidence and result, pause/resume control requests, the
// discussion thread (board-only comments or explicit sends), the task's history, archive/restore and the inline error.
// Every write goes through the same `execute` command path the worker uses; local errors and server refusals show
// without closing the drawer.

import { Button, Drawer, IconButton, Input, TextArea } from "@earendil-works/elanor-react";
import { CloseIcon, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	type CommandId,
	STAGES,
	type StepId,
	type Task,
	type TaskComment,
	type TaskId,
	type TaskPriority,
	type TaskStage,
	type TaskTree,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { type BoardPlain, eventSummary, numberText, priorityLabel, stageLabel, type Translator } from "./projection.ts";
import { EvidenceTags } from "./EvidenceTags.tsx";
import { SelectMenu } from "./SelectMenu.tsx";
import { TasksEmpty } from "./TasksEmpty.tsx";
import styles from "./tasks.module.css";

type StepDraft = { readonly id?: StepId; readonly title: string; readonly done: boolean };

export type TaskDetailsProps = {
	readonly tree: TaskTree;
	/** The task being edited, or `null` for a new one. */
	readonly task: Task | null;
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly plain: BoardPlain;
	readonly onClose: () => void;
};

function lines(text: string): string[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

function deliveryLabel(comment: TaskComment, t: Translator): string {
	if (comment.delivery === "board") return t("deliveryBoard");
	if (comment.delivery === "pending") return t("deliveryPending");
	if (comment.delivery === "sent") return t("deliverySent");
	if (comment.failure === "forbidden") return t("deliveryForbidden");
	if (comment.failure === "unavailable") return t("deliveryUnavailable");
	return t("deliveryFailed");
}

/** The detail drawer for one task or a new one. */
export function TaskDetails({ tree, task, numbers, plain, onClose }: TaskDetailsProps) {
	const { t } = useMessages(messages);
	const saveAction = useAction(plain);
	const commentAction = useAction(plain);
	const controlAction = useAction(plain);
	const archiveAction = useAction(plain);
	const [localError, setLocalError] = useState<string | undefined>(undefined);
	// The task and revision the draft was opened at: the diff and expectedRevision use these, never a newer snapshot, so
	// a concurrent remote change is refused as stale instead of silently overwritten.
	const [baseline] = useState<{ readonly task: Task | null; readonly revision: number }>(() => ({
		task: task === null ? null : (JSON.parse(JSON.stringify(task)) as Task),
		revision: tree.revision,
	}));
	const baseTask = baseline.task;
	const baseRevision = baseline.revision;

	const [title, setTitle] = useState(task?.title ?? "");
	const [note, setNote] = useState(task?.note ?? "");
	const [owner, setOwner] = useState(task?.owner ?? "");
	const [weight, setWeight] = useState(String(task?.weight ?? 1));
	const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? "normal");
	const [stage, setStage] = useState<TaskStage>(task?.stage ?? "todo");
	const [blockReason, setBlockReason] = useState(task?.blockReason ?? "");
	const [result, setResult] = useState(task?.result ?? "");
	const [evidence, setEvidence] = useState((task?.evidence ?? []).join("\n"));
	const [requiresReview, setRequiresReview] = useState(task?.requiresReview ?? false);
	const [steps, setSteps] = useState<readonly StepDraft[]>(
		(task?.steps ?? []).map((step) => ({ id: step.id, title: step.title, done: step.done })),
	);
	const [commentText, setCommentText] = useState("");

	const archived = task?.archived === true;
	const error = localError ?? saveAction.error ?? commentAction.error ?? controlAction.error ?? archiveAction.error;
	const stageOptions = STAGES.map((value) => ({ value, label: stageLabel(value, t) }));
	const priorityOptions = (["low", "normal", "high"] as const).map((value) => ({
		value,
		label: priorityLabel(value, t),
	}));

	const updateStep = (index: number, patch: Partial<StepDraft>) => {
		setSteps((previous) => previous.map((step, i) => (i === index ? { ...step, ...patch } : step)));
	};

	const save = async () => {
		setLocalError(undefined);
		const nextTitle = title.trim();
		if (nextTitle === "") {
			setLocalError(t("titleRequired"));
			return;
		}
		const nextWeight = Number(weight.trim());
		if (!Number.isInteger(nextWeight) || nextWeight < 1 || nextWeight > 100) {
			setLocalError(t("invalidWeight"));
			return;
		}
		const evidenceLines = lines(evidence);
		const stepInputs = steps.map((step) => ({
			...(step.id === undefined ? {} : { id: step.id }),
			title: step.title.trim(),
			done: step.done,
		}));
		if (baseTask === null) {
			const command = {
				kind: "create",
				commandId: uuidv7() as CommandId,
				tree: tree.id,
				expectedRevision: tree.revision,
				tasks: [
					{
						title: nextTitle,
						note,
						owner: owner.trim(),
						weight: nextWeight,
						priority,
						stage,
						requiresReview,
						steps: stepInputs,
						evidence: evidenceLines,
						result,
					},
				],
			} as Command;
			const outcome = await saveAction.run((ctx) => plain.execute({ command }, ctx));
			if (outcome.kind === "done") onClose();
			return;
		}
		const patch: {
			title?: string;
			note?: string;
			owner?: string;
			weight?: number;
			priority?: TaskPriority;
			stage?: TaskStage;
			requiresReview?: boolean;
			blockReason?: string | null;
			steps?: typeof stepInputs;
			evidence?: string[];
			result?: string;
		} = {};
		if (nextTitle !== baseTask.title) patch.title = nextTitle;
		if (note !== baseTask.note) patch.note = note;
		if (owner.trim() !== baseTask.owner) patch.owner = owner.trim();
		if (nextWeight !== baseTask.weight) patch.weight = nextWeight;
		if (priority !== baseTask.priority) patch.priority = priority;
		if (stage !== baseTask.stage) patch.stage = stage;
		if (requiresReview !== baseTask.requiresReview) patch.requiresReview = requiresReview;
		const nextBlock = blockReason.trim() === "" ? null : blockReason.trim();
		if (nextBlock !== (baseTask.blockReason ?? null)) patch.blockReason = nextBlock;
		if (JSON.stringify(stepInputs) !== JSON.stringify(baseTask.steps)) patch.steps = stepInputs;
		if (JSON.stringify(evidenceLines) !== JSON.stringify(baseTask.evidence)) patch.evidence = evidenceLines;
		if (result !== baseTask.result) patch.result = result;
		if (Object.keys(patch).length === 0) {
			onClose();
			return;
		}
		const command = {
			kind: "update",
			commandId: uuidv7() as CommandId,
			tree: tree.id,
			expectedRevision: baseRevision,
			task: baseTask.id,
			...patch,
		} as Command;
		const outcome = await saveAction.run((ctx) => plain.execute({ command }, ctx));
		if (outcome.kind === "done") onClose();
	};

	const postComment = async (deliver: boolean) => {
		if (task === null) return;
		setLocalError(undefined);
		const text = commentText.trim();
		if (text === "") {
			setLocalError(t("commentRequired"));
			return;
		}
		const command = {
			kind: "comment",
			commandId: uuidv7() as CommandId,
			tree: tree.id,
			expectedRevision: tree.revision,
			task: task.id,
			text,
			...(deliver ? { deliver: true } : {}),
		} as Command;
		const outcome = await commentAction.run((ctx) => plain.execute({ command }, ctx));
		if (outcome.kind === "done") setCommentText("");
	};

	const requestControl = async (action: "pause" | "resume") => {
		if (task === null) return;
		setLocalError(undefined);
		const command = {
			kind: "request-control",
			commandId: uuidv7() as CommandId,
			tree: tree.id,
			expectedRevision: tree.revision,
			action,
			task: task.id,
		} as Command;
		await controlAction.run((ctx) => plain.execute({ command }, ctx));
	};

	const setArchived = async (next: boolean) => {
		if (task === null) return;
		setLocalError(undefined);
		const command = {
			kind: "archive",
			commandId: uuidv7() as CommandId,
			tree: tree.id,
			expectedRevision: tree.revision,
			task: task.id,
			archived: next,
		} as Command;
		const outcome = await archiveAction.run((ctx) => plain.execute({ command }, ctx));
		if (outcome.kind === "done") onClose();
	};

	const number = task === null ? 0 : (numbers.get(task.id) ?? 0);
	const pendingRequest =
		task === null
			? undefined
			: tree.controlRequests.find((request) => request.status === "pending" && request.scope.task === task.id);
	const comments = task === null ? [] : tree.comments.filter((comment) => comment.task === task.id);
	const history = task === null ? [] : [...tree.events].filter((event) => event.task === task.id).reverse();

	const evidenceLines = lines(evidence);
	const showControl =
		task !== null &&
		!archived &&
		(pendingRequest !== undefined ||
			task.execution === "paused" ||
			(task.stage === "in_progress" && task.execution === "normal"));

	return (
		<Drawer.Root
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			open
			swipeDirection="left"
		>
			<Drawer.Portal>
				<Drawer.Backdrop />
				<Drawer.Viewport>
					<Drawer.Popup className={styles.drawer} data-tasks-detail="">
						<div className={styles.drawerHead}>
							<Drawer.Title className={styles.drawerTitle}>
								{task === null ? t("newTaskTitle") : `${numberText(number)} / ${t("detailTitle")}`}
							</Drawer.Title>
							<IconButton aria-label={t("close")} density="compact" hierarchy="tertiary" onClick={onClose}>
								<CloseIcon />
							</IconButton>
						</div>
						<div className={styles.form}>
							<label className={styles.field} data-detail-field="title">
								<span>{t("fieldTitle")}</span>
								<Input
									aria-label={t("fieldTitle")}
									className={styles.titleInput}
									disabled={archived}
									maxLength={120}
									onChange={(event) => setTitle(event.currentTarget.value)}
									value={title}
								/>
							</label>
							<div className={styles.fieldRow}>
								<div className={styles.field} data-detail-field="stage">
									<span>{t("fieldStage")}</span>
									<SelectMenu
										className={styles.fieldSelect}
										disabled={archived}
										label={t("fieldStage")}
										onChange={setStage}
										options={stageOptions}
										value={stage}
									/>
								</div>
								<label className={styles.field} data-detail-field="owner">
									<span>{t("fieldOwner")}</span>
									<Input
										aria-label={t("fieldOwner")}
										disabled={archived}
										maxLength={40}
										onChange={(event) => setOwner(event.currentTarget.value)}
										placeholder={t("ownerPlaceholder")}
										value={owner}
									/>
								</label>
							</div>
							<div className={styles.fieldRow}>
								<label className={styles.field} data-detail-field="weight">
									<span>{t("fieldWeight")}</span>
									<Input
										aria-label={t("fieldWeight")}
										disabled={archived}
										inputMode="numeric"
										onChange={(event) => setWeight(event.currentTarget.value)}
										value={weight}
									/>
								</label>
								{task === null ? null : (
									<div className={styles.controlField} data-detail-field="control" data-tasks-control="">
										{pendingRequest === undefined ? (
											showControl ? (
												<Button
													density="compact"
													disabled={controlAction.pending}
													hierarchy="secondary"
													onClick={() =>
														void requestControl(task.execution === "paused" ? "resume" : "pause")
													}
													type="button"
												>
													{task.execution === "paused" ? t("resumeTask") : t("pauseTask")}
												</Button>
											) : null
										) : (
											<p
												className={styles.pendingRequest}
												data-control-pending={pendingRequest.action}
												role="status"
											>
												{pendingRequest.action === "pause" ? t("pausePending") : t("resumePending")}
											</p>
										)}
									</div>
								)}
							</div>
							{task === null || !showControl ? null : <small className={styles.hint}>{t("pauseHint")}</small>}
							<label className={styles.field} data-detail-field="priority">
								<span>{t("fieldPriority")}</span>
								<SelectMenu
									className={styles.fieldSelect}
									disabled={archived}
									label={t("fieldPriority")}
									onChange={setPriority}
									options={priorityOptions}
									value={priority}
								/>
							</label>
							{task === null ? null : (
								<label className={styles.field} data-detail-field="block">
									<span>{t("fieldBlockReason")}</span>
									<Input
										aria-label={t("fieldBlockReason")}
										disabled={archived}
										maxLength={180}
										onChange={(event) => setBlockReason(event.currentTarget.value)}
										placeholder={t("blockReasonPlaceholder")}
										value={blockReason}
									/>
								</label>
							)}
							<label className={styles.checkField} data-detail-field="review">
								<input
									checked={requiresReview}
									disabled={archived}
									onChange={(event) => setRequiresReview(event.currentTarget.checked)}
									type="checkbox"
								/>
								<span>{t("fieldRequiresReview")}</span>
							</label>
							<label className={styles.field} data-detail-field="note">
								<span>{t("fieldNote")}</span>
								<TextArea
									aria-label={t("fieldNote")}
									disabled={archived}
									maxLength={1500}
									onValueChange={(value: string) => setNote(value)}
									rows={3}
									value={note}
								/>
							</label>
							<section className={styles.detailSection} data-detail-field="steps">
								<b>{t("fieldSteps")}</b>
								<div className={styles.stepsEditor}>
									{steps.map((step, index) => (
										<div className={styles.stepRow} data-step-row="" key={step.id ?? `new-${index}`}>
											<input
												aria-label={`${t("stepPlaceholder")}: ${step.title}`}
												checked={step.done}
												disabled={archived}
												onChange={(event) => updateStep(index, { done: event.currentTarget.checked })}
												type="checkbox"
											/>
											<Input
												aria-label={t("stepPlaceholder")}
												disabled={archived}
												maxLength={200}
												onChange={(event) => updateStep(index, { title: event.currentTarget.value })}
												placeholder={t("stepPlaceholder")}
												value={step.title}
											/>
											<IconButton
												aria-label={t("removeStep")}
												density="compact"
												disabled={archived}
												hierarchy="tertiary"
												onClick={() => setSteps((previous) => previous.filter((_, i) => i !== index))}
											>
												<CloseIcon />
											</IconButton>
										</div>
									))}
								</div>
								<Button
									density="compact"
									disabled={archived}
									hierarchy="tertiary"
									onClick={() => setSteps((previous) => [...previous, { title: "", done: false }])}
									type="button"
								>
									{t("addStep")}
								</Button>
							</section>
							<label className={styles.field} data-detail-field="evidence">
								<span>{t("fieldEvidence")}</span>
								<TextArea
									aria-label={t("fieldEvidence")}
									disabled={archived}
									maxLength={2000}
									onValueChange={(value: string) => setEvidence(value)}
									placeholder={t("evidencePlaceholder")}
									rows={3}
									value={evidence}
								/>
								<div className={styles.chips} data-evidence-preview="">
									<EvidenceTags lines={evidenceLines} />
								</div>
							</label>
							<label className={styles.field} data-detail-field="result">
								<span>{t("fieldResult")}</span>
								<TextArea
									aria-label={t("fieldResult")}
									disabled={archived}
									maxLength={2000}
									onValueChange={(value: string) => setResult(value)}
									rows={2}
									value={result}
								/>
							</label>
							{task === null ? null : (
								<section
									className={`${styles.detailSection} ${styles.thread}`}
									data-detail-field="discussion"
									data-tasks-discussion=""
								>
									<b>{t("threadTitle")}</b>
									<div className={styles.comments}>
										{comments.length === 0 ? <TasksEmpty compact level={4} title={t("noComments")} /> : null}
										{comments.map((comment) => (
											<div
												className={styles.comment}
												data-comment-delivery={comment.delivery}
												key={comment.id}
											>
												<small>
													{comment.actor.name} · {deliveryLabel(comment, t)}
												</small>
												<p>{comment.text}</p>
											</div>
										))}
									</div>
									<TextArea
										aria-label={t("commentLabel")}
										maxLength={1500}
										onValueChange={(value: string) => setCommentText(value)}
										placeholder={t("commentPlaceholder")}
										rows={2}
										value={commentText}
									/>
									<div className={styles.inlineActions}>
										<Button
											density="compact"
											disabled={commentAction.pending}
											hierarchy="tertiary"
											onClick={() => void postComment(false)}
											type="button"
										>
											{t("postOnly")}
										</Button>
										<Button
											density="compact"
											disabled={commentAction.pending}
											hierarchy="secondary"
											onClick={() => void postComment(true)}
											type="button"
										>
											{t("postAndSend")}
										</Button>
									</div>
								</section>
							)}
							{task === null ? null : (
								<section className={styles.detailSection} data-detail-field="history" data-tasks-history="">
									<b>{t("historyTitle")}</b>
									<ul className={styles.history}>
										{history.map((event) => (
											<li key={event.id}>
												<small>
													{new Date(event.at).toLocaleDateString(undefined, {
														year: "numeric",
														month: "short",
														day: "numeric",
													})}{" "}
													{new Date(event.at).toLocaleTimeString(undefined, {
														hour: "2-digit",
														minute: "2-digit",
														hour12: false,
													})}
													{" · "}
													{event.actor.name}
												</small>{" "}
												<span>{eventSummary(event, tree, numbers, t)}</span>
											</li>
										))}
									</ul>
								</section>
							)}
							{error === undefined ? null : (
								<div className={styles.error}>
									<ErrorLine text={error} />
								</div>
							)}
							<div className={styles.formActions} data-detail-actions="">
								{task === null ? null : (
									<Button
										density="compact"
										disabled={archiveAction.pending}
										hierarchy="tertiary"
										onClick={() => void setArchived(!task.archived)}
										type="button"
									>
										{task.archived ? t("restore") : t("archive")}
									</Button>
								)}
								<div className={styles.grow} />
								<Button density="compact" hierarchy="tertiary" onClick={onClose} type="button">
									{t("cancel")}
								</Button>
								<Button
									density="compact"
									disabled={archived || saveAction.pending}
									hierarchy="primary"
									onClick={() => void save()}
									type="button"
								>
									{t("save")}
								</Button>
							</div>
						</div>
					</Drawer.Popup>
				</Drawer.Viewport>
			</Drawer.Portal>
		</Drawer.Root>
	);
}

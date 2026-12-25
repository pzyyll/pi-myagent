// The task detail dialog: a centered two-column modal (main content on the left, compact property rail and collapsible
// activity log on the right) wrapping cleanly to one column on narrow panes. Every write goes through the shared
// `execute` command with the baseline revision so concurrent remote changes conflict instead of silently overwriting.

import { Button, IconButton, Input, Modal, Switch, TextArea } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	CheckIcon,
	ChevronRightIcon,
	CloseIcon,
	ErrorLine,
	ExpandMoreIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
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
import { EVIDENCE_DIFF } from "./EvidenceTags.tsx";
import { type BoardPlain, eventDetail, numberText, priorityLabel, stageLabel, type Translator } from "./projection.ts";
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

function deliveryTone(comment: TaskComment): string {
	if (comment.delivery === "sent") return styles.pillPositive;
	if (comment.delivery === "pending") return styles.pillWarning;
	if (comment.delivery === "failed") return styles.pillNegative;
	return "";
}

function formatShortTime(at: number): string {
	const date = new Date(at);
	return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${date.toLocaleTimeString(
		undefined,
		{ hour: "2-digit", minute: "2-digit", hour12: false },
	)}`;
}

/** The detail modal for one task or a new one. */
export function TaskDetails({ tree, task, numbers, plain, onClose }: TaskDetailsProps) {
	const { t } = useMessages(messages);
	const saveAction = useAction(plain);
	const commentAction = useAction(plain);
	const controlAction = useAction(plain);
	const archiveAction = useAction(plain);
	const [localError, setLocalError] = useState<string | undefined>(undefined);
	// Keep the snapshot baseline from open time so saves diff against it and fail on concurrent remote edits.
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
	const [blockExpanded, setBlockExpanded] = useState(() => (task?.blockReason ?? "").trim() !== "");
	const [result, setResult] = useState(task?.result ?? "");
	const [evidence, setEvidence] = useState((task?.evidence ?? []).join("\n"));
	const [editingEvidence, setEditingEvidence] = useState(() => (task?.evidence.length ?? 0) === 0);
	const [requiresReview, setRequiresReview] = useState(task?.requiresReview ?? false);
	const [steps, setSteps] = useState<readonly StepDraft[]>(
		(task?.steps ?? []).map((step) => ({ id: step.id, title: step.title, done: step.done })),
	);
	const [commentText, setCommentText] = useState("");
	const [historyOpen, setHistoryOpen] = useState(true);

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
	const doneSteps = steps.filter((step) => step.done).length;
	const showControl =
		task !== null &&
		!archived &&
		(pendingRequest !== undefined ||
			task.execution === "paused" ||
			(task.stage === "in_progress" && task.execution === "normal"));
	const showBlockedPill = task !== null && blockReason.trim() !== "";
	const showEvidenceEditor = !archived && editingEvidence;

	return (
		<Modal.Root
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			open
		>
			<Modal.Portal>
				<Modal.Backdrop />
				<Modal.Viewport>
					<Modal.Popup className={styles.drawer} data-tasks-detail="">
						<header className={styles.drawerHead}>
							<Modal.Title className={styles.drawerTitle}>
								<span className={styles.detailIdChip}>
									{task === null ? t("newTaskTitle") : numberText(number)}
								</span>
								<span aria-hidden="true" className={styles.detailHeadSep}>
									/
								</span>
								<span className={styles.detailHeadStage}>
									<span aria-hidden="true" className={styles.statusDot} data-stage={stage} />
									<span>{stageLabel(stage, t)}</span>
								</span>
								{requiresReview ? (
									<span className={`${styles.detailPill} ${styles.pillWarning}`}>{t("needsReviewShort")}</span>
								) : null}
								{showBlockedPill ? (
									<span className={`${styles.detailPill} ${styles.pillNegative}`}>{t("blockedBadge")}</span>
								) : null}
								{archived ? <span className={styles.detailPill}>{t("archivedBadge")}</span> : null}
							</Modal.Title>
							{steps.length > 0 ? (
								<span className={styles.detailHeadMeta}>{t("stepsCount", doneSteps, steps.length)}</span>
							) : null}
							<IconButton aria-label={t("close")} density="compact" hierarchy="tertiary" onClick={onClose}>
								<CloseIcon />
							</IconButton>
						</header>

						<div className={styles.detailBody}>
							<div className={styles.detailMain}>
								<div className={styles.detailTitleField} data-detail-field="title">
									<Input
										aria-label={t("fieldTitle")}
										className={styles.titleInput}
										disabled={archived}
										maxLength={120}
										onChange={(event) => setTitle(event.currentTarget.value)}
										placeholder={t("fieldTitle")}
										value={title}
									/>
								</div>

								<section className={styles.detailBlock} data-detail-field="note">
									<div className={styles.detailBlockHead}>
										<h3 className={styles.detailBlockTitle}>{t("fieldNote")}</h3>
									</div>
									<TextArea
										aria-label={t("fieldNote")}
										className={styles.detailNoteArea}
										disabled={archived}
										maxLength={1500}
										onValueChange={(value: string) => setNote(value)}
										rows={3}
										value={note}
									/>
								</section>

								<section className={styles.detailBlock} data-detail-field="steps">
									<div className={styles.detailBlockHead}>
										<h3 className={styles.detailBlockTitle}>{t("fieldSteps")}</h3>
										<span className={styles.detailBlockMeta}>{t("stepRatio", doneSteps, steps.length)}</span>
										{steps.length > 0 ? (
											<span aria-hidden="true" className={styles.detailStepsBar}>
												<span
													className={styles.detailStepsFill}
													style={{ inlineSize: `${(doneSteps / steps.length) * 100}%` }}
												/>
											</span>
										) : null}
									</div>
									<div className={styles.stepsCard}>
										{steps.map((step, index) => (
											<div
												className={step.done ? `${styles.stepRow} ${styles.stepRowDone}` : styles.stepRow}
												data-step-row=""
												key={step.id ?? `new-${index}`}
											>
												<input
													aria-label={`${t("stepPlaceholder")}: ${step.title}`}
													checked={step.done}
													disabled={archived}
													onChange={(event) => updateStep(index, { done: event.currentTarget.checked })}
													type="checkbox"
												/>
												<Input
													aria-label={t("stepPlaceholder")}
													className={styles.stepInput}
													disabled={archived}
													maxLength={200}
													onChange={(event) => updateStep(index, { title: event.currentTarget.value })}
													placeholder={t("stepPlaceholder")}
													value={step.title}
												/>
												<IconButton
													aria-label={t("removeStep")}
													className={styles.stepRemove}
													density="compact"
													disabled={archived}
													hierarchy="tertiary"
													onClick={() => setSteps((previous) => previous.filter((_, i) => i !== index))}
												>
													<CloseIcon />
												</IconButton>
											</div>
										))}
										{archived ? null : (
											<Button
												className={styles.addStepRow}
												density="compact"
												hierarchy="tertiary"
												onClick={() => setSteps((previous) => [...previous, { title: "", done: false }])}
												type="button"
											>
												<AddIcon aria-hidden="true" className={styles.inlineIcon} />
												<span>{t("addStep")}</span>
											</Button>
										)}
									</div>
								</section>

								<section className={styles.detailBlock} data-detail-field="evidence">
									<div className={styles.detailBlockHead}>
										<h3 className={styles.detailBlockTitle}>{t("evidenceTitle")}</h3>
										<span className={styles.detailBlockMeta}>{t("itemsCount", evidenceLines.length)}</span>
										{!archived && (evidenceLines.length > 0 || showEvidenceEditor) ? (
											<Button
												className={styles.detailBlockAction}
												density="compact"
												hierarchy="tertiary"
												onClick={() => setEditingEvidence((prev) => !prev)}
												type="button"
											>
												{showEvidenceEditor ? t("doneEditing") : t("editLines")}
											</Button>
										) : null}
									</div>
									{showEvidenceEditor ? (
										<TextArea
											aria-label={t("fieldEvidence")}
											className={styles.detailNoteArea}
											disabled={archived}
											maxLength={2000}
											onValueChange={(value: string) => setEvidence(value)}
											placeholder={t("evidencePlaceholder")}
											rows={4}
											value={evidence}
										/>
									) : (
										<div className={styles.evidenceList} data-evidence-preview="">
											{evidenceLines.length === 0 ? (
												<span className={styles.detailMuted}>{t("evidencePlaceholder")}</span>
											) : (
												evidenceLines.map((line, index) => {
													const diff = EVIDENCE_DIFF.exec(line);
													return (
														<div
															className={styles.evidenceRow}
															data-evidence-tag={diff === null ? "check" : "diff"}
															key={`${index}-${line}`}
														>
															<CheckIcon aria-hidden="true" className={styles.evidenceIcon} />
															{diff === null ? (
																<span className={styles.evidenceText}>{line}</span>
															) : (
																<span className={styles.evidenceText}>
																	<span className={styles.evidenceDiff}>{diff[1]}</span>{" "}
																	<b className={styles.diffAdd}>{`+${diff[2]}`}</b>{" "}
																	<b className={styles.diffDel}>{`−${diff[3]}`}</b>
																</span>
															)}
														</div>
													);
												})
											)}
										</div>
									)}
								</section>

								<section className={styles.detailBlock} data-detail-field="result">
									<div className={styles.detailBlockHead}>
										<h3 className={styles.detailBlockTitle}>{t("fieldResult")}</h3>
									</div>
									<div className={styles.resultCard}>
										<TextArea
											aria-label={t("fieldResult")}
											className={styles.resultInput}
											disabled={archived}
											maxLength={2000}
											onValueChange={(value: string) => setResult(value)}
											rows={2}
											value={result}
										/>
									</div>
								</section>

								{task === null ? null : (
									<section
										className={styles.detailBlock}
										data-detail-field="discussion"
										data-tasks-discussion=""
									>
										<div className={styles.detailBlockHead}>
											<h3 className={styles.detailBlockTitle}>{t("threadTitle")}</h3>
											<span className={styles.detailBlockMeta}>{t("commentsCount", comments.length)}</span>
										</div>
										<div className={styles.comments}>
											{comments.length === 0 ? (
												<TasksEmpty compact level={4} title={t("noComments")} />
											) : null}
											{comments.map((comment) => (
												<div
													className={styles.comment}
													data-comment-delivery={comment.delivery}
													key={comment.id}
												>
													<div className={styles.commentMeta}>
														<strong className={styles.commentAuthor}>{comment.actor.name}</strong>
														<span className={styles.detailBlockMeta}>{formatShortTime(comment.at)}</span>
														<span className={`${styles.detailPill} ${deliveryTone(comment)}`}>
															{deliveryLabel(comment, t)}
														</span>
													</div>
													<p>{comment.text}</p>
												</div>
											))}
										</div>
										<div className={styles.commentComposer}>
											<TextArea
												aria-label={t("commentLabel")}
												className={styles.commentInput}
												maxLength={1500}
												onValueChange={(value: string) => setCommentText(value)}
												placeholder={t("commentPlaceholder")}
												rows={2}
												value={commentText}
											/>
											<div className={styles.commentActions}>
												<Button
													className={styles.commentOnlyButton}
													density="compact"
													disabled={commentAction.pending}
													hierarchy="tertiary"
													onClick={() => void postComment(false)}
													type="button"
												>
													{t("postOnly")}
												</Button>
												<Button
													className={styles.commentSendButton}
													density="compact"
													disabled={commentAction.pending}
													hierarchy="secondary"
													onClick={() => void postComment(true)}
													type="button"
												>
													{t("postAndSend")}
												</Button>
											</div>
										</div>
									</section>
								)}
							</div>

							<aside className={styles.detailRail}>
								<div className={styles.detailProps}>
									<div className={styles.propRow} data-detail-field="stage">
										<span className={styles.propLabel}>{t("fieldStage")}</span>
										<SelectMenu
											className={styles.propSelect}
											disabled={archived}
											label={t("fieldStage")}
											onChange={setStage}
											options={stageOptions}
											value={stage}
										/>
									</div>
									<label className={styles.propRow} data-detail-field="owner">
										<span className={styles.propLabel}>{t("fieldOwner")}</span>
										<Input
											aria-label={t("fieldOwner")}
											className={styles.propInput}
											disabled={archived}
											maxLength={40}
											onChange={(event) => setOwner(event.currentTarget.value)}
											placeholder={t("ownerPlaceholder")}
											value={owner}
										/>
									</label>
									<div className={styles.propRow} data-detail-field="priority">
										<span className={styles.propLabel}>{t("fieldPriority")}</span>
										<SelectMenu
											className={styles.propSelect}
											disabled={archived}
											label={t("fieldPriority")}
											onChange={setPriority}
											options={priorityOptions}
											value={priority}
										/>
									</div>
									<label className={styles.propRow} data-detail-field="weight">
										<span className={styles.propLabel}>{t("fieldWeight")}</span>
										<Input
											aria-label={t("fieldWeight")}
											className={styles.propInput}
											disabled={archived}
											inputMode="numeric"
											onChange={(event) => setWeight(event.currentTarget.value)}
											value={weight}
										/>
									</label>
									<div className={styles.toggleRow} data-detail-field="review">
										<span className={styles.propLabel}>{t("needsReviewShort")}</span>
										<Switch.Root
											aria-label={t("fieldRequiresReview")}
											checked={requiresReview}
											disabled={archived}
											onCheckedChange={setRequiresReview}
										>
											<Switch.Thumb />
										</Switch.Root>
									</div>
								</div>

								{task === null ? null : (
									<div data-detail-field="block">
										{blockExpanded || blockReason.trim() !== "" ? (
											<div className={styles.blockBox}>
												<div className={styles.blockHead}>
													<span>{t("blockedBadge")}</span>
													{archived ? null : (
														<Button
															className={styles.blockClear}
															density="compact"
															hierarchy="tertiary"
															onClick={() => {
																setBlockReason("");
																setBlockExpanded(false);
															}}
															type="button"
														>
															{t("clearBlock")}
														</Button>
													)}
												</div>
												<Input
													aria-label={t("fieldBlockReason")}
													className={styles.blockInput}
													disabled={archived}
													maxLength={180}
													onChange={(event) => setBlockReason(event.currentTarget.value)}
													placeholder={t("blockReasonPlaceholder")}
													value={blockReason}
												/>
											</div>
										) : archived ? null : (
											<Button
												className={styles.blockTrigger}
												density="compact"
												hierarchy="tertiary"
												onClick={() => setBlockExpanded(true)}
												type="button"
											>
												{t("markBlocked")}
											</Button>
										)}
									</div>
								)}

								{showControl ? (
									<div className={styles.execCard} data-detail-field="control" data-tasks-control="">
										<div className={styles.detailBlockHead}>
											<span className={styles.detailBlockTitle}>{t("executionTitle")}</span>
											{pendingRequest === undefined ? null : (
												<span className={`${styles.detailPill} ${styles.pillWarning}`}>
													{pendingRequest.action === "pause" ? t("pauseTask") : t("resumeTask")}
												</span>
											)}
										</div>
										{pendingRequest === undefined ? (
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
										) : (
											<p
												className={styles.pendingRequest}
												data-control-pending={pendingRequest.action}
												role="status"
											>
												{pendingRequest.action === "pause" ? t("pausePending") : t("resumePending")}
											</p>
										)}
										<small className={styles.hint}>{t("pauseHint")}</small>
									</div>
								) : null}

								{task === null ? null : (
									<>
										<div className={styles.railDivider} />
										<section data-detail-field="history" data-tasks-history="">
											<Button
												aria-expanded={historyOpen}
												className={styles.activityToggle}
												density="compact"
												hierarchy="tertiary"
												onClick={() => setHistoryOpen((prev) => !prev)}
												type="button"
											>
												<span>{`${t("historyTitle")} · ${history.length}`}</span>
												{historyOpen ? (
													<ExpandMoreIcon aria-hidden="true" className={styles.inlineIcon} />
												) : (
													<ChevronRightIcon aria-hidden="true" className={styles.inlineIcon} />
												)}
											</Button>
											{historyOpen ? (
												<ul className={styles.history}>
													{history.map((event) => (
														<li key={event.id}>
															<span>{`${eventDetail(event, t)} · ${event.actor.name}`}</span>
															<small>{formatShortTime(event.at)}</small>
														</li>
													))}
												</ul>
											) : null}
										</section>
									</>
								)}
							</aside>
						</div>

						{error === undefined ? null : (
							<div className={styles.detailError}>
								<ErrorLine text={error} />
							</div>
						)}

						<footer className={styles.formActions} data-detail-actions="">
							{task === null ? null : (
								<Button
									className={task.archived ? undefined : styles.archiveButton}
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
								{task === null ? t("createTask") : t("save")}
							</Button>
						</footer>
					</Modal.Popup>
				</Modal.Viewport>
			</Modal.Portal>
		</Modal.Root>
	);
}

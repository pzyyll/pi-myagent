// The task detail secondary page: an embedded single-column view inside the Tasks side pane with a sticky back bar,
// KPI summary cards, compact property grid, collapsible activity log (collapsed by default), and sticky footer with
// secondary confirmation when discarding unsaved changes. Every write goes through the shared `execute` command with
// the baseline revision so concurrent remote changes conflict instead of silently overwriting.

import { Button, IconButton, Input, Switch, TextArea } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ArrowBackIcon,
	CheckIcon,
	ChevronRightIcon,
	CloseIcon,
	EditIcon,
	ErrorLine,
	ExpandMoreIcon,
	TaskAltIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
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
import { displayPercent, type TreeMeasure } from "../domain/progress.ts";
import { messages } from "../messages.ts";
import { EVIDENCE_DIFF } from "./EvidenceTags.tsx";
import { type BoardPlain, eventDetail, numberText, priorityLabel, stageLabel, type Translator } from "./projection.ts";
import { PersonCheckGlyph, ReviewMark } from "./ReviewMark.tsx";
import { SelectMenu } from "./SelectMenu.tsx";
import { TasksEmpty } from "./TasksEmpty.tsx";
import styles from "./tasks.module.css";

type StepDraft = { readonly id?: StepId; readonly title: string; readonly done: boolean };

export type TaskDetailsProps = {
	readonly tree: TaskTree;
	/** The task being edited, or `null` for a new one. */
	readonly task: Task | null;
	readonly numbers: ReadonlyMap<TaskId, number>;
	readonly measure?: TreeMeasure;
	readonly plain: BoardPlain;
	readonly readOnly?: boolean;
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

function stagePillTone(value: TaskStage): string {
	if (value === "done") return styles.pillPositive;
	if (value === "review") return styles.pillWarning;
	if (value === "in_progress") return styles.pillInfo;
	return "";
}

function formatShortTime(at: number): string {
	const date = new Date(at);
	return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${date.toLocaleTimeString(
		undefined,
		{ hour: "2-digit", minute: "2-digit", hour12: false },
	)}`;
}

/** The embedded secondary detail page for one task or a new one. */
export function TaskDetails({ tree, task, numbers, measure, plain, readOnly = false, onClose }: TaskDetailsProps) {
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
	const [requiresReview, setRequiresReview] = useState((task?.requiresReview ?? false) || task?.stage === "review");
	const [steps, setSteps] = useState<readonly StepDraft[]>(
		(task?.steps ?? []).map((step) => ({ id: step.id, title: step.title, done: step.done })),
	);
	const [commentText, setCommentText] = useState("");
	const [historyOpen, setHistoryOpen] = useState(false);
	const [confirmingDiscard, setConfirmingDiscard] = useState(false);

	const archived = task?.archived === true;
	const done = stage === "done";
	const reviewLocked = stage === "review";
	const editLocked = archived || done || readOnly;
	const error = localError ?? saveAction.error ?? commentAction.error ?? controlAction.error ?? archiveAction.error;
	const stageOptions = STAGES.map((value) => ({ value, label: stageLabel(value, t) }));
	const priorityOptions = (["low", "normal", "high"] as const).map((value) => ({
		value,
		label: priorityLabel(value, t),
	}));

	const evidenceLines = lines(evidence);
	const stepInputs = steps.map((step) => ({
		...(step.id === undefined ? {} : { id: step.id }),
		title: step.title.trim(),
		done: step.done,
	}));
	const nextBlock = blockReason.trim() === "" ? null : blockReason.trim();
	const isDirty =
		baseTask === null
			? title.trim() !== "" ||
				note !== "" ||
				owner.trim() !== "" ||
				weight.trim() !== "1" ||
				priority !== "normal" ||
				stage !== "todo" ||
				requiresReview !== false ||
				steps.length > 0 ||
				evidenceLines.length > 0 ||
				result !== ""
			: title.trim() !== baseTask.title ||
				note !== baseTask.note ||
				owner.trim() !== baseTask.owner ||
				weight.trim() !== String(baseTask.weight) ||
				priority !== baseTask.priority ||
				stage !== baseTask.stage ||
				requiresReview !== ((baseTask.requiresReview ?? false) || baseTask.stage === "review") ||
				nextBlock !== (baseTask.blockReason ?? null) ||
				JSON.stringify(stepInputs) !== JSON.stringify(baseTask.steps) ||
				JSON.stringify(evidenceLines) !== JSON.stringify(baseTask.evidence) ||
				result !== baseTask.result ||
				commentText.trim() !== "";
	const showDiscardConfirm = confirmingDiscard && isDirty;

	useEffect(() => {
		if (!isDirty && confirmingDiscard) setConfirmingDiscard(false);
	}, [isDirty, confirmingDiscard]);

	const requestClose = () => {
		if (!isDirty) {
			onClose();
			return;
		}
		setConfirmingDiscard(true);
	};

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (document.querySelector('[role="listbox"]') !== null) return;
			if (confirmingDiscard && isDirty) {
				event.preventDefault();
				setConfirmingDiscard(false);
				return;
			}
			event.preventDefault();
			if (!isDirty) onClose();
			else setConfirmingDiscard(true);
		};
		document.addEventListener("keydown", handleKeyDown);
		return () => document.removeEventListener("keydown", handleKeyDown);
	}, [confirmingDiscard, isDirty, onClose]);

	const updateStep = (index: number, patch: Partial<StepDraft>) => {
		setSteps((previous) => previous.map((step, i) => (i === index ? { ...step, ...patch } : step)));
	};

	const save = async () => {
		if (readOnly) return;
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
		if (task === null || readOnly) return;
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
		if (task === null || readOnly) return;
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
		if (task === null || readOnly) return;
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

	const doneSteps = steps.filter((step) => step.done).length;
	const hasActiveChildren = task !== null && tree.tasks.some((item) => !item.archived && item.parentId === task.id);
	const taskPercent =
		stage === "done"
			? 100
			: hasActiveChildren
				? (measure?.nodes[task.id]?.percent ?? 0)
				: steps.length > 0
					? displayPercent(doneSteps / steps.length, false)
					: 0;
	const showControl =
		!readOnly &&
		task !== null &&
		!archived &&
		(pendingRequest !== undefined ||
			task.execution === "paused" ||
			(task.stage === "in_progress" && task.execution === "normal"));
	const showBlockedPill = task !== null && blockReason.trim() !== "";
	const showEvidenceEditor = !archived && !done && (editingEvidence || evidenceLines.length === 0);

	return (
		<section
			aria-label={task === null ? t("newTaskTitle") : t("detailTitle")}
			className={styles.detailPage}
			data-tasks-detail=""
		>
			<header className={styles.detailHead} data-detail-header="">
				<IconButton
					aria-label={t("backToTasks")}
					className={styles.backButton}
					data-detail-back=""
					density="compact"
					hierarchy="tertiary"
					onClick={requestClose}
					title={t("backToTasks")}
				>
					<ArrowBackIcon />
				</IconButton>
				<div className={styles.detailHeadMain} data-detail-field="title">
					<span className={styles.detailIdChip}>{task === null ? t("newTaskTitle") : numberText(number)}</span>
					<Input
						aria-label={t("fieldTitle")}
						className={styles.titleInput}
						disabled={archived || readOnly}
						maxLength={120}
						onChange={(event) => setTitle(event.currentTarget.value)}
						placeholder={t("fieldTitle")}
						value={title}
					/>
				</div>
				<div className={styles.detailHeadEnd}>
					{requiresReview || reviewLocked ? (
						<span data-detail-review="">
							<ReviewMark />
						</span>
					) : null}
					{showBlockedPill ? (
						<span className={`${styles.detailPill} ${styles.pillNegative}`}>{t("blockedBadge")}</span>
					) : null}
					{archived ? <span className={styles.detailPill}>{t("archivedBadge")}</span> : null}
					{readOnly ? (
						<span className={styles.detailPill} data-detail-readonly="">
							{t("planHistoryLabel")}
						</span>
					) : null}
					<span className={`${styles.detailPill} ${stagePillTone(stage)}`} data-detail-stage-pill={stage}>
						<span aria-hidden="true" className={styles.stagePillDot} data-stage={stage} />
						<span>{stageLabel(stage, t)}</span>
					</span>
				</div>
			</header>

			<div className={styles.detailBody}>
				<section className={styles.sectionCard} data-detail-field="note">
					<div className={styles.detailBlockHead}>
						<h3 className={styles.sectionCardTitle}>{t("fieldNote")}</h3>
					</div>
					<TextArea
						aria-label={t("fieldNote")}
						className={styles.cardNoteArea}
						disabled={archived || readOnly}
						maxLength={1500}
						onValueChange={(value: string) => setNote(value)}
						rows={3}
						value={note}
					/>
				</section>

				<div className={styles.metaCard}>
					<div className={styles.metaTop} data-detail-kpi="">
						<div className={styles.metaProgress}>
							<div className={styles.metaProgressHead}>
								<span className={styles.metaLabel}>{t("kpiProgress")}</span>
								<span className={styles.metaPercent} data-detail-progress="">{`${taskPercent}%`}</span>
								<span className={styles.metaStepsCount} data-detail-steps-kpi="">
									{t("stepsCount", doneSteps, steps.length)}
								</span>
							</div>
							<span aria-hidden="true" className={styles.kpiBar}>
								<span className={styles.kpiBarFill} style={{ inlineSize: `${taskPercent}%` }} />
							</span>
						</div>
						<label className={styles.metaWeight} data-detail-field="weight">
							<span className={styles.metaLabel}>{t("fieldWeight")}</span>
							<Input
								aria-label={t("fieldWeight")}
								className={styles.weightBox}
								disabled={archived || readOnly}
								inputMode="numeric"
								onChange={(event) => setWeight(event.currentTarget.value)}
								value={weight}
							/>
						</label>
					</div>

					<div className={styles.metaFields}>
						<div className={styles.metaField} data-detail-field="stage">
							<span className={styles.metaFieldLabel}>{t("fieldStage")}</span>
							<SelectMenu
								className={styles.fieldSelect}
								disabled={archived || readOnly}
								label={t("fieldStage")}
								onChange={(next) => {
									setStage(next);
									if (next === "review") setRequiresReview(true);
								}}
								options={stageOptions}
								value={stage}
							/>
						</div>
						<div className={styles.metaField} data-detail-field="priority">
							<span className={styles.metaFieldLabel}>{t("fieldPriority")}</span>
							<SelectMenu
								className={styles.fieldSelect}
								disabled={archived || readOnly}
								label={t("fieldPriority")}
								onChange={setPriority}
								options={priorityOptions}
								value={priority}
							/>
						</div>
						<label className={styles.metaField} data-detail-field="owner">
							<span className={styles.metaFieldLabel}>{t("fieldOwner")}</span>
							<Input
								aria-label={t("fieldOwner")}
								className={styles.fieldInput}
								disabled={archived || readOnly}
								maxLength={40}
								onChange={(event) => setOwner(event.currentTarget.value)}
								placeholder={t("ownerPlaceholder")}
								value={owner}
							/>
						</label>
						<div
							className={styles.metaSwitchField}
							data-detail-field="review"
							title={reviewLocked ? t("reviewLockedHint") : undefined}
						>
							<span className={styles.metaSwitchLabel}>
								<PersonCheckGlyph />
								{t("needsReviewShort")}
							</span>
							<Switch.Root
								aria-label={t("fieldRequiresReview")}
								checked={requiresReview || reviewLocked}
								disabled={archived || reviewLocked || readOnly}
								onCheckedChange={(next) => {
									if (!reviewLocked) setRequiresReview(next);
								}}
							>
								<Switch.Thumb />
							</Switch.Root>
						</div>
					</div>

					{task !== null && (!archived || blockReason.trim() !== "") ? (
						<div className={styles.metaRow} data-detail-field="block">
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
										disabled={editLocked || reviewLocked || readOnly}
										maxLength={180}
										onChange={(event) => setBlockReason(event.currentTarget.value)}
										placeholder={t("blockReasonPlaceholder")}
										value={blockReason}
									/>
								</div>
							) : (
								<>
									<span className={styles.metaLabel}>{t("blockerStateLabel")}</span>
									<Button
										className={styles.metaBlockButton}
										density="compact"
										disabled={done || reviewLocked || readOnly}
										hierarchy="secondary"
										onClick={() => setBlockExpanded(true)}
										type="button"
									>
										<svg
											aria-hidden="true"
											className={styles.inlineIcon}
											fill="none"
											focusable="false"
											viewBox="0 0 16 16"
										>
											<circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
											<path
												d="M4.2 11.8 11.8 4.2"
												stroke="currentColor"
												strokeLinecap="round"
												strokeWidth="1.4"
											/>
										</svg>
										<span>{t("markBlocked")}</span>
									</Button>
								</>
							)}
						</div>
					) : null}

					{showControl ? (
						<div className={styles.metaRow} data-detail-field="control" data-tasks-control="">
							<div className={styles.execText}>
								<span className={styles.detailBlockTitle}>{t("executionTitle")}</span>
								{pendingRequest === undefined ? (
									<small className={styles.hint}>{t("pauseHint")}</small>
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
							{pendingRequest === undefined ? (
								<Button
									density="compact"
									disabled={controlAction.pending}
									hierarchy="secondary"
									onClick={() => void requestControl(task.execution === "paused" ? "resume" : "pause")}
									type="button"
								>
									{task.execution === "paused" ? t("resumeTask") : t("pauseTask")}
								</Button>
							) : (
								<span className={`${styles.detailPill} ${styles.pillWarning}`}>
									{pendingRequest.action === "pause" ? t("pauseTask") : t("resumeTask")}
								</span>
							)}
						</div>
					) : null}
				</div>

				<section className={styles.sectionCard} data-detail-field="steps">
					<div className={styles.detailBlockHead}>
						<h3 className={styles.sectionCardTitle}>{t("fieldSteps")}</h3>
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
									disabled={editLocked}
									onChange={(event) => updateStep(index, { done: event.currentTarget.checked })}
									type="checkbox"
								/>
								<Input
									aria-label={t("stepPlaceholder")}
									className={styles.stepInput}
									disabled={editLocked}
									maxLength={200}
									onChange={(event) => updateStep(index, { title: event.currentTarget.value })}
									placeholder={t("stepPlaceholder")}
									value={step.title}
								/>
								<IconButton
									aria-label={t("removeStep")}
									className={styles.stepRemove}
									density="compact"
									disabled={editLocked}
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
								disabled={done || readOnly}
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

				<section className={styles.sectionCard} data-detail-field="evidence">
					<div className={styles.detailBlockHead}>
						<h3 className={styles.sectionCardTitle}>{t("evidenceTitle")}</h3>
						<span className={styles.countPill}>{t("itemsCount", evidenceLines.length)}</span>
						{!archived && evidenceLines.length > 0 ? (
							<Button
								className={styles.detailBlockAction}
								density="compact"
								disabled={done || readOnly}
								hierarchy="tertiary"
								onClick={() => setEditingEvidence((prev) => !prev)}
								type="button"
							>
								{showEvidenceEditor ? (
									t("doneEditing")
								) : (
									<>
										<EditIcon aria-hidden="true" className={styles.inlineIcon} />
										<span>{t("editLines")}</span>
									</>
								)}
							</Button>
						) : null}
					</div>
					{showEvidenceEditor ? (
						<TextArea
							aria-label={t("fieldEvidence")}
							className={styles.detailNoteArea}
							disabled={editLocked}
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

				<section
					className={
						done || result.trim() !== ""
							? `${styles.sectionCard} ${styles.resultCardPositive}`
							: styles.sectionCard
					}
					data-detail-field="result"
				>
					<div className={styles.detailBlockHead}>
						<TaskAltIcon aria-hidden="true" className={styles.resultTitleIcon} />
						<h3 className={styles.sectionCardTitle}>{t("fieldResult")}</h3>
					</div>
					<TextArea
						aria-label={t("fieldResult")}
						className={styles.cardNoteArea}
						disabled={editLocked}
						maxLength={2000}
						onValueChange={(value: string) => setResult(value)}
						rows={2}
						value={result}
					/>
				</section>

				{task === null ? null : (
					<section className={styles.sectionCard} data-detail-field="discussion" data-tasks-discussion="">
						<div className={styles.detailBlockHead}>
							<h3 className={styles.sectionCardTitle}>{t("threadTitle")}</h3>
							<span className={styles.detailBlockMeta}>{t("commentsCount", comments.length)}</span>
						</div>
						<div className={styles.comments}>
							{comments.length === 0 ? <TasksEmpty compact level={4} title={t("noComments")} /> : null}
							{comments.map((comment) => (
								<div className={styles.comment} data-comment-delivery={comment.delivery} key={comment.id}>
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
						{readOnly ? null : (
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
										hierarchy="secondary"
										onClick={() => void postComment(false)}
										type="button"
									>
										{t("postOnly")}
									</Button>
									<Button
										className={styles.commentSendButton}
										density="compact"
										disabled={commentAction.pending}
										hierarchy="primary"
										onClick={() => void postComment(true)}
										type="button"
									>
										<svg
											aria-hidden="true"
											className={styles.inlineIcon}
											fill="none"
											focusable="false"
											viewBox="0 0 16 16"
										>
											<path
												d="M2.5 3.2 13.5 8 2.5 12.8l1.6-4.1L8.5 8 4.1 7.3 2.5 3.2Z"
												stroke="currentColor"
												strokeLinejoin="round"
												strokeWidth="1.3"
											/>
										</svg>
										<span>{t("postAndSend")}</span>
									</Button>
								</div>
							</div>
						)}
					</section>
				)}

				{task === null ? null : (
					<section className={styles.activityCard} data-detail-field="history" data-tasks-history="">
						<Button
							aria-expanded={historyOpen}
							className={styles.activityToggle}
							density="compact"
							hierarchy="tertiary"
							onClick={() => setHistoryOpen((prev) => !prev)}
							type="button"
						>
							<span className={styles.activityToggleStart}>
								{historyOpen ? (
									<ExpandMoreIcon aria-hidden="true" className={styles.inlineIcon} />
								) : (
									<ChevronRightIcon aria-hidden="true" className={styles.inlineIcon} />
								)}
								<span className={styles.sectionCardTitle}>{t("historyTitle")}</span>
								<span className={styles.countPill}>{history.length}</span>
							</span>
							<span className={styles.activityToggleHint}>
								{historyOpen ? t("hideHistory") : t("showHistory")}
							</span>
						</Button>
						{historyOpen ? (
							<div className={styles.activityPanel}>
								<ul className={styles.history}>
									{history.map((event) => (
										<li key={event.id}>
											<span>{`${eventDetail(event, t)} · ${event.actor.name}`}</span>
											<small>{formatShortTime(event.at)}</small>
										</li>
									))}
								</ul>
							</div>
						) : null}
					</section>
				)}
			</div>

			<div className={styles.detailFooter} data-main-foot="">
				{error === undefined ? null : (
					<div className={styles.detailError}>
						<ErrorLine text={error} />
					</div>
				)}

				{showDiscardConfirm ? (
					<div
						aria-label={t("discardChangesPrompt")}
						className={styles.discardBar}
						data-detail-discard-confirm=""
						role="alertdialog"
					>
						<span className={styles.discardText}>{t("discardChangesPrompt")}</span>
						<div className={styles.discardActions}>
							<Button
								density="compact"
								hierarchy="tertiary"
								onClick={() => setConfirmingDiscard(false)}
								type="button"
							>
								{t("keepEditing")}
							</Button>
							<Button
								className={styles.discardConfirmButton}
								density="compact"
								hierarchy="secondary"
								onClick={onClose}
								type="button"
							>
								{t("discardChanges")}
							</Button>
						</div>
					</div>
				) : null}

				<footer className={styles.formActions} data-detail-actions="">
					{task === null || readOnly ? null : (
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
					{isDirty ? (
						<span className={styles.dirtyTag} data-detail-unsaved="">
							{t("unsavedBadge")}
						</span>
					) : null}
					<div className={styles.grow} />
					<Button data-detail-close="" density="compact" hierarchy="tertiary" onClick={requestClose} type="button">
						{readOnly ? t("close") : t("cancel")}
					</Button>
					{readOnly ? null : (
						<Button
							density="compact"
							disabled={archived || saveAction.pending}
							hierarchy="primary"
							onClick={() => void save()}
							type="button"
						>
							{task === null ? t("createTask") : t("save")}
						</Button>
					)}
				</footer>
			</div>
		</section>
	);
}

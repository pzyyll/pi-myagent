// The global Tasks settings thing's Settings part (seeded once in Pi, reached in Global Settings' Things): planning
// guidance, active-step reminder interval, tool run mode, and autonomous verification policy (agent self-check or a
// separate tool-free reviewer model chosen from the allowed offered catalog). Values are written through the kind's
// configure method; a reader (Read) sees them, an editor (Edit) changes them.

import { Button, Form, Input, Stack } from "@earendil-works/elanor-react";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
	ErrorLine,
	InputRow,
	PickRow,
	Popover,
	RowList,
	RowNote,
	SearchIcon,
	type ThingSettingsProps,
	useAction,
	useMessages,
	usePopup,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useId, useMemo, useState } from "react";
import styles from "./components/tasks.module.css";
import {
	type PlanningMode,
	REMINDER_INTERVAL_MAX,
	REMINDER_INTERVAL_MIN,
	type ReviewerRef,
	type TaskToolMode,
	type TasksSettingsChange,
	TasksSettingsKind,
	type VerificationMode,
} from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads (web.tsx registers it). */
export const SETTINGS_READ = ["planning", "reminderInterval", "toolMode", "verification", "reviewer"] as const;

type FlatReviewerOption = {
	readonly provider: string;
	readonly providerName: string;
	readonly model: string;
	readonly modelName: string;
	readonly label: string;
};

type ReviewerGroup = {
	readonly provider: string;
	readonly providerName: string;
	readonly models: readonly FlatReviewerOption[];
};

function labelForReviewer(
	reviewer: ReviewerRef | null,
	rows: readonly ProviderRows[] | undefined,
): { readonly label: string; readonly offered: boolean } {
	if (reviewer === null) return { label: "", offered: false };
	if (rows !== undefined) {
		const row = rows.find((entry) => entry.provider === reviewer.provider);
		const model = row?.models.find((entry) => entry.model === reviewer.model);
		if (row !== undefined && model !== undefined) {
			return { label: `${model.name} · ${row.name}`, offered: true };
		}
	}
	return { label: `${reviewer.model} · ${reviewer.provider}`, offered: false };
}

function ReviewerPickerRow({
	workspace,
	reviewer,
	pending,
	pendingSelection,
	onPick,
}: {
	readonly workspace: ThingSettingsProps<typeof TasksSettingsKind, typeof SETTINGS_READ>["workspace"];
	readonly reviewer: ReviewerRef | null;
	readonly pending: boolean;
	readonly pendingSelection: boolean;
	readonly onPick: (next: ReviewerRef) => void;
}) {
	const { t } = useMessages(messages);
	const offered = useSessionModels(workspace, "new");
	const popup = usePopup();
	const listId = useId();
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);

	const rows = offered.kind === "ready" ? offered.rows : undefined;
	const groups = useMemo<ReviewerGroup[]>(() => {
		if (rows === undefined) return [];
		const needle = query.trim().toLowerCase();
		const result: ReviewerGroup[] = [];
		for (const row of rows) {
			const providerLabel = row.name || row.providerName || row.provider;
			const matching = row.models
				.filter((model) => {
					if (needle === "") return true;
					const hay =
						`${providerLabel}\n${row.providerName}\n${row.provider}\n${model.name}\n${model.model}`.toLowerCase();
					return hay.includes(needle);
				})
				.map((model) => ({
					provider: row.provider,
					providerName: providerLabel,
					model: model.model,
					modelName: model.name,
					label: `${model.name} · ${providerLabel}`,
				}));
			if (matching.length > 0)
				result.push({ provider: row.provider, providerName: providerLabel, models: matching });
		}
		return result;
	}, [rows, query]);

	const flat = useMemo(() => groups.flatMap((group) => group.models), [groups]);
	const boundedIndex = flat.length === 0 ? -1 : Math.min(activeIndex, flat.length - 1);
	const selected = labelForReviewer(reviewer, rows);
	const totalOffered = rows?.reduce((sum, row) => sum + row.models.length, 0) ?? 0;
	const offeredProblem =
		offered.kind === "failed" ? offered.error : offered.kind === "unavailable" ? offered.why : undefined;
	const canOpen = offered.kind === "ready" && totalOffered > 0 && !pending;

	const choose = (option: FlatReviewerOption) => {
		popup.onOpenChange(false);
		setQuery("");
		setActiveIndex(0);
		onPick({ provider: option.provider, model: option.model });
	};

	const description = pendingSelection ? t("reviewerPendingHint") : t("reviewerHint");
	const buttonText =
		offered.kind === "loading" ? t("reviewerLoading") : selected.label !== "" ? selected.label : t("reviewerChoose");

	return (
		<div className={styles.settingsReviewerRow} data-tasks-settings-reviewer="">
			<div className={styles.settingsReviewerHead}>
				<div className={styles.settingsReviewerMeta}>
					<span className={styles.settingsReviewerLabel}>{t("reviewerLabel")}</span>
					<span className={styles.settingsReviewerDesc}>{description}</span>
				</div>
				<Popover.Root
					popup={{
						...popup,
						onOpenChange: (next) => {
							popup.onOpenChange(next);
							if (!next) {
								setQuery("");
								setActiveIndex(0);
							}
						},
					}}
				>
					<Popover.Trigger
						render={
							<Button
								aria-expanded={popup.open}
								aria-haspopup="dialog"
								className={styles.settingsReviewerTrigger}
								data-tasks-settings-reviewer-trigger=""
								density="compact"
								disabled={!canOpen}
								hierarchy="secondary"
								type="button"
							/>
						}
					>
						{buttonText}
					</Popover.Trigger>
					<Popover.Portal>
						<Popover.Positioner align="end" sideOffset={6}>
							<Popover.Popup
								aria-label={t("reviewerLabel")}
								className={`${styles.popup} ${styles.reviewerPopup}`}
								data-tasks-settings-reviewer-popup=""
							>
								<div className={styles.searchWrap}>
									<SearchIcon aria-hidden="true" className={styles.searchIcon} />
									<Input
										aria-controls={listId}
										aria-label={t("reviewerSearchLabel")}
										autoFocus
										className={styles.search}
										onChange={(event) => {
											setQuery(event.currentTarget.value);
											setActiveIndex(0);
										}}
										onKeyDown={(event) => {
											if (event.key === "ArrowDown") {
												event.preventDefault();
												if (flat.length > 0) setActiveIndex((prev) => (prev + 1) % flat.length);
											} else if (event.key === "ArrowUp") {
												event.preventDefault();
												if (flat.length > 0)
													setActiveIndex((prev) => (prev - 1 + flat.length) % flat.length);
											} else if (event.key === "Enter" && boundedIndex >= 0) {
												event.preventDefault();
												choose(flat[boundedIndex]!);
											} else if (event.key === "Escape") {
												popup.onOpenChange(false);
											}
										}}
										placeholder={t("reviewerSearchPlaceholder")}
										value={query}
									/>
								</div>
								<div
									className={styles.reviewerList}
									data-tasks-settings-reviewer-list=""
									id={listId}
									role="listbox"
								>
									{groups.length === 0 ? (
										<p className={styles.hint}>{t("reviewerNoMatches")}</p>
									) : (
										groups.map((group) => (
											<div
												className={styles.reviewerGroup}
												data-reviewer-group={group.provider}
												key={group.provider}
												role="group"
											>
												<div className={styles.reviewerGroupLabel}>{group.providerName}</div>
												{group.models.map((option) => {
													const flatIndex = flat.indexOf(option);
													const isSelected =
														reviewer !== null &&
														reviewer.provider === option.provider &&
														reviewer.model === option.model;
													const isActive = flatIndex === boundedIndex;
													return (
														<button
															aria-selected={isSelected}
															className={
																isActive
																	? `${styles.reviewerOption} ${styles.reviewerOptionActive}`
																	: styles.reviewerOption
															}
															data-reviewer-model={option.model}
															data-reviewer-provider={option.provider}
															key={`${option.provider}/${option.model}`}
															onClick={() => choose(option)}
															onMouseEnter={() => setActiveIndex(flatIndex)}
															role="option"
															type="button"
														>
															<span className={styles.reviewerOptionName}>{option.modelName}</span>
															<span className={styles.reviewerOptionId}>{option.model}</span>
														</button>
													);
												})}
											</div>
										))
									)}
								</div>
							</Popover.Popup>
						</Popover.Positioner>
					</Popover.Portal>
				</Popover.Root>
			</div>
			{offeredProblem !== undefined ? <ErrorLine text={offeredProblem} /> : null}
			{offered.kind === "ready" && totalOffered === 0 ? <RowNote>{t("reviewerEmpty")}</RowNote> : null}
			{offered.kind === "ready" && reviewer !== null && !selected.offered ? (
				<RowNote>{t("reviewerMissing", reviewer.provider, reviewer.model)}</RowNote>
			) : null}
		</div>
	);
}

/** The global Tasks settings: planning, reminder interval, run mode, and autonomous verification policy. */
export function TasksSettings({
	held,
	readOnly,
	workspace,
}: ThingSettingsProps<typeof TasksSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const { planning, reminderInterval, toolMode, verification, reviewer } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const [draft, setDraft] = useState<string>();
	const [verificationDraft, setVerificationDraft] = useState<VerificationMode>();

	const planningOptions: { value: PlanningMode; label: string }[] = [
		{ value: "auto", label: t("planningAuto") },
		{ value: "always", label: t("planningAlways") },
	];
	const toolModeOptions: { value: TaskToolMode; label: string }[] = [
		{ value: "direct", label: t("runModeDirect") },
		{ value: "codemode", label: t("runModeCodemode") },
	];
	const verificationOptions: { value: VerificationMode; label: string }[] = [
		{ value: "self", label: t("verificationSelf") },
		{ value: "independent", label: t("verificationIndependent") },
	];

	const value = draft ?? String(reminderInterval);
	const minutes = Number(value);
	const valid = /^\d+$/.test(value) && minutes >= REMINDER_INTERVAL_MIN && minutes <= REMINDER_INTERVAL_MAX;
	const disabled = !valid || minutes === reminderInterval;
	const configure = (change: TasksSettingsChange): void => {
		if (edit === undefined || action.pending) return;
		void action.run((ctx) => edit.configure(change, ctx));
	};
	const pickVerification = (next: VerificationMode): void => {
		if (edit === undefined || action.pending) return;
		if (next === "self") {
			setVerificationDraft(undefined);
			if (verification !== "self") configure({ verification: "self" });
			return;
		}
		if (reviewer === null) {
			// Keep self-check effective on the server until the user selects a concrete reviewer model.
			setVerificationDraft("independent");
			return;
		}
		setVerificationDraft(undefined);
		configure({ verification: "independent" });
	};
	const pickReviewer = async (next: ReviewerRef): Promise<void> => {
		if (edit === undefined || action.pending) return;
		const result = await action.run((ctx) => edit.configure({ verification: "independent", reviewer: next }, ctx));
		if (result.kind === "done") setVerificationDraft(undefined);
	};
	const saveReminder = async (): Promise<void> => {
		if (edit === undefined || disabled || action.pending) return;
		const sent = value;
		const result = await action.run((ctx) => edit.configure({ reminderInterval: minutes }, ctx));
		if (result.kind === "done") setDraft((now) => (now === sent ? undefined : now));
	};

	const shownVerification = edit === undefined ? verification : (verificationDraft ?? verification);
	const pendingSelection = shownVerification === "independent" && verification !== "independent";

	const rows = (
		<RowList>
			<PickRow
				data={{ "data-tasks-settings-planning": "" }}
				description={t("planningHint")}
				label={t("planningLabel")}
				onPick={edit === undefined ? undefined : (next) => configure({ planning: next })}
				options={planningOptions}
				pending={action.pending}
				presentation="dropdown"
				value={planning}
			/>
			{edit === undefined ? (
				<ValueRow
					data={{ "data-tasks-settings-reminder": "" }}
					label={t("reminderLabel")}
					value={String(reminderInterval)}
				/>
			) : (
				<InputRow
					data={{ "data-tasks-settings-reminder": "" }}
					label={t("reminderLabel")}
					onChange={setDraft}
					value={value}
				/>
			)}
			<PickRow
				data={{ "data-tasks-settings-run-mode": "" }}
				description={t("runModeHint")}
				label={t("runModeLabel")}
				onPick={edit === undefined ? undefined : (next) => configure({ toolMode: next })}
				options={toolModeOptions}
				pending={action.pending}
				presentation="dropdown"
				value={toolMode}
			/>
			<PickRow
				data={{ "data-tasks-settings-verification": "" }}
				description={t("verificationHint")}
				label={t("verificationLabel")}
				onPick={edit === undefined ? undefined : pickVerification}
				options={verificationOptions}
				pending={action.pending}
				presentation="dropdown"
				value={shownVerification}
			/>
			{shownVerification === "independent" ? (
				edit === undefined ? (
					<ValueRow
						data={{ "data-tasks-settings-reviewer": "" }}
						description={t("reviewerHint")}
						label={t("reviewerLabel")}
						value={reviewer === null ? "" : `${reviewer.model} · ${reviewer.provider}`}
					/>
				) : (
					<ReviewerPickerRow
						onPick={(next) => void pickReviewer(next)}
						pending={action.pending}
						pendingSelection={pendingSelection}
						reviewer={reviewer}
						workspace={workspace}
					/>
				)
			) : null}
		</RowList>
	);
	if (edit === undefined) return rows;
	return (
		<Form onFormSubmit={() => void saveReminder()}>
			<Stack align="stretch" data-tasks-settings="" gap="small">
				{rows}
				<ErrorLine text={!valid ? t("invalidReminderInterval") : action.error} />
				<Stack align="end">
					<Button disabled={disabled} pending={action.pending} type="submit">
						{t("save")}
					</Button>
				</Stack>
			</Stack>
		</Form>
	);
}

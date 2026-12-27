// The global Tasks settings thing's Settings part (seeded once in Pi, reached in Global Settings' Things): planning
// guidance, active-step reminder interval, tool run mode, and autonomous verification policy (agent self-check or a
// separate tool-free reviewer model chosen from the allowed offered catalog). Values are written through the kind's
// configure method; a reader (Read) sees them, an editor (Edit) changes them.

import { Button, Form, Stack } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	InputRow,
	PickRow,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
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

type ReviewerOption = {
	readonly value: string;
	readonly label: string;
};

function reviewerRefKey(ref: ReviewerRef): string {
	return `${ref.provider}/${ref.model}`;
}

function EditableTasksSettings({
	held,
	workspace,
}: Pick<ThingSettingsProps<typeof TasksSettingsKind, typeof SETTINGS_READ>, "held" | "workspace">) {
	const { t } = useMessages(messages);
	const { planning, reminderInterval, toolMode, verification, reviewer } = held.data;
	const edit = held.can.edit!;
	const action = useAction(held);
	const offered = useSessionModels(workspace, "new");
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
		if (action.pending) return;
		void action.run((ctx) => edit.configure(change, ctx));
	};
	const pickVerification = (next: VerificationMode): void => {
		if (action.pending) return;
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
		if (action.pending) return;
		const result = await action.run((ctx) => edit.configure({ verification: "independent", reviewer: next }, ctx));
		if (result.kind === "done") setVerificationDraft(undefined);
	};
	const saveReminder = async (): Promise<void> => {
		if (disabled || action.pending) return;
		const sent = value;
		const result = await action.run((ctx) => edit.configure({ reminderInterval: minutes }, ctx));
		if (result.kind === "done") setDraft((now) => (now === sent ? undefined : now));
	};

	const shownVerification = verificationDraft ?? verification;
	const pendingSelection = shownVerification === "independent" && verification !== "independent";

	const offeredRows = offered.kind === "ready" ? offered.rows : undefined;
	const reviewerRefs = new Map<string, ReviewerRef>();
	const reviewerOptions: ReviewerOption[] = [];
	if (offeredRows !== undefined) {
		for (const row of offeredRows) {
			const providerLabel = row.name || row.providerName || row.provider;
			for (const model of row.models) {
				const ref = { provider: row.provider, model: model.model };
				const key = reviewerRefKey(ref);
				reviewerRefs.set(key, ref);
				reviewerOptions.push({ value: key, label: t("reviewerOption", model.name, providerLabel) });
			}
		}
	}
	const reviewerValue = reviewer === null ? "" : reviewerRefKey(reviewer);
	const selectedOffered = reviewerValue !== "" && reviewerRefs.has(reviewerValue);
	const reviewerPlaceholder =
		offered.kind === "loading"
			? t("reviewerLoading")
			: reviewer !== null
				? t("reviewerOption", reviewer.model, reviewer.provider)
				: t("reviewerChoose");
	const canPickReviewer = offered.kind === "ready" && reviewerOptions.length > 0 && !action.pending;
	const offeredProblem =
		offered.kind === "failed" ? offered.error : offered.kind === "unavailable" ? offered.why : undefined;

	return (
		<Form onFormSubmit={() => void saveReminder()}>
			<Stack align="stretch" data-tasks-settings="" gap="small">
				<RowList>
					<PickRow
						data={{ "data-tasks-settings-planning": "" }}
						description={t("planningHint")}
						label={t("planningLabel")}
						onPick={(next) => configure({ planning: next })}
						options={planningOptions}
						pending={action.pending}
						presentation="dropdown"
						value={planning}
					/>
					<InputRow
						data={{ "data-tasks-settings-reminder": "" }}
						label={t("reminderLabel")}
						onChange={setDraft}
						value={value}
					/>
					<PickRow
						data={{ "data-tasks-settings-run-mode": "" }}
						description={t("runModeHint")}
						label={t("runModeLabel")}
						onPick={(next) => configure({ toolMode: next })}
						options={toolModeOptions}
						pending={action.pending}
						presentation="dropdown"
						value={toolMode}
					/>
					<PickRow
						data={{ "data-tasks-settings-verification": "" }}
						description={t("verificationHint")}
						label={t("verificationLabel")}
						onPick={pickVerification}
						options={verificationOptions}
						pending={action.pending}
						presentation="dropdown"
						value={shownVerification}
					/>
					{shownVerification === "independent" ? (
						<PickRow
							data={{ "data-tasks-settings-reviewer": "" }}
							description={pendingSelection ? t("reviewerPendingHint") : t("reviewerHint")}
							label={t("reviewerLabel")}
							onPick={
								canPickReviewer
									? (next) => {
											const picked = reviewerRefs.get(next);
											if (picked !== undefined) void pickReviewer(picked);
										}
									: undefined
							}
							options={reviewerOptions}
							placeholder={reviewerPlaceholder}
							value={reviewerValue}
						/>
					) : null}
				</RowList>
				{shownVerification === "independent" ? (
					<>
						{offeredProblem !== undefined ? <ErrorLine text={offeredProblem} /> : null}
						{offered.kind === "ready" && reviewerOptions.length === 0 ? (
							<RowNote>{t("reviewerEmpty")}</RowNote>
						) : null}
						{offered.kind === "ready" && reviewer !== null && !selectedOffered ? (
							<RowNote>{t("reviewerMissing", reviewer.provider, reviewer.model)}</RowNote>
						) : null}
					</>
				) : null}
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

/** The global Tasks settings: planning, reminder interval, run mode, and autonomous verification policy. */
export function TasksSettings({
	held,
	readOnly,
	workspace,
}: ThingSettingsProps<typeof TasksSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const { planning, reminderInterval, toolMode, verification, reviewer } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	if (edit !== undefined) return <EditableTasksSettings held={held} workspace={workspace} />;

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

	return (
		<RowList>
			<PickRow
				data={{ "data-tasks-settings-planning": "" }}
				description={t("planningHint")}
				label={t("planningLabel")}
				options={planningOptions}
				presentation="dropdown"
				value={planning}
			/>
			<ValueRow
				data={{ "data-tasks-settings-reminder": "" }}
				label={t("reminderLabel")}
				value={String(reminderInterval)}
			/>
			<PickRow
				data={{ "data-tasks-settings-run-mode": "" }}
				description={t("runModeHint")}
				label={t("runModeLabel")}
				options={toolModeOptions}
				presentation="dropdown"
				value={toolMode}
			/>
			<PickRow
				data={{ "data-tasks-settings-verification": "" }}
				description={t("verificationHint")}
				label={t("verificationLabel")}
				options={verificationOptions}
				presentation="dropdown"
				value={verification}
			/>
			{verification === "independent" ? (
				<ValueRow
					data={{ "data-tasks-settings-reviewer": "" }}
					description={t("reviewerHint")}
					label={t("reviewerLabel")}
					value={reviewer === null ? "" : t("reviewerOption", reviewer.model, reviewer.provider)}
				/>
			) : null}
		</RowList>
	);
}

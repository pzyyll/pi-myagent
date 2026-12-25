// The global Tasks settings thing's Settings part (seeded once in Pi, reached in Global Settings' Things): the plan's
// planning guidance, active-step reminder interval and tool run mode. Values are written through the kind's
// configure method; a reader (Read) sees them, an editor (Edit) changes them.

import { Button, Form, Stack } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	InputRow,
	PickRow,
	RowList,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import {
	type PlanningMode,
	REMINDER_INTERVAL_MAX,
	REMINDER_INTERVAL_MIN,
	type TaskToolMode,
	type TasksSettingsChange,
	TasksSettingsKind,
} from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads (web.tsx registers it). */
export const SETTINGS_READ = ["planning", "reminderInterval", "toolMode"] as const;

/** The global Tasks settings: planning, reminder interval and run mode. */
export function TasksSettings({ held, readOnly }: ThingSettingsProps<typeof TasksSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const { planning, reminderInterval, toolMode } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const [draft, setDraft] = useState<string>();
	const planningOptions: { value: PlanningMode; label: string }[] = [
		{ value: "manual", label: t("planningManual") },
		{ value: "auto", label: t("planningAuto") },
		{ value: "always", label: t("planningAlways") },
	];
	const toolModeOptions: { value: TaskToolMode; label: string }[] = [
		{ value: "direct", label: t("runModeDirect") },
		{ value: "codemode", label: t("runModeCodemode") },
	];
	const value = draft ?? String(reminderInterval);
	const minutes = Number(value);
	const valid = /^\d+$/.test(value) && minutes >= REMINDER_INTERVAL_MIN && minutes <= REMINDER_INTERVAL_MAX;
	const disabled = !valid || minutes === reminderInterval;
	const configure = (change: TasksSettingsChange): void => {
		if (edit === undefined || action.pending) return;
		void action.run((ctx) => edit.configure(change, ctx));
	};
	const saveReminder = async (): Promise<void> => {
		if (edit === undefined || disabled || action.pending) return;
		const sent = value;
		const result = await action.run((ctx) => edit.configure({ reminderInterval: minutes }, ctx));
		if (result.kind === "done") setDraft((now) => (now === sent ? undefined : now));
	};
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

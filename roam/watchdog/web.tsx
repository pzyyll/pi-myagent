import { Button, Form, Stack } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	InputRow,
	MonitoringIcon,
	RowList,
	thingPage,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { WatchdogSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { BASH_TIMEOUT_MIN_MINUTES, BASH_TIMEOUT_MAX_MINUTES } from "./policy.ts";

export const SETTINGS_READ = ["bashTimeoutMinutes"] as const;

export function WatchdogSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof WatchdogSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const [draft, setDraft] = useState<string>();
	const current = held.data.bashTimeoutMinutes;
	if (edit === undefined) {
		return (
			<RowList>
				<ValueRow label={t("timeout")} description={t("timeoutLine")} value={String(current)} />
			</RowList>
		);
	}
	const value = draft ?? String(current);
	const minutes = Number(value);
	const invalid = !/^\d+$/.test(value) || minutes < BASH_TIMEOUT_MIN_MINUTES || minutes > BASH_TIMEOUT_MAX_MINUTES;
	const disabled = invalid || minutes === current;
	const save = async () => {
		if (disabled || action.pending) return;
		const result = await action.run((ctx) => edit.setBashTimeoutMinutes({ bashTimeoutMinutes: minutes }, ctx));
		if (result.kind === "done") setDraft((now) => (now === draft ? undefined : now));
	};
	return (
		<Form onFormSubmit={() => void save()}>
			<Stack align="stretch" gap="small">
				<RowList>
					<InputRow label={t("timeout")} description={t("timeoutLine")} value={value} onChange={setDraft} />
				</RowList>
				<ErrorLine
					text={invalid ? t("invalidTimeout", BASH_TIMEOUT_MIN_MINUTES, BASH_TIMEOUT_MAX_MINUTES) : action.error}
				/>
				<Stack align="end">
					<Button type="submit" disabled={disabled} pending={action.pending}>
						{t("save")}
					</Button>
				</Stack>
			</Stack>
		</Form>
	);
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, WatchdogSettingsKind, {
		title: messages.message("settingsTitle"),
		icon: MonitoringIcon,
		views: [],
		configuration: true,
		settings: { component: WatchdogSettings, read: SETTINGS_READ },
	});
});

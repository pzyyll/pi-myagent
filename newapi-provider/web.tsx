// The NewAPI gateway kind on the page: its Make step (API key and base URL), its Settings part (models, refresh,
// sign in again, prompt cache) and its status line.

import { Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, type InputOf, Translations } from "@earendil-works/pi-roam/v1";
import { type AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import {
	ErrorLine,
	type MakeProps,
	NeurologyIcon,
	RefreshIcon,
	RowList,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm } from "@earendil-works/pi-roam/v1/web/auth";
import { ModelsRefreshedRow, ModelsRow, PromptCacheSettings } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import { GatewayKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the status line reads. */
export const STATUS_READ = ["info"] as const;
/** What the Settings part reads. */
export const SETTINGS_READ = ["info", "models", "modelsRefreshedAt", "promptCache"] as const;

export default defineFacet((_host, self) => {
	thingPage(self, GatewayKind, {
		title: messages.message("accountTitle"),
		icon: NeurologyIcon,
		views: [],
		configuration: true,
		make: { component: GatewayMake },
		status: { component: GatewayStatus, read: STATUS_READ },
		settings: { component: GatewaySettings, read: SETTINGS_READ },
	});
	self.contribute(Translations, messages.translations);
});

/** Only a sign-in started in this form can enable Make. */
function GatewayMake({ onState, blocked }: MakeProps<InputOf<typeof GatewayKind>>) {
	const { t } = useMessages(messages);
	const [done, setDone] = useState<AttemptId | undefined>(undefined);
	useMakeState(
		onState,
		() =>
			done === undefined
				? { kind: "missing", line: t("statusSignInAgain") }
				: { kind: "ready", input: { attempt: done } },
		[done, t],
	);
	return (
		<div data-newapi-make={blocked ? "blocked" : ""} inert={blocked}>
			<SignInForm
				flow={flowOf(GatewayKind)}
				name={t("providerName")}
				onDone={setDone}
				onUndone={() => setDone(undefined)}
				press="choices"
			/>
		</div>
	);
}

/** The status line under the account's name. */
function GatewayStatus({ held }: ThingSettingsProps<typeof GatewayKind, typeof STATUS_READ>) {
	const { t } = useMessages(messages);
	const { status } = held.data.info;
	return <Text data-newapi-status={status}>{t(status === "signedIn" ? "statusSignedIn" : "statusSignInAgain")}</Text>;
}

/** The Settings part: models, refresh, sign in again, prompt cache. */
function GatewaySettings({ thing, held, readOnly }: ThingSettingsProps<typeof GatewayKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const { info, models, modelsRefreshedAt: refreshed, promptCache } = held.data;
	const manage = readOnly ? undefined : held.can.manage;
	const refresh = manage?.refreshModels;
	const refreshing = useAction(manage);
	const again = manage?.signInAgain;
	const signing = useAction(manage);
	return (
		<Stack align="stretch" gap="small">
			<RowList data={{ "data-newapi-settings": "" }}>
				<ModelsRow models={models.rows} providerName={info.providerName} />
				<ModelsRefreshedRow
					refresh={
						refresh === undefined
							? undefined
							: { run: () => void refreshing.run((ctx) => refresh({}, ctx)), pending: refreshing.pending }
					}
					refreshedAt={refreshed}
				/>
			</RowList>
			<ErrorLine text={refreshing.error} />
			{again === undefined ? null : (
				<div data-newapi-sign-in-again="">
					<SignInForm
						flow={flowOf(GatewayKind)}
						Icon={RefreshIcon}
						label={t("signInAgain")}
						name={info.providerName}
						onDone={(attempt) => void signing.run((ctx) => again({ attempt }, ctx))}
						press="row"
					/>
					<ErrorLine text={signing.error} />
				</div>
			)}
			<PromptCacheSettings
				promptCache={promptCache}
				provider={thing}
				set={readOnly ? undefined : held.can.manage?.setPromptCache}
			/>
		</Stack>
	);
}

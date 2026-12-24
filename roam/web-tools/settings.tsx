// The web tools configuration's Settings part: the API address (people at Editor) and the DeepSeek API key. The key
// is never shown: it is entered through Auth's sign-in form and stored in Pi's vault; the screen shows only whether one
// is saved, with Replace API key and Remove API key.

import { Button, Form, Stack } from "@earendil-works/elanor-react";
import type { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import {
	ActionRow,
	ErrorLine,
	InputRow,
	KeyIcon,
	LogoutIcon,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm } from "@earendil-works/pi-roam/v1/web/auth";
import { useState } from "react";
import { DEFAULT_TOOL_BASE_URL } from "../../shared/web-tools/endpoint.ts";
import { WEB_TOOLS_FLOW, WebToolsSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads: the endpoint and whether a key is saved. */
export const SETTINGS_READ = ["baseUrl", "signedIn"] as const;

/** The web tools configuration's Settings part. */
export function WebToolsSettings({
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof WebToolsSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const { baseUrl, signedIn } = held.data;
	const configure = readOnly ? undefined : held.can.configure;
	const edit = readOnly ? undefined : held.can.edit;
	const addressAction = useAction(held);
	const keyAction = useAction(held);
	const [draft, setDraft] = useState<string>();

	const saveAddress = async () => {
		if (configure === undefined || draft === undefined) return;
		if (draft === baseUrl && !addressAction.pending) {
			setDraft(undefined);
			return;
		}
		const sent = draft;
		const result = await addressAction.run((ctx) => configure.setBaseUrl({ baseUrl: sent }, ctx));
		if (result.kind === "done") setDraft((now) => (now === sent ? undefined : now));
	};
	const finishSignIn = (attempt: AttemptId) => {
		if (edit === undefined) return;
		void keyAction.run((ctx) => edit.signIn({ attempt }, ctx));
	};

	return (
		<Stack align="stretch" data-web-tools-settings="" gap="small">
			{configure === undefined ? (
				<RowList>
					<ValueRow data={{ "data-web-tools-base-url": "" }} label={t("baseUrl")} value={baseUrl} />
				</RowList>
			) : (
				<Form onFormSubmit={() => void saveAddress()}>
					<Stack align="stretch" gap="small">
						<RowList>
							<InputRow
								data={{ "data-web-tools-base-url": "" }}
								description={t("baseUrlLine")}
								label={t("baseUrl")}
								onChange={setDraft}
								placeholder={DEFAULT_TOOL_BASE_URL}
								value={draft ?? baseUrl}
							/>
						</RowList>
						<ErrorLine text={addressAction.error} />
						<Stack align="end">
							<Button
								data-web-tools-save-base-url=""
								disabled={draft === undefined || draft === baseUrl}
								pending={addressAction.pending}
								type="submit"
							>
								{t("save")}
							</Button>
						</Stack>
					</Stack>
				</Form>
			)}
			<RowList>
				<ValueRow
					data={{ "data-web-tools-key": signedIn ? "stored" : "none" }}
					label={t("apiKey")}
					value={signedIn ? t("keyStored") : t("keyNone")}
				/>
				{signedIn && edit !== undefined ? (
					<ActionRow
						data={{ "data-web-tools-sign-out": "" }}
						disabled={keyAction.pending}
						Icon={LogoutIcon}
						label={t("signOut")}
						onChoose={() => {
							if (edit === undefined) return;
							void keyAction.run((ctx) => edit.signOut({}, ctx));
						}}
					/>
				) : null}
			</RowList>
			{edit === undefined ? null : (
				<SignInForm
					flow={WEB_TOOLS_FLOW}
					forThing={{ thing, start: (method, context) => edit.startSignIn({ method }, context) }}
					Icon={KeyIcon}
					label={signedIn ? t("replaceKey") : t("setKey")}
					name={t("signInName")}
					onDone={finishSignIn}
					press="row"
				/>
			)}
			<ErrorLine text={keyAction.error} />
			<RowNote>{t("keyNote")}</RowNote>
		</Stack>
	);
}

// The auto-name settings thing's Settings part (seeded once in Pi, reached in Global Settings → Things): whether
// sessions are named automatically, the title's length and style, the custom prompt and the summary model
// references. The model rows list what the configured model providers offer to new sessions at this place
// (`useSessionModels`); a value is stored as `provider/model` (the provider's thing id and the model's id). Values
// are written through the kind's configure method; a reader (Read) sees them, an editor (Edit) changes them.

import { Button, Form, IconButton, Stack } from "@earendil-works/elanor-react";
import { type Context, defineFacet, type SessionId, sessionOf, Translations } from "@earendil-works/pi-roam/v1";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CloseIcon,
	type Command,
	command,
	ErrorLine,
	InputRow,
	pageHold,
	PickRow,
	RowList,
	RowNote,
	SwitchRow,
	thingPage,
	type ThingSettingsProps,
	TitleIcon,
	useAction,
	useCommand,
	useHost,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { type RailAction, CodingRailActions } from "@earendil-works/pi-roam/v1/web/coding";
import { useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { AutoNameControl, type AutoNameSettingsChange, AutoNameSettingsKind } from "./contract.ts";
import {
	MAX_FALLBACK_MODELS,
	MAX_LENGTH_MAX,
	MAX_LENGTH_MIN,
	MAX_PROMPT_CHARS,
	type NamingStyle,
	parseModelRef,
} from "./naming.ts";
import { messages } from "./messages.ts";
import { autoNamePlugin } from "./plugin.ts";

/** What the Settings part reads (web.tsx registers it). */
export const SETTINGS_READ = ["enabled", "maxLength", "style", "prompt", "model", "fallbackModels"] as const;

/** The command: names the shown session now from its conversation (in ⌘K; no default key, bind one in your keys). */
export const AutoRenameCommand: Command = {
	id: autoNamePlugin.id("auto-rename"),
	title: messages.message("autoRename"),
	icon: TitleIcon,
};

/** The coding rail row's item: the same auto-rename on a session's row, after Rename (30) and before Move… (40). */
export const AutoRenameRailAction: RailAction = {
	id: autoNamePlugin.id("rename-row"),
	title: messages.message("autoRename"),
	icon: TitleIcon,
	order: 35,
	appliesTo: (row) => row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name,
	run: (row, ctx) => requestAutoRename(sessionOf(row.workspace), ctx),
};

/** A page-level rename call: the page hold registers one for the page's life. */
type RenameRunner = (session: SessionId, context: Context) => Promise<void>;
const runners = new Set<RenameRunner>();

/**
 * Renames `session` now from its main conversation, as the reader: the rail row's item and the command call this.
 * The page hold (`AutoRenameHold`) makes the call, holding the session worker's `AutoNameControl`.
 */
export function requestAutoRename(session: SessionId, context: Context): Promise<void> {
	const runner = runners.values().next().value;
	if (runner === undefined) throw new Error("myroam.auto-session-name: the page hold is not mounted");
	return runner(session, context);
}

/** The page hold (`pageHold`): offers `requestAutoRename` for the page's life. */
export function AutoRenameHold() {
	const host = useHost();
	const { t } = useMessages(messages);
	useEffect(() => {
		const runner: RenameRunner = async (session, context) => {
			const ref = await host.get(AutoNameControl, { session }, context);
			try {
				// Given only with Configure on the session's agent thing (Editor), as Rename on the session is.
				const rename = ref.rename;
				if (rename === undefined) throw new Error(t("notAllowed"));
				await rename({}, context);
			} finally {
				ref.release();
			}
		};
		runners.add(runner);
		return () => {
			runners.delete(runner);
		};
	}, [host, t]);
	return null;
}

/** The composer's footer part: offers the command while a session's conversation shows. */
export function AutoRenameCommands({ where }: ComposerButtonProps) {
	const action = useAction();
	const session = where.session;
	useCommand(
		AutoRenameCommand,
		session === undefined ? undefined : () => action.run((ctx) => requestAutoRename(session, ctx)),
	);
	return null;
}

/** A model offered to new sessions here: the reference the settings store and the name people read. */
export type ModelOption = {
	readonly value: string;
	readonly label: string;
};

/** A model reference as the settings store it: the provider's thing id and the model's id, slash-separated. */
export function modelRef(provider: string, model: string): string {
	return `${provider}/${model}`;
}

/** The options of the models the configured providers offer, each named with its provider's name. */
export function modelOptions(
	rows: readonly ProviderRows[],
	name: (model: string, provider: string) => string,
): ModelOption[] {
	const options: ModelOption[] = [];
	for (const row of rows) {
		for (const model of row.models) {
			options.push({ value: modelRef(row.provider, model.model), label: name(model.name, row.name) });
		}
	}
	return options;
}

/**
 * The option value a stored reference names (`undefined`: no offered model matches). The provider part may be the
 * provider's thing id, its name, its provider's name or pi-ai's provider id; a model id only one provider offers
 * still matches, so a reference saved before the picker (such as `opencode-go/hy4-flash`) resolves too.
 */
export function resolveModelRef(rows: readonly ProviderRows[], ref: string): string | undefined {
	const parsed = parseModelRef(ref);
	if (parsed === undefined) return undefined;
	const wanted = parsed.provider.toLowerCase();
	for (const row of rows) {
		const named =
			row.provider === parsed.provider ||
			row.name.toLowerCase() === wanted ||
			row.providerName.toLowerCase() === wanted;
		if (!named) continue;
		const model = row.models.find((each) => each.model === parsed.modelId);
		if (model !== undefined) return modelRef(row.provider, model.model);
	}
	const matches = rows.flatMap((row) =>
		row.models.filter((each) => each.model === parsed.modelId).map((each) => modelRef(row.provider, each.model)),
	);
	return matches.length === 1 ? matches[0] : undefined;
}

/** The auto-name settings: the switches, the title's fields and the summary model choices. */
export function AutoNameSettingsView({
	held,
	readOnly,
	workspace,
}: ThingSettingsProps<typeof AutoNameSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const offered = useSessionModels(workspace, "new");
	const { enabled, maxLength, style, prompt, model, fallbackModels } = held.data;
	const [lengthDraft, setLengthDraft] = useState<string>();
	const [promptDraft, setPromptDraft] = useState<string>();

	const configure = (change: AutoNameSettingsChange): void => {
		if (edit === undefined || action.pending) return;
		void action.run((ctx) => edit.configure(change, ctx));
	};

	const offeredRows = offered.kind === "ready" ? offered.rows : undefined;
	const options: ModelOption[] =
		offeredRows === undefined ? [] : modelOptions(offeredRows, (name, provider) => t("modelOption", name, provider));
	const canPickModel = edit !== undefined && offered.kind === "ready";
	const summaryOptions: ModelOption[] = [{ value: "", label: t("sessionModel") }, ...options];
	const summaryValue =
		model === "" ? "" : offeredRows === undefined ? model : (resolveModelRef(offeredRows, model) ?? model);
	const usedFallbacks = fallbackModels.map((ref) =>
		offeredRows === undefined ? ref : (resolveModelRef(offeredRows, ref) ?? ref),
	);
	const fallbackLabels = fallbackModels.map(
		(ref, at) => options.find((option) => option.value === usedFallbacks[at])?.label ?? ref,
	);
	const used = new Set(usedFallbacks);
	const addOptions = options.filter((option) => !used.has(option.value));
	const canAdd = canPickModel && addOptions.length > 0 && fallbackModels.length < MAX_FALLBACK_MODELS;
	const offeredProblem =
		offered.kind === "failed" ? offered.error : offered.kind === "unavailable" ? offered.why : undefined;
	const atLimit = edit !== undefined && fallbackModels.length >= MAX_FALLBACK_MODELS;
	const allChosen = canPickModel && options.length > 0 && addOptions.length === 0 && !atLimit;

	const lengthValue = lengthDraft ?? String(maxLength);
	const promptValue = promptDraft ?? prompt;
	const length = Number(lengthValue);
	const problem = !/^\d+$/.test(lengthValue)
		? t("invalidMaxLength", MAX_LENGTH_MIN, MAX_LENGTH_MAX)
		: length < MAX_LENGTH_MIN || length > MAX_LENGTH_MAX
			? t("invalidMaxLength", MAX_LENGTH_MIN, MAX_LENGTH_MAX)
			: promptValue.length > MAX_PROMPT_CHARS
				? t("promptTooLong", MAX_PROMPT_CHARS)
				: undefined;
	const changed = length !== maxLength || promptValue.trim() !== prompt;
	const disabled = problem !== undefined || !changed || action.pending;

	const save = async (): Promise<void> => {
		if (edit === undefined || disabled) return;
		const sent = { length: lengthValue, prompt: promptValue };
		const result = await action.run((ctx) => edit.configure({ maxLength: length, prompt: promptValue.trim() }, ctx));
		if (result.kind !== "done") return;
		setLengthDraft((now) => (now === sent.length ? undefined : now));
		setPromptDraft((now) => (now === sent.prompt ? undefined : now));
	};

	const styleOptions: { value: NamingStyle; label: string }[] = [
		{ value: "concise", label: t("styleConcise") },
		{ value: "descriptive", label: t("styleDescriptive") },
	];

	const body = (
		<Stack align="stretch" data-auto-name-settings="" gap="small">
			<RowList>
				<SwitchRow
					data={{ "data-auto-name-enabled": "" }}
					label={t("enabled")}
					description={t("enabledLine")}
					checked={enabled}
					onChange={edit === undefined ? undefined : (checked) => configure({ enabled: checked })}
				/>
				<PickRow
					data={{ "data-auto-name-style": "" }}
					label={t("style")}
					description={t("styleLine")}
					options={styleOptions}
					value={style}
					presentation="dropdown"
					pending={action.pending}
					onPick={edit === undefined ? undefined : (next) => configure({ style: next })}
				/>
				{edit === undefined ? (
					<ValueRow
						data={{ "data-auto-name-max-length": "" }}
						label={t("maxLength")}
						description={t("maxLengthLine")}
						value={String(maxLength)}
					/>
				) : (
					<InputRow
						data={{ "data-auto-name-max-length": "" }}
						label={t("maxLength")}
						description={t("maxLengthLine")}
						value={lengthValue}
						onChange={setLengthDraft}
					/>
				)}
				{edit === undefined ? (
					<ValueRow
						data={{ "data-auto-name-prompt": "" }}
						label={t("prompt")}
						description={t("promptLine")}
						value={prompt === "" ? t("builtInPrompt") : prompt}
					/>
				) : (
					<InputRow
						data={{ "data-auto-name-prompt": "" }}
						label={t("prompt")}
						description={t("promptLine")}
						value={promptValue}
						onChange={setPromptDraft}
					/>
				)}
				<PickRow
					data={{ "data-auto-name-model": "" }}
					label={t("model")}
					description={t("modelLine")}
					options={summaryOptions}
					value={summaryValue}
					placeholder={summaryValue}
					onPick={canPickModel ? (next) => configure({ model: next }) : undefined}
				/>
				{fallbackModels.map((ref, at) => {
					const label = fallbackLabels[at] ?? ref;
					return (
						<ValueRow
							key={`${ref}:${at}`}
							data={{ "data-auto-name-fallback": ref }}
							label={label}
							description={t("fallbackPosition", at + 1)}
							control={
								edit === undefined ? undefined : (
									<IconButton
										aria-label={t("removeFallback", label)}
										data-auto-name-remove-fallback={ref}
										semantic="negative"
										onClick={() =>
											configure({ fallbackModels: fallbackModels.filter((_, index) => index !== at) })
										}
									>
										<CloseIcon />
									</IconButton>
								)
							}
						/>
					);
				})}
				{fallbackModels.length === 0 && !canAdd ? (
					<ValueRow
						data={{ "data-auto-name-fallbacks": "" }}
						label={t("fallbackModels")}
						description={t("fallbackModelsLine")}
						value={t("none")}
					/>
				) : null}
				{canAdd ? (
					<PickRow
						data={{ "data-auto-name-add-fallback": "" }}
						label={fallbackModels.length === 0 ? t("fallbackModels") : t("addFallback")}
						description={t("fallbackModelsLine")}
						placeholder={t("chooseModel")}
						options={addOptions}
						value=""
						onPick={(next) => configure({ fallbackModels: [...fallbackModels, next] })}
					/>
				) : null}
			</RowList>
			{offeredProblem !== undefined ? <ErrorLine text={offeredProblem} /> : null}
			{canPickModel && options.length === 0 ? <RowNote>{t("noModelsLine")}</RowNote> : null}
			{atLimit ? <RowNote>{t("fallbackLimit", MAX_FALLBACK_MODELS)}</RowNote> : null}
			{allChosen ? <RowNote>{t("allModelsChosen")}</RowNote> : null}
			{edit === undefined ? null : (
				<>
					<ErrorLine text={problem ?? action.error} />
					<Stack align="end">
						<Button data-auto-name-save="" type="submit" disabled={disabled} pending={action.pending}>
							{t("save")}
						</Button>
					</Stack>
				</>
			)}
		</Stack>
	);
	if (edit === undefined) return body;
	return <Form onFormSubmit={() => void save()}>{body}</Form>;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, AutoRenameCommand);
	self.contribute(CodingRailActions, [AutoRenameRailAction]);
	pageHold(self, AutoRenameHold);
	composerPart(self, { slot: "footer", part: autoNamePlugin.id("rename-command"), component: AutoRenameCommands });
	thingPage(self, AutoNameSettingsKind, {
		title: messages.message("settingsTitle"),
		icon: TitleIcon,
		views: [],
		configuration: true,
		settings: { component: AutoNameSettingsView, read: SETTINGS_READ },
	});
});

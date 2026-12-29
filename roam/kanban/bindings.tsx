// Settings face for `KanbanBoardKind`: uses exclusively Pi Roam base-kit settings rows (`RowHeading`, `RowList`,
// `RowNote`, `InputRow`, `SwitchRow`, `PickRow`, `ActionRow`, `ValueRow`) per `roam/AGENTS.md`.
// Supports configuring `runMode`, explicit autonomous action grants, `paused`, `autoArchiveDays`, governance IDs, and full add/edit/revoke/
// authorize/remove management for project-to-Worker bindings.

import { Stack } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	ErrorLine,
	InputRow,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import {
	type AutonomousAction,
	type BoardState,
	type KanbanBoardKind,
	type ProjectBinding,
	type RunMode,
	type SessionId,
} from "./contract.ts";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["board"] as const;

type BindingDraft = {
	readonly projectId: string;
	readonly label: string;
	readonly provider: string;
	readonly repoId: string;
	readonly sessionId: string;
	readonly maxConcurrent: string;
	readonly readOnly: boolean;
	readonly authorized: boolean;
};

function emptyDraft(): BindingDraft {
	return {
		projectId: "",
		label: "",
		provider: "github",
		repoId: "",
		sessionId: "",
		maxConcurrent: "1",
		readOnly: false,
		authorized: true,
	};
}

function draftFromBinding(binding: ProjectBinding): BindingDraft {
	return {
		projectId: binding.projectId,
		label: binding.label,
		provider: binding.provider ?? "",
		repoId: binding.repoId ?? "",
		sessionId: binding.sessionId,
		maxConcurrent: String(binding.maxConcurrent),
		readOnly: binding.readOnly,
		authorized: binding.authorized,
	};
}

export function KanbanSettings({ held, readOnly }: ThingSettingsProps<typeof KanbanBoardKind, typeof SETTINGS_READ>) {
	const board = held.data.board as BoardState;
	const edit = !readOnly ? held.can.edit : undefined;
	return (
		<KanbanSettingsSurface
			board={board}
			onRemoveBinding={edit ? (projectId) => edit.removeBinding({ projectId }, BACKGROUND_CONTEXT) : undefined}
			onUpdateConfig={edit ? (patch) => edit.updateConfig(patch, BACKGROUND_CONTEXT) : undefined}
			onUpsertBinding={edit ? (binding) => edit.upsertBinding(binding, BACKGROUND_CONTEXT) : undefined}
			readOnly={edit === undefined}
		/>
	);
}

export type KanbanSettingsSurfaceProps = {
	readonly board: BoardState;
	readonly readOnly?: boolean;
	readonly onUpdateConfig?: (patch: {
		readonly runMode?: RunMode;
		readonly paused?: boolean;
		readonly autoArchiveDays?: number;
		readonly orchestratorSessionId?: SessionId | null;
		readonly approverPersonId?: string | null;
		readonly allowedAutoActions?: AutonomousAction[];
		readonly eventCenterSourceIds?: string[];
	}) => Promise<unknown>;
	readonly onUpsertBinding?: (binding: {
		readonly projectId: string;
		readonly label: string;
		readonly provider?: string;
		readonly repoId?: string;
		readonly sessionId: SessionId;
		readonly readOnly?: boolean;
		readonly authorized?: boolean;
		readonly maxConcurrent?: number;
	}) => Promise<unknown>;
	readonly onRemoveBinding?: (projectId: string) => Promise<unknown>;
};

/** Pure settings surface used by both the live Settings face and Chromium `componentPage` tests. */
export function KanbanSettingsSurface({
	board,
	readOnly = false,
	onUpdateConfig,
	onUpsertBinding,
	onRemoveBinding,
}: KanbanSettingsSurfaceProps) {
	const { t } = useMessages(messages);
	const [daysDraft, setDaysDraft] = useState<string | undefined>(undefined);
	const [orchDraft, setOrchDraft] = useState<string | undefined>(undefined);
	const [approverDraft, setApproverDraft] = useState<string | undefined>(undefined);
	const [sourcesDraft, setSourcesDraft] = useState<string | undefined>(undefined);
	const [bindingDraft, setBindingDraft] = useState<BindingDraft | undefined>(undefined);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const run = async (fn: () => Promise<unknown>) => {
		setPending(true);
		setError(undefined);
		try {
			await fn();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setPending(false);
		}
	};

	const modeOptions: { value: RunMode; label: string }[] = [
		{ value: "manual", label: t("modeManual") },
		{ value: "suggest", label: t("modeSuggest") },
		{ value: "limited", label: t("modeLimited") },
	];
	const autoActions: readonly { readonly value: AutonomousAction; readonly label: string }[] = [
		{ value: "prioritize", label: t("autoPrioritize") },
		{ value: "return", label: t("autoReturn") },
		{ value: "dispatch", label: t("autoDispatch") },
		{ value: "request_approval", label: t("autoRequestApproval") },
		{ value: "accept", label: t("autoAccept") },
		{ value: "archive_duplicate", label: t("autoArchiveDuplicate") },
	];
	const allowedAutoActions = board.config.allowedAutoActions ?? [];

	const daysValue = daysDraft ?? String(board.config.autoArchiveDays);
	const orchValue = orchDraft ?? board.config.orchestratorSessionId ?? "";
	const approverValue = approverDraft ?? board.config.approverPersonId ?? "";
	const sourcesValue = sourcesDraft ?? (board.config.eventCenterSourceIds ?? []).join(", ");
	const bindings = Object.values(board.bindings);
	const canEdit = !readOnly && onUpdateConfig !== undefined;

	const saveAutoArchive = () => {
		if (!onUpdateConfig) return;
		const parsed = Math.max(0, Math.min(365, Math.floor(Number(daysValue) || 0)));
		void run(async () => {
			await onUpdateConfig({ autoArchiveDays: parsed });
			setDaysDraft(undefined);
		});
	};

	const saveOrchestrator = () => {
		if (!onUpdateConfig) return;
		const trimmed = orchValue.trim();
		void run(async () => {
			await onUpdateConfig({ orchestratorSessionId: trimmed ? (trimmed as SessionId) : null });
			setOrchDraft(undefined);
		});
	};

	const saveSources = () => {
		if (!onUpdateConfig) return;
		const ids = sourcesValue
			.split(",")
			.map((id) => id.trim())
			.filter(Boolean);
		void run(async () => {
			await onUpdateConfig({ eventCenterSourceIds: [...new Set(ids)] });
			setSourcesDraft(undefined);
		});
	};

	const saveApprover = () => {
		if (!onUpdateConfig) return;
		const trimmed = approverValue.trim();
		void run(async () => {
			await onUpdateConfig({ approverPersonId: trimmed ? trimmed : null });
			setApproverDraft(undefined);
		});
	};

	const saveBinding = () => {
		if (!onUpsertBinding || !bindingDraft) return;
		const projectId = bindingDraft.projectId.trim();
		const label = bindingDraft.label.trim() || projectId;
		const sessionId = bindingDraft.sessionId.trim();
		if (!projectId || !sessionId) return;
		const maxConcurrent = Math.max(1, Math.min(10, Math.floor(Number(bindingDraft.maxConcurrent) || 1)));
		void run(async () => {
			await onUpsertBinding({
				projectId,
				label,
				...(bindingDraft.provider.trim() ? { provider: bindingDraft.provider.trim() } : {}),
				...(bindingDraft.repoId.trim() ? { repoId: bindingDraft.repoId.trim() } : {}),
				sessionId: sessionId as SessionId,
				readOnly: bindingDraft.readOnly,
				authorized: bindingDraft.authorized,
				maxConcurrent,
			});
			setBindingDraft(undefined);
		});
	};

	return (
		<Stack align="stretch" data-kanban-settings="" gap="large">
			{error === undefined ? null : <ErrorLine text={error} />}

			<Stack align="stretch" gap="small">
				<RowHeading>{t("configHeading")}</RowHeading>
				<RowList>
					<PickRow
						data={{ "data-kanban-setting-mode": "" }}
						description={t("runModeHint")}
						label={t("runModeLabel")}
						onPick={canEdit ? (runMode) => void run(() => onUpdateConfig({ runMode })) : undefined}
						options={modeOptions}
						pending={pending}
						presentation="dropdown"
						value={board.config.runMode}
					/>
					{board.config.runMode === "limited"
						? autoActions.map((option) => (
								<SwitchRow
									key={option.value}
									checked={allowedAutoActions.includes(option.value)}
									data={{ [`data-kanban-auto-${option.value}`]: "" }}
									description={t("autoActionsHint")}
									disabled={!canEdit || pending}
									label={option.label}
									onChange={
										canEdit
											? (checked) =>
													void run(() =>
														onUpdateConfig({
															allowedAutoActions: checked
																? [...allowedAutoActions, option.value]
																: allowedAutoActions.filter((action) => action !== option.value),
														}),
													)
											: undefined
									}
								/>
							))
						: null}
					<SwitchRow
						checked={board.config.paused}
						data={{ "data-kanban-setting-paused": "" }}
						description={t("pausedHint")}
						disabled={!canEdit || pending}
						label={t("pausedLabel")}
						onChange={canEdit ? (paused) => void run(() => onUpdateConfig({ paused })) : undefined}
					/>
					<InputRow
						data={{ "data-kanban-setting-archive-days": "" }}
						description={t("autoArchiveHint")}
						label={t("autoArchiveLabel")}
						onChange={(next) => {
							if (canEdit) setDaysDraft(next);
						}}
						onSubmit={canEdit ? saveAutoArchive : undefined}
						value={daysValue}
					/>
					{canEdit && daysDraft !== undefined ? (
						<ActionRow
							data={{ "data-kanban-save-archive-days": "" }}
							disabled={pending}
							label={t("save")}
							onChoose={saveAutoArchive}
						/>
					) : null}
					<InputRow
						data={{ "data-kanban-setting-orchestrator": "" }}
						description={t("orchestratorSessionHint")}
						label={t("orchestratorSessionLabel")}
						onChange={(next) => {
							if (canEdit) setOrchDraft(next);
						}}
						onSubmit={canEdit ? saveOrchestrator : undefined}
						placeholder="session-id"
						value={orchValue}
					/>
					{canEdit && orchDraft !== undefined ? (
						<ActionRow
							data={{ "data-kanban-save-orchestrator": "" }}
							disabled={pending}
							label={t("save")}
							onChoose={saveOrchestrator}
						/>
					) : null}
					{canEdit && board.config.orchestratorSessionId !== undefined ? (
						<ActionRow
							danger
							data={{ "data-kanban-clear-orchestrator": "" }}
							disabled={pending}
							label={t("clearOrchestrator")}
							onChoose={() => void run(() => onUpdateConfig({ orchestratorSessionId: null }))}
						/>
					) : null}
					<InputRow
						data={{ "data-kanban-setting-approver": "" }}
						description={t("approverHint")}
						label={t("approverLabel")}
						onChange={(next) => {
							if (canEdit) setApproverDraft(next);
						}}
						onSubmit={canEdit ? saveApprover : undefined}
						placeholder="person-id"
						value={approverValue}
					/>
					{canEdit && approverDraft !== undefined ? (
						<ActionRow
							data={{ "data-kanban-save-approver": "" }}
							disabled={pending}
							label={t("save")}
							onChoose={saveApprover}
						/>
					) : null}
					{canEdit && board.config.approverPersonId !== undefined ? (
						<ActionRow
							danger
							data={{ "data-kanban-clear-approver": "" }}
							disabled={pending}
							label={t("clearApprover")}
							onChoose={() => void run(() => onUpdateConfig({ approverPersonId: null }))}
						/>
					) : null}
					<InputRow
						data={{ "data-kanban-setting-event-center-sources": "" }}
						description={t("eventCenterSourcesHint")}
						label={t("eventCenterSourcesLabel")}
						onChange={(next) => {
							if (canEdit) setSourcesDraft(next);
						}}
						onSubmit={canEdit ? saveSources : undefined}
						placeholder={t("eventCenterSourcesPlaceholder")}
						value={sourcesValue}
					/>
					{canEdit && sourcesDraft !== undefined ? (
						<ActionRow
							data={{ "data-kanban-save-event-center-sources": "" }}
							disabled={pending}
							label={t("save")}
							onChoose={saveSources}
						/>
					) : null}
				</RowList>
			</Stack>

			<Stack align="stretch" gap="small">
				<RowHeading>{t("bindingsHeading")}</RowHeading>
				{bindings.length === 0 ? <RowNote>{t("bindingEmpty")}</RowNote> : null}
				<RowList>
					{bindings.map((binding) => {
						const status = [
							binding.authorized ? t("bindingStatusAuthorized") : t("bindingStatusRevoked"),
							binding.readOnly ? t("bindingStatusReadOnly") : undefined,
						]
							.filter(Boolean)
							.join(" · ");
						const desc = `${binding.projectId} -> ${binding.sessionId}${binding.repoId ? ` (${binding.repoId})` : ""} · ${binding.maxConcurrent}`;
						return (
							<ValueRow
								data={{ "data-kanban-binding-row": binding.projectId }}
								description={desc}
								key={binding.projectId}
								label={binding.label}
								more={
									!readOnly && onUpsertBinding
										? {
												label: t("bindingEdit"),
												onChoose: () => setBindingDraft(draftFromBinding(binding)),
											}
										: undefined
								}
								value={status}
							/>
						);
					})}
					{!readOnly && onUpsertBinding ? (
						<ActionRow
							data={{ "data-kanban-add-binding": "" }}
							disabled={pending}
							label={t("bindingAdd")}
							onChoose={() => setBindingDraft(emptyDraft())}
						/>
					) : null}
				</RowList>

				{!readOnly && bindingDraft !== undefined && onUpsertBinding ? (
					<RowList data={{ "data-kanban-binding-editor": "" }}>
						<InputRow
							data={{ "data-kanban-binding-project-id": "" }}
							label={t("bindingProjectId")}
							onChange={(projectId) => setBindingDraft({ ...bindingDraft, projectId })}
							placeholder="pi-myagent"
							value={bindingDraft.projectId}
						/>
						<InputRow
							data={{ "data-kanban-binding-label": "" }}
							label={t("bindingLabel")}
							onChange={(label) => setBindingDraft({ ...bindingDraft, label })}
							placeholder="pi-myagent"
							value={bindingDraft.label}
						/>
						<InputRow
							data={{ "data-kanban-binding-provider": "" }}
							label={t("bindingProvider")}
							onChange={(provider) => setBindingDraft({ ...bindingDraft, provider })}
							placeholder="github"
							value={bindingDraft.provider}
						/>
						<InputRow
							data={{ "data-kanban-binding-repo-id": "" }}
							label={t("bindingRepoId")}
							onChange={(repoId) => setBindingDraft({ ...bindingDraft, repoId })}
							placeholder="owner/repo"
							value={bindingDraft.repoId}
						/>
						<InputRow
							data={{ "data-kanban-binding-session-id": "" }}
							label={t("bindingSessionId")}
							onChange={(sessionId) => setBindingDraft({ ...bindingDraft, sessionId })}
							placeholder="session-id"
							value={bindingDraft.sessionId}
						/>
						<InputRow
							data={{ "data-kanban-binding-concurrency": "" }}
							label={t("bindingConcurrency")}
							onChange={(maxConcurrent) => setBindingDraft({ ...bindingDraft, maxConcurrent })}
							value={bindingDraft.maxConcurrent}
						/>
						<SwitchRow
							checked={bindingDraft.readOnly}
							data={{ "data-kanban-binding-readonly": "" }}
							disabled={pending}
							label={t("bindingReadOnly")}
							onChange={(ro) => setBindingDraft({ ...bindingDraft, readOnly: ro })}
						/>
						<SwitchRow
							checked={bindingDraft.authorized}
							data={{ "data-kanban-binding-authorized": "" }}
							disabled={pending}
							label={t("bindingAuthorized")}
							onChange={(authorized) => setBindingDraft({ ...bindingDraft, authorized })}
						/>
						<ActionRow
							data={{ "data-kanban-binding-save": "" }}
							disabled={pending || !bindingDraft.projectId.trim() || !bindingDraft.sessionId.trim()}
							label={t("bindingSave")}
							onChoose={saveBinding}
						/>
						{onRemoveBinding && Object.hasOwn(board.bindings, bindingDraft.projectId.trim()) ? (
							<ActionRow
								danger
								data={{ "data-kanban-binding-remove": "" }}
								disabled={pending}
								label={t("bindingRemove")}
								onChoose={() =>
									void run(async () => {
										await onRemoveBinding(bindingDraft.projectId.trim());
										setBindingDraft(undefined);
									})
								}
							/>
						) : null}
						<ActionRow disabled={pending} label={t("cancel")} onChoose={() => setBindingDraft(undefined)} plain />
					</RowList>
				) : null}
			</Stack>
		</Stack>
	);
}

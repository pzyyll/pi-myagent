// Settings face for `KanbanBoardKind`: auto-archive threshold, run mode, and authorized project-to-Worker bindings.

import { Button, Input } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { useMessages, type ThingSettingsProps } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { type BoardState, type KanbanBoardKind, type RunMode } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./board.module.css";

export const SETTINGS_READ = ["board"] as const;

export function KanbanSettings({ held, readOnly }: ThingSettingsProps<typeof KanbanBoardKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const board = held.data.board as BoardState;
	const [days, setDays] = useState(String(board.config.autoArchiveDays));
	const [mode, setMode] = useState<RunMode>(board.config.runMode);
	const [error, setError] = useState<string | undefined>(undefined);

	const canEdit = !readOnly && held.can.edit !== undefined;

	const saveConfig = async () => {
		if (!held.can.edit) return;
		setError(undefined);
		const parsed = Math.max(0, Math.min(365, Math.floor(Number(days) || 0)));
		try {
			await held.can.edit.updateConfig({ autoArchiveDays: parsed, runMode: mode }, BACKGROUND_CONTEXT);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	const bindings = Object.values(board.bindings);

	return (
		<div className={styles.settingsSection} data-kanban-settings="">
			<label className={styles.field}>
				<span>{t("autoArchiveLabel")}</span>
				<Input
					disabled={!canEdit}
					inputMode="numeric"
					onChange={(event) => setDays(event.currentTarget.value)}
					type="text"
					value={days}
				/>
			</label>
			<label className={styles.field}>
				<span>{t("runModeLabel")}</span>
				<select
					className={styles.select}
					disabled={!canEdit}
					onChange={(event) => setMode(event.currentTarget.value as RunMode)}
					value={mode}
				>
					<option value="manual">{t("modeManual")}</option>
					<option value="suggest">{t("modeSuggest")}</option>
					<option value="limited">{t("modeLimited")}</option>
				</select>
			</label>
			<div>
				<Button disabled={!canEdit} hierarchy="primary" onClick={() => void saveConfig()} type="button">
					{t("save")}
				</Button>
			</div>
			{error === undefined ? null : <div className={styles.errorText}>{error}</div>}

			<div>
				<h3 className={styles.title}>{t("bindingsHeading")}</h3>
				<div className={styles.archiveList}>
					{bindings.length === 0 ? (
						<span className={styles.muted}>{t("unassigned")}</span>
					) : (
						bindings.map((binding) => (
							<div className={styles.bindingRow} key={binding.projectId}>
								<div>
									<strong>{binding.label}</strong>
									<div className={styles.muted}>
										{`${binding.projectId} -> ${binding.sessionId}${binding.repoId ? ` (${binding.repoId})` : ""}`}
									</div>
								</div>
								<span className={binding.authorized ? styles.badge : `${styles.badge} ${styles.badgeNegative}`}>
									{binding.authorized ? "authorized" : "revoked"}
								</span>
							</div>
						))
					)}
				</div>
			</div>
		</div>
	);
}

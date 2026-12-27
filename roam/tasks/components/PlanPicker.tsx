// The plan picker in the Tasks header: the current plan's title with a chevron opens the base popover. It browses
// plans without writing, limits the recent list to five others grouped by completion, shows all plans on request,
// and starts a new plan with a required name. Active plan changes are requested from the panel, never here on browse.

import { Button, Input } from "@earendil-works/elanor-react";
import { AddIcon, ErrorLine, ExpandMoreIcon, Popover, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { isPlanComplete, type TreeId, type TreeSummary } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./tasks.module.css";

export type PlanPickerProps = {
	readonly plans: readonly TreeSummary[];
	readonly activeId: TreeId;
	readonly viewedId: TreeId;
	readonly currentTitle: string;
	readonly onBrowse: (tree: TreeId) => void;
	readonly onReturnActive: () => void;
	readonly onRequestCreate: (title: string) => void;
};

/** The header's plan title button and plan chooser popover. */
export function PlanPicker({
	plans,
	activeId,
	viewedId,
	currentTitle,
	onBrowse,
	onReturnActive,
	onRequestCreate,
}: PlanPickerProps) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const [showAll, setShowAll] = useState(false);
	const [creating, setCreating] = useState(false);
	const [draftTitle, setDraftTitle] = useState("");
	const [localError, setLocalError] = useState<string | undefined>(undefined);

	useEffect(() => {
		if (!popup.open) {
			setShowAll(false);
			setLocalError(undefined);
		}
	}, [popup.open]);

	useEffect(() => {
		setCreating(false);
		setDraftTitle("");
		setLocalError(undefined);
	}, [activeId]);

	const active = plans.find((plan) => plan.id === activeId);
	const others = plans.filter((plan) => plan.id !== activeId);
	const recent = [...others]
		.sort((a, b) => b.lastUsed - a.lastUsed || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1))
		.slice(0, 5);
	const shown = showAll
		? [...others].sort((a, b) => b.lastUsed - a.lastUsed || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1))
		: recent;
	const open = shown.filter((plan) => !isPlanComplete(plan));
	const completed = shown.filter((plan) => isPlanComplete(plan));
	const otherWaiting = plans.filter((plan) => plan.id !== viewedId).reduce((sum, plan) => sum + plan.waiting, 0);

	const close = () => popup.onOpenChange(false);
	const browse = (id: TreeId) => {
		if (id === activeId) onReturnActive();
		else onBrowse(id);
		close();
	};
	const submit = (event: { readonly preventDefault: () => void }) => {
		event.preventDefault();
		const title = draftTitle.trim();
		if (title === "") {
			setLocalError(t("planTitleRequired"));
			return;
		}
		setLocalError(undefined);
		onRequestCreate(title);
		close();
	};

	const rows = (list: readonly TreeSummary[]) =>
		list.map((plan) => (
			<Button
				aria-current={plan.id === activeId ? "true" : undefined}
				className={styles.planOption}
				data-plan-active={plan.id === activeId ? "true" : undefined}
				data-plan-id={plan.id}
				data-plan-option=""
				density="compact"
				hierarchy="tertiary"
				key={plan.id}
				onClick={() => browse(plan.id)}
				type="button"
			>
				<span className={styles.planOptionMain}>
					<span className={styles.planOptionTitle}>{plan.title}</span>
					{plan.id === activeId ? (
						<span className={styles.planActiveBadge} data-plan-active-badge="">
							{t("planActiveBadge")}
						</span>
					) : null}
				</span>
				<span className={styles.planOptionMeta}>
					<span>{`${plan.percent}%`}</span>
					{plan.waiting > 0 ? (
						<span className={styles.planWaitingBadge} data-plan-waiting={plan.waiting}>
							{t("planWaitingBadge", plan.waiting)}
						</span>
					) : null}
				</span>
			</Button>
		));

	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				render={
					<Button
						aria-label={t("planPickerAria", currentTitle, otherWaiting)}
						className={styles.planPicker}
						data-tasks-plan-picker=""
						density="compact"
						hierarchy="tertiary"
						title={currentTitle}
					>
						<span className={styles.planPickerTitle} data-tasks-plan-title="">
							{t("planContext", currentTitle)}
						</span>
						{otherWaiting > 0 ? (
							<span
								aria-hidden="true"
								className={styles.planTriggerWaiting}
								data-plan-other-waiting={otherWaiting}
								title={t("planOtherWaiting", otherWaiting)}
							>
								{`◇${otherWaiting}`}
							</span>
						) : null}
						<ExpandMoreIcon aria-hidden="true" className={styles.planPickerChevron} />
					</Button>
				}
			/>
			<Popover.Portal>
				<Popover.Positioner align="start" sideOffset={6}>
					<Popover.Popup
						aria-label={t("planMenuLabel")}
						className={`${styles.popup} ${styles.planPopup}`}
						data-tasks-plan-menu=""
					>
						<b className={styles.popupTitle}>{t("planMenuLabel")}</b>
						<div className={styles.planList} data-tasks-plan-list="">
							{active === undefined ? null : rows([active])}
							{open.length > 0 ? (
								<>
									<span className={styles.planGroupLabel} data-plan-group="open">
										{t("planOpenGroup")}
									</span>
									{rows(open)}
								</>
							) : null}
							{completed.length > 0 ? (
								<>
									<span className={styles.planGroupLabel} data-plan-group="completed">
										{t("planCompletedGroup")}
									</span>
									{rows(completed)}
								</>
							) : null}
						</div>
						{plans.length > 1 ? (
							<Button
								className={styles.planAllButton}
								data-plan-all=""
								density="compact"
								hierarchy="tertiary"
								onClick={() => setShowAll((value) => !value)}
								type="button"
							>
								{showAll ? t("planRecentPlans") : t("planAllPlans", plans.length)}
							</Button>
						) : null}
						<div className={styles.popupDivider} />
						{creating ? (
							<form className={styles.planCreateForm} data-plan-create-form="" onSubmit={submit}>
								<label className={styles.popupField}>
									<span>{t("planNameLabel")}</span>
									<Input
										autoFocus
										aria-label={t("planNameLabel")}
										onChange={(event) => setDraftTitle(event.currentTarget.value)}
										placeholder={t("planNamePlaceholder")}
										required
										value={draftTitle}
									/>
								</label>
								{localError === undefined ? null : <ErrorLine text={localError} />}
								<div className={styles.planFormActions}>
									<Button
										density="compact"
										hierarchy="secondary"
										onClick={() => {
											setCreating(false);
											setLocalError(undefined);
										}}
										type="button"
									>
										{t("planCreateCancel")}
									</Button>
									<Button
										density="compact"
										disabled={draftTitle.trim() === ""}
										hierarchy="primary"
										type="submit"
									>
										{t("planCreateSubmit")}
									</Button>
								</div>
							</form>
						) : (
							<Button
								className={styles.planNewButton}
								data-plan-new=""
								density="compact"
								hierarchy="secondary"
								onClick={() => {
									setCreating(true);
									setLocalError(undefined);
								}}
								type="button"
							>
								<AddIcon aria-hidden="true" className={styles.inlineIcon} />
								<span>{t("planNew")}</span>
							</Button>
						)}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

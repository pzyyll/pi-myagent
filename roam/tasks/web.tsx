// The tasks plugin's page facet: the Tasks side pane (`SessionParts` and `sidePart`), the composer bar below the frame
// (`composerPart`), the transcript renderer for a comment sent to the agent (`entryRenderer`), the global Tasks
// settings thing's Settings face (`thingPage`) and the plugin's texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { TaskAltIcon, thingPage, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	composerPart,
	type EntryRendererProps,
	entryRenderer,
	SessionParts,
	sidePart,
	toolCard,
	type ToolCall,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { TasksMini } from "./components/TasksMini.tsx";
import { TasksPane, TasksPanel } from "./components/TasksPanel.tsx";
import styles from "./components/tasks.module.css";
import { type TaskCommentEntryData, TaskCommentEntry, TasksSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";
import { SETTINGS_READ, TasksSettings } from "./settings.tsx";

export default defineFacet((_host, self) => {
	self.contribute(SessionParts, [
		sidePart({
			token: TasksPane,
			title: messages.message("title"),
			icon: TaskAltIcon,
			component: TasksPanel,
		}),
	]);
	composerPart(self, { slot: "below", part: tasksPlugin.id("mini"), component: TasksMini });
	entryRenderer(self, TaskCommentEntry, TaskCommentBody);
	for (const [tool, label] of [
		["goal_list", "cardPlanList"],
		["goal_create", "cardPlanCreate"],
		["goal_activate", "cardPlanActivate"],
		["goal_get", "cardPlanGet"],
		["goal_update", "cardPlanUpdate"],
		["goal_control", "cardGoalControl"],
		// Keep cards in transcripts recorded before the goal tool rename.
		["plan_list", "cardPlanList"],
		["plan_create", "cardPlanCreate"],
		["plan_activate", "cardPlanActivate"],
		["task_create", "cardCreate"],
		["task_update", "cardUpdate"],
		["task_list", "cardList"],
		["task_get", "cardGet"],
	] as const) {
		toolCard(self, tool, {
			describe: () => ({ kind: "tool", verb: messages.message(label) }),
			result: TaskProgressCard,
			// A Code Mode script's call stays a row of its own, with its progress card, as a direct call is.
			standalone: true,
		});
	}
	thingPage(self, TasksSettingsKind, {
		title: messages.message("settingsTitle"),
		icon: TaskAltIcon,
		views: [],
		configuration: true,
		settings: { component: TasksSettings, read: SETTINGS_READ },
	});
	self.contribute(Translations, messages.translations);
});

type CardGoal = {
	readonly id?: string;
	readonly title?: string;
	readonly percent?: number;
	readonly completed?: number;
	readonly total?: number;
	readonly waiting?: number;
};

type TaskCardAnswer = {
	readonly progress?: { readonly percent?: number; readonly completed?: number; readonly total?: number };
	readonly goal?: CardGoal;
	readonly goals?: readonly CardGoal[];
	readonly plan?: CardGoal;
	readonly plans?: readonly CardGoal[];
	readonly active?: string;
	readonly tasks?: readonly {
		readonly title?: string;
		readonly stage?: string;
		readonly task?: string;
		readonly key?: string;
	}[];
	readonly task?: { readonly title?: string; readonly stage?: string };
};

/**
 * An expandable transcript card for a task or goal tool call, through the verified `toolCard` registry: its summary
 * shows the goal title and progress, and the expansion lists the tasks or goals the answer carried. Nothing outside
 * the call's own answer is read.
 */
export function TaskProgressCard({
	call,
}: {
	readonly call: Pick<ToolCall, "output"> & Partial<Pick<ToolCall, "name">>;
}) {
	const { t } = useMessages(messages);
	let answer: TaskCardAnswer | undefined;
	try {
		answer = JSON.parse(call.output) as TaskCardAnswer;
	} catch {
		return null;
	}
	if (answer === null || typeof answer !== "object") return null;
	const goal = answer.goal ?? answer.plan;
	const progress = answer.progress ?? goal;
	const goalTitle = typeof goal?.title === "string" ? goal.title.trim() : "";
	const rows = answer.goals ?? answer.plans;
	const goals = Array.isArray(rows) ? rows : [];
	const activeGoal = typeof answer.active === "string" ? goals.find((row) => row.id === answer.active) : undefined;
	let summary: string | undefined;
	if (progress !== undefined && typeof progress.percent === "number") {
		const progressText = `${progress.percent}% · ${progress.completed ?? 0}/${progress.total ?? 0}`;
		const count =
			call.name === "goal_create" && Array.isArray(answer.tasks) ? t("cardTaskCount", answer.tasks.length) : "";
		summary = [goalTitle, count, progressText].filter(Boolean).join(" · ");
	} else if (goalTitle !== "") summary = goalTitle;
	else if (typeof activeGoal?.title === "string") summary = activeGoal.title;
	else if (goals.length > 0) summary = t("cardPlanCount", goals.length);
	if (summary === undefined) return null;
	const lines: string[] = [];
	if (Array.isArray(answer.tasks)) {
		for (const row of answer.tasks) {
			if (typeof row.title === "string" && row.title !== "")
				lines.push(row.stage ? `${row.title} · ${row.stage}` : row.title);
			else if (typeof row.task === "string")
				lines.push(row.key === undefined ? row.task : `${row.key}: ${row.task}`);
		}
	}
	if (answer.task !== undefined && typeof answer.task === "object" && answer.task !== null) {
		if (typeof answer.task.title === "string" && answer.task.title !== "") lines.push(answer.task.title);
	}
	for (const row of goals) {
		if (typeof row.title !== "string" || row.title === "") continue;
		const share = typeof row.percent === "number" ? `${row.percent}% · ${row.completed ?? 0}/${row.total ?? 0}` : "";
		const waiting = typeof row.waiting === "number" && row.waiting > 0 ? t("planWaitingBadge", row.waiting) : "";
		const parts = [
			row.id !== undefined && row.id === answer.active ? t("cardPlanActive", row.title) : row.title,
			share,
			waiting,
		].filter((part) => part !== "");
		lines.push(parts.join(" · "));
	}
	return (
		<details className={styles.progressCard} data-tasks-card="">
			<summary className={styles.progressCardSummary}>{summary}</summary>
			{lines.length > 0 ? (
				<ul className={styles.progressCardList}>
					{lines.map((line, index) => (
						<li key={index}>{line}</li>
					))}
				</ul>
			) : null}
		</details>
	);
}

/** The body of a comment sent to the agent in a transcript: the stored text shown as data, under a quiet label. */
function TaskCommentBody({ entry }: EntryRendererProps<TaskCommentEntryData>) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.commentEntry} data-tasks-comment-entry={entry.data.comment}>
			<span className={styles.commentEntryMeta}>{t("commentEntryLabel")}</span>
			<p className={styles.commentEntryText}>{entry.data.text}</p>
		</div>
	);
}

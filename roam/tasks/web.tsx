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

/** The progress and plan fields a task or plan tool's answer carries. */
type TaskCardAnswer = {
	readonly progress?: { readonly percent?: number; readonly completed?: number; readonly total?: number };
	readonly plan?: { readonly id?: string; readonly title?: string };
	readonly active?: string;
	readonly plans?: readonly {
		readonly id?: string;
		readonly title?: string;
		readonly percent?: number;
		readonly completed?: number;
		readonly total?: number;
		readonly waiting?: number;
	}[][];
	readonly tasks?: readonly {
		readonly title?: string;
		readonly stage?: string;
		readonly task?: string;
		readonly key?: string;
	}[][];
	readonly task?: { readonly title?: string; readonly stage?: string };
};

/**
 * An expandable transcript card for a task or plan tool call, through the verified `toolCard` registry: its summary
 * shows the plan title and progress, and the expansion lists the tasks or plans the answer carried. Nothing outside
 * the call's own answer is read.
 */
export function TaskProgressCard({ call }: { readonly call: Pick<ToolCall, "output"> }) {
	let answer: TaskCardAnswer | undefined;
	try {
		answer = JSON.parse(call.output) as TaskCardAnswer;
	} catch {
		return null;
	}
	if (answer === null || typeof answer !== "object") return null;
	const progress = answer.progress;
	const planTitle = typeof answer.plan?.title === "string" ? answer.plan.title.trim() : "";
	const activePlan =
		Array.isArray(answer.plans) && typeof answer.active === "string"
			? answer.plans.find((row) => row.id === answer.active)
			: undefined;
	const plans = Array.isArray(answer.plans) ? answer.plans : [];
	let summary: string | undefined;
	if (progress !== undefined && typeof progress.percent === "number") {
		const progressText = `${progress.percent}% · ${progress.completed ?? 0}/${progress.total ?? 0}`;
		summary = planTitle === "" ? progressText : `${planTitle} · ${progressText}`;
	} else if (planTitle !== "") summary = planTitle;
	else if (typeof activePlan?.title === "string") summary = activePlan.title;
	else if (plans.length > 0) summary = `${plans.length} plan${plans.length === 1 ? "" : "s"}`;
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
	for (const row of plans) {
		if (typeof row.title !== "string" || row.title === "") continue;
		const share = typeof row.percent === "number" ? `${row.percent}% · ${row.completed ?? 0}/${row.total ?? 0}` : "";
		const waiting = typeof row.waiting === "number" && row.waiting > 0 ? `${row.waiting} waiting` : "";
		const parts = [row.id === answer.active ? `${row.title} (active)` : row.title, share, waiting].filter(
			(part) => part !== "",
		);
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

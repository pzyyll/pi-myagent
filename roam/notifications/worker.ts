// The notifications plugin on a session's worker: when the main conversation's run ends, one best-effort native
// desktop alert shows the session's name and a concise summary of its last message, falling back to the run status.
// Manual stops, resets, nothing-to-answer runs and subagent results stay silent. The OS child is never awaited.

import { type Context, contribute, defineFacet, type SessionId, Workspace } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	AssistantEntry,
	chord,
	type ConversationId,
	defineExtension,
	type EntryRecord,
	type Extension,
	GenerationTask,
	hook,
	type RunEnd,
	type RunEndApi,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { NOTICE_CLAIM_DEADLINE_MS, NotificationAddress, RunNotificationRelay } from "./address.ts";
import { sessionCodingUrl } from "./navigation.ts";
import { deliverNative, type NativeNotice } from "./native.ts";
import { notificationsPlugin } from "./plugin.ts";

const SUMMARY_MAX = 120;

/** A one-line, bounded summary of message text: whitespace collapsed, at most 120 code points. */
export function summarizeMessage(text: string, max = SUMMARY_MAX): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (clean === "") return "";
	const points = Array.from(clean);
	return points.length <= max ? clean : `${points.slice(0, max).join("")}…`;
}

export type RunNoticeInfo = { readonly sessionName?: string; readonly summary?: string };

/** The alert for a run end, or undefined when that ending must stay silent. */
export function noticeForRunEnd(session: SessionId, end: RunEnd, info: RunNoticeInfo = {}): NativeNotice | undefined {
	let fallback: string;
	if (end.kind === "answered") {
		if (end.cut !== undefined) fallback = "Run interrupted.";
		else if (end.reason === "terminate") fallback = "Run ended.";
		else fallback = "Run finished.";
	} else {
		switch (end.reason) {
			case "nothing_to_answer":
			case "reset":
			case "aborted":
				return undefined;
			case "interrupted":
				fallback = "Run interrupted.";
				break;
			default:
				fallback = "Run failed.";
				break;
		}
	}
	const sessionName = info.sessionName?.trim();
	const title = sessionName === undefined || sessionName === "" ? "Pi Roam" : `Pi Roam - ${sessionName}`;
	const summary = info.summary === undefined ? "" : summarizeMessage(info.summary);
	return { title, body: summary === "" ? fallback : summary };
}

/** The local server's listening port, read through the existing worker-authorized lookup; undefined when unavailable. */
async function localPort(context: Context): Promise<number | undefined> {
	try {
		return await chord(async (ctx) => {
			const ref = await ctx.get(NotificationAddress, {});
			try {
				const port = await ref.port({}, ctx);
				return Number.isInteger(port) && port > 0 ? port : undefined;
			} finally {
				ref.release();
			}
		}, context);
	} catch {
		return undefined;
	}
}

/** One run event offered to local pages; the title and summary are the same bounded notice text native delivery uses. */
export type BrowserRunNotice = {
	readonly session: SessionId;
	readonly run: string;
	readonly title: string;
	readonly body: string;
};

/** Asks the server relay to hand a run notice to one local eligible page; resolves true once a page handled it: it displayed the browser notification or reported the session already in the foreground. */
async function deliverToPage(notice: BrowserRunNotice, context: Context): Promise<boolean> {
	try {
		return await chord(async (ctx) => {
			const ref = await ctx.get(RunNotificationRelay, {});
			try {
				const answer = await ref.announce(notice, ctx);
				return answer.accepted === true;
			} finally {
				ref.release();
			}
		}, context);
	} catch {
		return false;
	}
}

/** Bounds the worker's wait for the page relay; the server expires the claim at its own deadline first. */
function boundedPageDelivery(notice: BrowserRunNotice, context: Context): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		let settled = false;
		const finish = (accepted: boolean) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(accepted);
		};
		const timer = setTimeout(() => finish(false), NOTICE_CLAIM_DEADLINE_MS + 500);
		void deliverToPage(notice, context).then(
			(accepted) => finish(accepted),
			() => finish(false),
		);
	});
}

/** The session workspace's name, read as the session's own agents; undefined when unavailable. */
async function currentName(session: SessionId, context: Context): Promise<string | undefined> {
	try {
		return await chord(async (ctx) => {
			const ref = await ctx.get(Workspace, { workspace: session });
			try {
				const name = ref.info.value.name.trim();
				return name === "" ? undefined : name;
			} finally {
				ref.release();
			}
		}, context);
	} catch {
		return undefined;
	}
}

function assistantText(entry: EntryRecord | undefined): string {
	const message = entry?.model?.[0];
	if (message === undefined || message.role !== "assistant") return "";
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content) {
		if (part !== null && typeof part === "object" && (part as { type?: unknown }).type === "text") {
			const text = (part as { text?: unknown }).text;
			if (typeof text === "string" && text.trim() !== "") parts.push(text);
		}
	}
	return parts.join(" ");
}

/** The last assistant message's text in the ended run, for a concise notification summary. */
async function runSummary(end: RunEnd, api: RunEndApi, context: Context): Promise<string | undefined> {
	try {
		const candidates = end.kind === "answered" ? [end.answer, end.last] : end.last === undefined ? [] : [end.last];
		for (const id of new Set(candidates)) {
			if (id === undefined) continue;
			const text = assistantText(await api.entry(id, context));
			if (text.trim() !== "") return text;
		}
		if (end.first !== undefined && end.last !== undefined) {
			const page = await api.entries(
				{ minEntryId: end.first, maxEntryId: end.last, order: "descending" },
				20,
				undefined,
				context,
			);
			for (const entry of page.items) {
				if (entry.kind !== AssistantEntry.kind) continue;
				const text = assistantText(entry);
				if (text.trim() !== "") return text;
			}
		}
	} catch {
		// A summary is optional; the status fallback still reports the ending.
	}
	return undefined;
}

export type NotificationWorkerOptions = {
	readonly session: SessionId;
	readonly isMain: (conversationId: ConversationId) => boolean;
	readonly deliver?: (notice: NativeNotice) => unknown;
	/** Test seam for browser delivery; the default asks the server relay. */
	readonly deliverPage?: (notice: BrowserRunNotice) => Promise<boolean>;
	readonly platform?: NodeJS.Platform;
};

/** The worker extension: the main conversation's run end produces at most one best-effort notice. */
export function notificationExtension(options: NotificationWorkerOptions): Extension {
	const { session, isMain } = options;
	const deliver = options.deliver ?? ((notice: NativeNotice) => void deliverNative(notice));
	const platform = options.platform ?? process.platform;
	return defineExtension({
		name: notificationsPlugin.id("agent"),
		hooks: [
			hook(GenerationTask, {
				onRunEnd: (end, api, context) => {
					if (!isMain(api.conversationId)) return;
					if (noticeForRunEnd(session, end) === undefined) return;
					return (async () => {
						const [sessionName, summary, port] = await Promise.all([
							currentName(session, context),
							runSummary(end, api, context),
							localPort(context),
						]);
						const notice = noticeForRunEnd(session, end, {
							...(sessionName === undefined ? {} : { sessionName }),
							...(summary === undefined ? {} : { summary }),
						});
						if (notice === undefined) return;
						if (platform === "win32") {
							const offered: BrowserRunNotice = {
								session,
								run: String(end.taskId),
								title: notice.title,
								body: notice.body,
							};
							let accepted = false;
							try {
								accepted = options.deliverPage
									? await options.deliverPage(offered)
									: await boundedPageDelivery(offered, context);
							} catch {
								// A failing browser delivery keeps the native fallback.
							}
							if (accepted) return;
						}
						const url = port === undefined ? undefined : sessionCodingUrl(session, port);
						try {
							const sent = deliver(url === undefined ? notice : { ...notice, sessionUrl: url });
							if (sent instanceof Promise) void sent.catch(() => {});
						} catch {
							// Delivery is best effort; a broken notifier never affects the run.
						}
					})();
				},
			}),
		],
	});
}

export default defineFacet((host) => {
	contribute(host, notificationsPlugin.id("agent"), (part) => {
		const session = part.registry(WorkerRuntime).value.session;
		const settings = part.registry(SessionSettings);
		const isMain = (conversation: ConversationId): boolean => {
			const now = settings.value;
			return now?.known === true && now.main === conversationKey(conversation);
		};
		part.contribute(HarnessPlugins, [notificationExtension({ session, isMain })]);
	});
});

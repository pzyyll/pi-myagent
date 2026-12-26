// The notifications plugin on a session's worker: when the main conversation's run ends, one best-effort native
// desktop alert reports a final answer or failure. Manual stops, resets, nothing-to-answer runs and subagent results
// stay silent. The OS child is never awaited by the hook; notification text is generic, with only a short session ID.

import { contribute, defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	defineExtension,
	type Extension,
	GenerationTask,
	hook,
	type RunEnd,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { deliverNative, type NativeNotice } from "./native.ts";
import { notificationsPlugin } from "./plugin.ts";

/** The short session ID shown in a notification; never the prompt or session name. */
export function shortSessionId(session: SessionId): string {
	return session.slice(0, 8);
}

/** The generic alert for a run end, or undefined when that ending must stay silent. */
export function noticeForRunEnd(session: SessionId, end: RunEnd): NativeNotice | undefined {
	const id = shortSessionId(session);
	if (end.kind === "answered") {
		if (end.cut !== undefined) return { title: "Pi Roam", body: `Session ${id}: Run interrupted.` };
		if (end.reason === "terminate") return { title: "Pi Roam", body: `Session ${id}: Run ended.` };
		return { title: "Pi Roam", body: `Session ${id}: Run finished.` };
	}
	switch (end.reason) {
		case "nothing_to_answer":
		case "reset":
		case "aborted":
			return undefined;
		case "interrupted":
			return { title: "Pi Roam", body: `Session ${id}: Run interrupted.` };
		default:
			return { title: "Pi Roam", body: `Session ${id}: Run failed.` };
	}
}

export type NotificationWorkerOptions = {
	readonly session: SessionId;
	readonly isMain: (conversationId: ConversationId) => boolean;
	readonly deliver?: (notice: NativeNotice) => unknown;
};

/** The worker extension: the main conversation's run end produces at most one best-effort notice. */
export function notificationExtension(options: NotificationWorkerOptions): Extension {
	const { session, isMain } = options;
	const deliver = options.deliver ?? ((notice: NativeNotice) => void deliverNative(notice));
	return defineExtension({
		name: notificationsPlugin.id("agent"),
		hooks: [
			hook(GenerationTask, {
				onRunEnd: (end, api) => {
					if (!isMain(api.conversationId)) return;
					const notice = noticeForRunEnd(session, end);
					if (notice === undefined) return;
					try {
						void deliver(notice);
					} catch {
						// Delivery is best effort; a broken notifier never affects the run.
					}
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

// The notifications plugin's page facet: one page hold watches the signed-in person's actionable Inbox IDs and shows a
// browser notification for new ones when permission is already granted. A command is the only path that asks for
// permission. The hold reads RequestInbox through a read hold and action; it never polls or reads private stores.

import { defineFacet, type RequestId, RequestInbox } from "@earendil-works/pi-roam/v1";
import { Translations } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	command,
	pageHold,
	useAction,
	useCommand,
	useHeld,
	useMe,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
import { messages } from "./messages.ts";
import { notificationsPlugin } from "./plugin.ts";

/** The command people run to ask the browser for notification permission. */
export const EnableInboxNotifications: Command = {
	id: notificationsPlugin.id("enable-inbox-notifications"),
	title: messages.message("enableInbox"),
};

type SeenState = { initialized: boolean; lastRevision?: string; seen: Set<RequestId> };
const states = new Map<string, SeenState>();
const TAB_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function stateOf(person: string): SeenState {
	let state = states.get(person);
	if (state === undefined) {
		state = { initialized: false, seen: new Set() };
		states.set(person, state);
	}
	return state;
}

function notificationApi(): typeof Notification | undefined {
	try {
		return typeof Notification === "undefined" ? undefined : Notification;
	} catch {
		return undefined;
	}
}

/** Ask the browser for notification permission; call only from a user-invoked command. */
export function requestInboxPermission(): void {
	const api = notificationApi();
	if (api === undefined || api.permission !== "default") return;
	try {
		void api.requestPermission();
	} catch {
		// Permission is best effort.
	}
}

/** Claim a request's one alert across same-origin tabs; the stable tag also collapses duplicates at the browser. */
function claimRequest(person: string, request: RequestId): boolean {
	try {
		const key = `myroam.notifications.inbox.${person}.${request}`;
		if (localStorage.getItem(key) !== null) return false;
		localStorage.setItem(key, TAB_ID);
		return true;
	} catch {
		return true;
	}
}

export function inboxNotificationTag(request: RequestId): string {
	return `myroam.inbox.request.${request}`;
}

export function InboxNotificationsHold() {
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	const hold = useHeld(RequestInbox, person === undefined ? undefined : {}, ["revision"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const revision = held?.data.revision;
	const action = useAction(held);
	const overlap = action.overlap;
	const { t } = useMessages(messages);
	useCommand(EnableInboxNotifications, notificationApi() === undefined ? undefined : requestInboxPermission);
	useEffect(() => {
		if (person === undefined || held === undefined || revision === undefined) return;
		let active = true;
		const state = stateOf(person);
		const seenRevision = revision;
		const plain = held.plain;
		void (async () => {
			const ids: RequestId[] = [];
			let after: RequestId | undefined;
			for (let page = 0; page < 100; page++) {
				const reply = await overlap((ctx) =>
					plain.actionablePage({ limit: 100, ...(after === undefined ? {} : { after }) }, ctx),
				);
				if (reply.kind !== "done") return;
				for (const row of reply.value.rows) ids.push(row.request);
				if (reply.value.next === undefined) break;
				after = reply.value.next;
			}
			if (!active || state.lastRevision === seenRevision) return;
			state.lastRevision = seenRevision;
			if (!state.initialized) {
				state.initialized = true;
				for (const id of ids) state.seen.add(id);
				return;
			}
			const fresh = ids.filter((id) => !state.seen.has(id));
			for (const id of ids) state.seen.add(id);
			if (fresh.length === 0) return;
			const api = notificationApi();
			if (api === undefined || api.permission !== "granted") return;
			for (const request of fresh) {
				if (!claimRequest(person, request)) continue;
				try {
					new api(t("inboxTitle"), { body: t("inboxBody"), tag: inboxNotificationTag(request) });
				} catch {
					// A browser that refuses construction skips the alert.
				}
			}
		})();
		return () => {
			active = false;
		};
	}, [person, held, revision, overlap, t]);
	return null;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, EnableInboxNotifications);
	pageHold(self, InboxNotificationsHold);
});

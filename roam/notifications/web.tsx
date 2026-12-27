// The notifications plugin's page facet: one page hold watches the signed-in person's actionable Inbox IDs and shows a
// browser notification for new ones when permission is already granted. A command is the only path that asks for
// permission. The hold reads RequestInbox through a read hold and action; it never polls or reads private stores.
//
// A second page hold owns run-ended browser notifications: it watches the server relay's revision and reports a notice
// as seen when this local signed-in document is visible, focused and already shows the target session in Coding, so
// no alert is needed. Otherwise it offers its tab to the server when permission is granted, and only the chosen
// winner displays the notice. Only a click navigates, after rechecking identity and access; delivery only records the
// notice in this tab.

import { defineFacet, type PersonId, type RequestId, RequestInbox, type SessionId } from "@earendil-works/pi-roam/v1";
import { Translations } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	command,
	type Held,
	type Links,
	pageHold,
	useAction,
	useCommand,
	useHeld,
	useLinks,
	useMe,
	useMessages,
	usePageView,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useRef } from "react";
import { RunNotificationRelay } from "./address.ts";
import { messages } from "./messages.ts";
import { codingAppDestination, sessionTarget, showsSessionInCoding } from "./navigation.ts";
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

/** The browser notification tag of one run notice: stable per session and claim, so a browser collapses duplicates. */
export function runNotificationTag(session: SessionId, notice: string): string {
	return `myroam.notifications.run.${session}.${notice}`;
}

/** Whether this document is visible and holds keyboard focus, as the focused browser window or tab does. */
function documentInForeground(): boolean {
	try {
		return document.visibilityState === "visible" && document.hasFocus();
	} catch {
		return false;
	}
}

/** The last local user activity of this document, in the server clock's milliseconds, for tab selection. */
let lastActiveAt = Date.now();

type RunNotificationState = {
	person: PersonId | undefined;
	shown: ReturnType<typeof usePageView>;
	links: Links;
	held: Held<typeof RunNotificationRelay, readonly ["revision"]> | undefined;
	action: ReturnType<typeof useAction>;
	mounted: boolean;
};

type WonNotice = {
	readonly notice: string;
	readonly session: SessionId;
	readonly title: string;
	readonly body: string;
};

/**
 * The run-ended browser notification hold: local signed-in pages with granted permission offer their tab to the
 * server; only the server's single winner displays a browser Notification and handles its click in this tab.
 */
export function RunNotificationsHold(): null {
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	const shown = usePageView();
	const links = useLinks();
	const hold = useHeld(RunNotificationRelay, person === undefined ? undefined : {}, ["revision"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const revision = held?.data.revision;
	const action = useAction(held);
	const latest = useRef<RunNotificationState>({
		person,
		shown,
		links,
		held,
		action,
		mounted: false,
	});
	latest.current.person = person;
	latest.current.shown = shown;
	latest.current.links = links;
	latest.current.held = held;
	latest.current.action = action;
	const activity = useRef(Math.max(lastActiveAt, Date.now()));
	const handled = useRef(new Set<string>());
	const pendingOffers = useRef(
		new Map<
			string,
			{ held: Held<typeof RunNotificationRelay, readonly ["revision"]>; action: ReturnType<typeof useAction> }
		>(),
	);
	const notifications = useRef(new Set<Notification>());

	const noteActivity = useCallback(() => {
		const now = Date.now();
		lastActiveAt = Math.max(lastActiveAt, now);
		activity.current = Math.max(activity.current, now);
	}, []);

	const closeOwned = useCallback(() => {
		for (const notification of notifications.current) {
			try {
				notification.close?.();
			} catch {
				// Closing a notification is best effort.
			}
		}
		notifications.current.clear();
		const outstanding = [...pendingOffers.current];
		pendingOffers.current.clear();
		for (const [notice, { held: offeredHeld, action: offeredAction }] of outstanding) {
			void offeredAction.overlap((ctx) => offeredHeld.plain.withdraw({ notice, tab: TAB_ID }, ctx));
		}
		handled.current.clear();
	}, []);

	useEffect(() => {
		const options: AddEventListenerOptions = { capture: true, passive: true };
		window.addEventListener("pointerdown", noteActivity, options);
		window.addEventListener("keydown", noteActivity, options);
		window.addEventListener("focus", noteActivity);
		const visible = () => {
			if (document.visibilityState === "visible") noteActivity();
		};
		document.addEventListener("visibilitychange", visible);
		return () => {
			window.removeEventListener("pointerdown", noteActivity, options);
			window.removeEventListener("keydown", noteActivity, options);
			window.removeEventListener("focus", noteActivity);
			document.removeEventListener("visibilitychange", visible);
		};
	}, [noteActivity]);

	useEffect(() => {
		if (person === undefined) return;
		latest.current.mounted = true;
		activity.current = Math.max(activity.current, lastActiveAt);
		const leave = () => {
			latest.current.mounted = false;
			closeOwned();
		};
		window.addEventListener("pagehide", leave);
		return () => {
			window.removeEventListener("pagehide", leave);
			leave();
		};
	}, [person, closeOwned]);

	const clickNotification = useCallback((won: WonNotice, ownerPerson: PersonId, notification: Notification) => {
		if (!latest.current.mounted || latest.current.person !== ownerPerson) return;
		// Window focus is requested synchronously in the click; the browser or OS can refuse it.
		try {
			window.focus();
		} catch {
			// Focus is subject to OS and browser policy; refusal never opens another tab.
		}
		const { held: currentHeld, action: currentAction } = latest.current;
		if (currentHeld === undefined) return;
		void (async () => {
			try {
				const checked = await currentAction.overlap((ctx) =>
					currentHeld.plain.checkAccess({ session: won.session }, ctx),
				);
				if (!latest.current.mounted || latest.current.person !== ownerPerson) return;
				if (checked.kind !== "done" || checked.value !== true) return;
				try {
					notification.close?.();
				} catch {
					// The browser may already have closed the clicked notification.
				}
				notifications.current.delete(notification);
				if (!showsSessionInCoding(latest.current.shown, won.session)) {
					latest.current.links.open(sessionTarget(won.session), codingAppDestination());
				}
			} catch {
				// A failed access check never navigates.
			}
		})();
	}, []);

	const offerNotice = useCallback(
		async (
			item: { readonly notice: string; readonly session: SessionId },
			currentHeld: Held<typeof RunNotificationRelay, readonly ["revision"]>,
			currentAction: ReturnType<typeof useAction>,
			ownerPerson: PersonId,
		) => {
			const target = showsSessionInCoding(latest.current.shown, item.session);
			const active = Math.max(activity.current, lastActiveAt);
			pendingOffers.current.set(item.notice, { held: currentHeld, action: currentAction });
			let answer;
			try {
				answer = await currentAction.overlap((ctx) =>
					currentHeld.plain.offer({ notice: item.notice, tab: TAB_ID, target, active }, ctx),
				);
			} finally {
				pendingOffers.current.delete(item.notice);
			}
			const liveHeld = latest.current.held;
			const liveAction = latest.current.action;
			if (!latest.current.mounted || latest.current.person !== ownerPerson || liveHeld === undefined) {
				if (answer.kind === "done" && answer.value.won === true) {
					void currentAction.overlap((ctx) =>
						currentHeld.plain.withdraw({ notice: item.notice, tab: TAB_ID }, ctx),
					);
				}
				return;
			}
			if (answer.kind !== "done" || answer.value.won !== true) return;
			const won: WonNotice = answer.value;
			const api = notificationApi();
			if (api === undefined || api.permission !== "granted") {
				void liveAction.overlap((ctx) => liveHeld.plain.failed({ notice: won.notice, tab: TAB_ID }, ctx));
				return;
			}
			let notification: Notification;
			try {
				notification = new api(won.title, { body: won.body, tag: runNotificationTag(won.session, won.notice) });
			} catch {
				void liveAction.overlap((ctx) => liveHeld.plain.failed({ notice: won.notice, tab: TAB_ID }, ctx));
				return;
			}
			notifications.current.add(notification);
			notification.onclick = () => clickNotification(won, ownerPerson, notification);
			const accepted = await liveAction.overlap((ctx) =>
				liveHeld.plain.accepted({ notice: won.notice, tab: TAB_ID }, ctx),
			);
			if (accepted.kind !== "done" || accepted.value !== true) {
				try {
					notification.close?.();
				} catch {
					// Already closed.
				}
				notifications.current.delete(notification);
			}
		},
		[clickNotification],
	);

	useEffect(() => {
		// Revision 0 means no run notice was ever announced on this server: nothing pending, and no extra call.
		if (person === undefined || held === undefined || revision === undefined || revision === 0) return;
		void (async () => {
			let pending;
			try {
				pending = await action.overlap((ctx) => held.plain.pending({}, ctx));
			} catch {
				return;
			}
			if (!latest.current.mounted || latest.current.person !== person) return;
			if (pending.kind !== "done") return;
			const openNow = new Set(pending.value.map((item) => item.notice));
			for (const id of handled.current) {
				if (!openNow.has(id)) handled.current.delete(id);
			}
			for (const item of pending.value) {
				if (!latest.current.mounted || latest.current.person !== person) return;
				if (handled.current.has(item.notice)) continue;
				// A visible, focused document already showing the target session in Coding needs no alert. Reporting it
				// as seen does not depend on browser notification permission.
				if (showsSessionInCoding(latest.current.shown, item.session) && documentInForeground()) {
					handled.current.add(item.notice);
					void action.overlap((ctx) => held.plain.seen({ notice: item.notice }, ctx));
					continue;
				}
				const apiNow = notificationApi();
				if (apiNow === undefined || apiNow.permission !== "granted") continue;
				handled.current.add(item.notice);
				void offerNotice(item, held, action, person);
			}
		})();
	}, [person, held, revision, action, offerNotice]);

	return null;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, EnableInboxNotifications);
	pageHold(self, InboxNotificationsHold);
	pageHold(self, RunNotificationsHold);
});

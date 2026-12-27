// roam-test: server test/pages/notifications.node.ts
// The Notifications page hold on a real page and server: existing requests are silent, new actionable IDs notify once,
// equal-count replacement and removal work by ID, remount does not replay, and permission is never requested implicitly.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { RequestInbox, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { waitFor } from "@testing-library/dom";
import type { ReactNode } from "react";
import notificationsWeb, {
	EnableInboxNotifications,
	InboxNotificationsHold,
	inboxNotificationTag,
	requestInboxPermission,
	RunNotificationsHold,
} from "../../roam/notifications/web.tsx";
import {
	announceRunAsWorker,
	answerQuestion,
	askQuestion,
	clearNativeNotices,
	closeNotifyRuns,
	finishNotifyRun,
	issueNotifySignIn,
	makeNoAccessPerson,
	makeNotifySession,
	makeOwnedNotifySession,
	nativeNotices,
	prepareNotifyRun,
	relayAccepted,
	relayCheckAccess,
	relayOffer,
	relayPending,
	relaySeen,
	relayWithdraw,
	revokeNotifySignIn,
	startNotifyRun,
	waitNativeNotices,
	waitRelayPending,
} from "./notifications.node.ts";

type Shown = { readonly title: string; readonly options: NotificationOptions };

function installNotification(permission: NotificationPermission | "unavailable"): { shown: Shown[]; prompts: number } {
	const state = { shown: [] as Shown[], prompts: 0 };
	if (permission === "unavailable") {
		Object.defineProperty(window, "Notification", { configurable: true, writable: true, value: undefined });
		return state;
	}
	const fixed = permission as NotificationPermission;
	class FakeNotification {
		static permission = fixed;
		static requestPermission = async (): Promise<NotificationPermission> => {
			state.prompts += 1;
			return fixed === "default" ? "granted" : fixed;
		};
		constructor(title: string, options: NotificationOptions = {}) {
			state.shown.push({ title, options });
		}
	}
	Object.defineProperty(window, "Notification", { configurable: true, writable: true, value: FakeNotification });
	return state;
}

async function waitForShown(shown: Shown[], count: number): Promise<void> {
	await waitFor(() => assert.equal(shown.length, count), { timeout: 10_000 });
}

it("is silent for existing requests, notifies new IDs through equal-count replacement and removal, and skips replay", async () => {
	const state = installNotification("granted");
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const session = await makeNotifySession(page.team, page.person, "Notify session");
	const first = await askQuestion(session, "Existing secret question?");
	page.render(null);
	await page.loaded();
	await waitFor(() =>
		assert.ok(
			page.calls.log.some((call) => call.contract === "pi.things.request-inbox" && call.method === "actionablePage"),
		),
	);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(state.shown.length, 0, "an existing request at page load is silent");
	assert.equal(state.prompts, 0, "no automatic permission prompt");

	// Removal lowers the count to zero; a new request brings it back to one (the old count): IDs, not counts, notify.
	await answerQuestion(page.person, page.name, first);
	await page.loaded();
	const second = await askQuestion(session, "Another secret question?");
	await page.loaded();
	await waitForShown(state.shown, 1);
	const [notice] = state.shown;
	assert.equal(notice.title, "Pi Roam");
	assert.equal(notice.options.body, "New request in your Inbox.");
	assert.equal(notice.options.tag, inboxNotificationTag(second));
	assert.notEqual(localStorage.getItem(`myroam.notifications.inbox.${page.person}.${second}`), null);
	assert.equal(JSON.stringify(notice).includes("secret"), false, "the notification never carries request text");

	// Removing the only request produces no alert.
	await answerQuestion(page.person, page.name, second);
	await page.loaded();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(state.shown.length, 1);
	assert.equal(state.prompts, 0);
	assert.ok(EnableInboxNotifications.id.endsWith("enable-inbox-notifications"));
});

it("does not replay after the hold remounts", async () => {
	const state = installNotification("granted");
	const page = await componentPage({ as: "owner", builtIns: ["things", "preferences"] });
	const session = await makeNotifySession(page.team, page.person, "Remount session");
	const first = await askQuestion(session, "First question?");
	// Direct hold rendering with a key forces a fresh mount when rerendered under a new key.
	page.render(<InboxNotificationsHold key="one" />);
	await page.loaded();
	await waitFor(() => assert.ok(page.calls.log.some((call) => call.method === "actionablePage")));
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(state.shown.length, 0);
	page.render(<InboxNotificationsHold key="two" />);
	await page.loaded();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(state.shown.length, 0, "remount keeps the existing request silent");
	await answerQuestion(page.person, page.name, first);
	await page.loaded();
	const second = await askQuestion(session, "Second question?");
	await page.loaded();
	await waitForShown(state.shown, 1);
	assert.equal(state.shown[0]?.options.tag, inboxNotificationTag(second));
	page.render(<InboxNotificationsHold key="three" />);
	await page.loaded();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(state.shown.length, 1, "remount does not replay an already notified request");
});

for (const mode of ["denied", "default", "unavailable"] as const) {
	it(`skips alerts and prompts when notifications are ${mode}; only the command asks`, async () => {
		const state = installNotification(mode);
		const page = await componentPage({
			as: "owner",
			facets: [{ name: "notifications", facet: notificationsWeb }],
			builtIns: ["things", "preferences"],
		});
		const session = await makeNotifySession(page.team, page.person, `Mode ${mode}`);
		page.render(null);
		await page.loaded();
		await waitFor(() => assert.ok(page.calls.log.some((call) => call.method === "actionablePage")));
		await new Promise((resolve) => setTimeout(resolve, 50));
		await askQuestion(session, "New request?");
		await page.loaded();
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(state.shown.length, 0, `${mode} skips alerts`);
		assert.equal(state.prompts, 0, `${mode} never prompts automatically`);
		requestInboxPermission();
		if (mode === "default") assert.equal(state.prompts, 1, "the user command asks for permission");
		else assert.equal(state.prompts, 0);
	});
}

it("ignores a stale slower actionablePage reply from an older revision", async () => {
	const state = installNotification("granted");
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const session = await makeNotifySession(page.team, page.person, "Stale session");
	const first = await askQuestion(session, "Baseline question?");
	page.render(null);
	await page.loaded();
	await waitFor(() => assert.ok(page.calls.log.some((call) => call.method === "actionablePage")));
	await answerQuestion(page.person, page.name, first);
	await page.loaded();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(state.shown.length, 0);
	const stale = page.calls.holdAnswer(RequestInbox, "actionablePage");
	const second = await askQuestion(session, "Second question?");
	await stale.answered;
	// A newer revision's fetch completes while the older answer is still held back.
	const third = await askQuestion(session, "Third question?");
	await waitForShown(state.shown, 2);
	const tags = state.shown.map((item) => item.options.tag);
	assert.deepEqual(new Set(tags), new Set([inboxNotificationTag(second), inboxNotificationTag(third)]));
	stale.release();
	await page.loaded();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(state.shown.length, 2, "a late older reply never duplicates notifications");
});

type ShownRunNotification = {
	readonly title: string;
	readonly options: NotificationOptions;
	onclick: ((event: Event) => unknown) | null;
	closed: boolean;
	close(): void;
};

function installRunNotification(
	popup: Window,
	options: { readonly permission?: NotificationPermission; readonly constructThrows?: boolean } = {},
): { shown: ShownRunNotification[]; prompts: () => number; attempts: () => number } {
	const shown: ShownRunNotification[] = [];
	let prompts = 0;
	let attempts = 0;
	const permission = options.permission ?? "granted";
	const throwOnConstruct = options.constructThrows === true;
	class FakeNotification {
		static permission: NotificationPermission = permission;
		static requestPermission = async (): Promise<NotificationPermission> => {
			prompts++;
			return permission === "default" ? "granted" : permission;
		};
		onclick: ((event: Event) => unknown) | null = null;
		closed = false;
		readonly title: string;
		readonly options: NotificationOptions;
		constructor(title: string, notificationOptions: NotificationOptions = {}) {
			attempts++;
			if (throwOnConstruct) throw new Error("construction refused");
			this.title = title;
			this.options = notificationOptions;
			shown.push(this);
		}
		close(): void {
			this.closed = true;
		}
	}
	Object.defineProperty(popup, "Notification", { configurable: true, writable: true, value: FakeNotification });
	return { shown, prompts: () => prompts, attempts: () => attempts };
}

let tabCounter = 0;

/** Opens a real tab at the case server's Home in the same browser context, signed in as the page's person. */
async function openHomeTab(page: Awaited<ReturnType<typeof componentPage>>, token: string): Promise<Window> {
	localStorage.setItem(SIGN_IN_STORAGE, token);
	const label = `open-home-tab-${++tabCounter}`;
	let popup: Window | null = null;
	let node: ReactNode = null;
	const render = () => {
		node = (
			<button
				onClick={() => {
					popup = window.open(window.location.origin + "/", "_blank");
				}}
			>
				{label}
			</button>
		);
		page.render(node);
	};
	render();
	await page.user.click(await page.screen.findByRole("button", { name: label }));
	await waitFor(
		() =>
			assert.ok(
				popup !== null &&
					popup.location.origin === window.location.origin &&
					popup.location.pathname === "/" &&
					popup.document.body?.textContent?.includes("Coding") === true,
				"the Home tab loaded the real Pi Roam app",
			),
		{ timeout: 15_000 },
	);
	return popup!;
}

it("run notifications: one Home tab shows the browser notification without navigating, and a click opens the session in Coding", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const popup = await openHomeTab(page, token);
	try {
		const { shown, prompts } = installRunNotification(popup);
		let popupOpens = 0;
		const nativeOpen = popup.open.bind(popup);
		Object.defineProperty(popup, "open", {
			configurable: true,
			writable: true,
			value: (...args: unknown[]) => {
				popupOpens++;
				return (nativeOpen as (...inner: unknown[]) => unknown)(...args);
			},
		});
		let focusCalls = 0;
		const nativeFocus = popup.focus.bind(popup);
		Object.defineProperty(popup, "focus", {
			configurable: true,
			writable: true,
			value: () => {
				focusCalls++;
				nativeFocus();
			},
		});
		const homeHref = popup.location.href;
		assert.match(homeHref, /app=pi\.home\.app|\/$/, "the tab starts on Home");

		const { session, name } = await startNotifyRun("Private answer text.");
		await waitFor(() => assert.equal(shown.length, 1), { timeout: 10_000 });
		const notice = shown[0]!;
		assert.equal(notice.title, `Pi Roam - ${name}`);
		assert.equal(notice.options.body, "Private answer text.");
		assert.ok(typeof notice.options.tag === "string" && notice.options.tag.includes(session));
		assert.equal(prompts(), 0, "permission is never requested automatically");
		assert.equal(popup.location.href, homeHref, "delivery does not navigate");
		assert.equal(focusCalls, 0, "delivery does not call focus");

		// No native fallback when the browser accepted delivery, and still no navigation until a click.
		await new Promise((resolve) => setTimeout(resolve, 1200));
		assert.equal((await nativeNotices()).length, 0, "an accepted browser delivery suppresses the native alert");
		assert.equal(popup.location.href, homeHref, "still no navigation before the click");
		assert.equal(shown.length, 1, "one browser notification for the run");

		assert.ok(typeof notice.onclick === "function", "the notification carries a click handler");
		notice.onclick!(new Event("click"));
		assert.equal(focusCalls, 1, "window.focus is called synchronously in the click handler");
		await waitFor(
			() => {
				assert.ok(popup.location.pathname.endsWith(`/${session}`), `final address ${popup.location.href}`);
				assert.equal(new URL(popup.location.href).searchParams.get("app"), "pi.coding.app");
			},
			{ timeout: 10_000 },
		);
		await waitFor(
			() => {
				const frame = popup.document.querySelector(`[data-coding-session="${session}"]`);
				assert.ok(
					frame !== null && frame.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
					"the Coding session frame for the target is visible",
				);
				const composer = popup.document.querySelector("[data-composer]");
				assert.ok(
					composer !== null && composer.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
					"the visible chat composer is shown",
				);
			},
			{ timeout: 10_000 },
		);
		assert.equal(popupOpens, 0, "no second tab was opened");
		assert.equal(shown.length, 1, "still one notification");
	} finally {
		popup.close();
		await closeNotifyRuns();
	}
});

it("run notifications: a tab without permission keeps the native fallback and never prompts", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const popup = await openHomeTab(page, token);
	try {
		const fake = installRunNotification(popup, { permission: "denied" });
		const homeHref = popup.location.href;
		const { session } = await startNotifyRun("Denied answer.");
		const native = await waitNativeNotices(1, 5_000);
		assert.equal(native.length, 1, "no eligible browser delivery keeps the native fallback");
		assert.equal(fake.shown.length, 0);
		assert.equal(fake.prompts(), 0, "permission is never requested automatically");
		assert.equal(popup.location.href, homeHref, "no navigation without a browser delivery");
		assert.equal(popup.location.pathname.endsWith(`/${session}`), false);
	} finally {
		popup.close();
		await closeNotifyRuns();
	}
});

it("run notifications: a browser construction failure keeps the native fallback", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const popup = await openHomeTab(page, token);
	try {
		const fake = installRunNotification(popup, { constructThrows: true });
		const homeHref = popup.location.href;
		const { session } = await startNotifyRun("Refused answer.");
		const native = await waitNativeNotices(1, 5_000);
		assert.equal(fake.attempts(), 1, "the winning tab attempted the browser Notification once");
		assert.equal(fake.shown.length, 0);
		assert.equal(native.length, 1, "construction failure keeps the native fallback");
		assert.equal(popup.location.pathname.endsWith(`/${session}`), false);
		assert.equal(popup.location.href, homeHref);
	} finally {
		popup.close();
		await closeNotifyRuns();
	}
});

it("run notifications: expired claims and pages without session access are rejected while native fallback stays", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { session } = await startNotifyRun("Expired answer.");
	const pending = await waitRelayPending(page.person, page.name, 4_000);
	assert.equal(pending.length, 1, "the authorized local page sees the open notice");
	assert.equal(pending[0]!.session, session);
	const notice = pending[0]!.notice;

	assert.equal(await relayCheckAccess(page.person, page.name, session), true);
	const outsider = await makeNoAccessPerson();
	assert.equal(await relayCheckAccess(outsider.person, outsider.name, session), false);
	assert.deepEqual(
		await relayPending(outsider.person, outsider.name),
		[],
		"no notice is visible without session access",
	);
	assert.deepEqual(
		await relayOffer(outsider.person, outsider.name, {
			notice,
			tab: "outsider-tab",
			target: true,
			active: Date.now(),
		}),
		{ won: false },
		"a page without session access cannot claim",
	);

	const native = await waitNativeNotices(1, 5_000);
	assert.equal(native.length, 1, "the unclaimed notice expired to the native fallback");
	assert.deepEqual(
		await relayOffer(page.person, page.name, { notice, tab: "late-tab", target: true, active: Date.now() }),
		{ won: false },
		"a late claim after expiry is rejected",
	);
	assert.equal(await relayAccepted(page.person, page.name, { notice, tab: "late-tab" }), false);
});

function spyPopupWindow(popup: Window): { focusCalls: () => number; popupOpens: () => number } {
	let focusCalls = 0;
	let popupOpens = 0;
	const nativeOpen = popup.open.bind(popup);
	Object.defineProperty(popup, "open", {
		configurable: true,
		writable: true,
		value: (...args: unknown[]) => {
			popupOpens++;
			return (nativeOpen as (...inner: unknown[]) => unknown)(...args);
		},
	});
	const nativeFocus = popup.focus.bind(popup);
	Object.defineProperty(popup, "focus", {
		configurable: true,
		writable: true,
		value: () => {
			focusCalls++;
			nativeFocus();
		},
	});
	return { focusCalls: () => focusCalls, popupOpens: () => popupOpens };
}

function markActive(popup: Window): void {
	const EventCtor = (popup as unknown as { readonly Event: typeof Event }).Event;
	popup.dispatchEvent(new EventCtor("pointerdown"));
}

/** Makes a popup tab report a visible document with or without keyboard focus, for deterministic foreground tests. */
function setTabForeground(popup: Window, foreground: boolean): void {
	Object.defineProperty(popup.document, "visibilityState", { configurable: true, get: () => "visible" });
	Object.defineProperty(popup.document, "hasFocus", { configurable: true, value: () => foreground });
}

async function waitForCodingSession(popup: Window, session: string): Promise<void> {
	await waitFor(
		() => {
			assert.ok(popup.location.pathname.endsWith(`/${session}`), `final address ${popup.location.href}`);
			assert.equal(new URL(popup.location.href).searchParams.get("app"), "pi.coding.app");
			const frame = popup.document.querySelector(`[data-coding-session="${session}"]`);
			assert.ok(
				frame !== null && frame.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
				"the target Coding session frame is visible",
			);
			const composer = popup.document.querySelector("[data-composer]");
			assert.ok(
				composer !== null && composer.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
				"the visible chat composer is shown",
			);
		},
		{ timeout: 15_000 },
	);
}

it("run notifications: two tabs prefer the one already showing the target in Coding and only that winner navigates", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const run = await prepareNotifyRun();
	const targetTab = await openHomeTab(page, token);
	const otherTab = await openHomeTab(page, token);
	try {
		targetTab.location.href = `${location.origin}/at/w/${run.session}?app=pi.coding.app`;
		await waitForCodingSession(targetTab, run.session);
		setTabForeground(targetTab, false);
		const targetFake = installRunNotification(targetTab);
		const otherFake = installRunNotification(otherTab);
		const targetSpy = spyPopupWindow(targetTab);
		const otherSpy = spyPopupWindow(otherTab);
		const targetHref = targetTab.location.href;
		const otherHref = otherTab.location.href;
		(targetTab as unknown as Record<string, unknown>).__noReloadMarker = "target-kept";
		// The other tab is more recently active; the tab already showing the target must still win.
		markActive(otherTab);

		await finishNotifyRun(run.id, "Target tab answer.");
		await waitFor(() => assert.equal(targetFake.shown.length + otherFake.shown.length, 1), { timeout: 10_000 });
		assert.equal(targetFake.shown.length, 1, "the tab already showing the target in Coding wins");
		assert.equal(otherFake.shown.length, 0, "the other eligible tab does not display a duplicate");
		assert.equal(targetTab.location.href, targetHref, "delivery does not navigate the target tab");
		assert.equal(otherTab.location.href, otherHref, "delivery does not navigate the unrelated tab");
		assert.equal(targetSpy.focusCalls() + otherSpy.focusCalls(), 0, "delivery does not focus a window");

		const notice = targetFake.shown[0]!;
		assert.equal(notice.title, `Pi Roam - ${run.name}`);
		assert.equal(notice.options.body, "Target tab answer.");
		notice.onclick!(new Event("click"));
		assert.equal(targetSpy.focusCalls(), 1, "the winning window is focused synchronously");
		await new Promise((resolve) => setTimeout(resolve, 400));
		assert.equal(targetTab.location.href, targetHref, "an already correct Coding view is not navigated again");
		assert.equal(
			(targetTab as unknown as Record<string, unknown>).__noReloadMarker,
			"target-kept",
			"the view is not reloaded",
		);
		assert.equal(otherTab.location.href, otherHref, "the unrelated tab is never navigated");
		assert.equal(otherSpy.focusCalls(), 0);
		assert.equal(targetSpy.popupOpens() + otherSpy.popupOpens(), 0, "no extra tab is opened");
	} finally {
		targetTab.close();
		otherTab.close();
		await closeNotifyRuns();
	}
});

it("run notifications: two eligible tabs without the target choose the most recently active one", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const olderTab = await openHomeTab(page, token);
	const newerTab = await openHomeTab(page, token);
	try {
		const olderFake = installRunNotification(olderTab);
		const newerFake = installRunNotification(newerTab);
		const olderSpy = spyPopupWindow(olderTab);
		const newerSpy = spyPopupWindow(newerTab);
		const olderHref = olderTab.location.href;
		const newerHref = newerTab.location.href;
		await new Promise((resolve) => setTimeout(resolve, 30));
		markActive(olderTab);
		const { session } = await startNotifyRun("Recency answer.");
		await waitFor(() => assert.equal(olderFake.shown.length + newerFake.shown.length, 1), { timeout: 10_000 });
		assert.equal(olderFake.shown.length, 1, "the most recently active eligible tab wins");
		assert.equal(newerFake.shown.length, 0, "the other tab stays silent");
		assert.equal(olderTab.location.href, olderHref, "no navigation on delivery");
		assert.equal(newerTab.location.href, newerHref);

		olderFake.shown[0]!.onclick!(new Event("click"));
		assert.equal(olderSpy.focusCalls(), 1);
		await waitForCodingSession(olderTab, session);
		assert.equal(newerTab.location.href, newerHref, "the unrelated tab keeps its page");
		assert.equal(newerSpy.focusCalls(), 0, "the unrelated tab is not focused");
		assert.equal(olderFake.shown.length, 1);
		assert.equal(newerFake.shown.length, 0, "no duplicate notification in the other tab");
		assert.equal(olderSpy.popupOpens() + newerSpy.popupOpens(), 0, "no second tab was opened");
	} finally {
		olderTab.close();
		newerTab.close();
		await closeNotifyRuns();
	}
});

it("run notifications: a focused tab already showing the target session handles the notice without any alert", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const session = await makeOwnedNotifySession(page.team, "Focused session");
	const popup = await openHomeTab(page, token);
	try {
		popup.location.href = `${location.origin}/at/w/${session}?app=pi.coding.app`;
		await waitForCodingSession(popup, session);
		const fake = installRunNotification(popup);
		const spy = spyPopupWindow(popup);
		setTabForeground(popup, true);
		const announcement = announceRunAsWorker(session, "focused-run", "Pi Roam - Focused session", "Focused answer.");
		assert.deepEqual(await announcement, { accepted: true }, "the focused page handles the notice");
		assert.equal(fake.attempts(), 0, "the focused tab creates no browser notification");
		assert.equal(fake.shown.length, 0);
		assert.deepEqual(await relayPending(page.person, page.name), [], "the handled notice is no longer open");
		assert.equal(spy.focusCalls(), 0, "handling the notice does not focus a window");
	} finally {
		popup.close();
		await closeNotifyRuns();
	}
});

it("run notifications: a focused target tab handles the notice even without browser notification permission", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const session = await makeOwnedNotifySession(page.team, "Focused without permission");
	const popup = await openHomeTab(page, token);
	try {
		popup.location.href = `${location.origin}/at/w/${session}?app=pi.coding.app`;
		await waitForCodingSession(popup, session);
		const fake = installRunNotification(popup, { permission: "denied" });
		setTabForeground(popup, true);
		const announcement = announceRunAsWorker(session, "focused-denied-run", "Pi Roam", "Focused answer.");
		assert.deepEqual(
			await announcement,
			{ accepted: true },
			"the foreground tab handles it without notification permission",
		);
		assert.equal(fake.attempts(), 0, "no browser notification is attempted");
		assert.equal(fake.prompts(), 0, "permission is never requested automatically");
	} finally {
		popup.close();
		await closeNotifyRuns();
	}
});

it("run notifications: an unfocused tab showing the target session still shows the browser notification", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const session = await makeOwnedNotifySession(page.team, "Unfocused session");
	const popup = await openHomeTab(page, token);
	try {
		popup.location.href = `${location.origin}/at/w/${session}?app=pi.coding.app`;
		await waitForCodingSession(popup, session);
		const fake = installRunNotification(popup);
		setTabForeground(popup, false);
		const announcement = announceRunAsWorker(
			session,
			"unfocused-run",
			"Pi Roam - Unfocused session",
			"Unfocused answer.",
		);
		assert.deepEqual(await announcement, { accepted: true });
		assert.equal(fake.shown.length, 1, "the unfocused target tab shows the browser notification");
		assert.equal(fake.shown[0]!.options.body, "Unfocused answer.");
	} finally {
		popup.close();
		await closeNotifyRuns();
	}
});

it("run notifications: a focused target tab keeps the worker's native fallback silent", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const run = await prepareNotifyRun();
	const popup = await openHomeTab(page, token);
	try {
		popup.location.href = `${location.origin}/at/w/${run.session}?app=pi.coding.app`;
		await waitForCodingSession(popup, run.session);
		const fake = installRunNotification(popup);
		const spy = spyPopupWindow(popup);
		setTabForeground(popup, true);
		await finishNotifyRun(run.id, "Focused worker answer.");
		assert.deepEqual(
			await waitNativeNotices(1, 2_500),
			[],
			"the focused foreground session suppresses the native toast",
		);
		assert.equal(fake.attempts(), 0, "the focused tab creates no browser notification either");
		assert.equal(fake.shown.length, 0);
		assert.equal(spy.focusCalls(), 0);
	} finally {
		popup.close();
		await closeNotifyRuns();
	}
});

it("run notifications: simultaneous runs choose each target tab and deliver each notice once", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page.person, page.name);
	const firstRun = await prepareNotifyRun();
	const secondRun = await prepareNotifyRun();
	const firstTab = await openHomeTab(page, token);
	const secondTab = await openHomeTab(page, token);
	try {
		firstTab.location.href = `${location.origin}/at/w/${firstRun.session}?app=pi.coding.app`;
		secondTab.location.href = `${location.origin}/at/w/${secondRun.session}?app=pi.coding.app`;
		await waitForCodingSession(firstTab, firstRun.session);
		await waitForCodingSession(secondTab, secondRun.session);
		setTabForeground(firstTab, false);
		setTabForeground(secondTab, false);
		const firstFake = installRunNotification(firstTab);
		const secondFake = installRunNotification(secondTab);
		const firstSpy = spyPopupWindow(firstTab);
		const secondSpy = spyPopupWindow(secondTab);

		await Promise.all([finishNotifyRun(firstRun.id, "Answer one."), finishNotifyRun(secondRun.id, "Answer two.")]);
		await waitFor(
			() => {
				assert.equal(firstFake.shown.length, 1, "the first target tab got exactly its notice");
				assert.equal(secondFake.shown.length, 1, "the second target tab got exactly its notice");
			},
			{ timeout: 10_000 },
		);
		assert.equal(firstFake.shown[0]!.options.body, "Answer one.");
		assert.equal(secondFake.shown[0]!.options.body, "Answer two.");
		assert.ok(String(firstFake.shown[0]!.options.tag).includes(firstRun.session));
		assert.ok(String(secondFake.shown[0]!.options.tag).includes(secondRun.session));
		assert.notEqual(firstFake.shown[0]!.options.tag, secondFake.shown[0]!.options.tag);

		firstFake.shown[0]!.onclick!(new Event("click"));
		secondFake.shown[0]!.onclick!(new Event("click"));
		assert.equal(firstSpy.focusCalls(), 1);
		assert.equal(secondSpy.focusCalls(), 1);
		await new Promise((resolve) => setTimeout(resolve, 400));
		assert.equal(firstFake.shown.length, 1, "no duplicate from the second notice in the first tab");
		assert.equal(secondFake.shown.length, 1, "no duplicate from the first notice in the second tab");
		assert.equal(firstSpy.popupOpens() + secondSpy.popupOpens(), 0);
	} finally {
		firstTab.close();
		secondTab.close();
		await closeNotifyRuns();
	}
});

it("run notifications: a withdrawn stale tab offer loses and the fresh claim suppresses native delivery", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { session, name } = await startNotifyRun("Stale tab answer.");
	const pending = await waitRelayPending(page.person, page.name, 4_000);
	assert.equal(pending.length, 1);
	const notice = pending[0]!.notice;
	assert.equal(pending[0]!.session, session);

	const stale = relayOffer(page.person, page.name, {
		notice,
		tab: "stale-tab",
		target: true,
		active: Date.now() + 60_000,
	});
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal(await relayWithdraw(page.person, page.name, { notice, tab: "stale-tab" }), true);
	assert.deepEqual(await stale, { won: false }, "the withdrawn stale offer loses");

	const fresh = (await relayOffer(page.person, page.name, {
		notice,
		tab: "fresh-tab",
		target: false,
		active: Date.now(),
	})) as { won: boolean; session?: string; title?: string; body?: string };
	assert.equal(fresh.won, true, "the fresh claim wins the single-winner election");
	assert.equal(fresh.session, session);
	assert.equal(fresh.title, `Pi Roam - ${name}`);
	assert.equal(fresh.body, "Stale tab answer.");
	assert.equal(await relayAccepted(page.person, page.name, { notice, tab: "fresh-tab" }), true);
	await new Promise((resolve) => setTimeout(resolve, 1_200));
	assert.equal((await nativeNotices()).length, 0, "an accepted browser claim suppresses native delivery");
	assert.deepEqual(
		await relayOffer(page.person, page.name, { notice, tab: "late-tab", target: false, active: Date.now() }),
		{ won: false },
		"a late claim after acceptance is rejected",
	);
	assert.equal(await relayAccepted(page.person, page.name, { notice, tab: "fresh-tab" }), false);
});

it("run notifications: a seen report handles an open notice, requires access and suppresses native delivery", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { session } = await startNotifyRun("Seen relay answer.");
	const pending = await waitRelayPending(page.person, page.name, 4_000);
	assert.equal(pending.length, 1);
	assert.equal(pending[0]!.session, session);
	const notice = pending[0]!.notice;

	const outsider = await makeNoAccessPerson();
	assert.equal(
		await relaySeen(outsider.person, outsider.name, { notice }),
		false,
		"a page without session access cannot mark the notice seen",
	);
	assert.equal(await relaySeen(page.person, page.name, { notice }), true, "an authorized local page marks it seen");
	assert.deepEqual(await relayPending(page.person, page.name), [], "the seen notice is closed");
	await new Promise((resolve) => setTimeout(resolve, 1_200));
	assert.equal((await nativeNotices()).length, 0, "the seen notice suppresses the native fallback");
	assert.deepEqual(
		await relayOffer(page.person, page.name, { notice, tab: "late-tab", target: true, active: Date.now() }),
		{ won: false },
		"a late offer after seen is rejected",
	);
});

it("run notifications: a seen report ends a claimed notice and rejects the winner's late acceptance", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { session } = await startNotifyRun("Claimed then seen answer.");
	const pending = await waitRelayPending(page.person, page.name, 4_000);
	assert.equal(pending.length, 1);
	assert.equal(pending[0]!.session, session);
	const notice = pending[0]!.notice;
	const offer = (await relayOffer(page.person, page.name, {
		notice,
		tab: "claimed-tab",
		target: true,
		active: Date.now(),
	})) as { won: boolean };
	assert.equal(offer.won, true, "the tab wins the election");
	assert.equal(await relaySeen(page.person, page.name, { notice }), true, "the seen report ends the claimed notice");
	assert.equal(
		await relayAccepted(page.person, page.name, { notice, tab: "claimed-tab" }),
		false,
		"the winner's late browser acceptance is rejected",
	);
	await new Promise((resolve) => setTimeout(resolve, 1_200));
	assert.equal((await nativeNotices()).length, 0, "the seen notice keeps the native fallback silent");
});

it("run notifications: unmount closes owned notifications and their click no longer navigates", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		builtIns: ["things", "preferences"],
	});
	const fake = installRunNotification(window);
	page.render(<RunNotificationsHold />);
	await page.loaded();
	try {
		const { session } = await startNotifyRun("Cleanup answer.");
		await waitFor(() => assert.equal(fake.shown.length, 1), { timeout: 10_000 });
		const notice = fake.shown[0]!;
		page.render(null);
		await waitFor(() => assert.equal(notice.closed, true, "unmount closes the owned browser notification"), {
			timeout: 5_000,
		});
		notice.onclick!(new Event("click"));
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal(
			new URL(window.location.href).pathname.endsWith(`/${session}`),
			false,
			"a click after unmount never navigates",
		);
	} finally {
		await closeNotifyRuns();
	}
});

it("run notifications: tab close (pagehide) closes owned notifications and later clicks do nothing", async () => {
	await clearNativeNotices();
	const page2 = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token } = await issueNotifySignIn(page2.person, page2.name);
	const popup = await openHomeTab(page2, token);
	try {
		const popupFake = installRunNotification(popup);
		const popupSpy = spyPopupWindow(popup);
		const { session } = await startNotifyRun("Tab close answer.");
		await waitFor(() => assert.equal(popupFake.shown.length, 1), { timeout: 10_000 });
		const notice = popupFake.shown[0]!;
		const homeHref = popup.location.href;
		const EventCtor = (popup as unknown as { readonly Event: typeof Event }).Event;
		popup.dispatchEvent(new EventCtor("pagehide"));
		assert.equal(notice.closed, true, "tab close (pagehide) closes the owned notification");
		notice.onclick!(new Event("click"));
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal(popupSpy.focusCalls(), 0, "a click after pagehide does not focus");
		assert.equal(popup.location.href, homeHref, "a click after pagehide does not navigate");
		assert.equal(new URL(homeHref).pathname.endsWith(`/${session}`), false);
	} finally {
		popup.close();
		await closeNotifyRuns();
	}
});

it("run notifications: a click rechecks session access and does not navigate after access is revoked", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "editor",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const session = await makeOwnedNotifySession(page.team, "Access session");
	const fake = installRunNotification(window);
	page.render(null);
	await page.loaded();
	assert.equal(
		await relayCheckAccess(page.person, page.name, session),
		true,
		"the editor can read the session initially",
	);
	const announcement = announceRunAsWorker(session, "access-run", "Pi Roam - Access session", "Access answer.");
	await waitFor(() => assert.equal(fake.shown.length, 1), { timeout: 10_000 });
	assert.equal((await announcement).accepted, true);
	const notice = fake.shown[0]!;
	assert.equal(notice.title, "Pi Roam - Access session");
	assert.equal(notice.options.body, "Access answer.");
	const before = window.location.href;
	await page.setRole("none");
	let revoked = false;
	for (let attempt = 0; attempt < 100 && !revoked; attempt++) {
		revoked = (await relayCheckAccess(page.person, page.name, session)) === false;
		if (!revoked) await new Promise((resolve) => setTimeout(resolve, 25));
	}
	assert.equal(revoked, true, "the server now denies the editor's session read access");
	notice.onclick!(new Event("click"));
	await new Promise((resolve) => setTimeout(resolve, 400));
	assert.equal(window.location.href, before, "revoked access blocks navigation on click");
});

it("run notifications: duplicate announcements for one session run share one open notice", async () => {
	await clearNativeNotices();
	const page = await componentPage({ as: "owner", builtIns: ["things", "preferences"] });
	const session = await makeOwnedNotifySession(page.team, "Dedupe session");
	const first = announceRunAsWorker(session, "same-run", "Pi Roam - Dedupe session", "Dedupe answer.");
	const pending = await waitRelayPending(page.person, page.name, 4_000);
	assert.equal(pending.length, 1);
	const second = announceRunAsWorker(session, "same-run", "Pi Roam - Dedupe session", "Dedupe answer.");
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal((await relayPending(page.person, page.name)).length, 1, "duplicate run events share one notice");
	const [firstAnswer, secondAnswer] = await Promise.all([first, second]);
	assert.deepEqual(firstAnswer, { accepted: false });
	assert.deepEqual(secondAnswer, { accepted: false });
});

it("run notifications: signing out closes owned notifications and a later click does not navigate", async () => {
	await clearNativeNotices();
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "notifications", facet: notificationsWeb }],
		builtIns: ["things", "preferences"],
	});
	const { token, signIn } = await issueNotifySignIn(page.person, page.name);
	const popup = await openHomeTab(page, token);
	try {
		const fake = installRunNotification(popup);
		const spy = spyPopupWindow(popup);
		const { session } = await startNotifyRun("Sign-out answer.");
		await waitFor(() => assert.equal(fake.shown.length, 1), { timeout: 10_000 });
		const notice = fake.shown[0]!;
		const before = popup.location.href;
		assert.equal(await revokeNotifySignIn(page.person, signIn), true);
		await waitFor(() => assert.equal(notice.closed, true, "sign-out closes the owned browser notification"), {
			timeout: 10_000,
		});
		notice.onclick!(new Event("click"));
		await new Promise((resolve) => setTimeout(resolve, 300));
		assert.equal(spy.focusCalls(), 0, "a click after sign-out does not focus");
		assert.equal(new URL(popup.location.href).pathname.endsWith(`/${session}`), false, "and never navigates");
		assert.equal(popup.location.href === before || popup.location.pathname.includes("sign"), true);
	} finally {
		popup.close();
		await closeNotifyRuns();
	}
});

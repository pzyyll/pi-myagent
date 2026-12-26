// roam-test: server test/pages/server-minimal.ts
// The Notifications page hold on a real page and server: existing requests are silent, new actionable IDs notify once,
// equal-count replacement and removal work by ID, remount does not replay, and permission is never requested implicitly.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { RequestInbox } from "@earendil-works/pi-roam/v1";
import { waitFor } from "@testing-library/dom";
import notificationsWeb, {
	EnableInboxNotifications,
	InboxNotificationsHold,
	inboxNotificationTag,
	requestInboxPermission,
} from "../../roam/notifications/web.tsx";
import { answerQuestion, askQuestion, makeNotifySession } from "./notifications.node.ts";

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

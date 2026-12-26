// The texts people read: the permission command and the browser inbox notification.

import { notificationsPlugin } from "./plugin.ts";

export const messages = notificationsPlugin.messages({
	en: {
		inboxTitle: "Pi Roam",
		inboxBody: "New request in your Inbox.",
		enableInbox: "Enable desktop notifications for Inbox",
	},
	zh: {
		inboxTitle: "Pi Roam",
		inboxBody: "Inbox 有新的待处理请求。",
		enableInbox: "启用 Inbox 桌面通知",
	},
});

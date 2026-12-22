// The texts people read: refusals, the footer and the panel.

import { usagePlugin } from "./plugin.ts";

export const messages = usagePlugin.messages({
	en: {
		refresh: "Refresh",
		unavailable: "Unavailable",
		usageLink: "Details",
		"sign-in": "Sign in again",
		used: (n: number) => `${n}% used`,
		limited: "Rate limited",
		credits: "Credits",
		prepaid: "Prepaid",
		reset: (h: number, m: number) => `Resets in ${h}h ${m}m`,
		title: "Subscription usage",
		"five-hour": "5 hours",
		week: "Weekly",
		month: "Monthly",
		remaining: (n: number) => `${n}% remaining`,
		peopleOnly: "Sign in to see subscription usage.",
		notInSession: "This subscription is not available in this session.",
		noBilling: "You cannot see this account's usage.",
	},
	zh: {
		refresh: "刷新",
		unavailable: "暂不可用",
		usageLink: "用量明细",
		"sign-in": "请重新登录",
		used: (n: number) => `已用 ${n}%`,
		limited: "已限流",
		credits: "积分",
		prepaid: "预付余额",
		reset: (h: number, m: number) => `${h} 小时 ${m} 分钟后重置`,
		title: "订阅用量",
		"five-hour": "5 小时",
		week: "每周",
		month: "每月",
		remaining: (n: number) => `剩余 ${n}%`,
		peopleOnly: "登录后才能查看订阅用量。",
		notInSession: "此订阅在这个会话中不可用。",
		noBilling: "你不能查看此账户的用量。",
	},
});

// The texts people read: refusals, the footer and the panel.

import { usagePlugin } from "./plugin.ts";

export const messages = usagePlugin.messages({
	en: {
		refresh: "Refresh",
		expand: "Show all",
		collapse: "Collapse",
		unavailable: "Unavailable",
		usageLink: "Details",
		topUp: "Top up",
		available: "Available",
		granted: "Bonus",
		"sign-in": "Sign in again",
		used: (n: number) => `${n}% used`,
		limited: "Rate limited",
		credits: "Credits",
		prepaid: "Prepaid",
		reset: (d: number, h: number, m: number) => {
			if (d > 0) return `Resets in ${d}d${h > 0 ? ` ${h}h` : ""}`;
			if (h > 0) return `Resets in ${h}h${m > 0 ? ` ${m}m` : ""}`;
			return m > 0 ? `Resets in ${m}m` : "Resets now";
		},
		title: "Subscription usage",
		"five-hour": "5 hours",
		week: "Weekly",
		month: "Monthly",
		remaining: (n: number) => `${n}% remaining`,
		peopleOnly: "Sign in to see subscription usage.",
		notInSession: "This subscription is not available in this session.",
		notHere: "This subscription is not available here.",
		noBilling: "You cannot see this account's usage.",
	},
	zh: {
		refresh: "刷新",
		expand: "展开全部",
		collapse: "收起",
		unavailable: "暂不可用",
		usageLink: "用量明细",
		topUp: "充值",
		available: "可用余额",
		granted: "赠送金额",
		"sign-in": "请重新登录",
		used: (n: number) => `已用 ${n}%`,
		limited: "已限流",
		credits: "积分",
		prepaid: "预付余额",
		reset: (d: number, h: number, m: number) => {
			if (d > 0) return `${d} 天${h > 0 ? ` ${h} 小时` : ""}后重置`;
			if (h > 0) return `${h} 小时${m > 0 ? ` ${m} 分钟` : ""}后重置`;
			return m > 0 ? `${m} 分钟后重置` : "即将重置";
		},
		title: "订阅用量",
		"five-hour": "5 小时",
		week: "每周",
		month: "每月",
		remaining: (n: number) => `剩余 ${n}%`,
		peopleOnly: "登录后才能查看订阅用量。",
		notInSession: "此订阅在这个会话中不可用。",
		notHere: "此订阅在这里不可用。",
		noBilling: "你不能查看此账户的用量。",
	},
});

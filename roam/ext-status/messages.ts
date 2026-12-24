// The texts people read: the footer figure, its detail popover and the accessibility names.

import { formatNumber } from "@earendil-works/pi-roam/v1";
import { extStatusPlugin } from "./plugin.ts";

const ONE_DECIMAL: Intl.NumberFormatOptions = { maximumFractionDigits: 1 };

/** A speed as the figure and the popover show it: whole numbers. */
function speed(value: number): string {
	return `${formatNumber(value, { maximumFractionDigits: 0 })} tok/s`;
}

/** A number of seconds, at most one decimal. */
function seconds(value: number): string {
	return formatNumber(value, ONE_DECIMAL);
}

export const messages = extStatusPlugin.messages({
	en: {
		figureIdle: (value: number) => speed(value),
		figureNone: "– tok/s",
		figureIdleName: (value: number) => `Output speed: ${speed(value)}, last answer`,
		figureEmptyName: "Output speed: no answer yet",
		dialogLabel: "Output speed",
		rowModelTime: "Model time",
		rowTtft: "Average time to first token (TTFT)",
		rowTps: "Output speed (TPS)",
		none: "–",
		seconds: (value: number) => `${seconds(value)} s`,
		minutesSeconds: (minutes: number, value: number) => `${minutes} min ${seconds(value)} s`,
		emptyNote: "No answer yet. The model's time and speed show here after its first answer.",
	},
	zh: {
		figureIdle: (value: number) => speed(value),
		figureNone: "– tok/s",
		figureIdleName: (value: number) => `输出速度：${speed(value)}，最近一次回答`,
		figureEmptyName: "输出速度：暂无数据",
		dialogLabel: "输出速度",
		rowModelTime: "模型用时",
		rowTtft: "首 token 平均（TTFT）",
		rowTps: "输出速度（TPS）",
		none: "–",
		seconds: (value: number) => `${seconds(value)}秒`,
		minutesSeconds: (minutes: number, value: number) => `${minutes}分${seconds(value)}秒`,
		emptyNote: "还没有回答。模型完成一次输出后，这里显示它的用时与速度。",
	},
});

/** How `messages` formats a duration of `ms` milliseconds (whole minutes and seconds from one minute up). */
export function durationText(t: ReturnType<typeof messages.in>, ms: number): string {
	const total = Math.max(0, ms) / 1000;
	if (total >= 60) {
		const minutes = Math.floor(total / 60);
		return t("minutesSeconds", minutes, total - minutes * 60);
	}
	return t("seconds", total);
}

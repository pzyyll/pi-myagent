// ABOUTME: Pure OpenCode Go usage parser and renderer for /zen/go/v1/usage.
// ABOUTME: Maps rolling/weekly/monthly windows into footer bars and /usages details.
import {
	decodeGoWindows,
	isGoRateLimited,
	type GoWindow,
	type GoWindowKey,
} from "../../../packages/usage-bar/src/channels/opencode-go.ts";
import {
	BAR_WIDTH,
	DETAIL_BAR_WIDTH,
	formatRemaining,
	percentThemeColor,
	renderBrandUsage,
	type ThemeFg,
	type UsageWindow,
} from "./shared";

export type OpenCodeGoWindowKey = GoWindowKey;

export interface OpenCodeGoWindowDetail {
	readonly key: OpenCodeGoWindowKey;
	readonly label: string;
	readonly status: string | undefined;
	readonly usedPercent: number;
	readonly resetsIn: string | undefined;
	readonly resetsAt: string | undefined;
}

export interface OpenCodeGoPlanUsage {
	readonly windows: readonly UsageWindow[];
	readonly details: readonly OpenCodeGoWindowDetail[];
	readonly rateLimited: boolean;
	readonly usable: boolean;
}

const WINDOW_SPECS: readonly {
	readonly key: OpenCodeGoWindowKey;
	readonly label: string;
	readonly fullLabel: string;
}[] = [
	{ key: "rolling", label: "5h", fullLabel: "5 hours" },
	{ key: "weekly", label: "W", fullLabel: "Weekly" },
	{ key: "monthly", label: "M", fullLabel: "Monthly" },
];

export function parseOpenCodeGoPlanUsage(raw: unknown, now: number): OpenCodeGoPlanUsage {
	const decoded = decodeGoWindows(raw, now);
	const details = decoded.map((window) => toDetail(window, now));
	const windows: UsageWindow[] = details.map((detail) => ({
		usedPercent: detail.usedPercent,
		label: detail.label,
		resetsIn: detail.resetsIn,
	}));
	return { windows, details, rateLimited: decoded.some((window) => window.rateLimited), usable: details.length > 0 };
}

function toDetail(window: GoWindow, now: number): OpenCodeGoWindowDetail {
	const spec = WINDOW_SPECS.find((entry) => entry.key === window.key);
	const resetsIn =
		window.resetsAtIso !== undefined
			? remainingFromIso(window.resetsAtIso, now)
			: window.resetsInSec !== undefined
				? formatRemaining(window.resetsInSec * 1_000)
				: undefined;
	return {
		key: window.key,
		label: spec?.label ?? window.key,
		status: window.status,
		usedPercent: window.usedPercent,
		resetsIn,
		resetsAt: window.resetsAtIso,
	};
}

export function renderOpenCodeGoUsage(usage: OpenCodeGoPlanUsage, fg: ThemeFg): string {
	return renderBrandUsage("Go", usage.windows, fg, BAR_WIDTH);
}

export function renderOpenCodeGoPlanUsageDetails(usage: OpenCodeGoPlanUsage, fg: ThemeFg): string[] {
	if (!usage.usable) return [fg("warning", "No OpenCode Go plan usage data available.")];

	const lines: string[] = [`${fg("accent", "OpenCode Go")} ${fg("text", "plan usage")}`];

	if (usage.details.length > 0) {
		lines.push(fg("muted", "Rate limits"));
		const labelWidth = Math.max(...usage.details.map((d) => fullLabel(d.key).length), "Monthly".length);
		for (const detail of usage.details) {
			lines.push(`  ${renderDetailWindow(detail, fg, labelWidth)}`);
		}
	}

	if (usage.rateLimited) {
		lines.push(fg("warning", "One or more windows are rate-limited."));
	}

	return lines;
}

function renderDetailWindow(detail: OpenCodeGoWindowDetail, fg: ThemeFg, labelWidth: number): string {
	const label = fullLabel(detail.key).padEnd(labelWidth);
	const filled = Math.round((detail.usedPercent / 100) * DETAIL_BAR_WIDTH);
	const bar = "█".repeat(filled) + "░".repeat(DETAIL_BAR_WIDTH - filled);
	const percentColor = percentThemeColor(detail.usedPercent);
	const percentText = `${Math.round(detail.usedPercent)}%`.padStart(4);
	const resetText = detail.resetsIn ? ` ⟳ ${detail.resetsIn}` : "";
	const dateText = detail.resetsAt ? `  resets ${formatResetDate(detail.resetsAt)}` : "";
	const rateText = isGoRateLimited(detail.status) ? `  ${fg("error", "rate-limited")}` : "";
	return `${fg("dim", label)} ${fg(percentColor, bar)} ${fg(percentColor, percentText)}${fg("dim", resetText)}${fg("dim", dateText)}${rateText}`;
}

function fullLabel(key: OpenCodeGoWindowKey): string {
	return WINDOW_SPECS.find((spec) => spec.key === key)?.fullLabel ?? key;
}

function formatResetDate(iso: string): string {
	const end = Date.parse(iso);
	if (!Number.isFinite(end)) return iso;
	try {
		return new Intl.DateTimeFormat("en-US", {
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).format(new Date(end));
	} catch {
		return iso;
	}
}

function remainingFromIso(iso: string, now: number): string | undefined {
	const end = Date.parse(iso);
	if (!Number.isFinite(end)) return undefined;
	return formatRemaining(end - now);
}

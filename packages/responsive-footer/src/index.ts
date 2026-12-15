// ABOUTME: Replicates Pi's native footer (stats left, model right) with two additions: avg tok/s first, S* system-prompt estimate second.
// ABOUTME: Keeps usage-bars on its own line and wraps other extension statuses so they stay visible on narrow terminals.
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const USAGE_BARS_STATUS_KEYS = new Set(["usage-bars", "pi-usage-bars"]);
const CHARS_PER_TOKEN = 4;
const SYSTEM_PROMPT_STAT_PREFIX = "S";

export interface FooterUsageLike {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: { total: number };
}

/** Minimal structural view of a session entry, matching what the native footer reads. */
export interface FooterEntryLike {
  type: string;
  message?: { role: string; usage?: FooterUsageLike };
  usage?: FooterUsageLike;
  thinkingLevel?: string;
}

export interface UsageTotalsLike {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  latestCacheHitRate?: number;
}

export interface FooterRenderEnv {
  entries: readonly FooterEntryLike[];
  /** Precomputed totals (native口径）; computed from entries when omitted. */
  totals?: UsageTotalsLike;
  cwd: string;
  home: string | undefined;
  gitBranch: string | null;
  sessionName: string | undefined;
  model: { id: string; provider: string; reasoning?: boolean; contextWindow?: number } | undefined;
  providerCount: number;
  thinkingLevel: string | undefined;
  contextUsage: { percent: number | null; contextWindow?: number } | undefined;
  autoCompaction: boolean;
  usingSubscription: boolean;
  systemPrompt: string;
  tokPerSecond: number | undefined;
  theme: { fg(color: string, text: string): string };
}

export function computeUsageTotals(entries: readonly FooterEntryLike[]): UsageTotalsLike {
  const totals: UsageTotalsLike = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const add = (u: FooterUsageLike) => {
    totals.input += u.input;
    totals.output += u.output;
    totals.cacheRead += u.cacheRead;
    totals.cacheWrite += u.cacheWrite;
    totals.cost += u.cost.total;
  };

  for (const entry of entries) {
    if (entry.type === "usage" && entry.usage) {
      add(entry.usage);
    } else if (entry.type === "message" && entry.message?.role === "assistant" && entry.message.usage) {
      add(entry.message.usage);
      const u = entry.message.usage;
      const promptTokens = u.input + u.cacheRead + u.cacheWrite;
      totals.latestCacheHitRate = promptTokens > 0 ? (u.cacheRead / promptTokens) * 100 : undefined;
    } else if (entry.type === "message" && entry.message?.role === "toolResult" && entry.message.usage) {
      add(entry.message.usage);
    } else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
      add(entry.usage);
    }
  }
  return totals;
}

export class TokRateTracker {
  private outputTokens = 0;
  private generationMs = 0;
  private startedAt: number | null = null;

  start(nowMs: number): void {
    if (this.startedAt === null) this.startedAt = nowMs;
  }

  finish(nowMs: number, outputTokens: number): void {
    if (this.startedAt === null) return;
    const elapsed = nowMs - this.startedAt;
    this.startedAt = null;
    if (elapsed <= 0) return;
    this.generationMs += elapsed;
    this.outputTokens += Math.max(0, outputTokens);
  }

  reset(): void {
    this.outputTokens = 0;
    this.generationMs = 0;
    this.startedAt = null;
  }

  rate(): number | undefined {
    if (this.generationMs <= 0 || this.outputTokens <= 0) return undefined;
    return this.outputTokens / (this.generationMs / 1000);
  }
}

function sanitizeStatusText(text: string): string {
  return text
    .replace(/[\r\n\t]/g, " ")
    .replace(/ +/g, " ")
    .trim();
}

export function wrapStatusItems(items: string[], width: number): string[] {
  if (width <= 0) return [];

  const lines: string[] = [];
  let line = "";
  for (const item of items) {
    if (!item) continue;
    if (visibleWidth(item) > width) {
      if (line) {
        lines.push(line);
        line = "";
      }
      lines.push(truncateToWidth(item, width, "..."));
    } else if (!line) {
      line = item;
    } else if (visibleWidth(line) + 2 + visibleWidth(item) <= width) {
      line += `  ${item}`;
    } else {
      lines.push(line);
      line = item;
    }
  }
  if (line || lines.length === 0) lines.push(line);
  return lines;
}

function formatTokens(count: number): string {
  if (count < 1000) return count.toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1000000) return `${Math.round(count / 1000)}k`;
  if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
  return `${Math.round(count / 1000000)}M`;
}

function estimateTokens(text: string): number {
  return Math.round(text.length / CHARS_PER_TOKEN);
}

function formatCwdForFooter(cwd: string, home: string | undefined): string {
  if (!home) return cwd;

  const resolvedCwd = resolve(cwd);
  const resolvedHome = resolve(home);
  const relativeToHome = relative(resolvedHome, resolvedCwd);
  const isInsideHome =
    relativeToHome === "" ||
    (relativeToHome !== ".." && !relativeToHome.startsWith(`..${sep}`) && !isAbsolute(relativeToHome));

  if (!isInsideHome) return cwd;
  return relativeToHome === "" ? "~" : `~${sep}${relativeToHome}`;
}

/** Native footer two-line render (pwd + stats/model), with tok/s and S prepended to stats. */
export function renderFooterLines(env: FooterRenderEnv, width: number): string[] {
  const theme = env.theme;
  const totals = env.totals ?? computeUsageTotals(env.entries);

  let pwd = formatCwdForFooter(env.cwd, env.home);
  if (env.gitBranch) pwd = `${pwd} (${env.gitBranch})`;
  if (env.sessionName) pwd = `${pwd} • ${env.sessionName}`;

  const contextUsage = env.contextUsage;
  const contextWindow = contextUsage?.contextWindow ?? env.model?.contextWindow ?? 0;
  const contextPercentValue = contextUsage?.percent ?? 0;
  const autoIndicator = env.autoCompaction ? " (auto)" : "";
  const contextPercentDisplay =
    contextUsage?.percent === null
      ? `?/${formatTokens(contextWindow)}${autoIndicator}`
      : `${contextPercentValue.toFixed(1)}%/${formatTokens(contextWindow)}${autoIndicator}`;

  let contextPercentStr = contextPercentDisplay;
  if (contextPercentValue > 90) contextPercentStr = theme.fg("error", contextPercentDisplay);
  else if (contextPercentValue > 70) contextPercentStr = theme.fg("warning", contextPercentDisplay);

  const statsParts: string[] = [];
  if (env.tokPerSecond !== undefined) statsParts.push(`${Math.round(env.tokPerSecond)} tok/s`);
  if (env.systemPrompt) {
    statsParts.push(`${SYSTEM_PROMPT_STAT_PREFIX}${formatTokens(estimateTokens(env.systemPrompt))}`);
  }
  if (totals.input) statsParts.push(`↑${formatTokens(totals.input)}`);
  if (totals.output) statsParts.push(`↓${formatTokens(totals.output)}`);
  if (totals.cacheRead) statsParts.push(`R${formatTokens(totals.cacheRead)}`);
  if (totals.cacheWrite) statsParts.push(`W${formatTokens(totals.cacheWrite)}`);
  if ((totals.cacheRead > 0 || totals.cacheWrite > 0) && totals.latestCacheHitRate !== undefined) {
    statsParts.push(`CH${totals.latestCacheHitRate.toFixed(1)}%`);
  }
  if (totals.cost || env.usingSubscription) {
    statsParts.push(`$${totals.cost.toFixed(3)}${env.usingSubscription ? " (sub)" : ""}`);
  }
  statsParts.push(contextPercentStr);

  let statsLeft = statsParts.join(" ");
  if (visibleWidth(statsLeft) > width) statsLeft = truncateToWidth(statsLeft, width, "...");
  const statsLeftWidth = visibleWidth(statsLeft);

  const modelName = env.model?.id || "no-model";
  let rightSideWithoutProvider = modelName;
  if (env.model?.reasoning) {
    const thinkingLevel = env.thinkingLevel || "off";
    rightSideWithoutProvider =
      thinkingLevel === "off" ? `${modelName} • thinking off` : `${modelName} • ${thinkingLevel}`;
  }

  let rightSide = rightSideWithoutProvider;
  if (env.providerCount > 1 && env.model) {
    rightSide = `(${env.model.provider}) ${rightSideWithoutProvider}`;
    if (statsLeftWidth + 2 + visibleWidth(rightSide) > width) rightSide = rightSideWithoutProvider;
  }

  let statsLine: string;
  if (statsLeftWidth + 2 + visibleWidth(rightSide) <= width) {
    const padding = " ".repeat(width - statsLeftWidth - visibleWidth(rightSide));
    statsLine = statsLeft + padding + rightSide;
  } else {
    const availableForRight = width - statsLeftWidth - 2;
    if (availableForRight > 0) {
      const truncatedRight = truncateToWidth(rightSide, availableForRight, "");
      const padding = " ".repeat(Math.max(0, width - statsLeftWidth - visibleWidth(truncatedRight)));
      statsLine = statsLeft + padding + truncatedRight;
    } else {
      statsLine = statsLeft;
    }
  }

  const dimStatsLeft = theme.fg("dim", statsLeft);
  const remainder = statsLine.slice(statsLeft.length);
  const pwdLine = truncateToWidth(theme.fg("dim", pwd), width, theme.fg("dim", "..."));
  return [pwdLine, dimStatsLeft + theme.fg("dim", remainder)];
}

export default function (pi: ExtensionAPI) {
  const tracker = new TokRateTracker();
  let cachedTotals: { key: string; totals: UsageTotalsLike } | null = null;

  pi.on("message_start", (event) => {
    if (event.message.role === "assistant") tracker.start(Date.now());
  });

  pi.on("message_end", (event) => {
    if (event.message.role === "assistant") tracker.finish(Date.now(), event.message.usage?.output ?? 0);
  });

  pi.on("session_start", (_event, ctx) => {
    tracker.reset();
    cachedTotals = null;
    ctx.ui.setFooter((_tui, theme, footerData) => ({
      invalidate() {},

      render(width: number): string[] {
        const entries = ctx.sessionManager.getEntries() as unknown as FooterEntryLike[];
        const cacheKey = `${ctx.sessionManager.getSessionId()}|${ctx.sessionManager.getLeafId()}|${entries.length}`;
        if (!cachedTotals || cachedTotals.key !== cacheKey) {
          cachedTotals = { key: cacheKey, totals: computeUsageTotals(entries) };
        }

        const model = ctx.model;
        const env: FooterRenderEnv = {
          entries: [],
          totals: cachedTotals.totals,
          cwd: ctx.sessionManager.getCwd(),
          home: process.env.HOME || process.env.USERPROFILE,
          gitBranch: footerData.getGitBranch(),
          sessionName: ctx.sessionManager.getSessionName(),
          model: model
            ? { id: model.id, provider: model.provider, reasoning: model.reasoning, contextWindow: model.contextWindow }
            : undefined,
          providerCount: footerData.getAvailableProviderCount(),
          thinkingLevel: ctx.thinkingLevel,
          contextUsage: ctx.getContextUsage(),
          autoCompaction: pi.getSettings().compaction?.enabled ?? true,
          usingSubscription: model ? model.provider === "kimi-coding" || ctx.modelRegistry.isUsingOAuth(model) : false,
          systemPrompt: ctx.getSystemPrompt(),
          tokPerSecond: tracker.rate(),
          theme: theme as unknown as FooterRenderEnv["theme"],
        };

        const lines = renderFooterLines(env, width);
        const statusEntries = Array.from(footerData.getExtensionStatuses().entries()).sort(([a], [b]) =>
          a.localeCompare(b),
        );
        const usageBarsStatus = statusEntries.find(([key]) => USAGE_BARS_STATUS_KEYS.has(key))?.[1];

        if (usageBarsStatus) {
          lines.push(truncateToWidth(sanitizeStatusText(usageBarsStatus), width, "..."));
        }

        const statuses = statusEntries
          .filter(([key]) => !USAGE_BARS_STATUS_KEYS.has(key))
          .map(([, text]) => sanitizeStatusText(text));

        if (statuses.length > 0) {
          lines.push(...wrapStatusItems(statuses, width));
        }

        return lines;
      },
    }));
  });
}

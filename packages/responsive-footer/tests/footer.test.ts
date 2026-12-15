// ABOUTME: Verifies responsive-footer matches Pi 1.10.0 native footer stats口径， plus S and tok/s stats.
// ABOUTME: Expected strings come from the native footer.js behavior, not from the implementation under test.
import { describe, expect, it } from "bun:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  renderFooterLines,
  TokRateTracker,
  wrapStatusItems,
  type FooterEntryLike,
  type FooterRenderEnv,
} from "../src/index";

const usage = (
  over: Partial<{ input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }> = {},
) => ({
  input: over.input ?? 0,
  output: over.output ?? 0,
  cacheRead: over.cacheRead ?? 0,
  cacheWrite: over.cacheWrite ?? 0,
  cost: { total: over.cost ?? 0 },
});

const assistant = (u: ReturnType<typeof usage>): FooterEntryLike => ({
  type: "message",
  message: { role: "assistant", usage: u },
});

const makeEnv = (over: Partial<FooterRenderEnv> = {}): FooterRenderEnv => ({
  entries: [],
  cwd: "/tmp/work",
  home: undefined,
  gitBranch: null,
  sessionName: undefined,
  model: { id: "gpt-test", provider: "testprov", reasoning: false, contextWindow: 200000 },
  providerCount: 1,
  thinkingLevel: undefined,
  contextUsage: { percent: 10, contextWindow: 200000 },
  autoCompaction: true,
  usingSubscription: false,
  systemPrompt: "",
  tokPerSecond: undefined,
  theme: { fg: (_color: string, text: string) => text },
  ...over,
});

describe("native usage totals口径", () => {
  it("counts usage entries (recorded usage outside messages)", () => {
    const lines = renderFooterLines(
      makeEnv({
        entries: [{ type: "usage", usage: usage({ input: 100, output: 50, cost: 0.5 }) }],
      }),
      80,
    );
    expect(lines[1]).toContain("↑100");
    expect(lines[1]).toContain("↓50");
    expect(lines[1]).toContain("$0.500");
  });

  it("counts toolResult.usage and branch_summary/compaction usage", () => {
    const lines = renderFooterLines(
      makeEnv({
        entries: [
          { type: "message", message: { role: "toolResult", usage: usage({ output: 40, cost: 0.1 }) } },
          { type: "branch_summary", usage: usage({ input: 60, cost: 0.2 }) },
        ],
      }),
      80,
    );
    expect(lines[1]).toContain("↓40");
    expect(lines[1]).toContain("↑60");
    expect(lines[1]).toContain("$0.300");
  });

  it("computes cache hit rate from the latest assistant message", () => {
    const lines = renderFooterLines(
      makeEnv({
        entries: [assistant(usage({ input: 100, output: 10, cacheRead: 300, cacheWrite: 100, cost: 0.01 }))],
      }),
      80,
    );
    expect(lines[1]).toContain("R300");
    expect(lines[1]).toContain("W100");
    expect(lines[1]).toContain("CH60.0%");
  });

  it("reads thinking level from env, not from thinking_level_change entries", () => {
    const lines = renderFooterLines(
      makeEnv({
        entries: [{ type: "thinking_level_change", thinkingLevel: "high" }],
        model: { id: "gpt-test", provider: "testprov", reasoning: true, contextWindow: 200000 },
        thinkingLevel: "low",
      }),
      80,
    );
    expect(lines[1]).toContain("gpt-test • low");
    expect(lines[1]).not.toContain("high");
  });
});

describe("layout: stats left, model right (native)", () => {
  it("places stats before the model name on the same line", () => {
    const lines = renderFooterLines(makeEnv({ entries: [assistant(usage({ input: 100, output: 50 }))] }), 80);
    const line = lines[1]!;
    expect(line.indexOf("↑100")).toBeGreaterThanOrEqual(0);
    expect(line.indexOf("↑100")).toBeLessThan(line.indexOf("gpt-test"));
    expect(line.trimEnd().endsWith("gpt-test")).toBe(true);
  });

  it("drops the provider prefix when it would overflow, keeps it when it fits", () => {
    const narrow = renderFooterLines(
      makeEnv({
        entries: [{ type: "usage", usage: usage({ input: 100000 }) }],
        model: { id: "mm", provider: "prov", reasoning: false, contextWindow: 128000 },
        providerCount: 3,
        contextUsage: { percent: 10, contextWindow: 128000 },
      }),
      30,
    );
    expect(narrow[1]).not.toContain("(prov)");
    expect(narrow[1]).toContain("mm");
    expect(narrow[1]).toContain("↑100k");

    const wide = renderFooterLines(
      makeEnv({
        entries: [{ type: "usage", usage: usage({ input: 100000 }) }],
        model: { id: "mm", provider: "prov", reasoning: false, contextWindow: 128000 },
        providerCount: 3,
        contextUsage: { percent: 10, contextWindow: 128000 },
      }),
      80,
    );
    expect(wide[1]).toContain("(prov) mm");
  });
});

describe("context percent and auto indicator", () => {
  it("shows (auto) only when auto-compaction is enabled", () => {
    const off = renderFooterLines(makeEnv({ autoCompaction: false }), 80);
    expect(off[1]).not.toContain("(auto)");
    const on = renderFooterLines(makeEnv({ autoCompaction: true }), 80);
    expect(on[1]).toContain("(auto)");
  });

  it("renders ?/window when percent is unknown", () => {
    const lines = renderFooterLines(makeEnv({ contextUsage: { percent: null, contextWindow: 128000 } }), 80);
    expect(lines[1]).toContain("?/128k");
  });

  it("colors the context percent by threshold", () => {
    const colors: string[] = [];
    const env = makeEnv({
      contextUsage: { percent: 95, contextWindow: 200000 },
      theme: {
        fg: (color: string, text: string) => {
          colors.push(color);
          return text;
        },
      },
    });
    renderFooterLines(env, 80);
    expect(colors).toContain("error");
  });

  it("shows the subscription suffix even at zero cost", () => {
    const lines = renderFooterLines(makeEnv({ usingSubscription: true }), 80);
    expect(lines[1]).toContain("$0.000 (sub)");
  });
});

describe("S estimate and tok/s positioning", () => {
  it("puts tok/s first, then S, then token stats", () => {
    const lines = renderFooterLines(
      makeEnv({
        entries: [assistant(usage({ input: 100, output: 50 }))],
        systemPrompt: "x".repeat(20800),
        tokPerSecond: 42.4,
      }),
      120,
    );
    expect(lines[1]!.startsWith("42 tok/s S5.2k ↑100")).toBe(true);
  });

  it("omits tok/s when no rate is available", () => {
    const lines = renderFooterLines(
      makeEnv({ entries: [assistant(usage({ input: 100 }))], tokPerSecond: undefined }),
      80,
    );
    expect(lines[1]).not.toContain("tok/s");
  });

  it("omits S when the system prompt is empty", () => {
    const lines = renderFooterLines(makeEnv({ entries: [assistant(usage({ input: 100 }))], systemPrompt: "" }), 80);
    expect(lines[1]).not.toContain("S0");
  });
});

describe("TokRateTracker", () => {
  it("averages output tokens over generation time across messages", () => {
    const tracker = new TokRateTracker();
    expect(tracker.rate()).toBeUndefined();
    tracker.start(0);
    tracker.finish(2000, 100);
    expect(tracker.rate()).toBeCloseTo(50);
    tracker.start(3000);
    tracker.finish(4000, 50);
    expect(tracker.rate()).toBeCloseTo(50);
  });

  it("ignores finish without start and clears on reset", () => {
    const tracker = new TokRateTracker();
    tracker.finish(1000, 100);
    expect(tracker.rate()).toBeUndefined();
    tracker.start(0);
    tracker.finish(1000, 10);
    tracker.reset();
    expect(tracker.rate()).toBeUndefined();
  });
});

describe("wrapStatusItems", () => {
  it("packs items greedily with two-space separators", () => {
    expect(wrapStatusItems(["aa", "bb"], 8)).toEqual(["aa  bb"]);
    expect(wrapStatusItems(["aa", "bb"], 5)).toEqual(["aa", "bb"]);
  });

  it("truncates a single over-wide item", () => {
    const lines = wrapStatusItems(["abcdefghij"], 5);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("...");
    expect(visibleWidth(lines[0]!)).toBeLessThanOrEqual(5);
  });

  it("returns no lines at zero width", () => {
    expect(wrapStatusItems(["aa"], 0)).toEqual([]);
  });
});

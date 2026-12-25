import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { allow, BACKGROUND_CONTEXT as context, constant, ordered } from "@earendil-works/pi-roam/v1";
import { ListedProvider, SessionModels, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	pageStandIns,
	type PageStandIns,
	standInRows,
	standInValue,
	type StandIn,
} from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { UsageReader, type UsageRead } from "../contract.ts";
import web, { UsageBar } from "../web.tsx";

const workspace = ids.workspace("pi"),
	session = ids.session("s1"),
	conversation = ids.conversation("1");
const go = "go" as ProviderId,
	codex = "codex" as ProviderId,
	other = "other" as ProviderId;
const choice = (provider: ProviderId) => ({ provider, model: ids.model("m"), thinking: "off" as const });
let current: PageStandIns | undefined;
afterEach(async () => {
	await current?.close(context);
	current = undefined;
});
async function open(read: (provider: ProviderId, refresh: boolean) => Promise<UsageRead>) {
	const selected = standInValue(choice(go));
	const providers = [codex, go, other];
	const rows = standInRows(
		"offers",
		ordered(ListedProvider, { key: ["provider"], order: ["at"] }),
		providers.map((provider, at) => ({ provider, at, name: `Account ${provider}` })),
	);
	const admit = () => constant(allow({}));
	const stand: StandIn = {
		serve(host) {
			host.serve(
				ConversationChoice,
				(_p, _who, _grant, self) => ({
					model: selected.watch(self),
					name: constant(null),
					archived: constant(false),
				}),
				{ admit },
			);
			host.serve(
				SessionModels,
				(_p, _who, _grant, self) => ({
					providers: constant(providers),
					complete: constant(true),
					listed: rows.list(self, "listed").value,
					definition: async () => null,
					list: async () => [],
					typed: async () => [],
				}),
				{ admit },
			);
			host.serve(
				UsageReader,
				() => ({
					readUsage: ({ provider, refresh }) => read(provider, refresh),
					supported: async ({ providers }) => providers.filter((id) => id !== other),
				}),
				{ admit },
			);
		},
	};
	const page = (current = await pageStandIns(
		{
			tree: { workspace, kind: ids.kind("pi.things.pi"), name: "Pi" },
			serve: [rows, stand],
			facets: [{ name: "usage-bar", facet: web }],
			builtIns: ["transcript", "preferences"],
			language: "zh",
		},
		context,
	));
	page.render(<UsageBar where={{ workspace, session, conversation }} insert={() => {}} focus={() => {}} />);
	return { page, select: (provider: ProviderId) => selected.set(choice(provider)) };
}
function snapshot(weekly = 4): UsageRead {
	return {
		kind: "usage",
		session,
		provider: go,
		channel: "go",
		readAt: Date.now(),
		windows: [
			{ id: "five-hour", usedPercent: 100 },
			{ id: "week", usedPercent: weekly },
			{ id: "month", usedPercent: 0 },
		],
	};
}
it("shows the selected account’s remaining quota, including both endpoints", async () => {
	const calls: ProviderId[] = [];
	const { page } = await open(async (provider) => {
		calls.push(provider);
		return snapshot();
	});
	const trigger = await page.screen.findByRole("button", {
		name: /5 小时 · 剩余 0%.*每周 · 剩余 96%.*每月 · 剩余 100%/,
	});
	assert.deepEqual(calls, [go]);
	assert.ok(trigger.querySelector('svg[width="20"][height="20"]'));
	const hub = trigger.querySelector("svg rect");
	assert.equal(hub?.getAttribute("fill-opacity"), "0.22");
	assert.equal(hub?.getAttribute("width"), "8.12");
	assert.equal(hub?.getAttribute("rx"), "1.86");
	assert.equal(hub?.getAttribute("transform"), "rotate(45 14 14)");
	const segments = trigger.querySelectorAll("svg g");
	const weekly = segments[1]!;
	await page.user.hover(weekly);
	assert.equal(weekly.getAttribute("data-hover"), "true");
	assert.equal(segments[2]!.getAttribute("data-hover"), "false");
	assert.equal((await page.screen.findByRole("tooltip")).textContent, "每周 · 剩余 96%");
	await page.user.unhover(weekly);
	assert.ok(!weekly.hasAttribute("data-hover"));
	assert.deepEqual(page.errors, []);
});

it("opens by keyboard, isolates failures and refreshes the active ring with the panel", async () => {
	const { page } = await open(async (provider, refresh) =>
		provider === go
			? snapshot(refresh ? 20 : 4)
			: { kind: provider === codex ? "unavailable" : "unsupported", session, provider },
	);
	const trigger = await page.screen.findByRole("button", { name: /剩余 96%/ });
	trigger.focus();
	await page.user.keyboard("{Enter}");
	const panel = await page.screen.findByRole("dialog", { name: "订阅用量" });
	assert.equal(document.activeElement === trigger, true);
	assert.ok(!panel.textContent!.includes("Account codex"));
	await page.user.click(await page.screen.findByRole("button", { name: "展开全部" }));
	await page.screen.findByText("暂不可用");
	assert.ok(panel.textContent!.indexOf("Account go") < panel.textContent!.indexOf("Account codex"));
	assert.ok(!panel.textContent!.includes("Account other"));
	await page.user.click(page.screen.getByRole("button", { name: "刷新" }));
	await page.screen.findByText("剩余 80%");
	assert.match(trigger.getAttribute("aria-label")!, /剩余 80%/);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	assert.equal(document.activeElement === trigger, true);
});

it("ignores a late result when switching accounts and hides unsupported models", async () => {
	const late = Promise.withResolvers<UsageRead>();
	const seen = new Set<ProviderId>();
	const { page, select } = await open(async (provider) => {
		seen.add(provider);
		if (provider === go) return late.promise;
		if (provider === codex)
			return {
				kind: "usage",
				session,
				provider,
				channel: "codex",
				readAt: Date.now(),
				windows: [{ id: "week", usedPercent: 52 }],
			};
		return { kind: "unsupported", session, provider };
	});
	await waitFor(() => assert.ok(seen.has(go)));
	await select(codex);
	await page.screen.findByRole("button", { name: /Account codex.*剩余 48%/ });
	late.resolve(snapshot());
	await select(other);
	await waitFor(() => assert.ok(seen.has(other)));
	assert.ok(!page.screen.queryByRole("button", { name: /订阅用量/ }));
});

it("draws the short Codex arc on top and the long arc below, both filled from the left at half quota", async () => {
	const { page } = await open(async (provider) => ({
		kind: "usage",
		session,
		provider,
		channel: "codex",
		readAt: Date.now(),
		windows: [
			{ id: "five-hour", usedPercent: 50 },
			{ id: "week", usedPercent: 50 },
		],
	}));
	const trigger = await page.screen.findByRole("button", { name: /剩余 50%/ });
	const segments = Array.from(trigger.querySelectorAll("svg g"));
	assert.deepEqual(
		segments.map((segment) => segment.getAttribute("transform")),
		["rotate(-140 14 14)", "rotate(-10 14 14)"],
	);
	const tracks = segments.map((segment) => segment.querySelectorAll("circle")[1]);
	assert.deepEqual(
		tracks.map((track) => track.getAttribute("stroke-dasharray")),
		["100 360", "200 360"],
	);
	const fills = Array.from(trigger.querySelectorAll("svg g circle:last-child"));
	// Both arcs fill from their left end. Half quota is 50 degrees on top and 100 degrees below.
	assert.deepEqual(
		fills.map((fill) => [fill.getAttribute("stroke-dasharray"), fill.getAttribute("stroke-dashoffset")]),
		[
			["50 360", "0"],
			["100 360", "-100"],
		],
	);
});

it("opens a single ring at 12 o'clock and keeps the remainder on the left", async () => {
	const { page } = await open(async (provider) => ({
		kind: "usage",
		session,
		provider,
		channel: "grok",
		readAt: Date.now(),
		windows: [{ id: "week", usedPercent: 50 }],
	}));
	const trigger = await page.screen.findByRole("button", { name: /剩余 50%/ });
	const segment = trigger.querySelector("svg g");
	const fill = segment?.querySelector("circle:last-child");
	assert.equal(segment?.getAttribute("transform"), "rotate(-90 14 14)");
	// Used half is the gap clockwise from 12. The remaining half ends at 12 and covers the left.
	assert.equal(fill?.getAttribute("stroke-dasharray"), "180 180");
	assert.equal(fill?.getAttribute("stroke-dashoffset"), "180");
});

it("links the OpenCode Go section to the official usage console", async () => {
	const { page } = await open(async (provider) =>
		provider === go
			? snapshot()
			: provider === codex
				? {
						kind: "usage",
						session,
						provider,
						channel: "codex",
						readAt: Date.now(),
						windows: [{ id: "week", usedPercent: 20 }],
					}
				: { kind: "unsupported", session, provider },
	);
	const trigger = await page.screen.findByRole("button", { name: /剩余 96%/ });
	trigger.focus();
	await page.user.keyboard("{Enter}");
	const panel = await page.screen.findByRole("dialog", { name: "订阅用量" });
	const link = page.screen.queryByRole("link", { name: "用量明细" });
	assert.ok(link, "OpenCode Go has a link to its official usage console");
	assert.equal(link.getAttribute("href"), "https://opencode.ai/console");
	assert.equal(link.getAttribute("target"), "_blank");
	assert.equal(link.getAttribute("rel"), "noopener noreferrer");
	const heading = Array.from(panel.querySelectorAll("section strong")).find(
		(node) => node.textContent === "Account go",
	);
	assert.ok(heading?.parentElement?.contains(link));
	assert.equal(panel.querySelectorAll('a[href="https://opencode.ai/console"]').length, 1);
});

it("shows resets longer than a day in days and hours", async () => {
	const now = Date.now();
	const { page } = await open(async (provider) =>
		provider === go
			? {
					kind: "usage",
					session,
					provider,
					channel: "go",
					readAt: now,
					windows: [
						{ id: "five-hour", usedPercent: 1, resetsAt: now + (4 * 60 + 17) * 60_000 },
						{ id: "week", usedPercent: 7, resetsAt: now + (5 * 86_400 + 12 * 3_600 + 30 * 60) * 1_000 },
						{ id: "month", usedPercent: 28, resetsAt: now + (22 * 86_400 + 23 * 3_600 + 30 * 60) * 1_000 },
					],
				}
			: { kind: "unsupported", session, provider },
	);
	const trigger = await page.screen.findByRole("button", { name: /剩余 93%/ });
	trigger.focus();
	await page.user.keyboard("{Enter}");
	const panel = await page.screen.findByRole("dialog", { name: "订阅用量" });
	assert.match(panel.textContent!, /4 小时 1[67] 分钟后重置/);
	assert.match(panel.textContent!, /5 天 12 小时后重置/);
	assert.match(panel.textContent!, /22 天 2[23] 小时后重置/);
	assert.ok(!panel.textContent!.includes("132 小时"));
	assert.ok(!panel.textContent!.includes("551 小时"));
	assert.ok(page.screen.getByRole("button", { name: "展开全部" }));
	assert.ok(!panel.textContent!.includes("Account codex"));
});

it("keeps other channels collapsed until show all", async () => {
	const { page } = await open(async (provider) =>
		provider === other
			? { kind: "unsupported", session, provider }
			: {
					kind: "usage",
					session,
					provider,
					channel: provider === go ? "go" : "codex",
					readAt: Date.now(),
					windows: [{ id: "week", usedPercent: provider === go ? 4 : 20 }],
				},
	);
	const trigger = await page.screen.findByRole("button", { name: /剩余 96%/ });
	trigger.focus();
	await page.user.keyboard("{Enter}");
	const panel = await page.screen.findByRole("dialog", { name: "订阅用量" });
	assert.ok(panel.textContent!.includes("Account go"));
	assert.ok(!panel.textContent!.includes("Account codex"));
	await page.user.click(await page.screen.findByRole("button", { name: "展开全部" }));
	assert.ok(panel.textContent!.includes("Account codex"));
	assert.ok(panel.textContent!.indexOf("Account go") < panel.textContent!.indexOf("Account codex"));
	await page.user.click(page.screen.getByRole("button", { name: "收起" }));
	assert.ok(!panel.textContent!.includes("Account codex"));
	assert.ok(panel.textContent!.includes("Account go"));
});

it("lists other channels immediately and reads them only after show all", async () => {
	const seen: ProviderId[] = [];
	const { page } = await open(async (provider) => {
		seen.push(provider);
		if (provider === other) return { kind: "unsupported", session, provider };
		return {
			kind: "usage",
			session,
			provider,
			channel: provider === go ? "go" : "codex",
			readAt: Date.now(),
			windows: [{ id: "week", usedPercent: 4 }],
		};
	});
	const trigger = await page.screen.findByRole("button", { name: /剩余 96%/ });
	trigger.focus();
	await page.user.keyboard("{Enter}");
	assert.deepEqual(
		seen.filter((id) => id !== go),
		[],
	);
	await page.user.click(page.screen.getByRole("button", { name: "展开全部" }));
	await page.screen.findByText("Account codex");
	assert.ok(seen.includes(codex));
	assert.ok(!page.screen.getByRole("dialog").textContent!.includes("Account other"));
});

it("shows a DeepSeek balance as an integer where the ring would be", async () => {
	const { page } = await open(async (provider) =>
		provider === go
			? {
					kind: "usage",
					session,
					provider,
					channel: "deepseek",
					readAt: Date.now(),
					windows: [],
					wallet: { currency: "CNY", toppedUp: 3936, granted: 0 },
				}
			: { kind: "unsupported", session, provider },
	);
	const trigger = await page.screen.findByRole("button", { name: /¥39/ });
	assert.equal(trigger.querySelector("svg"), null);
	assert.equal(trigger.querySelector("[data-symbol]")?.textContent, "¥");
	assert.equal(trigger.querySelector("[data-amount]")?.textContent, "39");
	trigger.focus();
	await page.user.keyboard("{Enter}");
	const panel = await page.screen.findByRole("dialog", { name: "订阅用量" });
	assert.match(panel.textContent!, /可用余额/);
	assert.match(panel.textContent!, /¥39\.36/);
	assert.match(panel.textContent!, /赠送金额/);
	assert.match(panel.textContent!, /¥0\.00/);
	const details = page.screen.getByRole("link", { name: "用量明细" });
	const topUp = page.screen.getByRole("link", { name: "充值" });
	assert.equal(details.getAttribute("href"), "https://platform.deepseek.com/usage");
	assert.equal(topUp.getAttribute("href"), "https://platform.deepseek.com/top_up");
	assert.equal(details.getAttribute("rel"), "noopener noreferrer");
	assert.equal(topUp.getAttribute("rel"), "noopener noreferrer");
});

it("marks low remaining quota with the CLI usage levels", async () => {
	const { page } = await open(async (provider) =>
		provider === go
			? {
					kind: "usage",
					session,
					provider,
					channel: "go",
					readAt: Date.now(),
					windows: [
						{ id: "five-hour", usedPercent: 96 },
						{ id: "week", usedPercent: 85 },
						{ id: "month", usedPercent: 69 },
					],
				}
			: { kind: "unsupported", session, provider },
	);
	const trigger = await page.screen.findByRole("button", { name: /剩余 4%.*剩余 15%.*剩余 31%/ });
	const segments = Array.from(trigger.querySelectorAll("svg g"));
	assert.deepEqual(
		segments.map((segment) => segment.getAttribute("data-level")),
		["critical", "warning", "ok"],
	);
	trigger.focus();
	await page.user.keyboard("{Enter}");
	const panel = await page.screen.findByRole("dialog", { name: "订阅用量" });
	const windows = Array.from(panel.querySelectorAll("[data-level]"));
	assert.deepEqual(
		windows.map((window) => window.getAttribute("data-level")),
		["critical", "warning", "ok"],
	);
	assert.deepEqual(
		Array.from(panel.querySelectorAll(".remaining")).map((node) => node.textContent),
		["剩余 4%", "剩余 15%", "剩余 31%"],
	);
});

it("turns a larger square until the first reading arrives", async () => {
	const late = Promise.withResolvers<UsageRead>();
	const { page } = await open(() => late.promise);
	const status = await page.screen.findByRole("status", { name: "订阅用量" });
	const square = status.querySelector("svg rect");
	assert.equal(square?.getAttribute("width"), "12.18");
	assert.equal(square?.getAttribute("rx"), "2.79");
	assert.equal(square?.getAttribute("fill-opacity"), "0.22");
	assert.equal(page.screen.queryByRole("button", { name: /订阅用量/ }), null);
	late.resolve(snapshot());
	const trigger = await page.screen.findByRole("button", { name: /剩余 96%/ });
	assert.equal(trigger.querySelector("svg rect")?.getAttribute("width"), "8.12");
});

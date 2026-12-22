// The footer's output-speed figure on page stand-ins: the last message's speed and its three-row detail popover, the
// TTFT observation from pi.live, the message-end update, the empty state, the Chinese texts, and nothing outside a
// conversation.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { allow, BACKGROUND_CONTEXT as context, constant, type JsonValue } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, type StandIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { TTFT_STORAGE_KEY } from "../stats.ts";
import extStatusWeb, { TokSpeed } from "../web.tsx";

const pi = ids.workspace("pi");
const session = ids.session("s1");
const conversation = ids.conversation("1");
const T1 = 1_700_000_000_000;
const keyOf = (timestamp: number) => `${session}/${conversation}/${timestamp}`;

function assistant(over: Record<string, unknown> = {}) {
	return {
		role: "assistant",
		content: [{ type: "text", text: "hello" }],
		api: "openai-completions",
		provider: "test",
		model: "test-model",
		usage: {
			input: 10,
			output: 1236,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 1246,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: T1,
		durationMs: 33_400,
		...over,
	};
}

function viewOf(entries: readonly unknown[], docs: Record<string, unknown> = {}): ConversationView {
	return { conversation: { id: conversation }, entries, docs } as unknown as ConversationView;
}

let page: PageStandIns | undefined;
afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

function Figure() {
	return <TokSpeed where={{ workspace: pi, session, conversation }} insert={() => {}} focus={() => {}} />;
}

async function open(initial: ConversationView, options: { storage?: Record<string, string>; language?: string } = {}) {
	const view = standInValue<JsonValue>(initial as unknown as JsonValue);
	const returned = standInValue<JsonValue>([]);
	const standIn: StandIn = {
		session,
		serve: (host) => {
			host.serve(
				AgentConversation,
				(_params, _principal, _admitted, self) => ({
					view: () => view.watch(self),
					returned: () => returned.watch(self) as never,
					entries: async () => ({ items: [], more: false }),
					image: async () => new Uint8Array(),
					submit: async () => null,
					withdraw: async () => "gone",
					take: async () => false,
					abort: async () => null,
					compact: async () => null,
					cancelCompaction: async () => null,
				}),
				{ admit: () => constant(allow({ granted: ["read"] })) },
			);
		},
	};
	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Pi" },
			serve: [standIn],
			facets: [{ name: "ext-status", facet: extStatusWeb }],
			builtIns: ["transcript", "preferences"],
			...(options.storage === undefined ? {} : { storage: options.storage }),
			...(options.language === undefined ? {} : { language: options.language }),
		},
		context,
	);
	page.render(<Figure />);
	return {
		page,
		setView: (next: ConversationView) => view.set(next as unknown as JsonValue),
	};
}

describe("the footer's output-speed figure", () => {
	it("shows the last answer's speed and its three-row detail", async () => {
		const entry = { id: ids.entry(1), kind: "pi.assistant", model: [assistant()] };
		const opened = await open(viewOf([entry]), {
			storage: { [TTFT_STORAGE_KEY]: JSON.stringify({ [keyOf(T1)]: 1200 }) },
		});
		const { page } = opened;
		const trigger = await page.screen.findByRole("button", {
			name: "Output speed: 38 tok/s, last answer",
		});
		assert.equal(trigger.textContent, "38 tok/s");
		await page.user.click(trigger);
		await page.screen.findByText("Model time");
		const doc = trigger.ownerDocument;
		assert.equal(doc.querySelector("[data-tok-speed-time]")?.textContent, "33.4 s");
		assert.equal(doc.querySelector("[data-tok-speed-ttft]")?.textContent, "1.2 s");
		assert.equal(doc.querySelector("[data-tok-speed-tps]")?.textContent, "38 tok/s");
		assert.ok(page.screen.queryByText("Average time to first token (TTFT)") !== null);
		assert.ok(page.screen.queryByText("Output speed (TPS)") !== null);
		assert.deepEqual(page.errors, []);
	});

	it("falls back to the whole duration without a TTFT and shows the average it has", async () => {
		const entry = {
			id: ids.entry(1),
			kind: "pi.assistant",
			model: [assistant({ timestamp: T1 + 1, usage: { output: 1000 }, durationMs: 20_000 })],
		};
		const { page } = await open(viewOf([entry]), {
			// An earlier answer's TTFT: the average shows it, the last answer's own TPS falls back to its duration.
			storage: { [TTFT_STORAGE_KEY]: JSON.stringify({ [keyOf(T1)]: 1200 }) },
		});
		const trigger = await page.screen.findByRole("button", { name: "Output speed: 50 tok/s, last answer" });
		assert.equal(trigger.textContent, "50 tok/s");
		await page.user.click(trigger);
		await page.screen.findByText("Model time");
		const doc = trigger.ownerDocument;
		assert.equal(doc.querySelector("[data-tok-speed-time]")?.textContent, "20 s");
		assert.equal(doc.querySelector("[data-tok-speed-ttft]")?.textContent, "1.2 s");
		assert.equal(doc.querySelector("[data-tok-speed-tps]")?.textContent, "50 tok/s");
		assert.deepEqual(page.errors, []);
	});

	it("records TTFT while streaming and updates the figure when the message ends", async () => {
		const started = Date.now() - 4_000;
		const partial = assistant({
			timestamp: started,
			content: [{ type: "text", text: "hello world ".repeat(30) }],
		});
		// The figure first sees the generation waiting for its first token, as a page open before the send does.
		const opened = await open(viewOf([], { "pi.live": { generation: { attempt: 1 } } }));
		const { page } = opened;
		const trigger = await page.screen.findByRole("button", { name: "Output speed: no answer yet" });
		await waitFor(() => assert.equal(trigger.getAttribute("data-tok-speed-state"), "waiting"));
		assert.equal(trigger.textContent, "– tok/s");
		// Content arrives: no live value is shown, but the TTFT is observed and kept.
		opened.setView(viewOf([], { "pi.live": { generation: { attempt: 1, message: partial } } }));
		await waitFor(() => assert.equal(trigger.getAttribute("data-tok-speed-state"), "streaming"));
		assert.equal(trigger.textContent, "– tok/s");
		const doc = trigger.ownerDocument;
		await waitFor(() => {
			const kept = JSON.parse(doc.defaultView?.localStorage.getItem(TTFT_STORAGE_KEY) ?? "{}") as Record<
				string,
				number
			>;
			assert.ok((kept[keyOf(started)] ?? -1) >= 3_000, "the streaming message's TTFT was kept");
		});
		const kept = JSON.parse(doc.defaultView?.localStorage.getItem(TTFT_STORAGE_KEY) ?? "{}") as Record<
			string,
			number
		>;
		const expected = `${Math.round(1236 / ((33_400 - kept[keyOf(started)]!) / 1000))} tok/s`;
		// The message ends (commits): the figure updates to its exact speed.
		opened.setView(viewOf([{ id: ids.entry(1), kind: "pi.assistant", model: [assistant({ timestamp: started })] }]));
		await waitFor(() => assert.equal(trigger.textContent, expected));
		assert.equal(trigger.getAttribute("data-tok-speed-state"), "idle");
		await page.user.click(trigger);
		await page.screen.findByText("Model time");
		assert.equal(doc.querySelector("[data-tok-speed-tps]")?.textContent, expected);
		assert.match(doc.querySelector("[data-tok-speed-time]")?.textContent ?? "", /^\d+(\.\d+)? s$/);
		assert.match(doc.querySelector("[data-tok-speed-ttft]")?.textContent ?? "", /^\d+(\.\d+)? s$/);
		assert.deepEqual(page.errors, []);
	});

	it("does not record a TTFT for a message it joined mid-stream", async () => {
		const partial = assistant({
			timestamp: Date.now() - 20_000,
			content: [{ type: "text", text: "hello world ".repeat(30) }],
		});
		const { page } = await open(viewOf([], { "pi.live": { generation: { attempt: 1, message: partial } } }));
		const trigger = await page.screen.findByRole("button", { name: "Output speed: no answer yet" });
		await waitFor(() => assert.equal(trigger.getAttribute("data-tok-speed-state"), "streaming"));
		await page.user.click(trigger);
		await page.screen.findByText("Model time");
		const doc = trigger.ownerDocument;
		assert.equal(doc.querySelector("[data-tok-speed-ttft]")?.textContent, "–");
		assert.equal(doc.defaultView?.localStorage.getItem(TTFT_STORAGE_KEY), null);
		assert.deepEqual(page.errors, []);
	});

	it("keeps the last answer's speed while waiting for the first token", async () => {
		const entry = { id: ids.entry(1), kind: "pi.assistant", model: [assistant()] };
		const { page } = await open(viewOf([entry], { "pi.live": { generation: { attempt: 1 } } }), {
			storage: { [TTFT_STORAGE_KEY]: JSON.stringify({ [keyOf(T1)]: 1200 }) },
		});
		const trigger = await page.screen.findByRole("button", {
			name: "Output speed: 38 tok/s, last answer",
		});
		assert.equal(trigger.textContent, "38 tok/s");
		await page.user.click(trigger);
		await page.screen.findByText("Model time");
		const doc = trigger.ownerDocument;
		assert.equal(doc.querySelector("[data-tok-speed-time]")?.textContent, "33.4 s");
		assert.equal(doc.querySelector("[data-tok-speed-ttft]")?.textContent, "1.2 s");
		assert.equal(doc.querySelector("[data-tok-speed-tps]")?.textContent, "38 tok/s");
		assert.deepEqual(page.errors, []);
	});

	it("shows no data before the first answer", async () => {
		const { page } = await open(viewOf([]));
		const trigger = await page.screen.findByRole("button", { name: "Output speed: no answer yet" });
		assert.equal(trigger.textContent, "– tok/s");
		await page.user.click(trigger);
		await page.screen.findByText("No answer yet. The model's time and speed show here after its first answer.");
		const doc = trigger.ownerDocument;
		assert.equal(doc.querySelector("[data-tok-speed-time]")?.textContent, "–");
		assert.equal(doc.querySelector("[data-tok-speed-ttft]")?.textContent, "–");
		assert.equal(doc.querySelector("[data-tok-speed-tps]")?.textContent, "–");
		assert.deepEqual(page.errors, []);
	});

	it("speaks Chinese on a Chinese page", async () => {
		const entry = { id: ids.entry(1), kind: "pi.assistant", model: [assistant()] };
		const { page } = await open(viewOf([entry]), {
			language: "zh",
			storage: { [TTFT_STORAGE_KEY]: JSON.stringify({ [keyOf(T1)]: 1200 }) },
		});
		const trigger = await page.screen.findByRole("button", {
			name: "输出速度：38 tok/s，最近一次回答",
		});
		await page.user.click(trigger);
		await page.screen.findByText("模型用时");
		const doc = trigger.ownerDocument;
		assert.equal(doc.querySelector("[data-tok-speed-time]")?.textContent, "33.4秒");
		assert.equal(doc.querySelector("[data-tok-speed-ttft]")?.textContent, "1.2秒");
		assert.equal(doc.querySelector("[data-tok-speed-tps]")?.textContent, "38 tok/s");
		assert.deepEqual(page.errors, []);
	});

	it("renders nothing outside a conversation", async () => {
		page = await pageStandIns({ tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Pi" } }, context);
		page.render(<TokSpeed where={{ workspace: pi }} insert={() => {}} focus={() => {}} />);
		assert.equal(page.screen.queryByRole("button"), null);
		assert.deepEqual(page.errors, []);
	});
});

// The statistics behind the footer figure: the newest completed answer, the generation phase (for observing TTFT),
// tokens per second with and without TTFT, and the TTFT records kept in browser storage.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import {
	answerKey,
	averageTtft,
	conversationPrefix,
	generationPhase,
	latestAnswer,
	loadTtft,
	saveTtft,
	tokensPerSecond,
	ttftOf,
	TTFT_STORAGE_KEY,
	withTtft,
	type TtftStorage,
} from "../stats.ts";

const T1 = 1_700_000_000_000;
const T2 = 1_700_000_050_000;

function assistant(over: Record<string, unknown> = {}) {
	return {
		role: "assistant",
		content: [{ type: "text", text: "hello" }],
		usage: { input: 10, output: 1236, cacheRead: 0, cacheWrite: 0, totalTokens: 1246 },
		stopReason: "stop",
		timestamp: T1,
		durationMs: 33_400,
		...over,
	};
}

function view(entries: unknown[], docs: Record<string, unknown> = {}): ConversationView {
	return { conversation: {}, entries, docs } as unknown as ConversationView;
}

describe("the newest completed answer", () => {
	it("walks the entries and their messages from the newest", () => {
		const older = { id: 1, model: [assistant({ timestamp: T1, usage: { output: 500 }, durationMs: 10_000 })] };
		const newest = {
			id: 2,
			model: [
				{ role: "user", content: "hi", timestamp: T2 },
				assistant({ timestamp: T2, usage: { output: 800 }, durationMs: 20_000 }),
			],
		};
		assert.deepEqual(latestAnswer(view([older, newest])), {
			timestamp: T2,
			outputTokens: 800,
			durationMs: 20_000,
		});
	});

	it("skips messages without duration or output, and non-assistant messages", () => {
		const entry = {
			id: 1,
			model: [
				assistant({ timestamp: T1 }),
				assistant({ timestamp: T2, durationMs: undefined }),
				assistant({ timestamp: T2, usage: { output: 0 } }),
				{ role: "toolResult", content: [], timestamp: T2 },
			],
		};
		assert.deepEqual(latestAnswer(view([entry])), {
			timestamp: T1,
			outputTokens: 1236,
			durationMs: 33_400,
		});
	});

	it("is undefined without a view, entries or a usable answer", () => {
		assert.equal(latestAnswer(undefined), undefined);
		assert.equal(latestAnswer(null), undefined);
		assert.equal(latestAnswer(view([])), undefined);
		assert.equal(latestAnswer(view([{ id: 1, model: [assistant({ durationMs: 0 })] }])), undefined);
	});
});

describe("the generation phase", () => {
	it("is undefined while idle and while only tools run", () => {
		assert.equal(generationPhase(view([])), undefined);
		assert.equal(generationPhase(view([], { "pi.live": { run: { turns: 1 } } })), undefined);
	});

	it("waits when a generation has no content yet", () => {
		assert.deepEqual(generationPhase(view([], { "pi.live": { generation: { attempt: 1 } } })), {
			kind: "waiting",
		});
		assert.deepEqual(
			generationPhase(view([], { "pi.live": { generation: { attempt: 1, message: assistant({ content: [] }) } } })),
			{ kind: "waiting" },
		);
		assert.deepEqual(
			generationPhase(
				view([], {
					"pi.live": { generation: { attempt: 1, message: assistant({ content: [{ type: "text", text: "" }] }) } },
				}),
			),
			{ kind: "waiting" },
		);
	});

	it("streams with the request's start once any content is there", () => {
		const text = assistant({ timestamp: T1, content: [{ type: "text", text: "hello" }] });
		assert.deepEqual(generationPhase(view([], { "pi.live": { generation: { attempt: 1, message: text } } })), {
			kind: "streaming",
			timestamp: T1,
		});
		const thinking = assistant({ timestamp: T1, content: [{ type: "thinking", thinking: "hmm" }] });
		assert.equal(
			generationPhase(view([], { "pi.live": { generation: { attempt: 1, message: thinking } } }))?.kind,
			"streaming",
		);
		const call = assistant({ timestamp: T1, content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }] });
		assert.equal(
			generationPhase(view([], { "pi.live": { generation: { attempt: 1, message: call } } }))?.kind,
			"streaming",
		);
	});
});

describe("tokens per second", () => {
	it("takes the time to first token off the generation time", () => {
		assert.equal(tokensPerSecond(1236, 33_400, 1200), 1236 / 32.2);
	});

	it("counts the whole time when TTFT is unknown or not below the elapsed time", () => {
		assert.equal(tokensPerSecond(1000, 20_000), 50);
		assert.equal(tokensPerSecond(1000, 20_000, 20_000), 50);
		assert.equal(tokensPerSecond(1000, 20_000, 25_000), 50);
	});

	it("is undefined for no tokens or no elapsed time", () => {
		assert.equal(tokensPerSecond(0, 20_000), undefined);
		assert.equal(tokensPerSecond(1000, 0), undefined);
		assert.equal(tokensPerSecond(1000, -1), undefined);
	});
});

describe("the TTFT records", () => {
	it("keeps the first observation of an answer and averages a conversation's", () => {
		const prefix = conversationPrefix("s1", "1");
		let records = withTtft({}, answerKey("s1", "1", T1), 1200);
		records = withTtft(records, answerKey("s1", "1", T1), 9999);
		assert.equal(ttftOf(records, answerKey("s1", "1", T1)), 1200);
		records = withTtft(records, answerKey("s1", "1", T2), 800);
		records = withTtft(records, answerKey("s1", "2", T1), 5000);
		assert.equal(averageTtft(records, prefix), 1000);
		assert.equal(averageTtft(records, conversationPrefix("s1", "3")), undefined);
	});

	it("keeps at most the newest observations", () => {
		let records = {};
		for (let i = 0; i < 205; i++) records = withTtft(records, answerKey("s1", "1", i), 100 + i);
		assert.equal(Object.keys(records).length, 200);
		assert.equal(ttftOf(records, answerKey("s1", "1", 0)), undefined);
		assert.equal(ttftOf(records, answerKey("s1", "1", 204)), 304);
	});

	it("loads and saves through a storage, ignoring bad data and refusals", () => {
		const kept = new Map<string, string>();
		const storage: TtftStorage = {
			getItem: (key) => kept.get(key) ?? null,
			setItem: (key, value) => void kept.set(key, value),
		};
		const records = withTtft({}, answerKey("s1", "1", T1), 1200);
		saveTtft(storage, records);
		assert.deepEqual(loadTtft(storage), records);
		assert.equal(kept.has(TTFT_STORAGE_KEY), true);
		kept.set(TTFT_STORAGE_KEY, "not json");
		assert.deepEqual(loadTtft(storage), {});
		kept.set(TTFT_STORAGE_KEY, JSON.stringify({ good: 1200, bad: "x", negative: -1 }));
		assert.deepEqual(loadTtft(storage), { good: 1200 });
		const refusing: TtftStorage = {
			getItem: () => {
				throw new Error("refused");
			},
			setItem: () => {
				throw new Error("full");
			},
		};
		assert.deepEqual(loadTtft(refusing), {});
		assert.doesNotThrow(() => saveTtft(refusing, records));
		assert.deepEqual(loadTtft(undefined), {});
	});
});

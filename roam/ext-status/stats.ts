// The footer figure's statistics, kept pure: the newest completed assistant message (updated as each message ends),
// the generation in flight (only to observe its time to first token), and the TTFT observations remembered per answer.
//
// Committed messages carry exact numbers: `usage.output` (reasoning tokens included) and `durationMs` (from the
// request's start to the response's end, time to first token included). TTFT is not committed by Durable or pi-ai, so
// it is observed on the page: the first partial with content that `pi.live` publishes arrives within about 100 ms
// (`progress.partialIntervalMs`) of the first token, and `Date.now() - message.timestamp` is that answer's TTFT.
// Output speed (TPS) is output tokens over generation time, `durationMs - TTFT`; without a TTFT it falls back to
// `durationMs` alone.

import type { ConversationView, LiveState } from "@earendil-works/pi-roam/v1/web";

/** How many TTFT observations are kept in browser storage (the oldest go first). */
const TTFT_MAX = 200;

/** The newest completed answer that reported its output tokens and duration. */
export type AnswerStats = {
	/** The request's start, in epoch milliseconds (the assistant message's `timestamp`). */
	readonly timestamp: number;
	readonly outputTokens: number;
	readonly durationMs: number;
};

/** Where the generation in flight stands, as far as observing its TTFT needs it. */
export type GenerationPhase =
	/** No content yet: waiting for the first token (or in a retry's backoff). */
	| { readonly kind: "waiting" }
	/** Content has arrived; `timestamp` is the request's start (the partial message's). */
	| { readonly kind: "streaming"; readonly timestamp: number };

/** A partial or committed assistant message, as far as the statistics read it. */
type MessageLike = {
	readonly role?: unknown;
	readonly timestamp?: unknown;
	readonly durationMs?: unknown;
	readonly usage?: { readonly output?: unknown } | undefined;
	readonly content?: readonly ContentLike[] | undefined;
};

type ContentLike = {
	readonly type?: unknown;
	readonly text?: unknown;
	readonly thinking?: unknown;
};

/** The newest completed answer among `view`'s entries (the newest entries of the conversation), if any. */
export function latestAnswer(view: ConversationView | null | undefined): AnswerStats | undefined {
	if (view === undefined || view === null) return undefined;
	const entries = view.entries as readonly { readonly model?: readonly MessageLike[] | undefined }[];
	for (let i = entries.length - 1; i >= 0; i--) {
		const messages = entries[i]?.model ?? [];
		for (let j = messages.length - 1; j >= 0; j--) {
			const message = messages[j]!;
			if (message.role !== "assistant") continue;
			const output = message.usage?.output;
			const duration = message.durationMs;
			const timestamp = message.timestamp;
			if (
				typeof output === "number" &&
				output > 0 &&
				typeof duration === "number" &&
				duration > 0 &&
				typeof timestamp === "number"
			) {
				return { timestamp, outputTokens: output, durationMs: duration };
			}
		}
	}
	return undefined;
}

/** What the conversation is generating now: none while idle or between tool rounds, waiting, or streaming. */
export function generationPhase(view: ConversationView | null | undefined): GenerationPhase | undefined {
	const live = view?.docs["pi.live"] as LiveState | undefined;
	const generation = live?.generation;
	if (generation === undefined) return undefined;
	const message = generation.message as MessageLike | undefined;
	if (message === undefined || !hasContent(message)) return { kind: "waiting" };
	const timestamp = message.timestamp;
	return typeof timestamp === "number" ? { kind: "streaming", timestamp } : undefined;
}

/** Whether a partial message has any output content yet (text, thinking or a tool call). */
function hasContent(message: MessageLike): boolean {
	for (const block of message.content ?? []) {
		if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) return true;
		if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.length > 0) return true;
		if (block.type === "toolCall") return true;
	}
	return false;
}

/**
 * Tokens per second: `tokens` over the generation time `elapsedMs` with `ttftMs` taken off (the wait for the first
 * token). Without a usable TTFT (unknown, or not below the elapsed time) the whole time counts.
 */
export function tokensPerSecond(tokens: number, elapsedMs: number, ttftMs?: number): number | undefined {
	const wait = ttftMs !== undefined && Number.isFinite(ttftMs) && ttftMs > 0 && ttftMs < elapsedMs ? ttftMs : 0;
	const generatingMs = elapsedMs - wait;
	if (tokens <= 0 || generatingMs <= 0) return undefined;
	return tokens / (generatingMs / 1000);
}

/** TTFT observations by answer: `<session>/<conversation>/<message timestamp>` to milliseconds. */
export type TtftRecords = Readonly<Record<string, number>>;

/** The key of one answer's TTFT observation. */
export function answerKey(session: string, conversation: string, timestamp: number): string {
	return `${conversationPrefix(session, conversation)}${timestamp}`;
}

/** The prefix shared by every answer's key in one conversation. */
export function conversationPrefix(session: string, conversation: string): string {
	return `${session}/${conversation}/`;
}

/** `records` with `key`'s observation added (the first observation of an answer wins), capped to the newest `TTFT_MAX`. */
export function withTtft(records: TtftRecords, key: string, ms: number): TtftRecords {
	if (Object.hasOwn(records, key)) return records;
	const next: Record<string, number> = { ...records, [key]: Math.max(0, Math.round(ms)) };
	const keys = Object.keys(next);
	for (const old of keys.slice(0, Math.max(0, keys.length - TTFT_MAX))) delete next[old];
	return next;
}

/** `key`'s TTFT in milliseconds, if a usable observation is kept. */
export function ttftOf(records: TtftRecords, key: string): number | undefined {
	const value = Object.hasOwn(records, key) ? records[key] : undefined;
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The average TTFT in milliseconds over the observations of one conversation (`prefix`), if any. */
export function averageTtft(records: TtftRecords, prefix: string): number | undefined {
	let sum = 0;
	let count = 0;
	for (const [key, value] of Object.entries(records)) {
		if (!key.startsWith(prefix)) continue;
		if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
		sum += value;
		count++;
	}
	return count === 0 ? undefined : sum / count;
}

/** The browser storage key the observations are kept under. */
export const TTFT_STORAGE_KEY = "myroam.ext-status.ttft.v1";

/** Where TTFT observations are kept between page loads (the browser's `localStorage`). */
export type TtftStorage = {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
};

/** The observations `storage` holds; empty for nothing kept, a refused storage or unreadable JSON. */
export function loadTtft(storage: TtftStorage | undefined): TtftRecords {
	if (storage === undefined) return {};
	let raw: string | null;
	try {
		raw = storage.getItem(TTFT_STORAGE_KEY);
	} catch {
		return {};
	}
	if (raw === null) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return {};
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
	const records: Record<string, number> = {};
	for (const [key, value] of Object.entries(parsed)) {
		if (typeof value === "number" && Number.isFinite(value) && value >= 0) records[key] = value;
	}
	return records;
}

/** Keeps `records` in `storage`; a refused or full storage is ignored (the observations last for the page's life). */
export function saveTtft(storage: TtftStorage | undefined, records: TtftRecords): void {
	if (storage === undefined) return;
	try {
		storage.setItem(TTFT_STORAGE_KEY, JSON.stringify(records));
	} catch {
		// A full or refused storage keeps the observations in memory only.
	}
}

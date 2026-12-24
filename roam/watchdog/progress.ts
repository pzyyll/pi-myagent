// Bounded detection of sustained repeated failure tracebacks in a running call's retained output. This observes only
// text and elapsed time: it infers no program semantics and never claims exact byte rates from snapshots.

import type { ProgressLimits } from "./policy.ts";

export type ProgressDecision = "observe" | "suspect" | "interrupt";

/** One snapshot of a running call: elapsed milliseconds, retained output window, and host drop counters. */
export type ProgressSample = {
	readonly elapsedMs: number;
	readonly output: string;
	readonly droppedBytes: number;
	readonly droppedLines: number;
};

/**
 * The detector's bounded state for one call. `tail` is at most the policy's retained bytes; the parser keeps only
 * offsets into it and a short signature hash, never a copy of the output.
 */
export type ProgressState = {
	readonly elapsedMs: number;
	/** Length of the last retained output window in UTF-16 code units. */
	readonly windowLength: number;
	readonly tail: string;
	readonly droppedBytes: number;
	readonly droppedLines: number;
	readonly lastOutputAtMs: number;
	/** Offset in `tail` of the first unprocessed byte. */
	readonly pending: number;
	readonly inBlock: boolean;
	/** Offset in `tail` of the open block's header line. */
	readonly blockStart: number;
	/** Whether the open block has seen at least one well-formed Python frame line. */
	readonly blockHasFrame: boolean;
	/** Hash of the normalized block whose consecutive repeats are being counted. */
	readonly signature: string | undefined;
	readonly occurrences: readonly number[];
	readonly suspectAtMs: number | undefined;
};

const HEADER = "Traceback (most recent call last):";
const FRAME_LINE = /^(\s*File ".*", line )(\d+)(.*)$/;
const COMPLETE_FRAME_LINE = /^\s+File ".*", line \d+(?:, in .*)?$/;
const EXCEPTION_WITH_MESSAGE = /^(?:[A-Za-z_][A-Za-z0-9_]*\.)*[A-Z][A-Za-z0-9_]*(?:: .+)$/;
const EXCEPTION_BARE =
	/^(?:[A-Za-z_][A-Za-z0-9_]*\.)*(?:[A-Z][A-Za-z0-9_]*(?:Error|Exception|Interrupt|Exit|Warning|Iteration|Group)|Error|Exception|Interrupt|Exit|Warning|Iteration|Group)$/;

/** Whether a non-indented traceback line conservatively looks like a Python exception ending. */
function isExceptionLine(stripped: string): boolean {
	return EXCEPTION_WITH_MESSAGE.test(stripped) || EXCEPTION_BARE.test(stripped);
}
const TIMESTAMP_PREFIX =
	/^(?:\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\]?|\[?\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\]?)[ \t]?/;
const encoder = new TextEncoder();

function utf8Length(text: string): number {
	return encoder.encode(text).length;
}

/** The longest suffix of `text` whose UTF-8 encoding is at most `maxBytes`, without splitting a surrogate pair. */
function trimTail(text: string, maxBytes: number): string {
	if (utf8Length(text) <= maxBytes) return text;
	let low = 0;
	let high = text.length;
	while (low < high) {
		const mid = (low + high) >> 1;
		if (utf8Length(text.slice(mid)) > maxBytes) low = mid + 1;
		else high = mid;
	}
	let index = low;
	if (index > 0 && index < text.length) {
		const code = text.charCodeAt(index);
		if (code >= 0xdc00 && code <= 0xdfff) index++;
	}
	return text.slice(index);
}

function stripLine(line: string): string {
	return line.replace(TIMESTAMP_PREFIX, "");
}

/** Removes CR and leading timestamps, and normalizes traceback source line numbers; nothing else changes. */
function normalizeBlock(raw: string): string {
	const lines = raw.split("\n");
	if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines
		.map((line) => {
			const stripped = stripLine(line.replace(/\r$/, ""));
			const frame = FRAME_LINE.exec(stripped);
			return frame === null ? stripped : `${frame[1]}N${frame[3]}`;
		})
		.join("\n");
}

/** A short bounded fingerprint of a normalized block: two FNV-1a 32-bit passes and the length. */
function signatureOf(normalized: string): string {
	let first = 0x811c9dc5;
	let second = 0x9e3779b9;
	for (let index = 0; index < normalized.length; index++) {
		const code = normalized.charCodeAt(index);
		first = Math.imul(first ^ code, 0x01000193);
		second = Math.imul(second ^ code, 0x85ebca6b);
	}
	return `${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}:${normalized.length}`;
}

type Overlap =
	| { readonly kind: "unique"; readonly length: number }
	| { readonly kind: "ambiguous" }
	| { readonly kind: "none" };

/**
 * Finds whether a prefix of `output` continues a suffix of `tail`, using a prefix table so the scan is linear. More
 * than one possible overlap length is ambiguous; none is a gap.
 */
function overlapLength(tail: string, output: string): Overlap {
	const limit = Math.min(tail.length, output.length);
	if (limit <= 0) return { kind: "none" };
	const pattern = output.slice(0, limit);
	const prefix = new Int32Array(limit);
	for (let index = 1, matched = 0; index < limit; index++) {
		while (matched > 0 && pattern[index] !== pattern[matched]) matched = prefix[matched - 1]!;
		if (pattern[index] === pattern[matched]) matched++;
		prefix[index] = matched;
	}
	let matched = 0;
	for (let index = 0; index < tail.length; index++) {
		while (matched > 0 && tail[index] !== pattern[matched]) matched = prefix[matched - 1]!;
		if (tail[index] === pattern[matched]) matched++;
		if (matched === limit) {
			// A full match before the end can be extended by the next characters only through failure links.
			if (index + 1 < tail.length) matched = prefix[matched - 1]!;
		}
	}
	if (matched === 0) return { kind: "none" };
	if (prefix[matched - 1]! > 0) return { kind: "ambiguous" };
	return { kind: "unique", length: matched };
}

type MutableProgress = {
	elapsedMs: number;
	windowLength: number;
	tail: string;
	droppedBytes: number;
	droppedLines: number;
	lastOutputAtMs: number;
	pending: number;
	inBlock: boolean;
	blockStart: number;
	blockHasFrame: boolean;
	signature: string | undefined;
	occurrences: number[];
	suspectAtMs: number | undefined;
};

function clearEvidence(state: MutableProgress): void {
	state.signature = undefined;
	state.occurrences = [];
	state.suspectAtMs = undefined;
}

function recordBlock(state: MutableProgress, signature: string, elapsedMs: number, limits: ProgressLimits): void {
	if (state.signature === signature) {
		state.occurrences.push(elapsedMs);
		if (state.occurrences.length > limits.occurrences) {
			state.occurrences.splice(0, state.occurrences.length - limits.occurrences);
		}
	} else {
		state.signature = signature;
		state.occurrences = [elapsedMs];
		state.suspectAtMs = undefined;
	}
	if (state.suspectAtMs === undefined && state.occurrences.length >= limits.matches) {
		const first = state.occurrences[state.occurrences.length - limits.matches]!;
		const last = state.occurrences[state.occurrences.length - 1]!;
		if (last - first <= limits.windowMs) state.suspectAtMs = last;
	}
}

/** Parses complete lines from `pending` in `tail`; the trailing incomplete line stays for the next snapshot. */
function parseLines(state: MutableProgress, elapsedMs: number, limits: ProgressLimits): void {
	let index = state.pending;
	for (;;) {
		const newline = state.tail.indexOf("\n", index);
		if (newline === -1) break;
		const rawLine = state.tail.slice(index, newline);
		const lineEnd = newline + 1;
		if (!state.inBlock) {
			if (rawLine.trim() === "") {
				index = lineEnd;
				continue;
			}
			const stripped = stripLine(rawLine.replace(/\r$/, ""));
			if (stripped.trimEnd() === HEADER) {
				state.inBlock = true;
				state.blockStart = index;
				state.blockHasFrame = false;
				index = lineEnd;
				continue;
			}
			clearEvidence(state);
			index = lineEnd;
			continue;
		}
		const stripped = stripLine(rawLine.replace(/\r$/, ""));
		if (rawLine.trim() === "" || stripped.trim() === "") {
			index = lineEnd;
			continue;
		}
		if (/^\s/.test(stripped)) {
			if (COMPLETE_FRAME_LINE.test(stripped)) {
				state.blockHasFrame = true;
				index = lineEnd;
				continue;
			}
			if (state.blockHasFrame) {
				// Indented source or caret lines belong to the frame above them.
				index = lineEnd;
				continue;
			}
			// Indented text before any frame is not a Python traceback frame.
			state.inBlock = false;
			state.blockStart = 0;
			state.blockHasFrame = false;
			clearEvidence(state);
			index = lineEnd;
			continue;
		}
		if (state.blockHasFrame && isExceptionLine(stripped)) {
			const rawBlock = state.tail.slice(state.blockStart, lineEnd);
			const signature = signatureOf(normalizeBlock(rawBlock));
			state.inBlock = false;
			state.blockStart = 0;
			state.blockHasFrame = false;
			index = lineEnd;
			recordBlock(state, signature, elapsedMs, limits);
			continue;
		}
		// An incomplete or ordinary block is never counted. Discard it, restart evidence, and reprocess this line.
		state.inBlock = false;
		state.blockStart = 0;
		state.blockHasFrame = false;
		clearEvidence(state);
		if (stripped.trimEnd() === HEADER) {
			state.inBlock = true;
			state.blockStart = index;
			state.blockHasFrame = false;
		}
		index = lineEnd;
	}
	state.pending = index;
}

/** Resets the parser and evidence and makes the current window a new, unparsed baseline. */
function rebaseline(state: MutableProgress, output: string, limits: ProgressLimits): void {
	clearEvidence(state);
	state.inBlock = false;
	state.blockStart = 0;
	state.blockHasFrame = false;
	state.tail = trimTail(output, limits.retainedBytes);
	state.pending = state.tail.length;
}

/**
 * Evaluates one snapshot: extracts bytes new since the previous snapshot (by append, unique overlap after host drops,
 * or a fresh baseline after a gap), parses complete traceback blocks, and returns the bounded next state and decision.
 */
export function evaluateProgress(
	previous: ProgressState | undefined,
	sample: ProgressSample,
	limits: ProgressLimits,
): { readonly state: ProgressState; readonly decision: ProgressDecision } {
	const elapsedMs = sample.elapsedMs;
	const state: MutableProgress = {
		elapsedMs,
		windowLength: sample.output.length,
		tail: "",
		droppedBytes: sample.droppedBytes,
		droppedLines: sample.droppedLines,
		lastOutputAtMs: previous?.lastOutputAtMs ?? elapsedMs,
		pending: 0,
		inBlock: false,
		blockStart: 0,
		blockHasFrame: false,
		signature: undefined,
		occurrences: [],
		suspectAtMs: undefined,
	};
	let sawOutput = false;
	if (previous === undefined) {
		state.tail = trimTail(sample.output, limits.retainedBytes);
		state.pending = 0;
		sawOutput = sample.output.length > 0;
		parseLines(state, elapsedMs, limits);
	} else {
		state.lastOutputAtMs = previous.lastOutputAtMs;
		const countersReset = sample.droppedBytes < previous.droppedBytes || sample.droppedLines < previous.droppedLines;
		if (countersReset) {
			clearEvidence(state);
			state.tail = trimTail(sample.output, limits.retainedBytes);
			state.pending = 0;
			sawOutput = sample.output.length > 0;
			parseLines(state, elapsedMs, limits);
		} else if (sample.droppedBytes === previous.droppedBytes && sample.droppedLines === previous.droppedLines) {
			const prevTail = previous.tail;
			const prevLength = previous.windowLength;
			const prefixContinues =
				prevLength >= prevTail.length &&
				prevLength <= sample.output.length &&
				sample.output.slice(prevLength - prevTail.length, prevLength) === prevTail;
			if (!prefixContinues) {
				rebaseline(state, sample.output, limits);
				sawOutput = sample.output.length > 0;
			} else {
				const fresh = sample.output.slice(prevLength);
				const combined = prevTail + fresh;
				const tail = trimTail(combined, limits.retainedBytes);
				const shift = combined.length - tail.length;
				state.tail = tail;
				state.inBlock = previous.inBlock;
				state.pending = previous.pending - shift;
				state.blockStart = previous.blockStart - shift;
				state.blockHasFrame = previous.blockHasFrame;
				state.signature = previous.signature;
				state.occurrences = [...previous.occurrences];
				state.suspectAtMs = previous.suspectAtMs;
				if (state.pending < 0 || (state.inBlock && state.blockStart < 0)) {
					rebaseline(state, tail, limits);
					state.tail = tail;
					state.pending = tail.length;
				} else {
					sawOutput = fresh.length > 0;
					parseLines(state, elapsedMs, limits);
				}
			}
		} else {
			const overlap = overlapLength(previous.tail, sample.output);
			if (overlap.kind !== "unique") {
				rebaseline(state, sample.output, limits);
				sawOutput = sample.output.length > 0;
			} else {
				const fresh = sample.output.slice(overlap.length);
				// Only the matched suffix of the previous tail is still in the current window; offsets before it are gone.
				const droppedFromPrevious = previous.tail.length - overlap.length;
				const combined = previous.tail.slice(droppedFromPrevious) + fresh;
				const tail = trimTail(combined, limits.retainedBytes);
				const shift = combined.length - tail.length;
				const removed = droppedFromPrevious + shift;
				state.tail = tail;
				state.inBlock = previous.inBlock;
				state.pending = previous.pending - removed;
				state.blockStart = previous.blockStart - removed;
				state.blockHasFrame = previous.blockHasFrame;
				state.signature = previous.signature;
				state.occurrences = [...previous.occurrences];
				state.suspectAtMs = previous.suspectAtMs;
				if (state.pending < 0 || (state.inBlock && state.blockStart < 0)) {
					rebaseline(state, tail, limits);
					state.tail = tail;
					state.pending = tail.length;
				} else {
					sawOutput = fresh.length > 0 || sample.output.length > 0;
					parseLines(state, elapsedMs, limits);
				}
			}
		}
	}
	if (sawOutput) state.lastOutputAtMs = elapsedMs;

	let decision: ProgressDecision = "observe";
	if (state.suspectAtMs !== undefined) {
		const suspectAt = state.suspectAtMs;
		const lastOccurrence =
			state.occurrences.length > 0 ? state.occurrences[state.occurrences.length - 1]! : Number.NEGATIVE_INFINITY;
		if (lastOccurrence >= suspectAt + limits.graceMs) {
			decision = "interrupt";
		} else if (elapsedMs >= suspectAt + limits.graceMs) {
			state.suspectAtMs = undefined;
		} else {
			decision = "suspect";
		}
	}
	if (decision !== "interrupt" && elapsedMs - state.lastOutputAtMs >= limits.silenceMs) decision = "suspect";

	return {
		state: {
			elapsedMs,
			windowLength: state.windowLength,
			tail: state.tail,
			droppedBytes: state.droppedBytes,
			droppedLines: state.droppedLines,
			lastOutputAtMs: state.lastOutputAtMs,
			pending: state.pending,
			inBlock: state.inBlock,
			blockStart: state.blockStart,
			blockHasFrame: state.blockHasFrame,
			signature: state.signature,
			occurrences: Object.freeze([...state.occurrences]),
			suspectAtMs: state.suspectAtMs,
		},
		decision,
	};
}

/** UTF-8 bytes of raw text the state retains for block parsing and window overlap. */
export function retainedBytes(state: ProgressState): number {
	return utf8Length(state.tail);
}

/** The retained occurrence times of the matched block sequence, oldest first (at most the configured bound). */
export function occurrenceTimes(state: ProgressState): readonly number[] {
	return state.occurrences;
}

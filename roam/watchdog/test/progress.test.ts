// The progress detector's unit tests: bounded, timestamp- and line-number-normalized traceback matching over snapshots,
// with fixed synthetic elapsed times and no sleeps.

import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_PROGRESS_LIMITS, type ProgressLimits } from "../policy.ts";
import {
	evaluateProgress,
	occurrenceTimes,
	retainedBytes,
	type ProgressDecision,
	type ProgressSample,
	type ProgressState,
} from "../progress.ts";

const LIMITS: ProgressLimits = DEFAULT_PROGRESS_LIMITS;
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

type BlockOptions = { readonly exception?: string; readonly line?: number; readonly source?: string };

/** One complete Python-style traceback block whose leading timestamp and frame line numbers vary by index. */
function block(index: number, options: BlockOptions = {}): string {
	const stamp = `2026-12-25 12:00:${String(Math.floor(index / 60)).padStart(2, "0")},${String(index % 1000).padStart(3, "0")}`;
	const line = options.line ?? 10 + (index % 4);
	const source = options.source ?? 'raise ValueError("bad")';
	const exception = options.exception ?? "ValueError: bad";
	return [
		"Traceback (most recent call last):",
		`  File "job.py", line ${line}, in <module>`,
		"    main()",
		`  File "job.py", line ${line + 17}, in main`,
		`    ${source}`,
		exception,
	]
		.map((entry) => `${stamp} ${entry}`)
		.join("\n")
		.concat("\n");
}

function sample(elapsedMs: number, output: string, droppedBytes = 0, droppedLines = 0): ProgressSample {
	return { elapsedMs, output, droppedBytes, droppedLines };
}

/** Feeds appended output snapshots, keeping the cumulative text a real slot window would show. */
function feeder(initial?: { state: ProgressState; output: string }, limits: ProgressLimits = LIMITS) {
	let state = initial?.state;
	let output = initial?.output ?? "";
	let droppedBytes = 0;
	let droppedLines = 0;
	const decisions: ProgressDecision[] = [];
	const append = (chunk: string, elapsedMs: number) => {
		output += chunk;
		const result = evaluateProgress(state, sample(elapsedMs, output, droppedBytes, droppedLines), limits);
		state = result.state;
		decisions.push(result.decision);
		return result;
	};
	const replace = (
		text: string,
		elapsedMs: number,
		drops: { readonly droppedBytes: number; readonly droppedLines: number },
	) => {
		output = text;
		droppedBytes = drops.droppedBytes;
		droppedLines = drops.droppedLines;
		const result = evaluateProgress(state, sample(elapsedMs, output, droppedBytes, droppedLines), limits);
		state = result.state;
		decisions.push(result.decision);
		return result;
	};
	const snapshot = (elapsedMs: number) => {
		const result = evaluateProgress(state, sample(elapsedMs, output, droppedBytes, droppedLines), limits);
		state = result.state;
		decisions.push(result.decision);
		return result;
	};
	return {
		append,
		replace,
		snapshot,
		decisions,
		state: () => state,
		output: () => output,
	};
}

it("repeated failures: nineteen matching blocks stay observed and the twentieth within ten seconds is suspect", () => {
	let state: ProgressState | undefined;
	let output = "";
	for (let index = 1; index <= 20; index++) {
		output += block(index);
		const result = evaluateProgress(state, sample(index * 50, output), LIMITS);
		state = result.state;
		if (index < 20) assert.equal(result.decision, "observe", `block ${index}`);
		else assert.equal(result.decision, "suspect");
	}
	assert.equal(occurrenceTimes(state!).length, 20);
	assert.ok(retainedBytes(state!) <= LIMITS.retainedBytes);
});

it("repeated failures: interruption needs new matching blocks through the fifteen second grace", () => {
	const f = feeder();
	for (let index = 1; index <= 20; index++) f.append(block(index), index * 50);
	assert.equal(f.decisions.at(-1), "suspect");
	assert.equal(f.append(block(21), 2000).decision, "suspect", "within the grace period");
	assert.equal(f.append(block(22), 15_999).decision, "suspect", "just before the grace ends");
	assert.equal(f.append(block(23), 16_000).decision, "interrupt", "a new matching block after the grace");
});

it("repeated failures: no new matching block after the grace period cancels nothing early", () => {
	const f = feeder();
	for (let index = 1; index <= 20; index++) f.append(block(index), index * 50);
	assert.equal(f.decisions.at(-1), "suspect");
	assert.equal(f.snapshot(16_000).decision, "observe", "the grace expired without a new matching block");
	assert.notEqual(f.snapshot(16_500).decision, "interrupt");
	assert.notEqual(f.snapshot(70000).decision, "interrupt", "silence alone never interrupts");
	assert.ok(!f.decisions.includes("interrupt"));
});

it("repeated failures: a block split across snapshots counts once when its exception line completes", () => {
	const f = feeder();
	const first = block(1);
	const split = first.length - 8;
	assert.equal(f.append(first.slice(0, split), 100).decision, "observe");
	assert.equal(occurrenceTimes(f.state()!).length, 0, "a partial block is not counted");
	assert.equal(f.append(first.slice(split), 150).decision, "observe");
	assert.equal(occurrenceTimes(f.state()!).length, 1, "the completed split block counted once");
	for (let index = 2; index <= 19; index++) f.append(block(index), 150 + index * 50);
	assert.equal(f.decisions.at(-1), "observe", "19 blocks are not yet suspect");
	assert.equal(f.append(block(20), 1200).decision, "suspect");
	assert.equal(occurrenceTimes(f.state()!).length, 20);
});

it("repeated failures: identical snapshots stay observed until ten minutes of silence mark the call suspect only", () => {
	const f = feeder();
	assert.equal(f.append("working\n", 0).decision, "observe");
	for (const elapsed of [1000, 10_000, 60_000, 599_999]) {
		assert.equal(f.snapshot(elapsed).decision, "observe", `at ${elapsed} ms`);
	}
	assert.equal(f.snapshot(600_000).decision, "suspect", "silence marks the call suspect");
	assert.equal(f.snapshot(650_000).decision, "suspect");
	assert.equal(f.snapshot(1_200_000).decision, "suspect");
	assert.ok(!f.decisions.includes("interrupt"), "silence never interrupts");
	assert.equal(occurrenceTimes(f.state()!).length, 0);
});

it("repeated failures: changing download percentages are distinct output and never become failures", () => {
	const f = feeder();
	for (let percent = 1; percent <= 50; percent++) {
		assert.equal(f.append(`Downloading: ${percent}%\n`, percent * 20).decision, "observe");
	}
	assert.equal(occurrenceTimes(f.state()!).length, 0);
	for (let index = 1; index <= 10; index++) f.append(block(index), 1000 + index * 20);
	f.append("Downloading: 51%\n", 1300);
	for (let index = 11; index <= 20; index++) f.append(block(index), 1300 + index * 20);
	assert.equal(f.decisions.at(-1), "observe", "distinct substantive output reset the matching sequence");
	assert.equal(occurrenceTimes(f.state()!).length, 10);
	for (let index = 21; index <= 30; index++) f.append(block(index), 1300 + index * 20);
	assert.equal(f.decisions.at(-1), "suspect", "twenty consecutive matches after the reset are suspect");
});

it("repeated failures: ordinary repeated log lines are not counted as tracebacks", () => {
	const f = feeder();
	for (let index = 1; index <= 50; index++) {
		assert.equal(f.append(`2026-12-25 12:00:00,001 INFO still working ${index}\n`, index * 50).decision, "observe");
	}
	assert.equal(occurrenceTimes(f.state()!).length, 0);
	for (let index = 1; index <= 10; index++) f.append(block(index), 3000 + index * 20);
	f.append("2026-12-25 12:00:03,500 INFO still working\n", 3220);
	for (let index = 11; index <= 29; index++) f.append(block(index), 3220 + index * 20);
	assert.equal(f.decisions.at(-1), "observe");
	assert.equal(occurrenceTimes(f.state()!).length, 19);
});

it("repeated failures: exception messages and source progress numbers are preserved, timestamps and frame lines normalized", () => {
	let state: ProgressState | undefined;
	let output = "";
	for (let index = 1; index <= 19; index++) {
		output += block(index);
		state = evaluateProgress(state, sample(index * 20, output), LIMITS).state;
	}
	// Frames use different line numbers and each block a different timestamp; the 20th matching block still matches.
	output += block(20);
	let result = evaluateProgress(state, sample(420, output), LIMITS);
	assert.equal(result.decision, "suspect", "timestamps and frame line numbers are normalized");
	state = result.state;

	// A different exception message is distinct substantive output and resets the sequence.
	output += block(21, { exception: "ValueError: bad 2" });
	result = evaluateProgress(state, sample(500, output), LIMITS);
	state = result.state;
	assert.equal(result.decision, "observe");
	assert.equal(occurrenceTimes(state).length, 1);

	// A number in traceback source code is preserved, not normalized like a frame line number.
	let other: ProgressState | undefined;
	let source = "";
	for (let index = 1; index <= 19; index++) {
		source += block(index, { source: 'print("progress", 50)' });
		other = evaluateProgress(other, sample(index * 20, source), LIMITS).state;
	}
	source += block(20, { source: 'print("progress", 60)' });
	const changed = evaluateProgress(other, sample(420, source), LIMITS);
	assert.equal(changed.decision, "observe", "a changed progress number in source is a different block");
	assert.equal(occurrenceTimes(changed.state).length, 1);

	// An error code in the exception line is preserved.
	let coded: ProgressState | undefined;
	let codes = "";
	for (let index = 1; index <= 19; index++) {
		codes += block(index, { exception: "RuntimeError: ERR_42" });
		coded = evaluateProgress(coded, sample(index * 20, codes), LIMITS).state;
	}
	codes += block(20, { exception: "RuntimeError: ERR_43" });
	const otherCode = evaluateProgress(coded, sample(420, codes), LIMITS);
	assert.equal(otherCode.decision, "observe");
	assert.equal(occurrenceTimes(otherCode.state).length, 1);
});

it("repeated failures: a truncated window with one overlap counts only new blocks", () => {
	const f = feeder();
	const first: string[] = [];
	for (let index = 1; index <= 10; index++) {
		first.push(block(index));
		f.append(first[index - 1]!, 30 + index * 30);
	}
	assert.equal(occurrenceTimes(f.state()!).length, 10);
	const before = f.output();
	const dropAt = before.indexOf(block(5));
	assert.ok(dropAt > 0);
	const newBlocks = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map((index) => block(index)).join("");
	const full = before + newBlocks;
	const window = full.slice(dropAt);
	const droppedBytes = bytes(full.slice(0, dropAt));
	const droppedLines = 4 * 6;
	const result = f.replace(window, 600, { droppedBytes, droppedLines });
	assert.equal(result.decision, "suspect");
	assert.equal(occurrenceTimes(result.state).length, 20, "the 10 overlapping blocks were not counted again");
	const same = f.snapshot(700);
	assert.equal(occurrenceTimes(same.state).length, 20, "an identical truncated snapshot adds nothing");
});

it("repeated failures: ambiguous overlap or a gap discards partial blocks and restarts evidence", () => {
	// Ambiguous overlap: the previous tail is periodic, so more than one overlap length fits.
	const repeated = feeder();
	for (let index = 1; index <= 19; index++) repeated.append(block(index), 30 + index * 20);
	repeated.append("abababab", 450);
	const ambiguous = repeated.replace("abababababab", 500, {
		droppedBytes: bytes(repeated.output()) - 8,
		droppedLines: 1,
	});
	assert.equal(ambiguous.decision, "observe");
	assert.equal(occurrenceTimes(ambiguous.state).length, 0, "evidence restarted after an ambiguous overlap");
	for (let index = 1; index <= 19; index++) repeated.append(block(100 + index), 500 + index * 20);
	assert.equal(repeated.decisions.at(-1), "observe");
	assert.equal(occurrenceTimes(repeated.state()!).length, 19);
	assert.equal(repeated.append(block(120), 1100).decision, "suspect");

	// Gap: the dropped bytes exceed the retained tail, and a partial block from before is discarded.
	const gap = feeder();
	for (let index = 1; index <= 19; index++) gap.append(block(index), 30 + index * 20);
	gap.append('Traceback (most recent call last):\n  File "job.py", line 9, in f\n', 500);
	const fresh = "fresh output unrelated to the old tail\n";
	const afterGap = gap.replace(fresh, 600, { droppedBytes: 500_000, droppedLines: 900 });
	assert.equal(afterGap.decision, "observe");
	assert.equal(occurrenceTimes(afterGap.state).length, 0);
	gap.append("ValueError: bad\n", 650);
	assert.equal(occurrenceTimes(gap.state()!).length, 0, "the old partial block was discarded");
	for (let index = 1; index <= 19; index++) gap.append(block(200 + index), 700 + index * 20);
	assert.equal(gap.decisions.at(-1), "observe");
	assert.equal(gap.append(block(230), 1400).decision, "suspect");
});

it("repeated failures: retained text and occurrence times stay bounded", () => {
	const large = "x".repeat(100_000) + "\n";
	let result = evaluateProgress(undefined, sample(0, large), LIMITS);
	assert.ok(retainedBytes(result.state) <= LIMITS.retainedBytes, `${retainedBytes(result.state)} bytes retained`);
	let state = result.state;
	const lines: string[] = [];
	for (let index = 1; index <= 30; index++) lines.push(block(index));
	result = evaluateProgress(state, sample(1000, large + lines.join("")), LIMITS);
	state = result.state;
	assert.ok(retainedBytes(state) <= LIMITS.retainedBytes);
	assert.ok(occurrenceTimes(state).length <= LIMITS.occurrences);

	// A single oversized traceback block cannot be retained; it is discarded and evidence restarts.
	const huge = block(1, { source: `print("${"y".repeat(20_000)}")` });
	const oversized = evaluateProgress(undefined, sample(0, huge), LIMITS);
	assert.ok(retainedBytes(oversized.state) <= LIMITS.retainedBytes);
	assert.equal(occurrenceTimes(oversized.state).length, 0);
});

it("repeated failures: a header followed by ordinary text is never counted", () => {
	const f = feeder();
	for (let step = 1; step <= 100; step++) {
		const result = f.append("Traceback (most recent call last):\ndownload complete\n", step * 100);
		assert.equal(result.decision, "observe", `at ${step * 100} ms`);
		assert.equal(occurrenceTimes(result.state).length, 0);
	}
	assert.ok(!f.decisions.includes("suspect"));
	assert.ok(!f.decisions.includes("interrupt"));
});

it("repeated failures: a traceback with frames but an ordinary ending is not a complete traceback", () => {
	const f = feeder();
	const endings = ["download complete", "Download complete", "Done", "Finished"];
	for (let step = 1; step <= 100; step++) {
		const ending = endings[step % endings.length]!;
		const chunk =
			`Traceback (most recent call last):\n  File "job.py", line ${10 + (step % 5)}, in <module>\n    main()\n` +
			`${ending}\n`;
		const result = f.append(chunk, step * 100);
		assert.equal(result.decision, "observe", `at ${step * 100} ms`);
		assert.equal(occurrenceTimes(result.state).length, 0);
	}
	assert.ok(!f.decisions.includes("suspect"));
	assert.ok(!f.decisions.includes("interrupt"));
});

it("repeated failures: incomplete tracebacks without an exception line never count", () => {
	const f = feeder();
	for (let step = 1; step <= 100; step++) {
		const chunk =
			`2026-12-25 12:00:00,${String(step).padStart(3, "0")} Traceback (most recent call last):\n` +
			`2026-12-25 12:00:00,${String(step).padStart(3, "0")}   File "job.py", line ${10 + (step % 7)}, in <module>\n` +
			`2026-12-25 12:00:00,${String(step).padStart(3, "0")}     main()\n`;
		const result = f.append(chunk, step * 100);
		assert.equal(result.decision, "observe", `at ${step * 100} ms`);
		assert.equal(occurrenceTimes(result.state).length, 0);
	}
	assert.ok(!f.decisions.includes("interrupt"));
});

it("repeated failures: complete tracebacks with source and caret lines still count", () => {
	const f = feeder();
	const real = (index: number) => {
		const stamp = `2026-12-25 12:00:00,${String(index).padStart(3, "0")}`;
		return [
			`${stamp} Traceback (most recent call last):`,
			`${stamp}   File "calc.py", line ${10 + (index % 4)}, in <module>`,
			`${stamp}     1 / 0`,
			`${stamp}   File "calc.py", line ${20 + (index % 3)}, in divide`,
			`${stamp}     return a / b`,
			`${stamp}     ~~~~~~^~~`,
			`${stamp} ZeroDivisionError: division by zero`,
		]
			.join("\n")
			.concat("\n");
	};
	for (let index = 1; index <= 19; index++) {
		const result = f.append(real(index), index * 50);
		assert.equal(result.decision, "observe", `block ${index}`);
	}
	const twentieth = f.append(real(20), 1000);
	assert.equal(twentieth.decision, "suspect");
	assert.equal(occurrenceTimes(twentieth.state).length, 20);
});

// Recovery accounting unit tests: a fixed budget of three distinct confirmed watchdog interruptions per conversation and
// run, with deduplication, run and conversation isolation, detach reset, and no run-level stop without a run key.

import assert from "node:assert/strict";
import { it } from "node:test";
import { detachRecovery, isRecoveryStopped, recordIncident, type RecoveryState } from "../recovery.ts";

function incident(conversation: string, runKey: string | undefined, taskId: string) {
	return { conversation, runKey, taskId };
}

it("recovery limit: three distinct confirmed interventions in one run stop on the third", () => {
	const run = "entry-100";
	let state: RecoveryState | undefined;
	const decisions: string[] = [];
	for (const taskId of ["task-1", "task-2", "task-3"]) {
		const result = recordIncident(state, incident("1", run, taskId));
		state = result.state;
		decisions.push(result.decision);
		assert.equal(result.runLevelAvailable, true);
	}
	assert.deepEqual(decisions, ["continue", "continue", "stop"]);
	assert.equal(isRecoveryStopped(state, "1", run), true);
	assert.equal(isRecoveryStopped(state, "1", "entry-101"), false);
});

it("recovery limit: duplicates of a task count once and the stop decision fires only once", () => {
	const run = "entry-100";
	let state: RecoveryState | undefined;
	for (const taskId of ["task-1", "task-1", "task-2", "task-1"]) {
		const result = recordIncident(state, incident("1", run, taskId));
		state = result.state;
		assert.equal(result.decision, "continue");
	}
	assert.equal(isRecoveryStopped(state, "1", run), false);
	const third = recordIncident(state, incident("1", run, "task-3"));
	state = third.state;
	assert.equal(third.decision, "stop");
	for (const taskId of ["task-3", "task-1", "task-4", "task-5"]) {
		const later = recordIncident(state, incident("1", run, taskId));
		state = later.state;
		assert.equal(later.decision, "continue", "the stop decision fired on the transition only");
		assert.equal(isRecoveryStopped(state, "1", run), true);
	}
	assert.deepEqual(state!.conversations["1"]!.taskIds, ["task-1", "task-2", "task-3"]);
});

it("recovery limit: a new run resets the count and resets the stop", () => {
	let state: RecoveryState | undefined;
	state = recordIncident(state, incident("1", "run-a", "t1")).state;
	state = recordIncident(state, incident("1", "run-a", "t2")).state;
	assert.equal(recordIncident(state, incident("1", "run-a", "t3")).decision, "stop");
	state = recordIncident(state, incident("1", "run-a", "t3")).state;
	assert.equal(isRecoveryStopped(state, "1", "run-a"), true);

	const fresh = recordIncident(state, incident("1", "run-b", "t4"));
	state = fresh.state;
	assert.equal(fresh.decision, "continue");
	assert.equal(isRecoveryStopped(state, "1", "run-a"), false, "the old run's stop is gone");
	assert.equal(isRecoveryStopped(state, "1", "run-b"), false);
	assert.deepEqual(state.conversations["1"], { runKey: "run-b", taskIds: ["t4"], limitReached: false });
	state = recordIncident(state, incident("1", "run-b", "t5")).state;
	assert.equal(recordIncident(state, incident("1", "run-b", "t6")).decision, "stop");
});

it("recovery limit: a conversation's count is independent of other conversations and subagents", () => {
	let state: RecoveryState | undefined;
	state = recordIncident(state, incident("main", "run-1", "main-1")).state;
	state = recordIncident(state, incident("main", "run-1", "main-2")).state;
	state = recordIncident(state, incident("subagent-7", "sub-run-1", "sub-1")).state;
	state = recordIncident(state, incident("subagent-7", "sub-run-1", "sub-2")).state;
	const mainThird = recordIncident(state, incident("main", "run-1", "main-3"));
	state = mainThird.state;
	assert.equal(mainThird.decision, "stop");
	assert.equal(isRecoveryStopped(state, "main", "run-1"), true);
	assert.equal(isRecoveryStopped(state, "subagent-7", "sub-run-1"), false);
	assert.equal(isRecoveryStopped(state, "subagent-8", "sub-run-2"), false);
	const subThird = recordIncident(state, incident("subagent-7", "sub-run-1", "sub-3"));
	assert.equal(subThird.decision, "stop");
	assert.equal(isRecoveryStopped(subThird.state, "subagent-7", "sub-run-1"), true);
});

it("recovery limit: detaching clears a conversation's count for the same run", () => {
	let state: RecoveryState | undefined;
	state = recordIncident(state, incident("main", "run-1", "t1")).state;
	state = recordIncident(state, incident("main", "run-1", "t2")).state;
	state = detachRecovery(state, "main");
	assert.equal(state.conversations["main"], undefined);
	assert.equal(isRecoveryStopped(state, "main", "run-1"), false);
	const after = recordIncident(state, incident("main", "run-1", "t3"));
	assert.equal(after.decision, "continue");
	assert.deepEqual(after.state.conversations["main"]!.taskIds, ["t3"]);
});

it("recovery limit: a missing run key keeps per-call limits and reports run-level protection unavailable", () => {
	let state: RecoveryState | undefined;
	for (const taskId of ["t1", "t2", "t3", "t4", "t5"]) {
		const result = recordIncident(state, incident("main", undefined, taskId));
		state = result.state;
		assert.equal(result.decision, "continue");
		assert.equal(result.runLevelAvailable, false);
		assert.equal(isRecoveryStopped(state, "main", undefined), false);
	}
	assert.ok(state !== undefined);
	assert.equal(state.conversations["main"], undefined);
	// A later event with a run key starts counting normally.
	const first = recordIncident(state, incident("main", "run-1", "t6"));
	assert.equal(first.decision, "continue");
	assert.equal(first.runLevelAvailable, true);
	assert.deepEqual(first.state.conversations["main"]!.taskIds, ["t6"]);
});

it("recovery limit: successful siblings and unrelated errors do not clear counted failures", () => {
	let state: RecoveryState | undefined;
	state = recordIncident(state, incident("main", "run-1", "t1")).state;
	state = recordIncident(state, incident("main", "run-1", "t2")).state;
	assert.ok(state !== undefined);
	const before = state;
	// Successful siblings, ordinary command failures and user stops never reach recordIncident; nothing clears the count.
	assert.equal(isRecoveryStopped(before, "main", "run-1"), false);
	assert.deepEqual(before.conversations["main"]!.taskIds, ["t1", "t2"]);
	const third = recordIncident(before, incident("main", "run-1", "t3"));
	assert.equal(third.decision, "stop");
});

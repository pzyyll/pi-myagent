// The weighted progress measure: hierarchy, sibling weights, leaves' steps, archived nodes, the unfinished cap and the
// top-level count. Also the structural refusals: invalid weights, duplicate ids, missing parents and cycles.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Task, TaskStage } from "../domain/task.ts";
import { TaskError } from "../domain/task.ts";
import { measureTree, type TreeMeasure } from "../domain/progress.ts";

function task(id: string, over: Partial<Task> = {}): Task {
	return {
		id: id as Task["id"],
		parentId: null,
		order: 10,
		title: `Task ${id}`,
		note: "",
		owner: "",
		weight: 1,
		priority: "normal",
		stage: "todo",
		execution: "normal",
		blockReason: null,
		requiresReview: false,
		steps: [],
		evidence: [],
		result: "",
		archived: false,
		createdAt: 1 as Task["createdAt"],
		updatedAt: 1 as Task["updatedAt"],
		activeMs: 0,
		activeSince: null,
		...over,
	};
}

function steps(done: number, total: number) {
	return Array.from({ length: total }, (_, i) => ({
		id: `s${i}` as Task["steps"][number]["id"],
		title: `Step ${i}`,
		done: i < done,
	}));
}

function measure(tasks: Task[]): TreeMeasure {
	return measureTree({ tasks });
}

function errorKey(fn: () => unknown): string {
	try {
		fn();
	} catch (error) {
		assert.ok(error instanceof TaskError, "a TaskError");
		return error.key;
	}
	assert.fail("expected a TaskError");
}

describe("measureTree: structure", () => {
	it("defaults a missing weight to 1 and accepts integers from 1 to 100", () => {
		const missing = { ...task("a"), weight: undefined } as unknown as Task;
		assert.equal(measure([missing]).progress, 0);
		assert.equal(measure([task("a", { weight: 100, stage: "done" })]).percent, 100);
		assert.equal(measure([task("a", { weight: 1, stage: "done" })]).percent, 100);
	});

	it("rejects invalid weights", () => {
		assert.equal(
			errorKey(() => measure([task("a", { weight: 0 })])),
			"invalidWeight",
		);
		assert.equal(
			errorKey(() => measure([task("a", { weight: 101 })])),
			"invalidWeight",
		);
		assert.equal(
			errorKey(() => measure([task("a", { weight: 1.5 })])),
			"invalidWeight",
		);
	});

	it("rejects duplicate ids, missing parents and cycles", () => {
		assert.equal(
			errorKey(() => measure([task("a"), task("a")])),
			"duplicateId",
		);
		assert.equal(
			errorKey(() => measure([task("a", { parentId: "missing" as Task["id"] })])),
			"missingParent",
		);
		assert.equal(
			errorKey(() =>
				measure([task("a", { parentId: "b" as Task["id"] }), task("b", { parentId: "a" as Task["id"] })]),
			),
			"cycle",
		);
		assert.equal(
			errorKey(() => measure([task("a", { parentId: "a" as Task["id"] })])),
			"cycle",
		);
	});
});

describe("measureTree: weights and hierarchy", () => {
	it("gives an empty tree 0%", () => {
		const m = measure([]);
		assert.deepEqual([m.progress, m.percent, m.completed, m.total], [0, 0, 0, 0]);
		assert.deepEqual(m.segments, { done: 0, todo: 0, in_progress: 0, review: 0, paused: 0, blocked: 0 });
	});

	it("weighs a 3:1 split to 75% with the first task done, and counts one of two", () => {
		const m = measure([
			task("a", { weight: 3, stage: "done", order: 10 }),
			task("b", { weight: 1, stage: "in_progress", order: 20 }),
		]);
		assert.equal(m.progress, 0.75);
		assert.equal(m.percent, 75);
		assert.equal(m.completed, 1);
		assert.equal(m.total, 2);
		assert.equal(m.segments.done, 0.75);
		assert.equal(m.segments.in_progress, 0.25);
	});

	it("keeps 75% when the done task is split into completed children", () => {
		const m = measure([
			task("a", { weight: 3, stage: "done", order: 10 }),
			task("b", { weight: 1, stage: "in_progress", order: 20 }),
		]);
		const split = measure([
			task("a", { weight: 3, stage: "done", order: 10 }),
			task("a1", { weight: 1, parentId: "a" as Task["id"], stage: "done", order: 10 }),
			task("a2", { weight: 2, parentId: "a" as Task["id"], stage: "done", order: 20 }),
			task("b", { weight: 1, stage: "in_progress", order: 20 }),
		]);
		assert.equal(split.percent, 75);
		assert.equal(split.progress, 0.75);
		assert.equal(split.completed, 1);
		assert.equal(split.total, 2);
		assert.equal(m.percent, split.percent);
	});

	it("divides weight times progress by sibling weights at each level", () => {
		// Two roots, weight 1 each: first has two children weights 1 and 3 (first done, second with 1/2 steps).
		const m = measure([
			task("root1", { weight: 1, order: 10 }),
			task("c1", { parentId: "root1" as Task["id"], weight: 1, stage: "done", order: 10 }),
			task("c2", {
				parentId: "root1" as Task["id"],
				weight: 3,
				steps: steps(1, 2),
				order: 20,
			}),
			task("root2", { weight: 1, stage: "done", order: 20 }),
		]);
		// root1 = (1*1 + 3*0.5) / 4 = 0.625; overall = (0.625 + 1) / 2 = 0.8125 → 81.3%
		assert.equal(m.progress, 0.8125);
		assert.equal(m.percent, 81.3);
		assert.equal(m.nodes["c2"]!.percent, 50);
	});
});

describe("measureTree: leaves, holds and caps", () => {
	it("uses completed steps over total steps for leaves, and nothing without steps", () => {
		const m = measure([task("a", { steps: steps(2, 4), stage: "in_progress" }), task("b", { stage: "in_progress" })]);
		assert.equal(m.progress, 0.25);
		assert.equal(m.percent, 25);
		assert.equal(m.nodes["a"]!.percent, 50);
		assert.equal(m.nodes["b"]!.percent, 0);
	});

	it("preserves earned progress when paused or blocked", () => {
		const steps2 = steps(1, 2);
		const normal = measure([task("a", { steps: steps2, stage: "in_progress" })]);
		const paused = measure([task("a", { steps: steps2, stage: "in_progress", execution: "paused" })]);
		const blocked = measure([
			task("a", { steps: steps2, stage: "in_progress", execution: "blocked", blockReason: "waiting" }),
		]);
		assert.equal(normal.percent, 50);
		assert.equal(paused.percent, 50);
		assert.equal(blocked.percent, 50);
		assert.equal(paused.segments.paused, 0.5);
		assert.equal(blocked.segments.blocked, 0.5);
	});

	it("caps unfinished display values below 100%", () => {
		const allSteps = measure([task("a", { steps: steps(3, 3), stage: "in_progress" })]);
		assert.equal(allSteps.progress, 1);
		assert.equal(allSteps.percent, 99.9);
		const parentAllDone = measure([
			task("a", { stage: "in_progress" }),
			task("a1", { parentId: "a" as Task["id"], stage: "done" }),
			task("a2", { parentId: "a" as Task["id"], stage: "done" }),
		]);
		assert.equal(parentAllDone.percent, 99.9);
		assert.equal(parentAllDone.nodes["a"]!.percent, 99.9);
		const done = measure([task("a", { steps: steps(3, 3), stage: "done" })]);
		assert.equal(done.percent, 100);
		assert.equal(done.nodes["a"]!.percent, 100);
	});

	it("counts only top-level tasks as done, not descendants", () => {
		const m = measure([
			task("a", { stage: "in_progress" }),
			task("a1", { parentId: "a" as Task["id"], stage: "done" }),
			task("a2", { parentId: "a" as Task["id"], stage: "done" }),
			task("b", { stage: "done" }),
		]);
		assert.equal(m.completed, 1);
		assert.equal(m.total, 2);
	});

	it("excludes archived nodes and their subtrees from progress, count and segments", () => {
		const m = measure([
			task("a", { weight: 3, stage: "done", archived: true }),
			task("a1", { parentId: "a" as Task["id"], stage: "todo" }),
			task("b", { weight: 1, stage: "in_progress" }),
		]);
		assert.equal(m.total, 1);
		assert.equal(m.completed, 0);
		assert.equal(m.percent, 0);
		assert.equal(m.segments.in_progress, 1);
		assert.equal(m.percent, 0);
		const empty = measure([task("x", { archived: true, stage: "in_progress" })]);
		assert.equal(empty.total, 0);
		assert.equal(empty.percent, 0);
	});

	it("sorts siblings by order and reports the node percentages Timeline draws", () => {
		const m = measure([task("a", { order: 20 }), task("b", { order: 10, stage: "done" as TaskStage })]);
		assert.equal(m.percent, 50);
		assert.equal(m.nodes["a"]!.percent, 0);
		assert.equal(m.nodes["b"]!.percent, 100);
	});
});

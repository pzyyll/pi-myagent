// The weighted progress of a task tree: leaves use their steps, parents weigh their children, archived nodes are
// excluded, and unfinished values show below 100%. Pure: the same tree always measures the same.

import type { Task, TaskTree } from "../contract.ts";
import { indexTasks, STAGES, type TaskId, type TaskStage, weightOf } from "./task.ts";

/** Weighted shares of the whole tree by state: what the header's segmented progress bar draws (each 0–1, summing to 1). */
export type WeightedSegments = {
	readonly done: number;
	readonly todo: number;
	readonly in_progress: number;
	readonly review: number;
	readonly paused: number;
	readonly blocked: number;
};

/** One task's measure: its exact progress (0–1) and the percentage shown (capped below 100% while unfinished). */
export type NodeMeasure = {
	readonly progress: number;
	readonly percent: number;
};

/** A tree's measure: overall weighted progress, the top-level count, the weighted segments and each node's measure. */
export type TreeMeasure = {
	readonly progress: number;
	readonly percent: number;
	/** Top-level tasks whose stage is `done`. */
	readonly completed: number;
	/** Top-level tasks (archived ones excluded). */
	readonly total: number;
	readonly segments: WeightedSegments;
	readonly nodes: Readonly<Record<string, NodeMeasure>>;
};

/** The percentage shown for `progress`: 100% only when done, else below 100% (99.9% at most), to one decimal. */
export function displayPercent(progress: number, done: boolean): number {
	if (done) return 100;
	return Math.min(99.9, Math.round(Math.max(0, progress) * 1000) / 10);
}

/** Measures the tree's tasks: see the file's head and the plan's progress rules. */
export function measureTree(tree: Pick<TaskTree, "tasks">): TreeMeasure {
	const byId = indexTasks(tree.tasks);

	// Active: not archived, and no archived ancestor. Archived nodes and their subtrees never count.
	const active = new Set<TaskId>();
	const isActive = (task: Task): boolean => {
		if (active.has(task.id)) return true;
		if (task.archived) return false;
		let current: TaskId | null = task.parentId;
		while (current !== null) {
			const parent = byId.get(current);
			if (parent === undefined || parent.archived) return false;
			current = parent.parentId;
		}
		active.add(task.id);
		return true;
	};

	const activeChildren = new Map<TaskId, Task[]>();
	for (const task of tree.tasks) {
		if (task.archived || task.parentId === null) continue;
		const parent = byId.get(task.parentId);
		if (parent === undefined || !isActive(parent)) continue;
		const list = activeChildren.get(task.parentId) ?? [];
		list.push(task);
		activeChildren.set(task.parentId, list);
	}
	for (const list of activeChildren.values())
		list.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

	const memo = new Map<TaskId, number>();
	const progressOf = (task: Task, visiting = new Set<TaskId>()): number => {
		const known = memo.get(task.id);
		if (known !== undefined) return known;
		let progress: number;
		if (task.stage === "done") {
			progress = 1;
		} else {
			const children = activeChildren.get(task.id) ?? [];
			if (children.length > 0) {
				// Guard against an unvalidated cycle handed in by a caller that skipped indexTasks.
				if (visiting.has(task.id)) return 0;
				visiting.add(task.id);
				let weighted = 0;
				let total = 0;
				for (const child of children) {
					const weight = weightOf(child);
					weighted += weight * progressOf(child, visiting);
					total += weight;
				}
				visiting.delete(task.id);
				progress = total === 0 ? 0 : weighted / total;
			} else if (task.steps.length > 0) {
				progress = task.steps.filter((step) => step.done).length / task.steps.length;
			} else {
				progress = 0;
			}
		}
		memo.set(task.id, progress);
		return progress;
	};

	const nodes: Record<string, NodeMeasure> = {};
	for (const task of tree.tasks) {
		if (!isActive(task)) {
			// An archived node still has a measure of its own for a detail view, but never enters a parent's.
			const progress =
				task.stage === "done"
					? 1
					: task.steps.length > 0
						? task.steps.filter((s) => s.done).length / task.steps.length
						: 0;
			nodes[task.id] = { progress, percent: displayPercent(progress, task.stage === "done") };
			continue;
		}
		const progress = progressOf(task);
		nodes[task.id] = { progress, percent: displayPercent(progress, task.stage === "done") };
	}

	const roots = tree.tasks
		.filter((task) => task.parentId === null && isActive(task))
		.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

	const segments: Record<keyof WeightedSegments, number> = {
		done: 0,
		todo: 0,
		in_progress: 0,
		review: 0,
		paused: 0,
		blocked: 0,
	};
	let totalWeight = 0;
	let weightedProgress = 0;
	let completed = 0;
	for (const root of roots) {
		const weight = weightOf(root);
		const progress = progressOf(root);
		totalWeight += weight;
		weightedProgress += weight * progress;
		if (root.stage === "done") completed += 1;
		segments.done += weight * progress;
		const remainder = weight * (1 - progress);
		if (remainder > 0) {
			if (root.execution === "blocked") segments.blocked += remainder;
			else if (root.execution === "paused") segments.paused += remainder;
			else segments[root.stage as Exclude<TaskStage, "done">] += remainder;
		}
	}

	const total = roots.length;
	if (totalWeight === 0) {
		return {
			progress: 0,
			percent: 0,
			completed: 0,
			total: 0,
			segments: { done: 0, todo: 0, in_progress: 0, review: 0, paused: 0, blocked: 0 },
			nodes,
		};
	}
	const progress = weightedProgress / totalWeight;
	const allDone = total > 0 && completed === total;
	const shares = Object.fromEntries(STAGES.map((stage) => [stage, segments[stage] / totalWeight])) as Record<
		string,
		number
	>;
	return {
		progress,
		percent: allDone ? 100 : displayPercent(progress, false),
		completed,
		total,
		segments: {
			done: segments.done / totalWeight,
			todo: shares.todo ?? 0,
			in_progress: shares.in_progress ?? 0,
			review: shares.review ?? 0,
			paused: segments.paused / totalWeight,
			blocked: segments.blocked / totalWeight,
		},
		nodes,
	};
}

/** The active weighted work: any non-archived task in progress and not paused or blocked. */
export function hasActiveWork(tasks: readonly Task[]): boolean {
	return tasks.some((task) => !task.archived && task.stage === "in_progress" && task.execution === "normal");
}

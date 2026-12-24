// The watchdog's monitor: follows each conversation's live state, accounts for active code-mode script time without
// charging waits or time with unfinished nested calls, and cancels one task through Durable's host-issued task ID.
// Observation callbacks only record and queue; cancellation runs later, outside them.

import {
	type Context,
	reportError,
	untilAborted,
	type RegistryValue,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { ConversationId, NestedToolSlot, TaskId, ToolSlot } from "@earendil-works/pi-roam/v1/worker";
import {
	type ConversationView,
	LiveDoc,
	type LiveState,
	type Observation,
	type WatchCall,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	WATCHDOG_ACTIVE_TIME,
	WATCHDOG_CANCEL_UNCONFIRMED,
	WATCHDOG_REPEATED_ERROR,
	type WatchdogPolicy,
} from "./policy.ts";
import { evaluateProgress, type ProgressState } from "./progress.ts";

/** One code-mode call's charged active time. */
export type ScriptCharge = {
	readonly taskId: string;
	/** Active milliseconds charged so far. */
	readonly chargedMs: number;
	/** When the current active interval began, or `undefined` while the call is not active. */
	readonly activeSinceMs: number | undefined;
};

/** Charged active time of the live code-mode calls of one conversation, by host-issued task ID. */
export type ScriptAccounting = Readonly<Record<string, ScriptCharge>>;

/** Which code-mode calls are present and which are active in one live snapshot. */
export type ActiveScripts = {
	/** Task IDs of every code-mode slot still listed in `tools`. */
	readonly present: readonly string[];
	/** Task IDs of code-mode slots that are running with no unfinished nested call. */
	readonly active: readonly string[];
};

/** A code-mode call whose charged active time reached the budget while it was active. */
export type ScriptInterrupt = { readonly taskId: string; readonly elapsedMs: number };

/**
 * Charges active time from the previous accounting to `monotonicMs`, drops calls no longer present, and reports the
 * active calls that reached `budgetMs`. A call absent from `present` is finished and never interrupted, also when the
 * budget is reached at that same evaluation. A call that is present but not active keeps what it spent and may resume.
 */
export function accountScriptTime(
	previous: ScriptAccounting | undefined,
	now: ActiveScripts,
	monotonicMs: number,
	budgetMs: number,
): { readonly state: ScriptAccounting; readonly interrupts: readonly ScriptInterrupt[] } {
	const present = new Set(now.present);
	const active = new Set(now.active);
	const state: Record<string, ScriptCharge> = {};
	const interrupts: ScriptInterrupt[] = [];
	for (const [taskId, before] of Object.entries(previous ?? {})) {
		if (!present.has(taskId)) continue;
		let chargedMs = before.chargedMs;
		if (before.activeSinceMs !== undefined) {
			chargedMs += Math.max(0, monotonicMs - before.activeSinceMs);
		}
		const activeSinceMs = active.has(taskId) ? monotonicMs : undefined;
		const after: ScriptCharge = { taskId, chargedMs, activeSinceMs };
		state[taskId] = after;
		if (activeSinceMs !== undefined && chargedMs >= budgetMs) interrupts.push({ taskId, elapsedMs: chargedMs });
	}
	for (const taskId of present) {
		if (previous !== undefined && Object.hasOwn(previous, taskId)) continue;
		const activeSinceMs = active.has(taskId) ? monotonicMs : undefined;
		const after: ScriptCharge = { taskId, chargedMs: 0, activeSinceMs };
		state[taskId] = after;
		if (activeSinceMs !== undefined && budgetMs <= 0) interrupts.push({ taskId, elapsedMs: 0 });
	}
	return { state, interrupts };
}

/** A cancellation the monitor marked on one task, kept until its terminal result or teardown. */
export type CancelMark = {
	readonly conversationId: ConversationId;
	readonly taskId: TaskId;
	/** The watchdog's fixed reason code. */
	readonly code: string;
	/** The watchdog-measured elapsed milliseconds put in the diagnosis. */
	readonly elapsedMs: number;
};

type BashWatch = {
	readonly startedAt: number;
	state: ProgressState | undefined;
};

type WatchedConversation = {
	readonly key: string;
	readonly conversationId: ConversationId;
	observation: Observation<ConversationView>;
	live: LiveState | undefined;
	scripts: ScriptAccounting;
	bash: Map<string, BashWatch>;
};

/** What the monitor needs of one live session harness. */
export type MonitorOptions = {
	readonly policy: WatchdogPolicy;
	/** Monotonic milliseconds; `performance.now` unless a test passes another clock. */
	readonly now?: () => number;
	/** Reports a cancellation that could not be confirmed; fixed text only. */
	readonly report?: (what: string, error: unknown) => void;
	/** Called when one conversation's observation ends or detaches. */
	readonly onDetach?: (conversationKey: string) => void;
	/** Called when the harness changes or the monitor closes (all observations detach). */
	readonly onReset?: () => void;
};

/** Follows live calls and cancels the one task the watchdog decides to interrupt. */
export class CallMonitor {
	readonly #policy: WatchdogPolicy;
	readonly #now: () => number;
	readonly #report: (what: string, error: unknown) => void;
	readonly #onDetach: ((conversationKey: string) => void) | undefined;
	readonly #onReset: (() => void) | undefined;
	#context: Context | undefined;
	#opened: RegistryValue<OpenHarness | undefined> | undefined;
	#harness: OpenHarness | undefined;
	#timer: ReturnType<typeof setInterval> | undefined;
	readonly #watched = new Map<string, WatchedConversation>();
	readonly #attaching = new Map<string, Promise<void>>();
	readonly #scheduled = new Set<string>();
	readonly #marks = new Map<string, CancelMark>();
	#closed = false;

	constructor(options: MonitorOptions) {
		this.#policy = options.policy;
		this.#now = options.now ?? (() => performance.now());
		this.#report = options.report ?? ((what, error) => reportError(what, error, this.#context ?? undefined));
		this.#onDetach = options.onDetach;
		this.#onReset = options.onReset;
	}

	/**
	 * Runs for the live object: follows the session harness registry and ticks until `context` aborts, then releases
	 * its observers and timer.
	 */
	async run(opened: RegistryValue<OpenHarness | undefined>, context: Context): Promise<void> {
		this.#context = context;
		this.#opened = opened;
		this.#timer = setInterval(() => this.#tick(), this.#policy.tickMs);
		this.#timer.unref?.();
		let watch: { stop(): Promise<unknown> } | undefined;
		try {
			const harnesses = await opened.watch(context);
			watch = harnesses;
			harnesses.start(async () => {
				this.#attachHarness(opened.value);
			});
			this.#attachHarness(opened.value);
			await untilAborted(context);
		} finally {
			if (watch !== undefined) await watch.stop().catch(() => {});
			this.close();
		}
	}

	/** Whether the monitor is closed (its live object ended). */
	get closed(): boolean {
		return this.#closed;
	}

	/** The cancellation mark of a task, for `afterTool` to correlate with its actual abort diagnostic. */
	markFor(conversationId: ConversationId, taskId: TaskId): CancelMark | undefined {
		return this.#marks.get(`${conversationId}:${String(taskId)}`);
	}

	/**
	 * Attaches the monitor's observer to `conversationId` once while the harness is open. Other calls for the same
	 * conversation await the same attachment. The attachment context governs only attaching.
	 */
	ensureObserved(conversationId: ConversationId, context: Context): Promise<void> {
		if (this.#closed) return Promise.resolve();
		const harness = this.#harness ?? this.#opened?.value;
		if (harness === undefined || harness.closing) return Promise.resolve();
		const key = String(conversationId);
		if (this.#watched.has(key)) return Promise.resolve();
		const pending = this.#attaching.get(key);
		if (pending !== undefined) return pending;
		const attaching = this.#observe(harness, conversationId, context).finally(() => {
			if (this.#attaching.get(key) === attaching) this.#attaching.delete(key);
		});
		this.#attaching.set(key, attaching);
		return attaching;
	}

	/** Releases every observer and timer and forgets all transient state. */
	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		if (this.#timer !== undefined) {
			clearInterval(this.#timer);
			this.#timer = undefined;
		}
		for (const watched of this.#watched.values()) {
			try {
				watched.observation.detach();
			} catch {
				// Detaching is best effort during teardown.
			}
		}
		this.#watched.clear();
		this.#attaching.clear();
		this.#scheduled.clear();
		this.#marks.clear();
		this.#harness = undefined;
		this.#opened = undefined;
		this.#context = undefined;
		this.#onReset?.();
	}

	#attachHarness(next: OpenHarness | undefined): void {
		if (this.#closed || next === this.#harness) return;
		for (const watched of this.#watched.values()) {
			try {
				watched.observation.detach();
			} catch {
				// The old harness is closing.
			}
		}
		this.#watched.clear();
		this.#attaching.clear();
		this.#scheduled.clear();
		this.#marks.clear();
		this.#harness = next;
		this.#onReset?.();
	}

	async #observe(harness: OpenHarness, conversationId: ConversationId, attachContext: Context): Promise<void> {
		const key = String(conversationId);
		let detached = false;
		let advanced = false;
		const held: { watched?: WatchedConversation } = {};
		const advance = (call: WatchCall<ConversationView>) => {
			if (call.kind !== "value" || detached || held.watched === undefined) return;
			advanced = true;
			this.#record(held.watched, call.value);
		};
		const observation = await harness.durable.observeConversation(
			conversationId,
			{
				advance,
				end: () => {
					detached = true;
					if (held.watched !== undefined && this.#watched.get(key) === held.watched) this.#forget(key);
				},
			},
			attachContext,
		);
		if (detached || this.#closed || this.#harness !== harness) {
			observation.detach();
			return;
		}
		const watched: WatchedConversation = {
			key,
			conversationId,
			observation,
			live: undefined,
			scripts: {},
			bash: new Map(),
		};
		held.watched = watched;
		this.#watched.set(key, watched);
		if (!advanced) {
			const live = observation.value.docs[LiveDoc.definition.kind] as LiveState | undefined;
			watched.live = live;
			this.#evaluate(watched);
		}
	}

	#forget(key: string): void {
		const watched = this.#watched.get(key);
		if (watched === undefined) return;
		this.#watched.delete(key);
		try {
			watched.observation.detach();
		} catch {
			// Already detached.
		}
		for (const scheduled of this.#scheduled) {
			if (scheduled.startsWith(`${key}:`)) this.#scheduled.delete(scheduled);
		}
		for (const marked of this.#marks.keys()) {
			if (marked.startsWith(`${key}:`)) this.#marks.delete(marked);
		}
		this.#onDetach?.(key);
	}

	#record(watched: WatchedConversation, view: ConversationView): void {
		watched.live = view.docs[LiveDoc.definition.kind] as LiveState | undefined;
		this.#evaluate(watched);
	}

	#tick(): void {
		if (this.#closed) return;
		for (const watched of this.#watched.values()) this.#evaluate(watched);
	}

	/** Reads the latest snapshot; records charges and queues cancellations outside this call. */
	#evaluate(watched: WatchedConversation): void {
		if (this.#closed) return;
		const tools = watched.live?.tools ?? [];
		const nested = watched.live?.nestedTools ?? [];
		const busyParents = new Set<string>();
		for (const child of nested) {
			if (child.status !== "done") busyParents.add(String(child.parentTaskId));
		}
		const present: string[] = [];
		const active: string[] = [];
		for (const slot of tools) {
			if (slot.name !== "codemode" || slot.taskId === undefined) continue;
			const id = String(slot.taskId);
			present.push(id);
			if (slot.status === "running" && !busyParents.has(id)) active.push(id);
		}
		const now = this.#now();
		const accounted = accountScriptTime(watched.scripts, { present, active }, now, this.#policy.scriptActiveMs);
		watched.scripts = accounted.state;
		const tasks = new Map<string, TaskId>();
		for (const slot of tools) {
			if (slot.name === "codemode" && slot.taskId !== undefined) tasks.set(String(slot.taskId), slot.taskId);
		}
		for (const interrupt of accounted.interrupts) {
			const taskId = tasks.get(interrupt.taskId);
			if (taskId !== undefined) {
				this.#schedule(watched, taskId, WATCHDOG_ACTIVE_TIME, interrupt.elapsedMs, "codemode");
			}
		}
		this.#evaluateBash(watched, tools, nested, now);
	}

	/** Routes each running Bash slot, model-issued or nested, through the progress detector. */
	#evaluateBash(
		watched: WatchedConversation,
		tools: readonly ToolSlot[],
		nested: readonly NestedToolSlot[],
		now: number,
	): void {
		const running = new Map<string, { readonly slot: ToolSlot | NestedToolSlot; readonly taskId: TaskId }>();
		for (const slot of tools) {
			if (slot.name === "bash" && slot.taskId !== undefined && slot.status === "running") {
				running.set(String(slot.taskId), { slot, taskId: slot.taskId });
			}
		}
		for (const slot of nested) {
			if (slot.name === "bash" && slot.status === "running") {
				running.set(String(slot.taskId), { slot, taskId: slot.taskId });
			}
		}
		for (const id of watched.bash.keys()) {
			if (!running.has(id)) watched.bash.delete(id);
		}
		for (const [id, { slot, taskId }] of running) {
			let entry = watched.bash.get(id);
			if (entry === undefined) {
				entry = { startedAt: now, state: undefined };
				watched.bash.set(id, entry);
			}
			const sample = {
				elapsedMs: now - entry.startedAt,
				output: slot.output ?? "",
				droppedBytes: slot.droppedBytes ?? 0,
				droppedLines: slot.droppedLines ?? 0,
			};
			const result = evaluateProgress(entry.state, sample, this.#policy.progress);
			entry.state = result.state;
			if (result.decision === "interrupt") {
				this.#schedule(watched, taskId, WATCHDOG_REPEATED_ERROR, sample.elapsedMs, "bash");
			}
		}
	}

	#schedule(watched: WatchedConversation, taskId: TaskId, code: string, elapsedMs: number, name: string): void {
		const key = `${watched.key}:${String(taskId)}`;
		if (this.#closed || this.#scheduled.has(key) || this.#marks.has(key)) return;
		this.#scheduled.add(key);
		queueMicrotask(() => {
			void this.#cancel(key, watched.key, watched.conversationId, taskId, code, elapsedMs, name);
		});
	}

	/** Runs outside the observation callback: rechecks the latest slot, owner and status, then aborts once. */
	async #cancel(
		key: string,
		watchedKey: string,
		conversationId: ConversationId,
		taskId: TaskId,
		code: string,
		elapsedMs: number,
		name: string,
	): Promise<void> {
		const harness = this.#harness;
		const context = this.#context;
		if (this.#closed || harness === undefined || context === undefined) {
			this.#scheduled.delete(key);
			return;
		}
		const watched = this.#watched.get(watchedKey);
		const live = watched?.live;
		const slot =
			live?.tools?.find((candidate) => candidate.taskId === taskId) ??
			live?.nestedTools?.find((candidate) => candidate.taskId === taskId);
		if (watched === undefined || slot === undefined || slot.name !== name || slot.status !== "running") {
			this.#scheduled.delete(key);
			return;
		}
		try {
			const record = await harness.durable.getTask(taskId, context);
			if (
				record === undefined ||
				record.conversationId !== conversationId ||
				record.state.status !== "running" ||
				this.#closed ||
				this.#harness !== harness
			) {
				this.#scheduled.delete(key);
				return;
			}
			const mark: CancelMark = { conversationId, taskId, code, elapsedMs };
			this.#marks.set(key, mark);
			const outcome = await harness.durable.abortTask(taskId, context);
			if (outcome === "terminal") {
				this.#marks.delete(key);
				this.#scheduled.delete(key);
				return;
			}
			const settled = await this.#confirm(harness, watchedKey, taskId, context);
			if (settled !== "unconfirmed" && !this.#closed) {
				this.#marks.delete(key);
				this.#scheduled.delete(key);
			}
		} catch {
			const tearingDown =
				this.#closed ||
				this.#context?.abortSignal?.aborted === true ||
				this.#harness?.closing === true ||
				!this.#watched.has(watchedKey);
			if (!tearingDown) {
				this.#report(
					`watchdog: ${WATCHDOG_CANCEL_UNCONFIRMED}`,
					new Error("A watchdog cancellation failed or was not confirmed."),
				);
			}
		}
	}

	async #confirm(
		harness: OpenHarness,
		watchedKey: string,
		taskId: TaskId,
		context: Context,
	): Promise<"confirmed" | "unconfirmed" | "abandoned"> {
		const timeout = AbortSignal.timeout(this.#policy.cancelConfirmMs);
		const signal = context.abortSignal === undefined ? timeout : AbortSignal.any([context.abortSignal, timeout]);
		try {
			await harness.durable.waitForTask(taskId, withAbortSignal(signal, context));
			return "confirmed";
		} catch {
			if (this.#closed || context.abortSignal?.aborted === true || !this.#watched.has(watchedKey)) {
				return "abandoned";
			}
			this.#report(
				`watchdog: ${WATCHDOG_CANCEL_UNCONFIRMED}`,
				new Error("A watchdog cancellation was not confirmed within its bound."),
			);
			return "unconfirmed";
		}
	}
}

import type { FetchFailure, FetchResult } from "./request.ts";

type Sample = { result: FetchResult; readAt: number };
type Scope = { key: string; revision: string };
type Read = (signal: AbortSignal) => Promise<FetchResult>;

const FRESH_MS = 120_000;

type Pending = { controller: AbortController; task: Promise<Sample>; callers: number };
type Entry = { revision: string; saved?: Sample; pending?: Pending };

function transient(failure: FetchFailure): boolean {
	if (failure.kind === "http") return failure.status === 408 || failure.status === 429 || failure.status >= 500;
	return failure.kind === "timeout" || failure.kind === "transport";
}

function cancelled(): Sample {
	return { result: { ok: false, failure: { kind: "cancelled" } }, readAt: Date.now() };
}

export class UsageCache {
	readonly #entries = new Map<string, Entry>();

	invalidate(key: string): void {
		const entry = this.#entries.get(key);
		this.#entries.delete(key);
		entry?.pending?.controller.abort();
	}

	async loadUsage({ key, revision }: Scope, refresh: boolean, signal: AbortSignal, read: Read): Promise<Sample> {
		if (signal.aborted) return cancelled();
		let entry = this.#entries.get(key);
		if (entry?.revision !== revision) {
			this.invalidate(key);
			entry = { revision };
			this.#entries.set(key, entry);
		}
		if (!entry.pending) {
			if (!refresh && entry.saved && Date.now() - entry.saved.readAt < FRESH_MS) return entry.saved;
			const controller = new AbortController();
			const task = this.#fetch(entry, controller.signal, read);
			entry.pending = { controller, task, callers: 0 };
		}

		const pending = entry.pending;
		pending.callers++;
		const stop = AbortSignal.any([signal, pending.controller.signal]);
		const abort = Promise.withResolvers<Sample>();
		const onAbort = () => {
			abort.resolve(cancelled());
			if (--pending.callers === 0 && entry.pending === pending) {
				delete entry.pending;
				pending.controller.abort();
			}
		};
		stop.addEventListener("abort", onAbort, { once: true });
		try {
			const sample = await Promise.race([pending.task, abort.promise]);
			return stop.aborted || this.#entries.get(key) !== entry ? cancelled() : sample;
		} finally {
			stop.removeEventListener("abort", onAbort);
		}
	}

	async #fetch(entry: Entry, signal: AbortSignal, read: Read): Promise<Sample> {
		try {
			const result = await read(signal);
			if (signal.aborted) return cancelled();
			const sample = { result, readAt: Date.now() };
			if (result.ok) entry.saved = sample;
			else if (entry.saved && transient(result.failure)) return entry.saved;
			else if (result.failure.kind !== "cancelled") delete entry.saved;
			return sample;
		} finally {
			if (!signal.aborted) delete entry.pending;
		}
	}
}

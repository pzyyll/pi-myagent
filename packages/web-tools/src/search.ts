// Common Web Tools search batch: one request per distinct query, first failure aborts siblings, merged and bounded.
import type { ToolCall } from "./call.ts";
import { type FetchLike, type SearchOptions, searchWeb } from "./deepseek.ts";
import { boundSearchSources, mergeSources, type SearchOutput } from "./output.ts";

export interface SearchBatchOptions {
	readonly endpoint: string;
	readonly apiKey: string;
	readonly fetch: FetchLike;
	readonly call: ToolCall;
	readonly queries: readonly string[];
	readonly options: SearchOptions;
}

export type SearchBatchResult =
	| { readonly ok: true; readonly output: SearchOutput }
	| { readonly ok: false; readonly error: string };

export async function runSearchBatch(input: SearchBatchOptions): Promise<SearchBatchResult> {
	if (input.call.signal.aborted) {
		return { ok: false, error: input.call.describeFailure(input.call.signal.reason) };
	}
	const batch = new AbortController();
	const requestSignal = AbortSignal.any([input.call.signal, batch.signal]);
	const distinct = Array.from(new Set(input.queries));
	let firstFailure: string | undefined;

	const settled = await Promise.allSettled(
		distinct.map(async (query) => {
			try {
				return await searchWeb({
					endpoint: input.endpoint,
					apiKey: input.apiKey,
					fetch: input.fetch,
					signal: requestSignal,
					query,
					...input.options,
				});
			} catch (error) {
				if (firstFailure === undefined) {
					firstFailure = input.call.describeFailure(error);
					batch.abort();
				}
				throw error;
			}
		}),
	);
	if (firstFailure !== undefined) return { ok: false, error: firstFailure };

	const resultSets = settled.map((result) => (result.status === "fulfilled" ? result.value : []));
	const merged = mergeSources(resultSets, input.options.count);
	const bounded = boundSearchSources(merged.sources, merged.hasMore);
	return { ok: true, output: bounded.output };
}

// One request path for the fixed billing endpoints.
// Transient transport failures retry. HTTP responses and bad payloads do not.
// Redirects are not followed. The caller signal aborts the attempt and any wait.

import { setTimeout as sleep } from "node:timers/promises";
import { codexHeaders, CODEX_USAGE_URL, parseCodex } from "./channels/codex.ts";
import { goHeaders, GO_USAGE_URL, parseGo } from "./channels/go.ts";
import { grokHeaders, GROK_BILLING_URL, parseGrok } from "./channels/grok.ts";
import { deepseekHeaders, DEEPSEEK_BALANCE_URL, parseDeepseek } from "./channels/deepseek.ts";
import type { ParsedUsage, UsageChannelId } from "./snapshot.ts";

export type { UsageChannelId } from "./snapshot.ts";

/** The credential `authorize` returns. This module reads it and does not pass it back. */
export type ChannelAuth = {
	readonly auth?: {
		readonly apiKey?: string;
		readonly headers?: Readonly<Record<string, string | null>>;
	};
	readonly env?: Readonly<Record<string, string | undefined>>;
};

export type FetchFailure =
	| { readonly kind: "cancelled" }
	| { readonly kind: "timeout" }
	| { readonly kind: "malformed" }
	| { readonly kind: "http"; readonly status: number }
	| { readonly kind: "transport" }
	| { readonly kind: "missing-auth" };

export type FetchResult =
	| { readonly ok: true; readonly usage: ParsedUsage }
	| { readonly ok: false; readonly failure: FetchFailure };

/** Test seams. Production uses global fetch, a 12s attempt and real delays. */
export type FetchHooks = {
	readonly fetch?: typeof fetch;
	readonly timeoutMs?: number;
	readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
	readonly now?: number;
};

const RETRY_DELAYS_MS = [8_000, 16_000] as const;
const ATTEMPT_TIMEOUT_MS = 12_000;

type Channel = {
	readonly url: string;
	readonly headers: (auth: ChannelAuth) => { readonly headers: Record<string, string> } | { readonly missing: true };
	readonly parse: (body: unknown, now: number) => ParsedUsage | undefined;
};

const CHANNELS: Record<UsageChannelId, Channel> = {
	codex: { url: CODEX_USAGE_URL, headers: codexHeaders, parse: parseCodex },
	go: { url: GO_USAGE_URL, headers: goHeaders, parse: parseGo },
	grok: { url: GROK_BILLING_URL, headers: grokHeaders, parse: parseGrok },
	deepseek: { url: DEEPSEEK_BALANCE_URL, headers: deepseekHeaders, parse: parseDeepseek },
};

/** The provider type strings this plugin knows how to bill. Anything else is unsupported. */
export function channelOf(providerType: string): UsageChannelId | undefined {
	if (providerType === "openai-codex") return "codex";
	if (providerType === "opencode-go") return "go";
	if (providerType === "xai-supergrok") return "grok";
	if (providerType === "deepseek") return "deepseek";
	return undefined;
}

/**
 * Read one channel. `auth` is the provider's credential, never a value from the page.
 * A missing token makes no request.
 */
export async function fetchUsage(
	channel: UsageChannelId,
	auth: ChannelAuth,
	signal: AbortSignal,
	hooks?: FetchHooks,
): Promise<FetchResult> {
	const spec = CHANNELS[channel];
	const prepared = spec.headers(auth);
	if ("missing" in prepared) return fail({ kind: "missing-auth" });
	const fetchImpl = hooks?.fetch ?? fetch;
	const timeoutMs = hooks?.timeoutMs ?? ATTEMPT_TIMEOUT_MS;
	const wait = hooks?.wait ?? ((ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }));
	for (let attempt = 0; ; attempt++) {
		if (signal.aborted) return fail({ kind: "cancelled" });
		const timeout = AbortSignal.timeout(timeoutMs);
		const request = AbortSignal.any([signal, timeout]);
		try {
			const response = await fetchImpl(spec.url, {
				method: "GET",
				headers: prepared.headers,
				redirect: "manual",
				credentials: "omit",
				cache: "no-store",
				signal: request,
			});
			if (!response.ok) {
				await response.body?.cancel().catch(() => {});
				return fail({ kind: "http", status: response.status });
			}
			const body: unknown = await response.json();
			request.throwIfAborted();
			const usage = spec.parse(body, hooks?.now ?? Date.now());
			return usage ? { ok: true, usage } : fail({ kind: "malformed" });
		} catch (error) {
			if (signal.aborted) return fail({ kind: "cancelled" });
			if (error instanceof SyntaxError) return fail({ kind: "malformed" });
			const delay = RETRY_DELAYS_MS[attempt];
			if (delay === undefined || (!timeout.aborted && !(error instanceof TypeError)))
				return fail({ kind: timeout.aborted ? "timeout" : "transport" });
			try {
				await wait(delay, signal);
			} catch {
				return fail({ kind: "cancelled" });
			}
		}
	}
}

function fail(failure: FetchFailure): FetchResult {
	return { ok: false, failure };
}

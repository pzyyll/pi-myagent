// Independent Event Center consumer adapter for Kanban through the published Event Center Pi Roam provider.
// The provider owns global connection settings, Vault and the plugin consumer. Kanban only receives authorized
// events and acknowledges after its own durable board commit.

import type { Ctx, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { EventCenterProvider } from "@pzyyll/event-center-pi-roam-provider/contract.server";
import { kanbanPlugin } from "../plugin.ts";
import type { IngestResult } from "../ingest.server.ts";
import { EventCenterAvailability } from "./event-center-availability.contract.server.ts";

export const EVENT_CENTER_CONSUMER_ID = "myroam.kanban.consumer";
export const EVENT_CENTER_EVENT_TYPES = [
	"github.issue.opened",
	"github.pull_request.opened",
	"github.pull_request.ready_for_review",
	"github.pull_request.review_requested",
] as const;

const GITHUB_OBJECT_TYPES: Readonly<Record<string, "issue" | "pr">> = {
	"github.issue.opened": "issue",
	"github.pull_request.opened": "pr",
	"github.pull_request.ready_for_review": "pr",
	"github.pull_request.review_requested": "pr",
};

export type EventCenterDeliveryOutcome = {
	readonly acked: boolean;
	readonly status?: IngestResult["status"];
	readonly cardId?: string;
	readonly error?: string;
};

export type EventCenterConsumer = {
	readonly consumerId: string;
	handle(raw: unknown, ack: () => Promise<void>): Promise<EventCenterDeliveryOutcome>;
};

/**
 * Wraps an atomic server `commit` callback so Event Center delivery is acknowledged strictly AFTER persistence
 * commits. Commit failures never ACK, allowing the upstream source to retry safely.
 */
export function createEventCenterConsumer(options: {
	readonly consumerId?: string;
	readonly commit: (raw: unknown) => Promise<Pick<IngestResult, "status" | "cardId" | "acked">>;
}): EventCenterConsumer {
	const consumerId = options.consumerId ?? EVENT_CENTER_CONSUMER_ID;
	return {
		consumerId,
		async handle(raw, ack) {
			try {
				const result = await options.commit(raw);
				if (!result.acked) {
					return { acked: false, status: result.status, cardId: result.cardId };
				}
				await ack();
				return { acked: true, status: result.status, cardId: result.cardId };
			} catch (error) {
				return {
					acked: false,
					error: error instanceof Error ? error.message : String(error),
				};
			}
		},
	};
}

export type EventCenterDeliveryEvent = {
	readonly id: string;
	readonly source_id: string;
	readonly external_id: string;
	readonly type: string;
	readonly subject?: string;
	readonly payload: unknown;
	readonly occurred_at: string;
	readonly received_at: string;
};

export type EventCenterClaimedItem = {
	readonly deliveryId: string;
	readonly leaseToken: string;
	readonly leaseExpiresAt: string;
	readonly event: EventCenterDeliveryEvent;
};

type ProviderPort = {
	subscribe(input: { readonly sourceId: string; readonly filter?: { readonly types?: string[] } }): Promise<unknown>;
	claim(input: {
		readonly limit?: number;
		readonly waitSeconds?: number;
	}): Promise<{ readonly items: readonly EventCenterClaimedItem[] }>;
	ack(input: { readonly deliveryId: string; readonly leaseToken: string }): Promise<unknown>;
	nack(input: { readonly deliveryId: string; readonly leaseToken: string; readonly error?: string }): Promise<unknown>;
};

/** Resolves the optional provider on the server root. Operation errors propagate; absent provider returns undefined. */
export async function withKanbanEventCenterProvider<T>(
	root: Ctx<PiRoamPrincipal>,
	work: (provider: ProviderPort) => Promise<T>,
): Promise<T | undefined> {
	let ref: Awaited<ReturnType<Ctx<PiRoamPrincipal>["get"]>> | undefined;
	try {
		ref = await root.get(EventCenterProvider, { plugin: kanbanPlugin.name }, { readyTimeout: 500 });
	} catch {
		return undefined;
	}
	const reference = ref as unknown as {
		subscribe(input: unknown, ctx: Ctx<PiRoamPrincipal>): Promise<unknown>;
		claim(input: unknown, ctx: Ctx<PiRoamPrincipal>): Promise<{ readonly items: readonly EventCenterClaimedItem[] }>;
		ack(input: unknown, ctx: Ctx<PiRoamPrincipal>): Promise<unknown>;
		nack(input: unknown, ctx: Ctx<PiRoamPrincipal>): Promise<unknown>;
	};
	const provider: ProviderPort = {
		subscribe: (input) => reference.subscribe(input, root),
		claim: (input) => reference.claim(input, root),
		ack: (input) => reference.ack(input, root),
		nack: (input) => reference.nack(input, root),
	};
	try {
		return await work(provider);
	} finally {
		ref.release();
	}
}

/** Resolves the optional local availability signal on the server root. Returns undefined when unavailable. */
export async function waitKanbanEventCenterChange(
	root: Ctx<PiRoamPrincipal>,
	after: string,
): Promise<{ readonly revision: string } | undefined> {
	let ref: Awaited<ReturnType<Ctx<PiRoamPrincipal>["get"]>> | undefined;
	try {
		ref = await root.get(EventCenterAvailability, { plugin: kanbanPlugin.name }, { readyTimeout: 500 });
	} catch {
		return undefined;
	}
	const availability = ref as unknown as {
		waitForChange(input: { readonly after: string }, ctx: Ctx<PiRoamPrincipal>): Promise<{ readonly revision: string }>;
	};
	try {
		return await availability.waitForChange({ after }, root);
	} finally {
		ref.release();
	}
}

/**
 * Converts the trusted Event Center envelope into the Kanban ingest shape. Only recognized normalized GitHub
 * events with a numeric subject and title pass; anything else keeps just IDs and becomes a durable quarantine.
 */
export function toKanbanEventEnvelope(event: EventCenterDeliveryEvent): unknown {
	const sourceInstance =
		typeof event.source_id === "string" && event.source_id.trim() ? event.source_id.slice(0, 120) : "unknown";
	const eventId = typeof event.id === "string" && event.id.trim() ? event.id.slice(0, 160) : "unknown";
	const quarantined = { sourceInstance, eventId };
	const objectType = GITHUB_OBJECT_TYPES[event.type];
	if (objectType === undefined || typeof event.payload !== "object" || event.payload === null) return quarantined;
	const payload = event.payload as Record<string, unknown>;
	const repository = typeof payload.repository === "string" ? payload.repository.trim() : "";
	const title = typeof payload.title === "string" ? payload.title.trim() : "";
	const number = typeof payload.number === "number" ? payload.number : Number.NaN;
	const occurredAt = typeof event.occurred_at === "string" ? Date.parse(event.occurred_at) : Number.NaN;
	if (!repository || !title || !Number.isSafeInteger(number) || number <= 0 || !Number.isFinite(occurredAt)) {
		return quarantined;
	}
	const eventType = event.type.slice(event.type.lastIndexOf(".") + 1);
	const link =
		typeof payload.url === "string" && payload.url.startsWith("https://") ? payload.url.slice(0, 500) : undefined;
	return {
		sourceInstance,
		eventId,
		provider: "github",
		repoId: repository.slice(0, 200),
		objectType,
		objectNumber: String(number),
		eventType,
		occurredAt,
		sourceVersion: eventType,
		title,
		...(link === undefined ? {} : { link }),
		substantive: true,
	};
}

export type EventCenterCommitOutcome = { readonly acked: boolean; readonly reason?: string };
export type EventCenterPollerOptions = {
	readonly signal: AbortSignal;
	readonly getSources: () => Promise<readonly string[]>;
	readonly waitForSourcesChange?: (signal: AbortSignal) => Promise<void>;
	readonly waitForChange?: (
		after: string,
		signal: AbortSignal,
	) => Promise<{ readonly revision: string } | undefined>;
	readonly withProvider: <T>(work: (provider: ProviderPort) => Promise<T>) => Promise<T | undefined>;
	readonly commit: (event: EventCenterDeliveryEvent) => Promise<EventCenterCommitOutcome>;
	readonly retryMs?: number;
	readonly maxRetryMs?: number;
	readonly idleMs?: number;
	readonly claimWaitSeconds?: number;
	readonly limit?: number;
	readonly onError?: (
		code: "provider_unavailable" | "ack_failed" | "nack_failed" | "subscribe_failed" | "claim_failed",
	) => void;
};

async function wait(ms: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted || ms <= 0) return;
	await new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}

function waitForSources(
	waitForSourcesChange: ((signal: AbortSignal) => Promise<void>) | undefined,
	idleMs: number,
	signal: AbortSignal,
): Promise<void> {
	if (waitForSourcesChange) return waitForSourcesChange(signal);
	return wait(idleMs, signal);
}

/**
 * Runs the Event Center consumer loop until cancelled. Uses EventCenterAvailability to wait with zero idle claims,
 * then drains immediately with waitSeconds: 0. Never sends raw payloads or errors in NACK reasons or callbacks.
 */
export async function runEventCenterPoller(options: EventCenterPollerOptions): Promise<void> {
	const retryMs = options.retryMs ?? 1000;
	const maxRetryMs = options.maxRetryMs ?? 30_000;
	const idleMs = options.idleMs ?? 2000;
	const limit = options.limit ?? 10;
	const subscribed = new Set<string>();
	let failures = 0;
	let lastRevision = "";
	const nextDelay = () => Math.min(maxRetryMs, retryMs * 2 ** Math.min(failures, 5));

	while (!options.signal.aborted) {
		let sources: readonly string[];
		try {
			sources = await options.getSources();
		} catch {
			failures++;
			await wait(nextDelay(), options.signal);
			continue;
		}
		if (sources.length === 0) {
			subscribed.clear();
			lastRevision = "";
			failures = 0;
			await waitForSources(options.waitForSourcesChange, idleMs, options.signal);
			continue;
		}
		const sourceSet = new Set(sources);
		for (const id of [...subscribed]) {
			if (!sourceSet.has(id)) subscribed.delete(id);
		}
		let retry = false;
		for (const sourceId of sources) {
			if (subscribed.has(sourceId)) continue;
			try {
				const result = await options.withProvider((provider) =>
					provider.subscribe({ sourceId, filter: { types: [...EVENT_CENTER_EVENT_TYPES] } }),
				);
				if (result === undefined) {
					subscribed.clear();
					failures++;
					options.onError?.("provider_unavailable");
					retry = true;
					break;
				}
				subscribed.add(sourceId);
				failures = 0;
			} catch {
				subscribed.clear();
				failures++;
				options.onError?.("subscribe_failed");
				retry = true;
				break;
			}
		}
		if (retry) {
			await wait(nextDelay(), options.signal);
			continue;
		}

		// Wait for an availability revision before claiming. Source-config changes abort this wait to refresh subscriptions.
		if (options.waitForChange) {
			const waitAc = new AbortController();
			const onStop = () => waitAc.abort();
			if (options.signal.aborted) break;
			options.signal.addEventListener("abort", onStop, { once: true });
			let sourcesChanged = false;
			if (options.waitForSourcesChange) {
				void options.waitForSourcesChange(waitAc.signal).then(() => {
					if (!waitAc.signal.aborted && !options.signal.aborted) {
						sourcesChanged = true;
						waitAc.abort();
					}
				}, () => undefined);
			}
			let next: { readonly revision: string } | undefined;
			try {
				next = await options.waitForChange(lastRevision, waitAc.signal);
			} catch {
				if (options.signal.aborted) {
					options.signal.removeEventListener("abort", onStop);
					break;
				}
				if (sourcesChanged) {
					options.signal.removeEventListener("abort", onStop);
					continue;
				}
				subscribed.clear();
				failures++;
				options.onError?.("provider_unavailable");
				options.signal.removeEventListener("abort", onStop);
				await wait(nextDelay(), options.signal);
				continue;
			} finally {
				options.signal.removeEventListener("abort", onStop);
				waitAc.abort();
			}
			if (options.signal.aborted) break;
			if (sourcesChanged) continue;
			if (next === undefined) {
				subscribed.clear();
				failures++;
				options.onError?.("provider_unavailable");
				await wait(nextDelay(), options.signal);
				continue;
			}
			lastRevision = next.revision;
		}

		// Drain immediately using waitSeconds: 0 while batches are full.
		let ackNeedsRetry = false;
		let drainFailed = false;
		for (;;) {
			if (options.signal.aborted) break;
			let batch: { readonly items: readonly EventCenterClaimedItem[] } | undefined;
			try {
				batch = await options.withProvider((provider) =>
					provider.claim({ limit, waitSeconds: options.waitForChange ? 0 : (options.claimWaitSeconds ?? 0) }),
				);
			} catch {
				subscribed.clear();
				failures++;
				options.onError?.("claim_failed");
				drainFailed = true;
				break;
			}
			if (batch === undefined) {
				subscribed.clear();
				failures++;
				options.onError?.("provider_unavailable");
				drainFailed = true;
				break;
			}
			failures = 0;
			for (const item of batch.items) {
				if (options.signal.aborted) break;
				const lease = { deliveryId: item.deliveryId, leaseToken: item.leaseToken };
				let outcome: EventCenterCommitOutcome;
				try {
					outcome = await options.commit(item.event);
				} catch {
					outcome = { acked: false, reason: "kanban_persist_failed" };
				}
				if (!outcome.acked) {
					if (options.signal.aborted) break;
					const reason =
						outcome.reason === "source_not_authorized" ? "source_not_authorized" : "kanban_persist_failed";
					try {
						const result = await options.withProvider((provider) => provider.nack({ ...lease, error: reason }));
						if (result === undefined) options.onError?.("nack_failed");
					} catch {
						options.onError?.("nack_failed");
					}
					continue;
				}
				try {
					const result = await options.withProvider((provider) => provider.ack(lease));
					if (result === undefined) {
						ackNeedsRetry = true;
						options.onError?.("ack_failed");
						break;
					}
				} catch {
					ackNeedsRetry = true;
					options.onError?.("ack_failed");
					break;
				}
			}
			if (ackNeedsRetry || batch.items.length < limit) break;
		}
		if (drainFailed) {
			await wait(nextDelay(), options.signal);
		} else if (ackNeedsRetry) {
			lastRevision = "";
			failures++;
			await wait(nextDelay(), options.signal);
		}
	}
}

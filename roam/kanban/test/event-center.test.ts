// M2/R05: published Event Center provider mapping, acknowledgement ordering and reconnect behavior.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EpochMs, emptyBoardState } from "../contract.ts";
import { applyIngest } from "../ingest.server.ts";
import {
	EVENT_CENTER_EVENT_TYPES,
	type EventCenterClaimedItem,
	type EventCenterDeliveryEvent,
	type EventCenterPollerOptions,
	runEventCenterPoller,
	toKanbanEventEnvelope,
} from "../integrations/event-center.server.ts";

function event(overrides: Partial<EventCenterDeliveryEvent> = {}): EventCenterDeliveryEvent {
	return {
		id: "event-1",
		source_id: "source-authorized",
		external_id: "delivery-1",
		type: "github.issue.opened",
		payload: {
			repository: "acme/repo",
			number: 42,
			title: "A real issue",
			url: "https://github.com/acme/repo/issues/42",
			action: "opened",
		},
		occurred_at: "2026-12-29T12:00:00Z",
		received_at: "2026-12-29T12:00:01Z",
		...overrides,
	};
}

function item(id = "delivery-1", source = event()): EventCenterClaimedItem {
	return {
		deliveryId: id,
		leaseToken: `lease-${id}`,
		leaseExpiresAt: "2026-12-29T12:01:00Z",
		event: source,
	};
}

describe("Event Center provider integration", () => {
	it("maps only recognized normalized GitHub deliveries and quarantines the rest durably", () => {
		const mapped = toKanbanEventEnvelope(event()) as Record<string, unknown>;
		assert.equal(mapped.provider, "github");
		assert.equal(mapped.repoId, "acme/repo");
		assert.equal(mapped.objectType, "issue");
		assert.equal(mapped.objectNumber, "42");
		assert.equal(mapped.eventType, "opened");
		assert.equal(mapped.sourceVersion, "opened");
		assert.equal(mapped.occurredAt, Date.parse("2026-12-29T12:00:00Z"));
		const issue = applyIngest(emptyBoardState(), mapped, {
			now: 100 as EpochMs,
			actor: "event-center",
			actorKind: "system",
			newId: () => "card-1",
		});
		assert.equal(issue.status, "created");
		assert.equal(issue.acked, true);
		assert.equal(issue.wake, true);

		const unknown = toKanbanEventEnvelope(event({ type: "github.release.published", payload: { title: "v1" } }));
		assert.deepEqual(unknown, { sourceInstance: "source-authorized", eventId: "event-1" });
		const quarantined = applyIngest(emptyBoardState(), unknown, {
			now: 100 as EpochMs,
			actor: "event-center",
			actorKind: "system",
			newId: () => "dead-1",
		});
		assert.equal(quarantined.status, "quarantined");
		assert.equal(quarantined.acked, true);
		assert.equal(quarantined.state.deadLetters[0]?.eventId, "event-1");
	});

	it("submits the provider's fixed GitHub subscription filter before claiming", async () => {
		const controller = new AbortController();
		const actions: string[] = [];
		let claimed = false;
		const lease = item();
		await runEventCenterPoller({
			signal: controller.signal,
			retryMs: 1,
			claimWaitSeconds: 0,
			getSources: async () => ["source-authorized"],
			withProvider: async (work) =>
				work({
					async subscribe(input) {
						actions.push(`subscribe:${input.sourceId}:${input.filter?.types?.join(",")}`);
						return { subscriptionId: "sub-1" };
					},
					async claim() {
						actions.push("claim");
						if (claimed) {
							await new Promise<void>((resolve) =>
								controller.signal.addEventListener("abort", () => resolve(), { once: true }),
							);
							return { items: [] };
						}
						claimed = true;
						return { items: [lease] };
					},
					async ack(input) {
						actions.push(`ack:${input.deliveryId}`);
						controller.abort();
						return { status: "acknowledged" as const };
					},
					async nack() {
						actions.push("nack");
						return { status: "retry" as const };
					},
				}),
			commit: async () => {
				actions.push("commit");
				return { acked: true };
			},
		});
		assert.deepEqual(actions, [
			`subscribe:source-authorized:${EVENT_CENTER_EVENT_TYPES.join(",")}`,
			"claim",
			"commit",
			"ack:delivery-1",
		]);
	});

	it("retries acknowledgement after durable commit without NACK, then deduplicates redelivery", async () => {
		const controller = new AbortController();
		let board = emptyBoardState();
		const commits: string[] = [];
		const acks: string[] = [];
		let nacks = 0;
		let ackAttempts = 0;
		let commitsPerDelivery = 0;
		await runEventCenterPoller({
			signal: controller.signal,
			retryMs: 1,
			maxRetryMs: 2,
			claimWaitSeconds: 0,
			getSources: async () => ["source-authorized"],
			withProvider: async (work) =>
				work({
					async subscribe() {
						return { subscriptionId: "sub-1" };
					},
					async claim() {
						if (ackAttempts >= 2) {
							await new Promise<void>((resolve) =>
								controller.signal.addEventListener("abort", () => resolve(), { once: true }),
							);
							return { items: [] };
						}
						return { items: [item()] };
					},
					async ack(input) {
						ackAttempts++;
						acks.push(input.deliveryId);
						if (ackAttempts === 1) throw new Error("transport unavailable");
						controller.abort();
						return { status: "acknowledged" as const };
					},
					async nack() {
						nacks++;
						return { status: "retry" as const };
					},
				}),
			commit: async (raw) => {
				commitsPerDelivery++;
				const result = applyIngest(board, toKanbanEventEnvelope(raw), {
					now: 100 as EpochMs,
					actor: "event-center",
					actorKind: "system",
					newId: () => `card-${commitsPerDelivery}`,
				});
				board = result.state;
				commits.push(result.status);
				return { acked: result.acked };
			},
		});
		assert.deepEqual(commits, ["created", "duplicate"]);
		assert.deepEqual(acks, ["delivery-1", "delivery-1"]);
		assert.equal(nacks, 0);
		assert.equal(Object.keys(board.cards).length, 1);
	});

	it("NACKs commit failures with a fixed code, rejects revoked sources and retries after provider loss", async () => {
		const controller = new AbortController();
		const actions: string[] = [];
		const errors: string[] = [];
		let providerCalls = 0;
		let failedOnce = false;
		let supported = false;
		const fakeProvider = {
			async subscribe(input: { readonly sourceId: string }) {
				actions.push(`subscribe:${input.sourceId}`);
				return { subscriptionId: "sub-1" };
			},
			async claim() {
				if (supported) {
					await new Promise<void>((resolve) =>
						controller.signal.addEventListener("abort", () => resolve(), { once: true }),
					);
					return { items: [] };
				}
				supported = true;
				return {
					items: [
						item("delivery-write", event({ id: "write" })),
						item("delivery-revoked", event({ id: "revoked" })),
						item("delivery-ok", event({ id: "ok" })),
					],
				};
			},
			async ack(input: { readonly deliveryId: string }) {
				actions.push(`ack:${input.deliveryId}`);
				controller.abort();
				return { status: "acknowledged" as const };
			},
			async nack(input: { readonly deliveryId: string; readonly error?: string }) {
				actions.push(`nack:${input.deliveryId}:${input.error ?? ""}`);
				return { status: "retry" as const };
			},
		};
		const options: EventCenterPollerOptions = {
			signal: controller.signal,
			retryMs: 1,
			claimWaitSeconds: 0,
			onError: (code) => errors.push(code),
			getSources: async () => ["source-authorized"],
			withProvider: async (work) => {
				providerCalls++;
				if (providerCalls === 1) return undefined;
				return work(fakeProvider);
			},
			commit: async (raw) => {
				if (raw.id === "write" && !failedOnce) {
					failedOnce = true;
					throw new Error("sensitive storage detail");
				}
				if (raw.id === "revoked") return { acked: false, reason: "source_not_authorized" };
				return { acked: true };
			},
		};
		// First discovery reports unavailable; subsequent discovery + claim + processing succeed.
		await runEventCenterPoller({
			...options,
			withProvider: async (work) => {
				providerCalls++;
				if (providerCalls <= 2) return undefined;
				return work(fakeProvider);
			},
		});
		assert.deepEqual(errors.slice(0, 2), ["provider_unavailable", "provider_unavailable"]);
		assert.deepEqual(
			actions.filter((action) => !action.startsWith("subscribe")),
			[
				"nack:delivery-write:kanban_persist_failed",
				"nack:delivery-revoked:source_not_authorized",
				"ack:delivery-ok",
			],
		);
		assert.equal(
			actions.some((action) => action.includes("sensitive")),
			false,
		);
	});

	it("re-subscribes and backs off after claim errors, and exits promptly when cancelled while idle", async () => {
		const controller = new AbortController();
		let subscribeCalls = 0;
		let claimCalls = 0;
		const errors: string[] = [];
		await runEventCenterPoller({
			signal: controller.signal,
			retryMs: 1,
			idleMs: 1,
			claimWaitSeconds: 0,
			onError: (code) => errors.push(code),
			getSources: async () => ["source-authorized"],
			withProvider: async (work) =>
				work({
					async subscribe() {
						subscribeCalls++;
						return { subscriptionId: "sub-1" };
					},
					async claim() {
						claimCalls++;
						if (claimCalls === 1) throw new Error("connection reset");
						controller.abort();
						return { items: [] };
					},
					async ack() {
						return { status: "acknowledged" as const };
					},
					async nack() {
						return { status: "retry" as const };
					},
				}),
			commit: async () => ({ acked: true }),
		});
		assert.equal(subscribeCalls, 2);
		assert.equal(claimCalls, 2);
		assert.deepEqual(errors, ["claim_failed"]);

		const idle = new AbortController();
		setTimeout(() => idle.abort(), 5);
		await runEventCenterPoller({
			signal: idle.signal,
			idleMs: 1000,
			getSources: async () => [],
			withProvider: async () => undefined,
			commit: async () => ({ acked: true }),
		});
		assert.equal(idle.signal.aborted, true);
	});

	it("makes zero claims on a quiet board, drains hints during active work, and refreshes on source edits", async () => {
		const controller = new AbortController();
		let claimCalls = 0;
		const claimWaits: number[] = [];
		const subscribedSources: string[] = [];
		let revisionCounter = 0;
		let sources: string[] = ["source-a"];
		let wakeWait: ((rev: string) => void) | undefined;
		let wakeSources: (() => void) | undefined;
		let drainEntered: (() => void) | undefined;
		let releaseDrain: (() => void) | undefined;
		const processed: string[] = [];

		const runP = runEventCenterPoller({
			signal: controller.signal,
			retryMs: 10,
			getSources: async () => [...sources],
			waitForSourcesChange: (signal) =>
				new Promise<void>((resolve) => {
					wakeSources = resolve;
					signal.addEventListener("abort", () => resolve(), { once: true });
				}),
			waitForChange: (after, signal) => {
				const current = `rev-${revisionCounter}`;
				if (revisionCounter > 0 && after !== current) {
					return Promise.resolve({ revision: current });
				}
				return new Promise<{ revision: string } | undefined>((resolve) => {
					const onAbort = () => {
						wakeWait = undefined;
						resolve(undefined);
					};
					wakeWait = (rev) => {
						signal.removeEventListener("abort", onAbort);
						resolve({ revision: rev });
					};
					signal.addEventListener("abort", onAbort, { once: true });
				});
			},
			withProvider: async (work) =>
				work({
					async subscribe(input) {
						subscribedSources.push(input.sourceId);
						return { subscriptionId: `sub-${input.sourceId}` };
					},
					async claim(input) {
						claimCalls++;
						claimWaits.push(input.waitSeconds ?? -1);
						if (claimCalls === 1) {
							return { items: [item("d1", event({ id: "e1" }))] };
						}
						if (claimCalls === 2) {
							return { items: [item("d2", event({ id: "e2" }))] };
						}
						return { items: [] };
					},
					async ack() {
						return { status: "acknowledged" as const };
					},
					async nack() {
						return { status: "retry" as const };
					},
				}),
			commit: async (ev) => {
				processed.push(ev.id);
				if (ev.id === "e1") {
					drainEntered?.();
					await new Promise<void>((resolve) => {
						releaseDrain = resolve;
					});
				}
				return { acked: true };
			},
		} as EventCenterPollerOptions);

		// Quiet configured board must make ZERO claims.
		await new Promise((r) => setTimeout(r, 120));
		assert.equal(claimCalls, 0);
		assert.deepEqual(subscribedSources, ["source-a"]);

		// Hint 1 starts drain; while d1 is committing, hint 2 arrives and must trigger immediate follow-up drain!
		const enteredP = new Promise<void>((resolve) => {
			drainEntered = resolve;
		});
		revisionCounter = 1;
		wakeWait?.("rev-1");
		await enteredP;
		revisionCounter = 2;
		wakeWait?.("rev-2");
		releaseDrain?.();
		await new Promise((r) => setTimeout(r, 120));
		assert.deepEqual(processed, ["e1", "e2"]);
		assert.ok(claimWaits.every((w) => w === 0), `expected waitSeconds=0, got ${claimWaits}`);

		// Source edit during idle time cancels wait and subscribes source-b with NO extra claim.
		const claimsBeforeEdit = claimCalls;
		sources = ["source-a", "source-b"];
		wakeSources?.();
		await new Promise((r) => setTimeout(r, 120));
		assert.ok(subscribedSources.includes("source-b"));
		assert.equal(claimCalls, claimsBeforeEdit);

		controller.abort();
		await runP;
	});

	it("retains pending drain after first or mid-batch claim failure without needing a new hint", async () => {
		const controller = new AbortController();
		let claimCalls = 0;
		let waitCalls = 0;
		const acked: string[] = [];
		const runP = runEventCenterPoller({
			signal: controller.signal,
			retryMs: 5,
			maxRetryMs: 10,
			limit: 1,
			getSources: async () => ["source-a"],
			waitForChange: (after, signal) => {
				waitCalls++;
				if (waitCalls === 1 && after === "") {
					return Promise.resolve({ revision: "r1" });
				}
				return new Promise<{ revision: string } | undefined>((resolve) => {
					signal.addEventListener("abort", () => resolve(undefined), { once: true });
				});
			},
			withProvider: async (work) =>
				work({
					async subscribe() {
						return { subscriptionId: "sub-a" };
					},
					async claim() {
						claimCalls++;
						if (claimCalls === 1) throw new Error("transient first claim failure");
						if (claimCalls === 2) return { items: [item("d1", event({ id: "e1" }))] };
						if (claimCalls === 3) throw new Error("transient mid-batch failure");
						if (claimCalls === 4) return { items: [item("d2", event({ id: "e2" }))] };
						controller.abort();
						return { items: [] };
					},
					async ack(input) {
						acked.push(input.deliveryId);
						return { status: "acknowledged" as const };
					},
					async nack() {
						return { status: "retry" as const };
					},
				}),
			commit: async () => ({ acked: true }),
		});
		await runP;
		assert.deepEqual(acked, ["d1", "d2"]);
		assert.equal(claimCalls, 5);
		assert.equal(waitCalls, 1);
	});

	it("observes sources added during subscribe without waiting forever", async () => {
		const controller = new AbortController();
		let sources = ["source-a"];
		const subscribed: string[] = [];
		const sourceWaiters = new Set<() => void>();
		const notifySources = () => {
			for (const wake of sourceWaiters) {
				sourceWaiters.delete(wake);
				wake();
			}
		};
		let addedDuringSubscribe = false;
		let reachedWaitAfterBoth = false;
		const runP = runEventCenterPoller({
			signal: controller.signal,
			retryMs: 5,
			getSources: async () => [...sources],
			waitForSourcesChange: (signal) =>
				new Promise<void>((resolve) => {
					if (signal.aborted) return resolve();
					const done = () => {
						sourceWaiters.delete(done);
						signal.removeEventListener("abort", done);
						resolve();
					};
					sourceWaiters.add(done);
					signal.addEventListener("abort", done, { once: true });
				}),
			waitForChange: (_after, signal) => {
				if (subscribed.includes("source-b")) {
					reachedWaitAfterBoth = true;
					controller.abort();
					return Promise.resolve(undefined);
				}
				return new Promise<{ revision: string } | undefined>((resolve) => {
					signal.addEventListener("abort", () => resolve(undefined), { once: true });
				});
			},
			withProvider: async (work) =>
				work({
					async subscribe(input) {
						subscribed.push(input.sourceId);
						if (input.sourceId === "source-a" && !addedDuringSubscribe) {
							addedDuringSubscribe = true;
							sources = ["source-a", "source-b"];
							notifySources();
						}
						return { subscriptionId: `sub-${input.sourceId}` };
					},
					async claim() {
						return { items: [] };
					},
					async ack() {
						return { status: "acknowledged" as const };
					},
					async nack() {
						return { status: "retry" as const };
					},
				}),
			commit: async () => ({ acked: true }),
		});
		const status = await Promise.race([
			runP.then(() => "done"),
			new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 1000)),
		]);
		if (status === "timeout") {
			controller.abort();
			await runP;
		}
		assert.equal(status, "done");
		assert.equal(reachedWaitAfterBoth, true);
		assert.ok(subscribed.includes("source-b"));
	});

	it("keeps openAvailability handle alive across drains and source edits, releases on empty sources and stop", async () => {
		const controller = new AbortController();
		let opens = 0;
		let closes = 0;
		let sources = ["source-a"];
		let wakeSources: (() => void) | undefined;
		let emitHint: ((rev: string) => void) | undefined;
		let claimCount = 0;
		const runP = runEventCenterPoller({
			signal: controller.signal,
			retryMs: 5,
			getSources: async () => [...sources],
			waitForSourcesChange: (signal) =>
				new Promise<void>((resolve) => {
					if (signal.aborted) return resolve();
					const done = () => {
						signal.removeEventListener("abort", done);
						resolve();
					};
					wakeSources = done;
					signal.addEventListener("abort", done, { once: true });
				}),
			openAvailability: async () => {
				opens++;
				let closed = false;
				return {
					waitForChange: (_after, signal) =>
						new Promise<{ revision: string }>((resolve, reject) => {
							const onAbort = () => reject(new Error("aborted"));
							emitHint = (rev) => {
								signal.removeEventListener("abort", onAbort);
								resolve({ revision: rev });
							};
							signal.addEventListener("abort", onAbort, { once: true });
						}),
					close: async () => {
						if (!closed) {
							closed = true;
							closes++;
						}
					},
				};
			},
			withProvider: async (work) =>
				work({
					async subscribe() {
						return { subscriptionId: "sub" };
					},
					async claim() {
						claimCount++;
						return { items: claimCount === 1 ? [item("d1", event({ id: "e1" }))] : [] };
					},
					async ack() {
						return { status: "acknowledged" as const };
					},
					async nack() {
						return { status: "retry" as const };
					},
				}),
			commit: async () => ({ acked: true }),
		});
		await new Promise((r) => setTimeout(r, 40));
		assert.equal(opens, 1);
		assert.equal(closes, 0);
		emitHint?.("r1");
		await new Promise((r) => setTimeout(r, 40));
		assert.equal(claimCount, 1);
		assert.equal(opens, 1);
		assert.equal(closes, 0);
		sources = ["source-a", "source-b"];
		wakeSources?.();
		await new Promise((r) => setTimeout(r, 40));
		assert.equal(opens, 1);
		assert.equal(closes, 0);
		sources = [];
		wakeSources?.();
		await new Promise((r) => setTimeout(r, 40));
		assert.equal(closes, 1);
		controller.abort();
		await runP;
		assert.equal(closes, 1);
	});
});

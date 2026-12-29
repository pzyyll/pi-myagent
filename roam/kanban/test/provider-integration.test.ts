// R05: isolated Kanban server consumes the published provider contract hosted by a real server plugin facet.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type Ctx,
	type PiRoamPrincipal,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { type PagePerson } from "@earendil-works/pi-roam/v1/testing";
import { type BoardState, type KanbanBoardId, KanbanBoardKind, type KanbanCard } from "../contract.ts";
import { EVENT_CENTER_EVENT_TYPES, type EventCenterClaimedItem } from "../integrations/event-center.server.ts";
import { type IsolatedKanbanInstance, startIsolatedKanban } from "./instance.ts";

type BoardRef = { readonly board: { readonly value: BoardState } } & Record<
	string,
	(...args: never[]) => Promise<unknown>
>;

type Control = {
	subscribe(input: Record<string, unknown>): void;
	waitForChange(input: { readonly after: string }, signal: AbortSignal | undefined): Promise<{ revision: string }>;
	onAvailabilityOpen(): void;
	onAvailabilityRelease(): void;
	claim(input: Record<string, unknown>, signal: AbortSignal | undefined): Promise<{ items: EventCenterClaimedItem[] }>;
	ack(input: { readonly deliveryId: string }): Promise<void>;
	nack(input: { readonly deliveryId: string; readonly error?: string }): Promise<void>;
};

const controlKey = Symbol.for("myroam.kanban.test.event-center");
const held: EventCenterClaimedItem[] = [];
const waiting: Array<{ wake(revision: string): void }> = [];
let waitCounter = 0;
let waitAborted = false;
let availabilityOpens = 0;
let availabilityReleases = 0;
let onAck: ((deliveryId: string) => Promise<void>) | undefined;
let onClaim: ((item: EventCenterClaimedItem) => Promise<void>) | undefined;
const actions: string[] = [];
const subscriptions: Record<string, unknown>[] = [];
const nacks: Array<{ deliveryId: string; error?: string }> = [];
let claimCount = 0;
let waitCalls = 0;

function deliver(item: EventCenterClaimedItem): void {
	held.push(item);
	waitCounter++;
	const rev = `fixture:${waitCounter}`;
	while (waiting.length > 0) {
		waiting.shift()!.wake(rev);
	}
}

const control: Control = {
	subscribe(input) {
		subscriptions.push(structuredClone(input));
		actions.push(`subscribe:${String(input.sourceId)}`);
	},
	onAvailabilityOpen() {
		availabilityOpens++;
	},
	onAvailabilityRelease() {
		availabilityReleases++;
	},
	async waitForChange(input, signal) {
		waitCalls++;
		const current = `fixture:${waitCounter}`;
		if (input.after === "" ? waitCounter > 0 : input.after !== current) {
			return { revision: current };
		}
		if (signal?.aborted) {
			waitAborted = true;
			throw new Error("cancelled");
		}
		return await new Promise((resolve, reject) => {
			const waiter = {
				wake(revision: string) {
					clear();
					resolve({ revision });
				},
			};
			const aborted = () => {
				waitAborted = true;
				clear();
				reject(new Error("cancelled"));
			};
			const clear = () => {
				const at = waiting.indexOf(waiter);
				if (at >= 0) waiting.splice(at, 1);
				signal?.removeEventListener("abort", aborted);
			};
			waiting.push(waiter);
			signal?.addEventListener("abort", aborted, { once: true });
		});
	},
	async claim(_input, signal) {
		claimCount++;
		if (signal?.aborted || held.length === 0) return { items: [] };
		const next = held.shift()!;
		await onClaim?.(next);
		return { items: [next] };
	},
	async ack(input) {
		await onAck?.(input.deliveryId);
		actions.push(`ack:${input.deliveryId}`);
	},
	async nack(input) {
		nacks.push({ deliveryId: input.deliveryId, ...(input.error === undefined ? {} : { error: input.error }) });
		actions.push(`nack:${input.deliveryId}:${input.error ?? ""}`);
	},
};

async function waitFor<T>(fn: () => T | undefined, label: string, timeoutMs = 12_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = fn();
		if (value !== undefined) return value;
		if (Date.now() > deadline) assert.fail(`Timed out waiting for ${label}`);
		await new Promise((resolve) => setTimeout(resolve, 30));
	}
}

function eventItem(deliveryId: string, id: string, type = "github.issue.opened"): EventCenterClaimedItem {
	return {
		deliveryId,
		leaseToken: `lease-${deliveryId}`,
		leaseExpiresAt: "2026-12-29T13:00:00Z",
		event: {
			id,
			source_id: "source-r05",
			external_id: `github-${id}`,
			type,
			payload: {
				repository: "acme/r05",
				number: 17,
				title: "Provider issue 17",
				url: "https://github.com/acme/r05/issues/17",
				action: "opened",
			},
			occurred_at: "2026-12-29T12:00:00Z",
			received_at: "2026-12-29T12:00:01Z",
		},
	};
}

test("isolated Kanban subscribes, persists before ACK, deduplicates, quarantines, rejects revocation and cancels on close", async () => {
	(globalThis as Record<symbol, unknown>)[controlKey] = control;
	let inst: IsolatedKanbanInstance | undefined;
	let closed = false;
	try {
		inst = await startIsolatedKanban();
		const session = await inst.makeSession("Worker R05");
		const kanbanId = await inst.server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			try {
				const made = await makeThing(
					things,
					KanbanBoardKind,
					{
						workspace: inst!.store.pi,
						name: "Kanban",
						input: {},
						by: { kind: "person", person: inst!.owner.person },
					},
					ctx,
				);
				return made.thing as KanbanBoardId;
			} finally {
				things.release();
			}
		}, context);
		const withBoard = async <T>(
			who: PagePerson | PiRoamPrincipal,
			fn: (ctx: Ctx<PiRoamPrincipal>, board: BoardRef) => Promise<T>,
		): Promise<T> => {
			const principal: PiRoamPrincipal =
				"person" in who ? { kind: "person", person: who.person, name: who.name } : who;
			const run = async (ctx: Ctx<PiRoamPrincipal>) => {
				const ref = await ctx.get(KanbanBoardKind.contract, {
					workspace: inst!.store.pi as WorkspaceId,
					thing: kanbanId,
				});
				try {
					return await fn(ctx, ref as unknown as BoardRef);
				} finally {
					ref.release();
				}
			};
			return principal.kind === "person"
				? (await inst!.server.client(principal, context)).root(run, context)
				: inst!.server.host.root(run, context, { principal });
		};

		await withBoard(inst.owner, async (ctx, board) => {
			await board.upsertBinding!(
				{
					projectId: "r05-project",
					label: "R05 project",
					provider: "github",
					repoId: "acme/r05",
					sessionId: session,
					readOnly: false,
					authorized: true,
				} as never,
				ctx as never,
			);
			await board.updateConfig!({ eventCenterSourceIds: ["source-r05"] } as never, ctx as never);
		});

		await waitFor(() => (subscriptions.length > 0 ? subscriptions[0] : undefined), "provider subscription");
		assert.equal(subscriptions[0]?.plugin, "myroam.kanban");
		assert.equal(subscriptions[0]?.sourceId, "source-r05");
		assert.deepEqual((subscriptions[0]?.filter as { types?: string[] })?.types, [...EVENT_CENTER_EVENT_TYPES]);
		// Quiet configured board waits for availability with ZERO claims.
		await new Promise((resolve) => setTimeout(resolve, 150));
		assert.equal(claimCount, 0);
		assert.ok(waitCalls >= 1);

		const ackObservations: KanbanCard[][] = [];
		onAck = async (deliveryId) => {
			if (deliveryId === "delivery-1" || deliveryId === "delivery-duplicate") {
				const state = await withBoard(inst!.owner, async (_ctx, board) => board.board.value);
				ackObservations.push(Object.values(state.cards));
			}
		};
		deliver(eventItem("delivery-1", "event-r05-1"));
		await waitFor(() => (actions.includes("ack:delivery-1") ? true : undefined), "first durable ACK");
		assert.equal(ackObservations[0]?.length, 1);
		const first = await withBoard(inst.owner, async (_ctx, board) => board.board.value);
		const cards = Object.values(first.cards);
		assert.equal(cards.length, 1);
		assert.equal(cards[0]?.title, "Provider issue 17");
		assert.equal(cards[0]?.projectId, "r05-project");
		assert.equal(cards[0]?.repoId, "acme/r05");
		assert.equal(cards[0]?.source, "event_center");
		assert.equal(cards[0]?.sourceLink, "https://github.com/acme/r05/issues/17");
		assert.equal(
			first.audit.some((row) => row.actor === "event-center" && row.action === "ingest.created"),
			true,
		);
		assert.equal(JSON.stringify(first).includes("lease-delivery"), false);

		// At-least-once redelivery after a lost acknowledgement is persisted as a duplicate and acknowledged again.
		deliver(eventItem("delivery-duplicate", "event-r05-1"));
		await waitFor(() => (actions.includes("ack:delivery-duplicate") ? true : undefined), "redelivery ACK");
		assert.equal(ackObservations[1]?.length, 1);
		assert.equal(
			(await withBoard(inst.owner, async (_ctx, board) => board.board.value)).audit.filter(
				(r) => r.action === "ingest.created",
			).length,
			1,
		);

		// Unknown event types are durably quarantined and acknowledged rather than silently dropped or left looping.
		const unknown = eventItem("delivery-unknown", "event-r05-unknown", "github.release.published");
		deliver(unknown);
		await waitFor(() => (actions.includes("ack:delivery-unknown") ? true : undefined), "quarantine ACK");
		const quarantined = await withBoard(inst.owner, async (_ctx, board) => board.board.value);
		assert.equal(Object.keys(quarantined.cards).length, 1);
		assert.equal(quarantined.deadLetters[0]?.eventId, "event-r05-unknown");
		assert.equal(quarantined.deadLetters[0]?.sourceInstance, "source-r05");
		// One availability reference must remain held across all three deliveries without closing/reopening.
		assert.equal(availabilityOpens, 1);
		assert.equal(availabilityReleases, 0);

		// Revoking the source while a claim is already in flight stops ingestion; the event receives a safe NACK code.
		onClaim = async (claimed) => {
			if (claimed.deliveryId === "delivery-revoked") {
				await withBoard(inst!.owner, async (ctx, board) => {
					await board.updateConfig!({ eventCenterSourceIds: [] } as never, ctx as never);
				});
			}
		};
		deliver(eventItem("delivery-revoked", "event-r05-revoked"));
		await waitFor(() => nacks.find((row) => row.deliveryId === "delivery-revoked"), "revoked-source NACK");
		onClaim = undefined;
		assert.equal(nacks.find((row) => row.deliveryId === "delivery-revoked")?.error, "source_not_authorized");
		assert.equal(actions.includes("ack:delivery-revoked"), false);
		assert.equal(
			Object.keys((await withBoard(inst.owner, async (_ctx, board) => board.board.value)).cards).length,
			1,
		);

		// While unconfigured, the held availability ref is released and delivering another item issues zero claims.
		await waitFor(() => (availabilityReleases === 1 ? true : undefined), "availability released while disabled", 5000);
		const claimsWhileDisabled = claimCount;
		deliver(eventItem("delivery-while-disabled", "event-r05-disabled"));
		await new Promise((resolve) => setTimeout(resolve, 150));
		assert.equal(claimCount, claimsWhileDisabled);

		// Re-authorizing opens a fresh availability handle and drains the pending item; closing cancels and releases it.
		const waitsBeforeReauth = waitCalls;
		await withBoard(inst.owner, async (ctx, board) => {
			await board.updateConfig!({ eventCenterSourceIds: ["source-r05"] } as never, ctx as never);
		});
		await waitFor(() => (waitCalls > waitsBeforeReauth ? true : undefined), "availability wait after reauthorization", 8000);
		await waitFor(() => (actions.includes("ack:delivery-while-disabled") ? true : undefined), "pending item drained after reauth", 8000);
		assert.equal(availabilityOpens, 2);
		assert.equal(availabilityReleases, 1);
		await inst.close();
		closed = true;
		assert.equal(waitAborted, true);
		assert.equal(availabilityReleases, 2);
	} finally {
		onAck = undefined;
		onClaim = undefined;
		delete (globalThis as Record<symbol, unknown>)[controlKey];
		if (!closed) await inst?.close().catch(() => undefined);
	}
});

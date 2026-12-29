// Reusable cross-repo verification: loads real roam/kanban from this checkout together with the real
// Event Center Pi Roam adapter (including availability.server.ts SSE bridge) against a loopback HTTP SSE server.
// Usage (from pi-myagent root):
//   node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register scripts/verify-kanban-sse-bridge.ts
// Override sibling adapter checkout with EVENT_CENTER_ADAPTER_DIR=/path/to/event-center/adapters/pi-roam.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, TEST_MODEL_PROVIDER, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { type BoardState, type KanbanBoardId, KanbanBoardKind } from "../roam/kanban/contract.ts";
import { mirroredRoamRepository } from "../test/roam-repository.ts";

const DEFAULT_ADAPTER_DIR = fileURLToPath(
	new URL("../../my-agent/event-center/adapters/pi-roam", import.meta.url),
);
const ADAPTER_DIR = resolve(process.env.EVENT_CENTER_ADAPTER_DIR?.trim() || DEFAULT_ADAPTER_DIR);
assert.ok(existsSync(ADAPTER_DIR), `Event Center adapter directory not found: ${ADAPTER_DIR}`);

type QueuedDelivery = {
	delivery_id: string;
	lease_token: string;
	lease_expires_at: string;
	event: Record<string, unknown>;
};

async function waitFor<T>(
	fn: () => T | undefined | Promise<T | undefined>,
	label: string,
	timeoutMs = 15_000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const val = await fn();
		if (val !== undefined) return val;
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
		await new Promise((r) => setTimeout(r, 30));
	}
}

const consumers: Array<{ id: string; name: string; status: string }> = [];
const subscriptions: Array<{ id: string; consumer_id: string; source_id: string; filter: unknown }> = [];
const queued: QueuedDelivery[] = [];
const acks: string[] = [];
const claimWaits: number[] = [];
const sseResponses = new Set<ServerResponse>();
let streamOpens = 0;
let streamCloses = 0;
let claimCount = 0;
let keys = 0;

const http = createServer(async (req, res) => {
	const u = new URL(req.url ?? "/", "http://127.0.0.1");
	if (req.method === "GET" && u.pathname === "/api/v1/deliveries/stream") {
		streamOpens++;
		res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform" });
		res.write(": connected\n\n");
		sseResponses.add(res);
		req.on("close", () => {
			streamCloses++;
			sseResponses.delete(res);
		});
		return;
	}
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(chunk as Buffer);
	const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
	const send = (value: unknown, status = 200) => {
		res.writeHead(status, { "Content-Type": "application/json" });
		res.end(JSON.stringify(value));
	};
	if (u.pathname === "/api/v1/consumers") {
		if (req.method === "GET") return send({ items: consumers });
		const c = { id: `c-${consumers.length + 1}`, name: body.name, status: "active" };
		consumers.push(c);
		return send(c, 201);
	}
	if (/^\/api\/v1\/consumers\/[^/]+\/keys$/.test(u.pathname)) {
		return send({ key: `ec_test_plugin_${++keys}` }, 201);
	}
	if (u.pathname === "/api/v1/subscriptions") {
		if (req.method === "GET") {
			const cid = u.searchParams.get("consumer_id");
			const sid = u.searchParams.get("source_id");
			return send({
				items: subscriptions.filter((s) => (!cid || s.consumer_id === cid) && (!sid || s.source_id === sid)),
			});
		}
		const s = {
			id: `sub-${subscriptions.length + 1}`,
			consumer_id: body.consumer_id,
			source_id: body.source_id,
			filter: body.filter ?? {},
		};
		subscriptions.push(s);
		return send(s, 201);
	}
	if (req.method === "POST" && u.pathname === "/api/v1/deliveries/claim") {
		claimCount++;
		claimWaits.push(typeof body.wait_seconds === "number" ? body.wait_seconds : -1);
		const items = queued.splice(0, Math.min(body.limit ?? 10, 10));
		return send({ items });
	}
	const ackMatch = u.pathname.match(/^\/api\/v1\/deliveries\/([^/]+)\/ack$/);
	if (req.method === "POST" && ackMatch) {
		acks.push(decodeURIComponent(ackMatch[1]!));
		return send({ id: decodeURIComponent(ackMatch[1]!), status: "acknowledged" });
	}
	return send({ detail: `unexpected ${req.method} ${u.pathname}` }, 404);
});

await new Promise<void>((resolveListen) => http.listen(0, "127.0.0.1", resolveListen));
const addr = http.address();
assert.ok(addr && typeof addr === "object");
const baseUrl = `http://127.0.0.1:${addr.port}`;

const savedUrl = process.env.EVENT_CENTER_URL;
const savedAdmin = process.env.EVENT_CENTER_ADMIN_KEY;
process.env.EVENT_CENTER_URL = baseUrl;
process.env.EVENT_CENTER_ADMIN_KEY = "ec_test_admin";

const repo = mirroredRoamRepository(["kanban", "tasks", "my-agent-setting"], ["@pzyyll/event-center-pi-roam-provider"]);
let server: Awaited<ReturnType<typeof testServer>> | undefined;
try {
	server = await testServer({ plugins: [repo.root, ADAPTER_DIR, TEST_MODEL_PROVIDER], leaveOut: ["ssh"] }, ctx);
	const store = await thingsStore(server.host, ctx);
	const boss = await owner(server, ctx);
	const page = await server.client(boss, ctx);

	const kanbanId = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		try {
			const made = await makeThing(
				things,
				KanbanBoardKind,
				{ workspace: store.pi, name: "Kanban", input: {}, by: { kind: "person", person: boss.person } },
				root,
			);
			return made.thing as KanbanBoardId;
		} finally {
			things.release();
		}
	}, ctx);
	type BoardHandle = {
		readonly board: { readonly value: BoardState };
		updateConfig(input: { readonly eventCenterSourceIds: string[] }, root: unknown): Promise<unknown>;
		release(): void;
	};
	const withBoard = async <T>(fn: (root: unknown, board: BoardHandle) => Promise<T>): Promise<T> =>
		page.root(async (root) => {
			const ref = (await root.get(KanbanBoardKind.contract, {
				workspace: store.pi as WorkspaceId,
				thing: kanbanId,
			})) as unknown as BoardHandle;
			try {
				return await fn(root, ref);
			} finally {
				ref.release();
			}
		}, ctx);

	await withBoard(async (root, board) => {
		await board.updateConfig({ eventCenterSourceIds: ["source-a"] }, root);
	});
	await waitFor(() => (streamOpens === 1 ? true : undefined), "initial Kanban SSE stream");
	await new Promise((r) => setTimeout(r, 250));
	assert.equal(claimCount, 0, "quiet board must make 0 claims");
	assert.ok(subscriptions.some((s) => s.source_id === "source-a"));

	const emitHint = () => {
		for (const r of sseResponses) r.write("event: delivery.available\ndata: {}\n\n");
	};
	const pushIssue = (delId: string, evId: string, num: number) => {
		queued.push({
			delivery_id: delId,
			lease_token: `lease-${delId}`,
			lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
			event: {
				id: evId,
				source_id: "source-a",
				external_id: `ext-${evId}`,
				type: "github.issue.opened",
				payload: {
					repository: "acme/r05",
					number: num,
					title: `Bridge issue ${num}`,
					url: `https://github.com/acme/r05/issues/${num}`,
				},
				occurred_at: "2026-12-29T12:00:00Z",
				received_at: "2026-12-29T12:00:01Z",
			},
		});
		emitHint();
	};

	pushIssue("del-1", "ev-1", 101);
	await waitFor(() => (acks.includes("del-1") ? true : undefined), "del-1 ACK");
	await new Promise((r) => setTimeout(r, 200));
	assert.equal(streamOpens, 1, "same SSE stream must remain open after handling notification");
	assert.equal(streamCloses, 0, "SSE stream must not close after handling notification");
	assert.equal(claimCount, 1, "must make no duplicate empty claim after short batch");
	assert.deepEqual(claimWaits, [0]);

	await withBoard(async (root, board) => {
		await board.updateConfig({ eventCenterSourceIds: ["source-a", "source-b"] }, root);
	});
	await waitFor(() => (subscriptions.some((s) => s.source_id === "source-b") ? true : undefined), "source-b subscribed");
	await new Promise((r) => setTimeout(r, 150));
	assert.equal(streamOpens, 1, "config edit must reuse same SSE stream");
	assert.equal(streamCloses, 0, "config edit must not close SSE stream");
	assert.equal(claimCount, 1, "config edit must not trigger idle claim");

	pushIssue("del-2", "ev-2", 102);
	await waitFor(() => (acks.includes("del-2") ? true : undefined), "del-2 ACK");
	assert.equal(streamOpens, 1);
	assert.equal(streamCloses, 0);
	assert.equal(claimCount, 2);
	assert.deepEqual(claimWaits, [0, 0]);
	const cards = await withBoard(async (_root, board) => Object.keys(board.board.value.cards).length);
	assert.equal(cards, 2);

	await withBoard(async (root, board) => {
		await board.updateConfig({ eventCenterSourceIds: [] }, root);
	});
	await waitFor(() => (streamCloses === 1 ? true : undefined), "SSE closed when sources cleared");

	await withBoard(async (root, board) => {
		await board.updateConfig({ eventCenterSourceIds: ["source-a"] }, root);
	});
	await waitFor(() => (streamOpens === 2 ? true : undefined), "SSE reopened after re-enabling source");
	await server.close(ctx);
	server = undefined;
	await waitFor(() => (streamCloses === 2 ? true : undefined), "SSE closed on server shutdown");

	console.log(JSON.stringify({ ok: true, adapterDir: ADAPTER_DIR, streamOpens, streamCloses, claimCount, claimWaits, acks, cards }));
} finally {
	if (savedUrl === undefined) delete process.env.EVENT_CENTER_URL;
	else process.env.EVENT_CENTER_URL = savedUrl;
	if (savedAdmin === undefined) delete process.env.EVENT_CENTER_ADMIN_KEY;
	else process.env.EVENT_CENTER_ADMIN_KEY = savedAdmin;
	await server?.close(ctx).catch(() => undefined);
	for (const r of sseResponses) r.destroy();
	http.closeAllConnections();
	await new Promise<void>((resolveClose) => http.close(() => resolveClose()));
	repo.close();
}

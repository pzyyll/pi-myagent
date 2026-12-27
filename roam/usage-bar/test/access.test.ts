// Who may read one session's subscription: an authorized caller gets a scoped result; another session's provider is
// refused before any request; a viewer without billing access gets no values, even after a permitted read.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	isChordError,
	type PiRoamPrincipal,
	type PluginName,
	type SessionId,
	sessionOf,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { builtInKindOf, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner as machineOwner,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
	type TestThings,
} from "@earendil-works/pi-roam/v1/testing";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { GrokAccountKind } from "../../xai-supergrok/contract.ts";
import { FALLBACK_CATALOG } from "../../../shared/xai-supergrok/catalog.ts";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { UsageReader } from "../contract.ts";

const MANUAL = { kind: "manual" } as const;
const TEST_BY = { kind: "plugin", plugin: "pi.testing" as PluginName } as const;

let t: TestServer;
let repository: ReturnType<typeof mirroredRoamRepository>;
let store: TestThings;
let owner: PagePerson;
let session: SessionId;
let other: SessionId;
let provider: ProviderId;
let viewer: PagePerson;
let fetches: string[];
let originalFetch: typeof globalThis.fetch;

before(async () => {
	fetches = [];
	originalFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		fetches.push(input instanceof Request ? input.url : String(input));
		return originalFetch(input, init);
	};
	repository = mirroredRoamRepository(["usage-bar", "xai-supergrok"]);
	t = await testServer({ plugins: [repository.root, TEST_MODEL_PROVIDER] }, context);
	store = await thingsStore(t.host, context);
	owner = await machineOwner(t, context);
	session = await makeSession(store.pi, "Current");
	provider = await testModelProvider(t, { workspace: session, by: owner }, context);
	other = await makeSession(store.pi, "Other");
	viewer = await person(t, { name: "Viewer", in: [session], role: "participant" }, context);
	await store.setRole(
		{
			workspace: session,
			thing: provider,
			party: { kind: "person", person: viewer.person },
			role: "none",
			source: MANUAL,
			by: TEST_BY,
		},
		context,
	);
});

after(async () => {
	globalThis.fetch = originalFetch;
	await t?.close(context);
	repository?.close();
});

describe("readUsage", () => {
	for (const type of ["opencode-go", "openai-codex"])
		it(`uses the default ${type} sign-in and treats a billing 401 as expired`, async () => {
			const kind = builtInKindOf(type)!;
			const id = await asServer(async (ctx) => {
				const signIns = await ctx.get(CredentialSignIns, { person: owner.person });
				const credential =
					type === "opencode-go"
						? { type: "api_key", key: "test-key" }
						: {
								type: "oauth",
								access: "test-key",
								refresh: "test-refresh",
								expires: Date.now() + 3600000,
								accountId: "test-account",
							};
				const attempt = await signIns.hold({ flow: flowOf(kind), credential }, ctx);
				return (await store.make(
					{ workspace: session, kind: kind.name, name: type, input: { attempt }, by: by(owner) },
					ctx,
				)) as ProviderId;
			});
			const previous = globalThis.fetch;
			let matched = false;
			let calls = 0;
			globalThis.fetch = async (url, init) => {
				calls++;
				matched =
					String(url) ===
						(type === "opencode-go"
							? "https://opencode.ai/zen/go/v1/usage"
							: "https://chatgpt.com/backend-api/wham/usage") &&
					new Headers(init?.headers).get("Authorization") === "Bearer test-key";
				return new Response("private", { status: 401 });
			};
			try {
				const result = await readUsage(owner, session, id);
				assert.equal(matched, true);
				assert.equal(calls, 1);
				assert.deepEqual(result, { kind: "sign-in", session, provider: id });
			} finally {
				globalThis.fetch = previous;
			}
		});
	it("uses the signed-in SuperGrok account and gives the person only quota numbers", async () => {
		const grok = await asServer(async (ctx) => {
			const signIns = await ctx.get(CredentialSignIns, { person: owner.person });
			const attempt = await signIns.hold(
				{
					flow: flowOf(GrokAccountKind),
					credential: {
						credential: {
							access: "test-access",
							refresh: "test-refresh",
							expires: Date.now() + 3600000,
							userId: "test-user",
						},
						catalog: { models: FALLBACK_CATALOG, fetchedAt: Date.now() },
					},
				},
				ctx,
			);
			return (await store.make(
				{ workspace: session, kind: GrokAccountKind.name, name: "Test Grok", input: { attempt }, by: by(owner) },
				ctx,
			)) as ProviderId;
		});
		const previous = globalThis.fetch;
		let matched = false;
		let calls = 0;
		globalThis.fetch = async (url, init) => {
			calls++;
			matched =
				String(url) === "https://cli-chat-proxy.grok.com/v1/billing?format=credits" &&
				new Headers(init?.headers).get("Authorization") === "Bearer test-access";
			return Response.json({ config: { creditUsagePercent: 27 }, privateField: "private" });
		};
		try {
			const client = await t.client(owner, context);
			const read = (refresh = false) =>
				client.root(
					async (ctx) => (await ctx.get(UsageReader, {})).readUsage({ session, provider: grok, refresh }, ctx),
					context,
				);
			const result = await read();
			assert.equal(result.kind, "usage");
			assert.equal(matched, true);
			assert.deepEqual(await read(), result);
			assert.equal(calls, 1);
			await read(true);
			assert.equal(calls, 2);
			assert.deepEqual(result, {
				kind: "usage",
				session,
				provider: grok,
				channel: "grok",
				windows: [{ id: "week", usedPercent: 27 }],
				readAt: result.readAt,
			});
		} finally {
			globalThis.fetch = previous;
		}
	});
	it("does not contact billing for an unsupported provider", async () => {
		const read = await readUsage(owner, session, provider);
		assert.deepEqual(read, { kind: "unsupported", session, provider });
	});

	it("refuses another session's provider before any request", async () => {
		const before = fetches.length;
		await assert.rejects(readUsage(owner, other, provider), (error: unknown) => isChordError(error, "forbidden"));
		assert.equal(fetches.length, before);
	});

	it("names supported channels from local account types without an upstream request", async () => {
		const before = fetches.length;
		const found = await as(owner, async (ctx) =>
			(await ctx.get(UsageReader, {})).supported({ session, providers: [provider] }, ctx),
		);
		assert.deepEqual(found, []);
		assert.equal(fetches.length, before);
	});

	it("gives a viewer without billing access no values, even after a permitted read", async () => {
		await readUsage(owner, session, provider);
		const before = fetches.length;
		await assert.rejects(readUsage(viewer, session, provider), (error: unknown) => isChordError(error, "forbidden"));
		assert.equal(fetches.length, before);
	});

	it("reads an account at the place where a session would be made, and not for someone let in only elsewhere", async () => {
		const place = store.pi;
		const kind = builtInKindOf("opencode-go")!;
		const id = await asServer(async (ctx) => {
			const signIns = await ctx.get(CredentialSignIns, { person: owner.person });
			const attempt = await signIns.hold(
				{ flow: flowOf(kind), credential: { type: "api_key", key: "place-key" } },
				ctx,
			);
			return (await store.make(
				{ workspace: place, kind: kind.name, name: "OpenCode Go place", input: { attempt }, by: by(owner) },
				ctx,
			)) as ProviderId;
		});
		const previous = globalThis.fetch;
		let calls = 0;
		globalThis.fetch = async (url, init) => {
			calls++;
			assert.equal(String(url), "https://opencode.ai/zen/go/v1/usage");
			assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer place-key");
			return Response.json({
				usage: { rolling: { percent: 7, resetsAt: "2026-08-12T15:00:00.000Z" } },
				privateField: "private",
			});
		};
		try {
			const result = await readAt(owner, place, id);
			assert.equal(result.kind, "usage");
			if (result.kind !== "usage") return;
			assert.equal(calls, 1);
			assert.equal(result.workspace, place);
			assert.equal(result.session, undefined);
			assert.equal(result.provider, id);
			assert.equal(result.channel, "go");
			assert.deepEqual(result.windows, [
				{ id: "five-hour", usedPercent: 7, resetsAt: Date.parse("2026-08-12T15:00:00.000Z") },
			]);
			assert.equal("privateField" in result, false);
			const again = await readAt(owner, place, id);
			assert.equal(again.kind, "usage");
			if (again.kind !== "usage") return;
			assert.equal(again.workspace, place);
			assert.equal(again.session, undefined);
			assert.deepEqual(again.windows, result.windows);
			const billed = calls;
			const found = await as(owner, async (ctx) =>
				(await ctx.get(UsageReader, {})).supported({ workspace: place, providers: [id] }, ctx),
			);
			assert.deepEqual(found, [id]);
			assert.equal(calls, billed);
			const guest = await person(t, { name: "Guest", in: [other], role: "participant" }, context);
			await assert.rejects(readAt(guest, place, id), (error: unknown) => isChordError(error, "forbidden"));
			assert.equal(calls, billed);
		} finally {
			globalThis.fetch = previous;
		}
	});

	it("refuses a session-only provider at the place before any request", async () => {
		const before = fetches.length;
		await assert.rejects(readAt(owner, store.pi, provider), (error: unknown) => isChordError(error, "forbidden"));
		assert.equal(fetches.length, before);
	});
});

function by(who: PagePerson) {
	return { kind: "person" as const, person: who.person };
}

function asServer<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return t.host.root(fn, context);
}

async function as<T>(who: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return (await t.client(who, context)).root(fn, context);
}

/** Makes an empty session named `name` under `workspace`. */
async function makeSession(workspace: WorkspaceId, name: string): Promise<SessionId> {
	return asServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace, name, input: { model: null }, by: by(owner) },
			ctx,
		);
		return sessionOf(made.workspace);
	});
}

function readUsage(who: PagePerson, sessionId: SessionId, providerId: ProviderId, refresh = false) {
	return as(who, async (ctx) => {
		const reader = await ctx.get(UsageReader, {});
		return reader.readUsage({ session: sessionId, provider: providerId, refresh }, ctx);
	});
}

function readAt(who: PagePerson, workspace: WorkspaceId, providerId: ProviderId, refresh = false) {
	return as(who, async (ctx) => {
		const reader = await ctx.get(UsageReader, {});
		return reader.readUsage({ workspace, provider: providerId, refresh }, ctx);
	});
}

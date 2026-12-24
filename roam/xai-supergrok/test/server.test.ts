// The SuperGrok account on a real test server: made from a finished sign-in over the vault, then held as a model
// provider: its info, its models from the row's catalog, its Manage refusing a non-attempt, and signing in again.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type PiRoamPrincipal, type ThingId, until } from "@earendil-works/pi-roam/v1";
import { type AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import {
	owner as machineOwner,
	type TestServer,
	type TestThings,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { FALLBACK_CATALOG } from "../../../shared/xai-supergrok/catalog.ts";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { GrokAccountKind } from "../contract.ts";

let t: TestServer;
let repository: ReturnType<typeof mirroredRoamRepository>;
let owner: Extract<PiRoamPrincipal, { kind: "person" }>;
let store: TestThings;

beforeEach(async () => {
	repository = mirroredRoamRepository(["xai-supergrok"]);
	t = await testServer({ plugins: [repository.root] }, context);
	// The built-in vault seeds as the server starts; let it come live before the first make spends a secret on it.
	await new Promise((resolve) => setTimeout(resolve, 800));
	store = await thingsStore(t.host, context);
	owner = await machineOwner(t, context);
});
afterEach(async () => {
	await t?.close(context);
	repository?.close();
});

const credential = {
	access: "access-token",
	refresh: "refresh-token",
	expires: Date.now() + 3_600_000,
	userId: "user-1",
};

/** A finished sign-in attempt for `owner` holding `value`. */
async function signInAttempt(catalog: { models: typeof FALLBACK_CATALOG; fetchedAt: number }): Promise<AttemptId> {
	return t.host.root(async (ctx) => {
		const signIns = await ctx.get(CredentialSignIns, { person: owner.person });
		return signIns.hold({ flow: flowOf(GrokAccountKind), credential: { credential, catalog } }, ctx);
	}, context);
}

/** Makes the account as `owner` from a finished sign-in and answers its id. */
async function makeAccount(attempt: AttemptId): Promise<ThingId> {
	return t.host.root(
		(ctx) =>
			store.make(
				{
					workspace: store.pi,
					kind: GrokAccountKind.name,
					name: "SuperGrok",
					input: { attempt },
					by: { kind: "person", person: owner.person },
				},
				ctx,
			),
		context,
	);
}

describe("the SuperGrok account", () => {
	it("is made from a finished sign-in and lists its catalog as a model provider", async () => {
		const provider = await makeAccount(await signInAttempt({ models: FALLBACK_CATALOG, fetchedAt: 0 }));
		const read = await t.host.root(
			async (ctx) => {
				const ref = await ctx.get(
					GrokAccountKind.contract,
					{ workspace: store.pi, thing: provider },
					{ readyTimeout: 2000 },
				);
				const models = await ref.models.watch(ctx);
				const answer = {
					info: ref.info.value,
					models: models.value.rows.map((row) => row.model),
					refreshed: ref.modelsRefreshedAt.value,
					promptCache: ref.promptCache.value,
				};
				await models.stop();
				await assert.rejects(ref.signInAgain!({ attempt: "no-such-attempt" as AttemptId }, ctx));
				return answer;
			},
			context,
			{ principal: owner },
		);
		assert.equal(read.info.providerType, "xai-supergrok");
		assert.equal(read.info.providerName, "xAI SuperGrok");
		assert.equal(read.info.method, "oauth");
		assert.equal(read.info.status, "signedIn");
		assert.deepEqual(read.info.catalog, { kind: "listed" });
		assert.deepEqual(read.models, ["grok-4.5", "grok-build"]);
		assert.deepEqual(read.refreshed, { kind: "never" });
		assert.deepEqual(read.promptCache, { retention: "short", warm: true });
	});

	it("signs in again through Manage, replacing the credential and the catalog", async () => {
		const provider = await makeAccount(await signInAttempt({ models: FALLBACK_CATALOG, fetchedAt: 0 }));
		const second = await signInAttempt({ models: [FALLBACK_CATALOG[0]!], fetchedAt: 1_700_000_000_000 });
		const read = await t.host.root(
			async (ctx) => {
				const ref = await ctx.get(
					GrokAccountKind.contract,
					{ workspace: store.pi, thing: provider },
					{ readyTimeout: 2000 },
				);
				await ref.signInAgain!({ attempt: second }, ctx);
				const models = await until(ref.models, (list) => list.rows.length === 1, within("the new catalog", ctx));
				return { models: models.rows.map((row) => row.model), refreshed: ref.modelsRefreshedAt.value };
			},
			context,
			{ principal: owner },
		);
		assert.deepEqual(read.models, ["grok-4.5"]);
		assert.deepEqual(read.refreshed, { kind: "refreshed", at: 1_700_000_000_000 });
	});
});

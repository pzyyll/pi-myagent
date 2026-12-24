// The NewAPI gateway account on a real test server: made from a finished sign-in over the vault, then held as a model
// provider: its info, its models from the row's catalog, its refresh time and its Manage refusing a non-attempt.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type PiRoamPrincipal, until } from "@earendil-works/pi-roam/v1";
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
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { GatewayKind } from "../contract.ts";
import { modelsFromIds, settingsFromEnv } from "../logic.ts";

let t: TestServer;
let repository: ReturnType<typeof mirroredRoamRepository>;
let owner: Extract<PiRoamPrincipal, { kind: "person" }>;
let store: TestThings;

beforeEach(async () => {
	repository = mirroredRoamRepository(["newapi-provider"]);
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

async function signInAttempt(value: unknown): Promise<AttemptId> {
	return t.host.root(async (ctx) => {
		const signIns = await ctx.get(CredentialSignIns, { person: owner.person });
		return signIns.hold({ flow: flowOf(GatewayKind), credential: value }, ctx);
	}, context);
}

describe("the NewAPI gateway account", () => {
	it("is made from a finished sign-in and lists its catalog as a model provider", async () => {
		const settings = settingsFromEnv({ NEWAPI_MODELS: "qwen3-coder,gpt-5.4" });
		const models = modelsFromIds(["qwen3-coder", "gpt-5.4"], new Map(), "https://gw.example", settings);
		const fetchedAt = Date.now();
		const attempt = await signInAttempt({
			credential: { key: "sk-test", baseUrl: "https://gw.example" },
			catalog: { models, fetchedAt, listed: true },
		});
		const provider = await t.host.root(
			(ctx) =>
				store.make(
					{
						workspace: store.pi,
						kind: GatewayKind.name,
						name: "Gateway",
						input: { attempt },
						by: { kind: "person", person: owner.person },
					},
					ctx,
				),
			context,
		);
		const read = await t.host.root(
			async (ctx) => {
				const ref = await ctx.get(
					GatewayKind.contract,
					{ workspace: store.pi, thing: provider },
					{ readyTimeout: 2000 },
				);
				const listed = await ref.models.watch(ctx);
				const answer = {
					info: ref.info.value,
					models: listed.value.rows.map((row) => row.model),
					refreshed: ref.modelsRefreshedAt.value,
				};
				await listed.stop();
				await assert.rejects(ref.signInAgain!({ attempt: "no-such-attempt" as AttemptId }, ctx));
				return answer;
			},
			context,
			{ principal: owner },
		);
		assert.equal(read.info.providerType, "newapi");
		assert.equal(read.info.providerName, "NewAPI Gateway");
		assert.equal(read.info.method, "api_key");
		assert.equal(read.info.status, "signedIn");
		assert.deepEqual(read.models, ["gpt-5.4", "qwen3-coder"]);
		assert.deepEqual(read.refreshed, { kind: "refreshed", at: fetchedAt });
	});

	it("signs in again through Manage, replacing the credential and the catalog", async () => {
		const settings = settingsFromEnv({});
		const models = modelsFromIds(["qwen3-coder"], new Map(), "https://gw.example", settings);
		const attempt = await signInAttempt({
			credential: { key: "sk-test", baseUrl: "https://gw.example" },
			catalog: { models, fetchedAt: 1000, listed: true },
		});
		const provider = await t.host.root(
			(ctx) =>
				store.make(
					{
						workspace: store.pi,
						kind: GatewayKind.name,
						name: "Gateway",
						input: { attempt },
						by: { kind: "person", person: owner.person },
					},
					ctx,
				),
			context,
		);
		const second = await signInAttempt({
			credential: { key: "sk-second", baseUrl: "https://gw.example" },
			catalog: {
				models: modelsFromIds(["gpt-5.4"], new Map(), "https://gw.example", settings),
				fetchedAt: 1_700_000_000_000,
				listed: true,
			},
		});
		const read = await t.host.root(
			async (ctx) => {
				const ref = await ctx.get(
					GatewayKind.contract,
					{ workspace: store.pi, thing: provider },
					{ readyTimeout: 2000 },
				);
				await ref.signInAgain!({ attempt: second }, ctx);
				const listed = await until(ref.models, (list) => list.rows.length === 1, within("the new catalog", ctx));
				return { models: listed.rows.map((row) => row.model), refreshed: ref.modelsRefreshedAt.value };
			},
			context,
			{ principal: owner },
		);
		assert.deepEqual(read.models, ["gpt-5.4"]);
		assert.deepEqual(read.refreshed, { kind: "refreshed", at: 1_700_000_000_000 });
	});
});

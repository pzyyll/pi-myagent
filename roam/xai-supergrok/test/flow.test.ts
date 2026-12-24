// The SuperGrok sign-in flow's local-import path: it reads ~/.grok/auth.json on this machine, warms the catalog
// best-effort (no network here) and returns the credential and its catalog snapshot for the make to adopt.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { FALLBACK_CATALOG } from "../../../shared/xai-supergrok/catalog.ts";
import { authScopeKey } from "../paths.ts";
import { grokFlow } from "../server.ts";

const temps: string[] = [];
const originalHome = process.env.GROK_HOME;
const originalFetch = globalThis.fetch;
afterEach(() => {
	if (originalHome === undefined) delete process.env.GROK_HOME;
	else process.env.GROK_HOME = originalHome;
	globalThis.fetch = originalFetch;
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the SuperGrok sign-in flow", () => {
	it("imports the Grok Build session and returns its credential with the catalog snapshot", async () => {
		const dir = mkdtempSync(join(tmpdir(), "grok-flow-test-"));
		temps.push(dir);
		process.env.GROK_HOME = dir;
		writeFileSync(
			join(dir, "auth.json"),
			JSON.stringify({
				[authScopeKey()]: {
					key: "access-from-grok",
					auth_mode: "oidc",
					refresh_token: "refresh-from-grok",
					user_id: "user-3",
					email: "three@example.com",
					expires_at: new Date(Date.now() + 3_600_000).toISOString(),
				},
			}),
		);
		globalThis.fetch = (async () => {
			throw new Error("offline");
		}) as typeof fetch;
		const flow = grokFlow();
		assert.equal(flow.flow, "myroam.supergrok.account");
		assert.deepEqual(
			flow.methods.map((method) => method.method),
			["oauth", "import-grok"],
		);
		const interaction = { signal: new AbortController().signal, notify: () => {} };
		const result = (await flow.run(interaction as never, { method: "import-grok", thing: null }, {
			abortSignal: undefined,
		} as never)) as {
			credential: { access: string; refresh: string; email?: string };
			catalog: { models: { id: string }[]; fetchedAt: number };
		};
		assert.equal(result.credential.access, "access-from-grok");
		assert.equal(result.credential.refresh, "refresh-from-grok");
		assert.equal(result.credential.email, "three@example.com");
		assert.deepEqual(
			result.catalog.models.map((model) => model.id),
			FALLBACK_CATALOG.map((model) => model.id),
		);
		assert.equal(result.catalog.fetchedAt, 0);
	});
});

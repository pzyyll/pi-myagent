// Grok Build session import and SuperGrok credential mapping (no network).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	buildGrokAuthEntry,
	credentialsFromTokens,
	describeGrokAuthSession,
	EARLY_INVALIDATION_MS,
	importCredentialsFromGrokAuth,
	isGrokAuthExpired,
} from "../../../shared/xai-supergrok/grok-auth.ts";
import { authScopeKey } from "../paths.ts";

function jwt(payload: Record<string, unknown>): string {
	const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${encode({ alg: "none" })}.${encode(payload)}.sig`;
}

const temps: string[] = [];
afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("credentials from OIDC tokens", () => {
	it("maps the id token's identity and the access token's principal", () => {
		const now = new Date();
		const access = jwt({ principal_type: "User", principal_id: "p-1", team_id: "team-9" });
		const idToken = jwt({ sub: "user-1", email: "julian@example.com" });
		const credentials = credentialsFromTokens(
			{ accessToken: access, refreshToken: "refresh-1", expiresInSeconds: 3600, idToken },
			{ kind: "login", now },
		);
		assert.equal(credentials.access, access);
		assert.equal(credentials.refresh, "refresh-1");
		assert.equal(credentials.userId, "user-1");
		assert.equal(credentials.email, "julian@example.com");
		assert.equal(credentials.principalType, "User");
		assert.equal(credentials.principalId, "p-1");
		assert.equal(credentials.teamId, "team-9");
		assert.ok(Math.abs(credentials.expires - (now.getTime() + 3_600_000 - EARLY_INVALIDATION_MS)) < 1000);
	});

	it("keeps the previous profile on refresh and rotates tokens", () => {
		const access = jwt({ principal_type: "Team", principal_id: "team-1" });
		const credentials = credentialsFromTokens(
			{ accessToken: access, refreshToken: "refresh-2" },
			{
				kind: "refresh",
				previousCredentials: {
					access: "old",
					refresh: "refresh-1",
					expires: 0,
					email: "old@example.com",
					firstName: "J",
				},
			},
		);
		assert.equal(credentials.refresh, "refresh-2");
		assert.equal(credentials.userId, "team-1");
		assert.equal(credentials.teamId, "team-1");
		assert.equal(credentials.email, undefined);
		assert.equal(credentials.firstName, "J");
	});

	it("treats a token inside the early-invalidation window as expired", () => {
		const entry = buildGrokAuthEntry({
			accessToken: "a",
			refreshToken: "r",
			expiresInSeconds: 600,
			now: new Date(1_000_000),
		});
		assert.equal(isGrokAuthExpired(entry, 1_000_000 + 100_000), false);
		assert.equal(isGrokAuthExpired(entry, 1_000_000 + 300_001), true);
	});
});

describe("importing ~/.grok/auth.json", () => {
	it("reads the OIDC scope entry, read-only, and describes its session", () => {
		const dir = mkdtempSync(join(tmpdir(), "grok-auth-test-"));
		temps.push(dir);
		const path = join(dir, "auth.json");
		const access = jwt({ sub: "user-7", principal_type: "User" });
		writeFileSync(
			path,
			JSON.stringify({
				[authScopeKey()]: {
					key: access,
					auth_mode: "oidc",
					refresh_token: "refresh-7",
					user_id: "user-7",
					email: "seven@example.com",
					expires_at: new Date(Date.now() + 3_600_000).toISOString(),
				},
			}),
		);
		const imported = importCredentialsFromGrokAuth(path);
		assert.equal(imported?.access, access);
		assert.equal(imported?.refresh, "refresh-7");
		assert.equal(imported?.userId, "user-7");
		assert.equal(describeGrokAuthSession(imported!), "seven@example.com");
	});

	it("answers undefined when the file is missing or holds no refresh token", () => {
		assert.equal(importCredentialsFromGrokAuth(join(tmpdir(), "no-such-grok-auth", "auth.json")), undefined);
		const dir = mkdtempSync(join(tmpdir(), "grok-auth-test-"));
		temps.push(dir);
		const path = join(dir, "auth.json");
		writeFileSync(path, JSON.stringify({ [authScopeKey()]: { key: "k", auth_mode: "oidc" } }));
		assert.equal(importCredentialsFromGrokAuth(path), undefined);
	});
});

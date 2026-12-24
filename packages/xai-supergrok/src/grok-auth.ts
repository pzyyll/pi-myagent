// Shared xAI OAuth: Grok Build session import, credential construction and token requests.
// Hosts keep their own sign-in prompts, callbacks and cache paths.

import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { URLSearchParams } from "node:url";
import { isRecord, peekJwtUserId } from "./catalog.ts";

export const OIDC_ISSUER = "https://auth.x.ai";
export const OIDC_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";

/** Match grok-build early_invalidation (5 minutes) so Pi refreshes with the same margin. */
export const EARLY_INVALIDATION_MS = 300_000;
/** Fallback TTL when expires_at is missing (grok-build TOKEN_TTL = 30 days). */
export const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const TOKEN_URL = "https://auth.x.ai/oauth2/token";
const DEVICE_AUTHORIZATION_URL = "https://auth.x.ai/oauth2/device/code";
const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const SCOPE =
	"openid profile email offline_access grok-cli:access api:access conversations:read conversations:write workspaces:read workspaces:write";
const GROK_CLIENT_VERSION = "1.0.46";
const CLIENT_SURFACE = "ui";
const OAUTH_REFERRER = "grok-build";
const DEVICE_CODE_DEFAULT_INTERVAL_SECONDS = 5;
const DEVICE_CODE_MIN_INTERVAL_MS = 1_000;
const DEVICE_CODE_SLOW_DOWN_INCREMENT_MS = 5_000;
const DEVICE_CODE_DEFAULT_EXPIRES_SECONDS = 5 * 60;
const OAUTH_POLLING_SAFETY_MARGIN_MS = 3_000;

export type GrokAuthMode = "web_login" | "oidc" | "external" | "api_key";

/** Subset of grok-build `GrokAuth` needed for session OAuth + refresh. */
export interface GrokAuthEntry {
	key: string;
	auth_mode: GrokAuthMode | string;
	create_time?: string;
	user_id?: string;
	email?: string | null;
	first_name?: string | null;
	last_name?: string | null;
	profile_image_asset_id?: string | null;
	principal_type?: string | null;
	principal_id?: string | null;
	team_id?: string | null;
	team_name?: string | null;
	team_role?: string | null;
	organization_id?: string | null;
	organization_name?: string | null;
	organization_role?: string | null;
	coding_data_retention_opt_out?: boolean;
	refresh_token?: string | null;
	expires_at?: string | null;
	oidc_issuer?: string | null;
	oidc_client_id?: string | null;
	user_blocked_reason?: string | null;
	team_blocked_reasons?: string[];
	[key: string]: unknown;
}

export type GrokAuthStore = Record<string, GrokAuthEntry>;

/** A SuperGrok session OAuth credential plus the metadata needed to refresh it. */
export interface SuperGrokCredential {
	/** The bearer access token. */
	access: string;
	/** The rotating refresh token. */
	refresh: string;
	/** Epoch ms after which the access token is refreshed (hard expiry less the early-invalidation margin). */
	expires: number;
	userId?: string;
	email?: string;
	firstName?: string;
	lastName?: string;
	principalType?: string;
	principalId?: string;
	teamId?: string;
	codingDataRetentionOptOut?: boolean;
	oidcIssuer?: string;
	oidcClientId?: string;
	/** ISO create_time carried from an optional Grok import. */
	createTime?: string;
	[key: string]: unknown;
}

/** The credential's name in the functions below. */
export type SuperGrokCredentials = SuperGrokCredential;

export interface XaiTokenResponse {
	access_token?: string;
	refresh_token?: string;
	expires_in?: number;
	token_type?: string;
	scope?: string;
	id_token?: string;
}

export interface DeviceCodeResponse {
	device_code?: string;
	user_code?: string;
	verification_uri?: string;
	verification_uri_complete?: string;
	expires_in?: number;
	interval?: number;
}

/** auth.json scope key: `{issuer}::{client_id}` (grok-build GrokComConfig::auth_scope). */
export function authScopeKey(issuer: string = OIDC_ISSUER, clientId: string = OIDC_CLIENT_ID): string {
	return `${issuer.replace(/\/+$/, "")}::${clientId}`;
}

export function isGrokAuthEntry(value: unknown): value is GrokAuthEntry {
	if (!isRecord(value)) return false;
	return typeof value.key === "string" && value.key.length > 0;
}

export function readGrokAuthStore(path: string): GrokAuthStore {
	try {
		const raw = readFileSync(path, "utf8").trim();
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed)) return {};
		const store: GrokAuthStore = {};
		for (const [scope, entry] of Object.entries(parsed)) {
			if (isGrokAuthEntry(entry)) store[scope] = entry;
		}
		return store;
	} catch {
		return {};
	}
}

function isSessionAuthMode(mode: string | undefined): boolean {
	// grok-build AuthMode::is_session_auth — Oidc / legacy WebLogin only.
	const m = (mode ?? "oidc").toLowerCase();
	return m === "oidc" || m === "web_login" || m === "grok";
}

/**
 * Prefer the active xAI OIDC scope, else first entry with refresh_token + oidc_issuer.
 * Skips legacy WebLogin-only entries when a proper OIDC entry exists.
 */
export function findSessionAuth(
	store: GrokAuthStore,
	preferredScope: string = authScopeKey(),
): { scope: string; entry: GrokAuthEntry } | undefined {
	const preferred = store[preferredScope];
	if (preferred?.refresh_token && isSessionAuthMode(String(preferred.auth_mode))) {
		return { scope: preferredScope, entry: preferred };
	}

	for (const [scope, entry] of Object.entries(store)) {
		if (!entry.refresh_token || !entry.oidc_issuer) continue;
		if (!isSessionAuthMode(String(entry.auth_mode))) continue;
		// Skip pure WebLogin if we can (server path is high-volume fragile).
		if (String(entry.auth_mode).toLowerCase() === "web_login") continue;
		return { scope, entry };
	}

	// Last resort: preferred scope even without refresh (read-only use).
	if (preferred?.key) return { scope: preferredScope, entry: preferred };
	return undefined;
}

function parseIsoMs(value: string | null | undefined): number | undefined {
	if (!value) return undefined;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : undefined;
}

/** grok-build is_expired_with_buffer — true when within early-invalidation of expiry. */
export function isGrokAuthExpired(entry: GrokAuthEntry, nowMs: number = Date.now()): boolean {
	const expiresMs = parseIsoMs(entry.expires_at ?? undefined);
	if (expiresMs !== undefined) {
		return nowMs >= expiresMs - EARLY_INVALIDATION_MS;
	}
	const createdMs = parseIsoMs(entry.create_time) ?? nowMs;
	return nowMs >= createdMs + TOKEN_TTL_MS - EARLY_INVALIDATION_MS;
}

export function grokAuthToCredentials(entry: GrokAuthEntry): SuperGrokCredential {
	const expiresMs = parseIsoMs(entry.expires_at ?? undefined);
	const createdMs = parseIsoMs(entry.create_time) ?? Date.now();
	const hardExpiry = expiresMs ?? createdMs + TOKEN_TTL_MS;
	const expires = Math.max(Date.now(), hardExpiry - EARLY_INVALIDATION_MS);

	const userId = (typeof entry.user_id === "string" && entry.user_id) || peekJwtUserId(entry.key) || undefined;

	return {
		access: entry.key,
		refresh: entry.refresh_token ?? "",
		expires,
		...(userId ? { userId } : {}),
		...(entry.email ? { email: entry.email } : {}),
		...(entry.first_name ? { firstName: entry.first_name } : {}),
		...(entry.last_name ? { lastName: entry.last_name } : {}),
		...(entry.principal_type ? { principalType: entry.principal_type } : {}),
		...(entry.principal_id ? { principalId: entry.principal_id } : {}),
		...(entry.team_id ? { teamId: entry.team_id } : {}),
		...(typeof entry.coding_data_retention_opt_out === "boolean"
			? { codingDataRetentionOptOut: entry.coding_data_retention_opt_out }
			: {}),
		...(entry.oidc_issuer ? { oidcIssuer: entry.oidc_issuer } : {}),
		...(entry.oidc_client_id ? { oidcClientId: entry.oidc_client_id } : {}),
		...(entry.create_time ? { createTime: entry.create_time } : {}),
	};
}

/** Import usable SuperGrok credentials from ~/.grok/auth.json when present (read-only). */
export function importCredentialsFromGrokAuth(
	path: string,
	preferredScope: string = authScopeKey(),
): SuperGrokCredential | undefined {
	const found = findSessionAuth(readGrokAuthStore(path), preferredScope);
	if (!found?.entry.refresh_token) return undefined;
	return grokAuthToCredentials(found.entry);
}

/** Human-readable identity for the /login import option. */
export function describeGrokAuthSession(credentials: SuperGrokCredential): string {
	return credentials.email || credentials.userId || "existing session";
}

function decodeJwtPayload(token: string): Record<string, unknown> | undefined {
	const parts = token.split(".");
	if (parts.length < 2 || !parts[1]) return undefined;
	try {
		const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/") + "===".slice((parts[1].length + 3) % 4);
		const payload: unknown = JSON.parse(globalThis.atob(padded));
		return isRecord(payload) ? payload : undefined;
	} catch {
		return undefined;
	}
}

function firstString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
	for (const key of keys) {
		const value = obj[key];
		if (typeof value === "string" && value.length > 0) return value;
	}
	return undefined;
}

/** Build a GrokAuth entry from OIDC token response fields + optional previous profile. */
export function buildGrokAuthEntry(input: {
	accessToken: string;
	refreshToken: string;
	expiresInSeconds?: number;
	issuer?: string;
	clientId?: string;
	idToken?: string;
	previous?: GrokAuthEntry;
	now?: Date;
}): GrokAuthEntry {
	const now = input.now ?? new Date();
	// Principal claims live in the access_token (xAI-specific, peeked unverified).
	const accessClaims = decodeJwtPayload(input.accessToken) ?? {};
	// User identity (sub) and email live in the id_token, NOT the access_token.
	const idClaims = input.idToken ? (decodeJwtPayload(input.idToken) ?? {}) : {};
	const prev = input.previous;

	const principalType =
		firstString(accessClaims, "principal_type", "principalType") ?? prev?.principal_type ?? undefined;
	const principalId = firstString(accessClaims, "principal_id", "principalId") ?? prev?.principal_id ?? undefined;
	const tokenTeamId = firstString(accessClaims, "team_id", "teamId") ?? undefined;
	const idSub = firstString(idClaims, "sub", "user_id", "userId");
	const idEmail = firstString(idClaims, "email");

	// Team/Org principal override: token represents the team/org, not the user.
	// Matches grok-build build_auth: user_id = principal_id, email = None.
	let userId: string;
	let email: string | undefined;
	let teamId: string | undefined;
	let organizationId: string | undefined;
	if (principalType === "Team" && principalId) {
		userId = principalId;
		email = undefined;
		teamId = principalId;
	} else if (principalType === "Organization" && principalId) {
		userId = principalId;
		email = undefined;
		organizationId = principalId;
	} else {
		userId = idSub ?? prev?.user_id ?? "";
		email = idEmail ?? prev?.email ?? undefined;
		teamId = tokenTeamId ?? prev?.team_id ?? undefined;
	}

	const expiresAt =
		input.expiresInSeconds && input.expiresInSeconds > 0
			? new Date(now.getTime() + input.expiresInSeconds * 1000).toISOString()
			: (prev?.expires_at ?? undefined);

	return {
		key: input.accessToken,
		auth_mode: "oidc",
		create_time: prev?.create_time ?? now.toISOString(),
		user_id: userId,
		email: email ?? null,
		first_name: prev?.first_name ?? null,
		last_name: prev?.last_name ?? null,
		profile_image_asset_id: prev?.profile_image_asset_id ?? null,
		principal_type: principalType ?? null,
		principal_id: principalId ?? null,
		team_id: teamId ?? null,
		team_name: prev?.team_name ?? null,
		team_role: prev?.team_role ?? null,
		organization_id: organizationId ?? prev?.organization_id ?? null,
		organization_name: prev?.organization_name ?? null,
		organization_role: prev?.organization_role ?? null,
		coding_data_retention_opt_out: prev?.coding_data_retention_opt_out ?? false,
		user_blocked_reason: prev?.user_blocked_reason ?? null,
		team_blocked_reasons: prev?.team_blocked_reasons ?? [],
		refresh_token: input.refreshToken,
		expires_at: expiresAt ?? null,
		oidc_issuer: input.issuer ?? prev?.oidc_issuer ?? OIDC_ISSUER,
		oidc_client_id: input.clientId ?? prev?.oidc_client_id ?? OIDC_CLIENT_ID,
	};
}

/**
 * Build Pi-owned SuperGrok credentials from OIDC tokens.
 * Never writes ~/.grok/auth.json — Pi persists only under ~/.pi/agent/auth.json.
 */
export function credentialsFromTokens(
	tokens: {
		accessToken: string;
		refreshToken: string;
		expiresInSeconds?: number;
		idToken?: string;
	},
	opts?: {
		previousCredentials?: SuperGrokCredential;
		kind?: "login" | "refresh";
		now?: Date;
	},
): SuperGrokCredential {
	const kind = opts?.kind ?? "login";
	const previous =
		kind === "refresh" && opts?.previousCredentials
			? {
					key: opts.previousCredentials.access,
					auth_mode: "oidc",
					refresh_token: opts.previousCredentials.refresh,
					user_id: opts.previousCredentials.userId,
					email: opts.previousCredentials.email,
					first_name: opts.previousCredentials.firstName,
					last_name: opts.previousCredentials.lastName,
					principal_type: opts.previousCredentials.principalType,
					principal_id: opts.previousCredentials.principalId,
					team_id: opts.previousCredentials.teamId,
					coding_data_retention_opt_out: opts.previousCredentials.codingDataRetentionOptOut,
					oidc_issuer: opts.previousCredentials.oidcIssuer ?? OIDC_ISSUER,
					oidc_client_id: opts.previousCredentials.oidcClientId ?? OIDC_CLIENT_ID,
					create_time: opts.previousCredentials.createTime,
				}
			: undefined;

	const entry = buildGrokAuthEntry({
		accessToken: tokens.accessToken,
		refreshToken: tokens.refreshToken,
		expiresInSeconds: tokens.expiresInSeconds,
		idToken: tokens.idToken,
		issuer: previous?.oidc_issuer ?? OIDC_ISSUER,
		clientId: previous?.oidc_client_id ?? OIDC_CLIENT_ID,
		previous: kind === "refresh" ? previous : undefined,
		now: opts?.now,
	});

	return grokAuthToCredentials(entry);
}

function authHeaders(): Record<string, string> {
	return {
		"Content-Type": "application/x-www-form-urlencoded",
		Accept: "application/json",
		"x-grok-client-version": GROK_CLIENT_VERSION,
		"x-grok-client-surface": CLIENT_SURFACE,
	};
}

export interface DeviceCodeTiming {
	readonly intervalSeconds: number;
	readonly expiresInSeconds: number;
}

/** Positive device-code interval and expiry seconds, with 5 s and 5 min defaults. */
export function deviceCodeTiming(device: Pick<DeviceCodeResponse, "interval" | "expires_in">): DeviceCodeTiming {
	return {
		intervalSeconds: positiveSeconds(device.interval, DEVICE_CODE_DEFAULT_INTERVAL_SECONDS),
		expiresInSeconds: positiveSeconds(device.expires_in, DEVICE_CODE_DEFAULT_EXPIRES_SECONDS),
	};
}

function positiveSeconds(value: unknown, fallback: number): number {
	const seconds = Number(value);
	return Number.isFinite(seconds) && seconds > 0 ? seconds : fallback;
}

async function responseText(response: Response): Promise<string> {
	return response.text().catch(() => "");
}

export async function requestDeviceCode(
	signal?: AbortSignal,
): Promise<Required<Pick<DeviceCodeResponse, "device_code" | "user_code" | "verification_uri">> & DeviceCodeResponse> {
	const response = await globalThis.fetch(DEVICE_AUTHORIZATION_URL, {
		method: "POST",
		headers: authHeaders(),
		body: new URLSearchParams({ client_id: OIDC_CLIENT_ID, scope: SCOPE, referrer: OAUTH_REFERRER }).toString(),
		signal,
	});
	if (!response.ok) {
		const detail = await responseText(response);
		throw new Error(`xAI device code request failed (${response.status})${detail ? `: ${detail}` : ""}`);
	}
	const json = (await response.json()) as DeviceCodeResponse;
	if (!json.device_code || !json.user_code || !json.verification_uri) {
		throw new Error("xAI device code response is missing device_code / user_code / verification_uri");
	}
	return json as Required<Pick<DeviceCodeResponse, "device_code" | "user_code" | "verification_uri">> &
		DeviceCodeResponse;
}

export async function pollDeviceCodeToken(
	device: DeviceCodeResponse,
	opts: { signal?: AbortSignal; expiredMessage: string },
): Promise<XaiTokenResponse> {
	if (!device.device_code) throw new Error("xAI device code response is missing device_code");
	const timing = deviceCodeTiming(device);
	const expiresInMs = timing.expiresInSeconds * 1000;
	const deadline = Date.now() + expiresInMs;
	let intervalMs = Math.max(timing.intervalSeconds * 1000, DEVICE_CODE_MIN_INTERVAL_MS);

	while (Date.now() < deadline) {
		const response = await globalThis.fetch(TOKEN_URL, {
			method: "POST",
			headers: authHeaders(),
			body: new URLSearchParams({
				grant_type: DEVICE_CODE_GRANT_TYPE,
				client_id: OIDC_CLIENT_ID,
				device_code: device.device_code,
			}).toString(),
			signal: opts.signal,
		});
		if (response.ok) return (await response.json()) as XaiTokenResponse;

		const body = (await response.json().catch(() => ({}))) as { error?: string; error_description?: string };
		const remaining = Math.max(0, deadline - Date.now());
		if (body.error === "authorization_pending") {
			await sleep(Math.min(intervalMs + OAUTH_POLLING_SAFETY_MARGIN_MS, remaining), undefined, {
				signal: opts.signal,
			});
			continue;
		}
		if (body.error === "slow_down") {
			intervalMs += DEVICE_CODE_SLOW_DOWN_INCREMENT_MS;
			await sleep(Math.min(intervalMs + OAUTH_POLLING_SAFETY_MARGIN_MS, remaining), undefined, {
				signal: opts.signal,
			});
			continue;
		}
		if (body.error === "access_denied" || body.error === "authorization_denied") {
			throw new Error("xAI device authorization was denied");
		}
		if (body.error === "expired_token") throw new Error(opts.expiredMessage);
		const detail = body.error_description ?? body.error ?? "";
		throw new Error(`xAI device token exchange failed (${response.status})${detail ? `: ${detail}` : ""}`);
	}
	throw new Error("xAI device authorization timed out");
}

export async function refreshAccessToken(
	refreshToken: string,
	opts?: { principalType?: string; principalId?: string; signal?: AbortSignal },
): Promise<XaiTokenResponse> {
	const params = new URLSearchParams({
		grant_type: "refresh_token",
		refresh_token: refreshToken,
		client_id: OIDC_CLIENT_ID,
	});
	if (opts?.principalType) params.set("principal_type", opts.principalType);
	if (opts?.principalId) params.set("principal_id", opts.principalId);
	const response = await globalThis.fetch(TOKEN_URL, {
		method: "POST",
		headers: authHeaders(),
		body: params.toString(),
		signal: opts?.signal,
	});
	if (!response.ok) {
		const detail = await responseText(response);
		throw new Error(`xAI token refresh failed (${response.status})${detail ? `: ${detail}` : ""}`);
	}
	return (await response.json()) as XaiTokenResponse;
}

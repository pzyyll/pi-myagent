// The SuperGrok account kind on the server: its credential (OAuth tokens in the vault), the catalog (in its row),
// the sign-in flow (device code, or a read-only import of ~/.grok/auth.json) and its model definitions.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { URLSearchParams } from "node:url";
import {
	type Ctx,
	defineFacet,
	type EpochMs,
	eq,
	invalid,
	type JsonValue,
	json,
	method,
	nul,
	num,
	obj,
	opt,
	type PiRoamPrincipal,
	PluginError,
	queries,
	query,
	str,
	type Tx,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { type FlowName, flowOf } from "@earendil-works/pi-roam/v1/auth";
import {
	DEFAULT_PROMPT_CACHE,
	type ModelId,
	ModelId as ModelIdSchema,
	type ModelInfo,
	type ModelProviderInfo,
	type ModelsRefreshedAt,
	PromptCache,
	ProviderId,
	type ProviderTypeId,
	type RequestAuth,
} from "@earendil-works/pi-roam/v1/providers";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { type CredentialFlow, CredentialFlows, saveSignInCredential } from "@earendil-works/pi-roam/v1/server/auth";
import { ModelDefinitions, ModelRows, modelRows, setPromptCache } from "@earendil-works/pi-roam/v1/server/providers";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	type CatalogModel,
	FALLBACK_CATALOG,
	fetchModelsCatalogDetailed,
	isCatalogModel,
	peekJwtUserId,
} from "./catalog.ts";
import { AccountRowSchema, CatalogSchema, GrokAccountKind, SUPERGROK_PROVIDER } from "./contract.ts";
import {
	credentialsFromTokens,
	EARLY_INVALIDATION_MS,
	importCredentialsFromGrokAuth,
	type SuperGrokCredential,
} from "./grok-auth.ts";
import { messages } from "./messages.ts";
import { catalogToDefinition, ENV_AGENT_ID, ENV_USER_ID, oauthBaseUrl } from "./models.ts";
import { loadGrokBuildCatalog } from "./models-cache.ts";
import { grokAgentIdPath, OIDC_CLIENT_ID } from "./paths.ts";
import { xaiSuperGrokPlugin } from "./plugin.ts";

// ---------------------------------------------------------------------------------------------------------------
// Sign-in flow helpers (xAI OAuth device code, grok-build client headers)

const TOKEN_URL = "https://auth.x.ai/oauth2/token";
const DEVICE_AUTHORIZATION_URL = "https://auth.x.ai/oauth2/device/code";
const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const SCOPE =
	"openid profile email offline_access grok-cli:access api:access conversations:read conversations:write workspaces:read workspaces:write";
const GROK_CLIENT_VERSION = "1.0.46";
const CLIENT_SURFACE = "ui";
const CLIENT_MODE_VALUE = "interactive";
const TOKEN_AUTH_VALUE = "xai-grok-cli";
const OAUTH_REFERRER = "grok-build";
const DEVICE_CODE_DEFAULT_INTERVAL_MS = 5_000;
const DEVICE_CODE_MIN_INTERVAL_MS = 1_000;
const DEVICE_CODE_SLOW_DOWN_INCREMENT_MS = 5_000;
const DEVICE_CODE_DEFAULT_EXPIRES_MS = 5 * 60 * 1000;
const OAUTH_POLLING_SAFETY_MARGIN_MS = 3_000;

const METHOD_OAUTH = "oauth";
const METHOD_IMPORT = "import-grok";

interface XaiTokenResponse {
	access_token?: string;
	refresh_token?: string;
	expires_in?: number;
	id_token?: string;
}

interface DeviceCodeResponse {
	device_code?: string;
	user_code?: string;
	verification_uri?: string;
	verification_uri_complete?: string;
	expires_in?: number;
	interval?: number;
}

function authHeaders(): Record<string, string> {
	return {
		"Content-Type": "application/x-www-form-urlencoded",
		Accept: "application/json",
		"x-grok-client-version": GROK_CLIENT_VERSION,
		"x-grok-client-surface": CLIENT_SURFACE,
	};
}

function positiveSecondsToMs(value: unknown, defaultMs: number): number {
	const seconds = Number(value);
	return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : defaultMs;
}

async function responseText(response: Response): Promise<string> {
	return response.text().catch(() => "");
}

async function requestDeviceCode(
	signal: AbortSignal,
): Promise<DeviceCodeResponse & Required<Pick<DeviceCodeResponse, "device_code" | "user_code" | "verification_uri">>> {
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
	return json as DeviceCodeResponse &
		Required<Pick<DeviceCodeResponse, "device_code" | "user_code" | "verification_uri">>;
}

async function pollDeviceCodeToken(device: DeviceCodeResponse, signal: AbortSignal): Promise<XaiTokenResponse> {
	if (!device.device_code) throw new Error("xAI device code response is missing device_code");
	const expiresInMs = positiveSecondsToMs(device.expires_in, DEVICE_CODE_DEFAULT_EXPIRES_MS);
	const deadline = Date.now() + expiresInMs;
	let intervalMs = Math.max(
		positiveSecondsToMs(device.interval, DEVICE_CODE_DEFAULT_INTERVAL_MS),
		DEVICE_CODE_MIN_INTERVAL_MS,
	);

	while (Date.now() < deadline) {
		const response = await globalThis.fetch(TOKEN_URL, {
			method: "POST",
			headers: authHeaders(),
			body: new URLSearchParams({
				grant_type: DEVICE_CODE_GRANT_TYPE,
				client_id: OIDC_CLIENT_ID,
				device_code: device.device_code,
			}).toString(),
			signal,
		});
		if (response.ok) return (await response.json()) as XaiTokenResponse;

		const body = (await response.json().catch(() => ({}))) as { error?: string; error_description?: string };
		const remaining = Math.max(0, deadline - Date.now());
		if (body.error === "authorization_pending") {
			await sleep(Math.min(intervalMs + OAUTH_POLLING_SAFETY_MARGIN_MS, remaining), undefined, { signal });
			continue;
		}
		if (body.error === "slow_down") {
			intervalMs += DEVICE_CODE_SLOW_DOWN_INCREMENT_MS;
			await sleep(Math.min(intervalMs + OAUTH_POLLING_SAFETY_MARGIN_MS, remaining), undefined, { signal });
			continue;
		}
		if (body.error === "access_denied" || body.error === "authorization_denied") {
			throw new Error("xAI device authorization was denied");
		}
		if (body.error === "expired_token") throw new Error("xAI device code expired - please sign in again");
		const detail = body.error_description ?? body.error ?? "";
		throw new Error(`xAI device token exchange failed (${response.status})${detail ? `: ${detail}` : ""}`);
	}
	throw new Error("xAI device authorization timed out");
}

async function refreshAccessToken(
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

// ---------------------------------------------------------------------------------------------------------------
// Errors

type MessageKey = "notSignedIn" | "refreshFailed" | "signInAgainFailed" | "importMissing";

/** An error of this plugin, carrying a fixed message key and what happened as details. */
function grokError(key: MessageKey, details = ""): PluginError {
	return new PluginError(
		xaiSuperGrokPlugin.id("problem"),
		details === "" ? `myroam.xai-supergrok: ${key}` : `myroam.xai-supergrok: ${key}: ${details}`,
		{ message: messages.message(key), details },
	);
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------------------------------------------
// Catalog snapshots

/** A catalog snapshot as this plugin keeps it in an account's row and a finished sign-in's metadata. */
interface CatalogSnapshot {
	models: CatalogModel[];
	fetchedAt: number;
	etag?: string;
}

function fallbackSnapshot(): CatalogSnapshot {
	return { models: FALLBACK_CATALOG, fetchedAt: 0 };
}

/** Best-effort warm start: the remote catalog, else ~/.grok/models_cache.json, else the fallback models. */
async function warmCatalog(credential: SuperGrokCredential, signal?: AbortSignal): Promise<CatalogSnapshot> {
	const baseUrl = oauthBaseUrl();
	try {
		const result = await fetchModelsCatalogDetailed(
			baseUrl,
			{
				accessToken: credential.access,
				clientVersion: GROK_CLIENT_VERSION,
				tokenAuthValue: TOKEN_AUTH_VALUE,
				clientModeValue: CLIENT_MODE_VALUE,
				userId: credential.userId,
				email: credential.email,
			},
			signal,
		);
		if (result.models.length > 0) {
			return { models: result.models, fetchedAt: Date.now(), ...(result.etag ? { etag: result.etag } : {}) };
		}
	} catch {
		// Keep the warm start or the fallback.
	}
	const warm = loadGrokBuildCatalog();
	if (warm) return { models: warm.models, fetchedAt: 0, ...(warm.etag ? { etag: warm.etag } : {}) };
	return fallbackSnapshot();
}

/** A finished sign-in's credential and the catalog it warmed (JSON: Auth holds it until its thing adopts it). */
export type GrokSignInResult = { credential: SuperGrokCredential; catalog: CatalogSnapshot };

function normalizeSnapshot(value: unknown): CatalogSnapshot | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const record = value as Record<string, unknown>;
	if (!Array.isArray(record.models)) return undefined;
	const models = record.models.filter(isCatalogModel);
	if (models.length === 0) return undefined;
	const fetchedAt = typeof record.fetchedAt === "number" && Number.isFinite(record.fetchedAt) ? record.fetchedAt : 0;
	return { models, fetchedAt, ...(typeof record.etag === "string" && record.etag ? { etag: record.etag } : {}) };
}

function credentialOf(raw: unknown): SuperGrokCredential {
	if (typeof raw !== "object" || raw === null)
		throw grokError("signInAgainFailed", "the sign-in returned no credential");
	const record = raw as Record<string, unknown>;
	if (typeof record.access !== "string" || record.access === "" || typeof record.refresh !== "string") {
		throw grokError("signInAgainFailed", "the sign-in returned no usable token");
	}
	const expires = typeof record.expires === "number" && Number.isFinite(record.expires) ? record.expires : Date.now();
	const read = (key: string) => (typeof record[key] === "string" ? (record[key] as string) : undefined);
	return {
		access: record.access,
		refresh: record.refresh,
		expires,
		...(read("userId") ? { userId: read("userId") } : {}),
		...(read("email") ? { email: read("email") } : {}),
		...(read("firstName") ? { firstName: read("firstName") } : {}),
		...(read("lastName") ? { lastName: read("lastName") } : {}),
		...(read("principalType") ? { principalType: read("principalType") } : {}),
		...(read("principalId") ? { principalId: read("principalId") } : {}),
		...(read("teamId") ? { teamId: read("teamId") } : {}),
		...(typeof record.codingDataRetentionOptOut === "boolean"
			? { codingDataRetentionOptOut: record.codingDataRetentionOptOut }
			: {}),
		...(read("oidcIssuer") ? { oidcIssuer: read("oidcIssuer") } : {}),
		...(read("oidcClientId") ? { oidcClientId: read("oidcClientId") } : {}),
		...(read("createTime") ? { createTime: read("createTime") } : {}),
	};
}

/** Splits a finished sign-in into the secret (the credential) and non-secret metadata (its warmed catalog). */
function prepareSignIn(raw: unknown): { value: SuperGrokCredential; metadata: CatalogSnapshot } {
	if (typeof raw !== "object" || raw === null) throw grokError("signInAgainFailed", "the sign-in returned no result");
	const result = raw as Partial<GrokSignInResult>;
	return {
		value: credentialOf(result.credential),
		metadata: normalizeSnapshot(result.catalog) ?? fallbackSnapshot(),
	};
}

// ---------------------------------------------------------------------------------------------------------------
// Agent id: ~/.grok/agent_id when present, else a stable host-derived id (as grok-build does).

let agentId: string | undefined;
function resolveAgentId(): string {
	if (agentId !== undefined) return agentId;
	try {
		const cached = readFileSync(grokAgentIdPath(), "utf8").trim();
		if (cached.length > 0) {
			agentId = cached;
			return cached;
		}
	} catch {
		// No Grok Build agent id on this machine.
	}
	const host = hostname();
	if (host && host.length > 0) {
		agentId = createHash("sha1")
			.update(`agent_id:${host}`)
			.digest("hex")
			.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5");
	} else {
		agentId = crypto.randomUUID();
	}
	return agentId;
}

// ---------------------------------------------------------------------------------------------------------------
// Tables, values and local objects

/** One row per account: its secret's token, failure mark, and its catalog snapshot. */
const Accounts = xaiSuperGrokPlugin.table("accounts", {
	version: 1,
	columns: {
		provider: ProviderId,
		token: str(),
		failedAt: num(),
		models: json(CatalogSchema, { version: 1 }),
		fetchedAt: num(),
		etag: opt(str()),
	},
	key: ["provider"],
});

/** The prompt cache settings of an account: pi's defaults until its Manage changes them. */
const PromptCacheValue = xaiSuperGrokPlugin.thingValue(GrokAccountKind, "prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: DEFAULT_PROMPT_CACHE,
});

/** Server code of this plugin that reads and writes accounts. */
const Store = xaiSuperGrokPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** Account `provider`'s row, watched by the objects that derive from it. */
		rows: queries(AccountRowSchema, { one: obj({ provider: ProviderId }) }),
		row: method(obj({ provider: ProviderId }), union([AccountRowSchema, nul()])),
		insert: method(
			obj({
				provider: ProviderId,
				token: str(),
				models: CatalogSchema,
				fetchedAt: num(),
				etag: opt(str()),
			}),
			nul(),
		),
		replaceCredential: method(
			obj({
				provider: ProviderId,
				token: str(),
				oldToken: opt(str()),
				models: CatalogSchema,
				fetchedAt: num(),
				etag: opt(str()),
			}),
			nul(),
		),
		setCatalog: method(
			obj({ provider: ProviderId, models: CatalogSchema, fetchedAt: num(), etag: opt(str()) }),
			nul(),
		),
		setFailure: method(obj({ provider: ProviderId, failedAt: num() }), nul()),
		remove: method(obj({ provider: ProviderId }), nul()),
	},
});

/** The models of account `provider` as its `models` list and definitions read them. */
const Offered = xaiSuperGrokPlugin.local("offered", {
	version: 1,
	params: { provider: ProviderId },
	members: {
		rows: ModelRows,
		definition: method(obj({ model: ModelIdSchema }), unknown()),
	},
});

const MODEL_PROVIDER_NAME = "xAI SuperGrok";

function modelInfo(entry: CatalogModel): ModelInfo {
	return {
		model: entry.id as ModelId,
		name: entry.name,
		reasoning: entry.reasoning,
		contextWindow: entry.contextWindow,
		cost: { ...entry.cost },
	};
}

// ---------------------------------------------------------------------------------------------------------------
// The facet

export default defineFacet((host, self) => {
	host.serve(Store, (_params, object) => {
		const table = object.table(Accounts);
		const secrets = object.get(Secrets, {});
		const read = (provider: ProviderId, tx: Tx) => tx.get(table, { provider });
		return {
			rows: object.queries(
				table,
				{
					map: (found) => ({
						provider: found.provider,
						token: found.token,
						failedAt: found.failedAt,
						models: found.models,
						fetchedAt: found.fetchedAt,
						...(found.etag === undefined ? {} : { etag: found.etag }),
					}),
					reads: ["provider", "token", "failedAt", "models", "fetchedAt", "etag"],
				},
				{ one: ({ provider }) => query(Accounts).where((candidate) => eq(candidate.provider, provider)) },
			),
			row: ({ provider }, ctx) => object.tx(async (tx) => (await read(provider, tx)) ?? null, ctx),
			insert: async ({ provider, token, models, fetchedAt, etag }, ctx) => {
				await object.tx(async (tx) => {
					tx.put(table, {
						provider,
						token,
						failedAt: 0,
						models,
						fetchedAt,
						...(etag === undefined ? {} : { etag }),
					});
					return null;
				}, ctx);
				return null;
			},
			replaceCredential: async ({ provider, token, oldToken, models, fetchedAt, etag }, ctx) => {
				await object.tx(async (tx) => {
					tx.put(table, {
						provider,
						token,
						failedAt: 0,
						models,
						fetchedAt,
						...(etag === undefined ? {} : { etag }),
					});
					return null;
				}, ctx);
				if (oldToken !== undefined && oldToken !== token) {
					await secrets.remove({ thing: provider, token: oldToken }, ctx);
				}
				return null;
			},
			setCatalog: async ({ provider, models, fetchedAt, etag }, ctx) => {
				await object.tx(async (tx) => {
					const current = await read(provider, tx);
					if (current === undefined) return null;
					tx.put(table, {
						provider,
						token: current.token,
						failedAt: current.failedAt,
						models,
						fetchedAt,
						...(etag === undefined ? {} : { etag }),
					});
					return null;
				}, ctx);
				return null;
			},
			setFailure: async ({ provider, failedAt }, ctx) => {
				await object.tx(async (tx) => {
					const current = await read(provider, tx);
					if (current === undefined) return null;
					tx.put(table, {
						provider,
						token: current.token,
						failedAt,
						models: current.models,
						fetchedAt: current.fetchedAt,
						...(current.etag === undefined ? {} : { etag: current.etag }),
					});
					return null;
				}, ctx);
				return null;
			},
			remove: async ({ provider }, ctx) => {
				await object.tx(async (tx) => {
					tx.delete(table, { provider });
					return null;
				}, ctx);
				return null;
			},
		};
	});

	host.serve(Offered, ({ provider }, object) => {
		const store = object.get(Store, {});
		const row = object.liveQuery(store.rows.one, { provider }, { first: 1 });
		const infos = object.derive([row], ([{ rows }]) => (rows[0]?.models ?? []).map(modelInfo));
		return {
			rows: modelRows(object, infos),
			definition: async ({ model }) => {
				const entry = row.value.rows[0]?.models.find((candidate) => candidate.id === model);
				return entry === undefined ? null : (catalogToDefinition(entry) as JsonValue);
			},
		};
	});

	thingServer(host, GrokAccountKind, {
		values: [PromptCacheValue],
		implement: ({ thing, caller, self: object }) => {
			const store = object.get(Store, {});
			const secrets = object.get(Secrets, {});
			const offered = object.get(Offered, { provider: thing });
			const row = object.liveQuery(store.rows.one, { provider: thing }, { first: 1 });
			const promptCache = PromptCacheValue.at(object, thing);
			let refreshing: Promise<SuperGrokCredential> | undefined;

			const currentRow = async (ctx: Ctx<PiRoamPrincipal>) => store.row({ provider: thing }, ctx);

			const readCredential = async (token: string, ctx: Ctx<PiRoamPrincipal>): Promise<SuperGrokCredential> => {
				const bytes = await secrets.get({ thing, token }, ctx);
				try {
					return credentialOf(JSON.parse(new TextDecoder().decode(bytes)));
				} finally {
					bytes.fill(0);
				}
			};

			const writeCredential = async (
				token: string,
				value: SuperGrokCredential,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<void> => {
				const bytes = new TextEncoder().encode(JSON.stringify(value));
				try {
					await secrets.replace({ thing, token, value: bytes }, ctx);
				} finally {
					bytes.fill(0);
				}
			};

			const refreshedCredential = async (
				token: string,
				credential: SuperGrokCredential,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<SuperGrokCredential> => {
				if (refreshing === undefined) {
					const work = (async () => {
						const tokens = await refreshAccessToken(credential.refresh, {
							principalType: credential.principalType,
							principalId: credential.principalId,
						});
						if (!tokens.access_token) throw new Error("xAI token refresh response is missing access_token");
						const next = credentialsFromTokens(
							{
								accessToken: tokens.access_token,
								refreshToken: tokens.refresh_token ?? credential.refresh,
								expiresInSeconds: typeof tokens.expires_in === "number" ? tokens.expires_in : undefined,
								idToken: tokens.id_token,
							},
							{ kind: "refresh", previousCredentials: credential },
						);
						if (!next.expires) next.expires = Date.now() + EARLY_INVALIDATION_MS;
						const latest = await store.row({ provider: thing }, ctx);
						if (latest !== null && latest.token === token) {
							await writeCredential(token, next, ctx);
							await store.setFailure({ provider: thing, failedAt: 0 }, ctx);
						}
						return next;
					})().finally(() => {
						if (refreshing === work) refreshing = undefined;
					});
					refreshing = work;
				}
				try {
					return await refreshing;
				} catch (error) {
					const latest = await store.row({ provider: thing }, ctx).catch(() => null);
					if (latest !== null && latest.token === token) {
						await store.setFailure({ provider: thing, failedAt: Date.now() }, ctx).catch(() => {});
					}
					throw grokError("signInAgainFailed", messageOf(error));
				}
			};

			return {
				info: object.derive([row], ([{ rows }]): ModelProviderInfo => ({
					providerType: SUPERGROK_PROVIDER as ProviderTypeId,
					providerName: MODEL_PROVIDER_NAME,
					method: "oauth",
					status: rows[0] !== undefined && rows[0].failedAt > 0 ? "signInAgain" : "signedIn",
					catalog: { kind: "listed" },
				})),
				models: object.list("models", offered.rows).value,
				authorize: async (_args, ctx): Promise<RequestAuth> => {
					const current = await currentRow(ctx);
					if (current === null) throw grokError("notSignedIn");
					let credential: SuperGrokCredential;
					try {
						credential = await readCredential(current.token, ctx);
					} catch (error) {
						throw grokError("notSignedIn", messageOf(error));
					}
					if (Date.now() >= credential.expires)
						credential = await refreshedCredential(current.token, credential, ctx);
					const env: Record<string, string> = { [ENV_AGENT_ID]: resolveAgentId() };
					const userId = credential.userId ?? peekJwtUserId(credential.access);
					if (userId) env[ENV_USER_ID] = userId;
					return { auth: { apiKey: credential.access }, env };
				},
				signInAgain: async ({ attempt }, ctx) => {
					if (caller.kind !== "person" || caller.person === undefined) {
						throw invalid("args", "myroam.xai-supergrok: a person signs in again");
					}
					const person = caller.person;
					const before = await currentRow(ctx);
					const flow = flowOfKind();
					const { token, metadata } = await saveSignInCredential(
						{ person, attempt, flow, thing, binding: "unbound" },
						(raw) => {
							const prepared = prepareSignIn(raw);
							return { value: prepared.value, metadata: prepared.metadata };
						},
						ctx,
					);
					await store.replaceCredential(
						{
							provider: thing,
							token,
							...(before === null ? {} : { oldToken: before.token }),
							models: metadata.models,
							fetchedAt: metadata.fetchedAt,
							...(metadata.etag === undefined ? {} : { etag: metadata.etag }),
						},
						ctx,
					);
					return null;
				},
				modelsRefreshedAt: object.derive([row], ([{ rows }]): ModelsRefreshedAt => {
					const at = rows[0]?.fetchedAt ?? 0;
					return at > 0 ? { kind: "refreshed", at: at as EpochMs } : { kind: "never" };
				}),
				refreshModels: async (_args, ctx) => {
					const current = await currentRow(ctx);
					if (current === null) throw grokError("notSignedIn");
					let credential: SuperGrokCredential;
					try {
						credential = await readCredential(current.token, ctx);
					} catch (error) {
						throw grokError("notSignedIn", messageOf(error));
					}
					if (Date.now() >= credential.expires)
						credential = await refreshedCredential(current.token, credential, ctx);
					try {
						const result = await fetchModelsCatalogDetailed(
							oauthBaseUrl(),
							{
								accessToken: credential.access,
								clientVersion: GROK_CLIENT_VERSION,
								tokenAuthValue: TOKEN_AUTH_VALUE,
								clientModeValue: CLIENT_MODE_VALUE,
								userId: credential.userId,
								email: credential.email,
							},
							ctx.abortSignal,
							current.etag ? { etag: current.etag } : undefined,
						);
						const models = result.notModified
							? current.models
							: result.models.length > 0
								? result.models
								: current.models.length > 0
									? current.models
									: FALLBACK_CATALOG;
						const etag = result.etag ?? current.etag;
						await store.setCatalog(
							{
								provider: thing,
								models,
								fetchedAt: Date.now(),
								...(etag === undefined ? {} : { etag }),
							},
							ctx,
						);
						return null;
					} catch (error) {
						throw grokError("refreshFailed", messageOf(error));
					}
				},
				promptCache: promptCache.value,
				setPromptCache: (change, ctx) => setPromptCache(promptCache, change, ctx),
			};
		},
		making: async ({ thing, input, by }, ctx) => {
			if (by.kind !== "person" || by.person === undefined) {
				throw invalid("args", "myroam.xai-supergrok: a person signs in to SuperGrok");
			}
			const flow = flowOfKind();
			const { token, metadata } = await saveSignInCredential(
				{ person: by.person, attempt: input.attempt, flow, thing, binding: "unbound" },
				(raw) => {
					const prepared = prepareSignIn(raw);
					return { value: prepared.value, metadata: prepared.metadata };
				},
				ctx,
			);
			await (
				await ctx.get(Store, {})
			).insert(
				{
					provider: thing as unknown as ProviderId,
					token,
					models: metadata.models,
					fetchedAt: metadata.fetchedAt,
					...(metadata.etag === undefined ? {} : { etag: metadata.etag }),
				},
				ctx,
			);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(Store, {})).remove({ provider: thing as unknown as ProviderId }, ctx);
		},
	});

	self.contribute(ModelDefinitions, [
		{
			kind: GrokAccountKind.name,
			definition: async (provider, model, ctx) => {
				const offered = await ctx.get(Offered, { provider });
				return ((await offered.definition({ model }, ctx)) ?? undefined) as JsonValue | undefined;
			},
		},
	]);
	self.contribute(CredentialFlows, [grokFlow()]);
});

/** The flow's name for this kind (`flowOf`, as Auth names a kind's flow). */
function flowOfKind(): FlowName {
	return flowOf(GrokAccountKind);
}

/** The credential flow: device code OAuth, or a read-only import of the Grok Build session. */
export function grokFlow(): CredentialFlow {
	return {
		flow: flowOfKind(),
		methods: [
			{ method: METHOD_OAUTH, label: messages.message("methodOauth") },
			{ method: METHOD_IMPORT, label: messages.message("methodImport") },
		],
		failures: "own",
		run: async (interaction, { method }, ctx) => {
			let credential: SuperGrokCredential;
			if (method === METHOD_IMPORT) {
				const imported = importCredentialsFromGrokAuth();
				if (!imported) throw new Error("No SuperGrok session was found in ~/.grok/auth.json on this machine.");
				credential = imported;
			} else if (method === METHOD_OAUTH) {
				const device = await requestDeviceCode(interaction.signal);
				interaction.notify({
					type: "device_code",
					userCode: device.user_code,
					verificationUri: device.verification_uri_complete ?? device.verification_uri,
					intervalSeconds: positiveSecondsToMs(device.interval, DEVICE_CODE_DEFAULT_INTERVAL_MS) / 1000,
					expiresInSeconds: positiveSecondsToMs(device.expires_in, DEVICE_CODE_DEFAULT_EXPIRES_MS) / 1000,
				});
				const tokens = await pollDeviceCodeToken(device, interaction.signal);
				if (!tokens.access_token) throw new Error("xAI token response is missing access_token");
				if (!tokens.refresh_token) throw new Error("xAI token response is missing refresh_token");
				credential = credentialsFromTokens(
					{
						accessToken: tokens.access_token,
						refreshToken: tokens.refresh_token,
						expiresInSeconds: typeof tokens.expires_in === "number" ? tokens.expires_in : undefined,
						idToken: tokens.id_token,
					},
					{ kind: "login" },
				);
			} else {
				throw new Error(`SuperGrok has no sign-in by ${method}`);
			}
			const catalog = await warmCatalog(credential, ctx.abortSignal);
			const result: GrokSignInResult = { credential, catalog };
			return result as unknown as JsonValue;
		},
	};
}

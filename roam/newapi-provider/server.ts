// The NewAPI gateway account kind on the server: its API key and base URL in the vault, its model catalog in its
// row, the sign-in flow (API key and gateway address), the catalog refresh and the model definitions.

import { spawnSync } from "node:child_process";
import {
	arr,
	bool,
	type Ctx,
	defineFacet,
	type EpochMs,
	eq,
	invalid,
	type JsonValue,
	json,
	map,
	method,
	nul,
	num,
	obj,
	oneOf,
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
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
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
import { GatewayKind } from "./contract.ts";
import {
	asRecord,
	DEFAULT_BASE_URL,
	getOpenAiBaseUrl,
	modelsFromEnvironment,
	modelsFromIds,
	NEWAPI_PROVIDER,
	type NewApiModelConfig,
	type NewApiSettings,
	normalizeGatewayBaseUrl,
	parsePublicModelMetadataEntries,
	settingsFromEnv,
	thinkingLevelsFor,
	toPublicModelMetadataMap,
	withDefaultUserAgent,
} from "./logic.ts";
import { messages } from "./messages.ts";
import { newapiPlugin } from "./plugin.ts";

// ---------------------------------------------------------------------------------------------------------------
// Errors

type MessageKey = "notSignedIn" | "refreshFailed" | "signInAgainFailed";

function newApiError(key: MessageKey, details = ""): PluginError {
	return new PluginError(
		newapiPlugin.id("problem"),
		details === "" ? `myroam.newapi: ${key}` : `myroam.newapi: ${key}: ${details}`,
		{ message: messages.message(key), details },
	);
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------------------------------------------
// Environment references and header values (on the server's machine, in the server's environment)

/** `$NAME`, `\${NAME}` and `$$\` from `value`, or `undefined` when a variable is not set. */
export function resolveEnvironmentReferences(
	value: string,
	env: Record<string, string | undefined> = process.env,
): string | undefined {
	let resolved = "";
	for (let index = 0; index < value.length; index++) {
		const char = value[index];
		if (char !== "$") {
			resolved += char;
			continue;
		}
		const next = value[index + 1];
		if (next === "$" || next === "!") {
			resolved += next;
			index++;
			continue;
		}
		if (next === "{") {
			const end = value.indexOf("}", index + 2);
			if (end === -1) {
				resolved += char;
				continue;
			}
			const envValue = env[value.slice(index + 2, end)];
			if (envValue === undefined) return undefined;
			resolved += envValue;
			index = end;
			continue;
		}
		const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(value.slice(index + 1));
		if (!match) {
			resolved += char;
			continue;
		}
		const envValue = env[match[0]];
		if (envValue === undefined) return undefined;
		resolved += envValue;
		index += match[0].length;
	}
	return resolved;
}

/** Runs a `!command` of a configured header value, at most 10 s, and answers its first line-trimmed output. */
function runShellCommand(command: string): string | undefined {
	try {
		const windows = process.platform === "win32";
		const shell = windows ? (process.env.ComSpec ?? "cmd.exe") : "/bin/sh";
		const args = windows ? ["/d", "/s", "/c", command] : ["-c", command];
		const result = spawnSync(shell, args, {
			encoding: "utf-8",
			timeout: 10_000,
			stdio: ["ignore", "pipe", "ignore"],
			shell: false,
			windowsHide: true,
		});
		if (!result.error && result.status === 0) {
			const output = (result.stdout ?? "").trim();
			return output.length > 0 ? output : undefined;
		}
	} catch {
		// Unresolved: the header is left out.
	}
	return undefined;
}

/** Resolves a header value: `!command` runs, else environment references are substituted. */
export function resolveHeaderValue(
	value: string,
	env: Record<string, string | undefined> = process.env,
): string | undefined {
	if (value.startsWith("!")) return runShellCommand(value.slice(1));
	return resolveEnvironmentReferences(value, env);
}

function resolvedHeaders(
	raw: Record<string, string>,
	env: Record<string, string | undefined> = process.env,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, value] of Object.entries(raw)) {
		const resolved = resolveHeaderValue(value, env);
		if (resolved !== undefined) out[name] = resolved;
	}
	return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Catalog discovery

/** What a discovery found: the models, when the gateway listed them (0: none listed; fallback models shown), and why not. */
interface Discovery {
	models: NewApiModelConfig[];
	fetchedAt: number;
	listed: boolean;
	reason?: string;
}

async function fetchMetadata(
	settings: NewApiSettings,
	signal?: AbortSignal,
): Promise<Map<string, import("./logic.ts").PublicModelMetadata>> {
	if (!settings.fetchModelMetadata) return new Map();
	try {
		const response = await globalThis.fetch(settings.modelsDevUrl, {
			headers: { "User-Agent": settings.userAgent },
			signal,
		});
		if (!response.ok) return new Map();
		const payload = asRecord(await response.json());
		if (!payload) return new Map();
		return toPublicModelMetadataMap(parsePublicModelMetadataEntries(payload));
	} catch {
		return new Map();
	}
}

/** GET &lt;gateway&gt;/v1/models with the gateway key; the ids it lists, sorted and unique. Throws on failure. */
async function fetchGatewayModelIds(
	key: string,
	baseUrl: string,
	settings: NewApiSettings,
	signal?: AbortSignal,
): Promise<string[]> {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${key}`,
		...resolvedHeaders(settings.extraHeaders),
	};
	const response = await globalThis.fetch(`${getOpenAiBaseUrl(baseUrl)}/models`, { headers, signal });
	if (!response.ok) {
		const text = await response.text().catch(() => "");
		throw new Error(`the gateway answered ${response.status}${text ? `: ${text.slice(0, 300)}` : ""}`);
	}
	const payload = asRecord(await response.json());
	const data = Array.isArray(payload?.data) ? payload.data : [];
	const ids = data
		.map((entry) => {
			const record = asRecord(entry);
			return typeof record?.id === "string" ? record.id.trim() : "";
		})
		.filter((id) => id.length > 0);
	return [...new Set(ids)].sort();
}

/** Discovers the gateway's models, best effort: on failure, the fallback models with `fetchedAt` 0. */
async function discoverCatalog(
	key: string,
	baseUrl: string,
	settings: NewApiSettings,
	signal?: AbortSignal,
): Promise<Discovery> {
	const metadata = await fetchMetadata(settings, signal);
	if (!settings.fetchModels || !settings.networkRefresh) {
		return { models: modelsFromEnvironment(metadata, baseUrl, settings), fetchedAt: 0, listed: false };
	}
	try {
		const ids = await fetchGatewayModelIds(key, baseUrl, settings, signal);
		const models =
			ids.length > 0
				? modelsFromIds(ids, metadata, baseUrl, settings)
				: modelsFromEnvironment(metadata, baseUrl, settings);
		return { models, fetchedAt: Date.now(), listed: true };
	} catch (error) {
		return {
			models: modelsFromEnvironment(metadata, baseUrl, settings),
			fetchedAt: 0,
			listed: false,
			reason: messageOf(error),
		};
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Sign-in payloads

interface NewApiCredential {
	key: string;
	baseUrl: string;
}

interface CatalogSnapshot {
	models: NewApiModelConfig[];
	fetchedAt: number;
	listed?: boolean;
}

export type NewApiSignInResult = { credential: NewApiCredential; catalog: CatalogSnapshot };

function credentialOf(raw: unknown, fallbackBaseUrl: string): NewApiCredential {
	if (typeof raw !== "object" || raw === null)
		throw newApiError("signInAgainFailed", "the sign-in returned no credential");
	const record = raw as Record<string, unknown>;
	if (typeof record.key !== "string" || typeof record.baseUrl !== "string") {
		throw newApiError("signInAgainFailed", "the sign-in returned no key or address");
	}
	return { key: record.key, baseUrl: normalizeGatewayBaseUrl(record.baseUrl || fallbackBaseUrl) };
}

function normalizeSnapshot(value: unknown, settings: NewApiSettings, baseUrl: string): CatalogSnapshot | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const record = value as Record<string, unknown>;
	if (!Array.isArray(record.models)) return undefined;
	const models = record.models.filter(
		(model): model is NewApiModelConfig =>
			typeof model === "object" && model !== null && typeof (model as { id?: unknown }).id === "string",
	);
	const fetchedAt = typeof record.fetchedAt === "number" && Number.isFinite(record.fetchedAt) ? record.fetchedAt : 0;
	if (models.length === 0) {
		// An empty list is kept as-is when it was listed (the gateway lists nothing); no catalog at all falls back.
		return record.listed === true
			? { models: [], fetchedAt }
			: { models: modelsFromEnvironment(new Map(), baseUrl, settings), fetchedAt: 0 };
	}
	return { models, fetchedAt };
}

function prepareSignIn(
	raw: unknown,
	settings: NewApiSettings,
	fallbackBaseUrl: string,
): { value: NewApiCredential; metadata: CatalogSnapshot } {
	if (typeof raw !== "object" || raw === null)
		throw newApiError("signInAgainFailed", "the sign-in returned no result");
	const result = raw as Partial<NewApiSignInResult>;
	const value = credentialOf(result.credential, fallbackBaseUrl);
	return {
		value,
		metadata: normalizeSnapshot(result.catalog, settings, value.baseUrl) ?? {
			models: modelsFromEnvironment(new Map(), value.baseUrl, settings),
			fetchedAt: 0,
		},
	};
}

// ---------------------------------------------------------------------------------------------------------------
// Tables, values and local objects

const ThinkingLevelMapSchema = opt(map(union([str(), nul()])));

/** One model definition as stored in an account's row. */
const ModelDefinitionSchema = obj({
	id: str(),
	name: str(),
	provider: str(),
	api: oneOf("openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"),
	baseUrl: str(),
	thinkingLevelMap: ThinkingLevelMapSchema,
	reasoning: bool(),
	input: arr(oneOf("text", "image")),
	cost: obj({ input: num(), output: num(), cacheRead: num(), cacheWrite: num() }),
	contextWindow: num(),
	maxTokens: num(),
	compat: unknown(),
});
const DefinitionsSchema = arr(ModelDefinitionSchema);

const Accounts = newapiPlugin.table("accounts", {
	version: 1,
	columns: {
		provider: ProviderId,
		token: str(),
		failedAt: num(),
		models: json(DefinitionsSchema, { version: 1 }),
		fetchedAt: num(),
	},
	key: ["provider"],
});

/** One account's row as the store methods and queries answer it. */
const AccountRowSchema = obj({
	provider: str(),
	token: str(),
	failedAt: num(),
	models: DefinitionsSchema,
	fetchedAt: num(),
});

const PromptCacheValue = newapiPlugin.thingValue(GatewayKind, "prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: DEFAULT_PROMPT_CACHE,
});

const Store = newapiPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		rows: queries(AccountRowSchema, { one: obj({ provider: ProviderId }) }),
		row: method(obj({ provider: ProviderId }), union([AccountRowSchema, nul()])),
		insert: method(obj({ provider: ProviderId, token: str(), models: DefinitionsSchema, fetchedAt: num() }), nul()),
		replaceCredential: method(
			obj({ provider: ProviderId, token: str(), oldToken: opt(str()), models: DefinitionsSchema, fetchedAt: num() }),
			nul(),
		),
		setCatalog: method(obj({ provider: ProviderId, models: DefinitionsSchema, fetchedAt: num() }), nul()),
		remove: method(obj({ provider: ProviderId }), nul()),
	},
});

const Offered = newapiPlugin.local("offered", {
	version: 1,
	params: { provider: ProviderId },
	members: {
		rows: ModelRows,
		definition: method(obj({ model: ModelIdSchema }), unknown()),
	},
});

function modelInfo(entry: NewApiModelConfig): ModelInfo {
	return {
		model: entry.id as ModelId,
		name: entry.name,
		reasoning: entry.reasoning,
		thinkingLevels: thinkingLevelsFor(entry.reasoning, entry.thinkingLevelMap),
		contextWindow: entry.contextWindow,
		cost: { ...entry.cost },
	};
}

function rawModels(row: { models: unknown } | undefined): NewApiModelConfig[] {
	return (row?.models as unknown as NewApiModelConfig[] | undefined) ?? [];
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
					}),
					reads: ["provider", "token", "failedAt", "models", "fetchedAt"],
				},
				{ one: ({ provider }) => query(Accounts).where((candidate) => eq(candidate.provider, provider)) },
			),
			row: ({ provider }, ctx) => object.tx(async (tx) => (await read(provider, tx)) ?? null, ctx),
			insert: async ({ provider, token, models, fetchedAt }, ctx) => {
				await object.tx(async (tx) => {
					tx.put(table, { provider, token, failedAt: 0, models, fetchedAt });
					return null;
				}, ctx);
				return null;
			},
			replaceCredential: async ({ provider, token, oldToken, models, fetchedAt }, ctx) => {
				await object.tx(async (tx) => {
					tx.put(table, { provider, token, failedAt: 0, models, fetchedAt });
					return null;
				}, ctx);
				if (oldToken !== undefined && oldToken !== token) {
					await secrets.remove({ thing: provider, token: oldToken }, ctx);
				}
				return null;
			},
			setCatalog: async ({ provider, models, fetchedAt }, ctx) => {
				await object.tx(async (tx) => {
					const current = await read(provider, tx);
					if (current === undefined) return null;
					tx.put(table, { provider, token: current.token, failedAt: current.failedAt, models, fetchedAt });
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
		const infos = object.derive([row], ([{ rows }]) => rawModels(rows[0]).map(modelInfo));
		return {
			rows: modelRows(object, infos),
			definition: async ({ model }) => {
				const entry = rawModels(row.value.rows[0]).find((candidate) => candidate.id === model);
				return entry === undefined ? null : (entry as unknown as JsonValue);
			},
		};
	});

	thingServer(host, GatewayKind, {
		values: [PromptCacheValue],
		implement: ({ thing, caller, self: object }) => {
			const store = object.get(Store, {});
			const secrets = object.get(Secrets, {});
			const offered = object.get(Offered, { provider: thing });
			const row = object.liveQuery(store.rows.one, { provider: thing }, { first: 1 });
			const promptCache = PromptCacheValue.at(object, thing);

			const currentRow = async (ctx: Ctx<PiRoamPrincipal>) => store.row({ provider: thing }, ctx);

			const readCredential = async (token: string, ctx: Ctx<PiRoamPrincipal>): Promise<NewApiCredential> => {
				const bytes = await secrets.get({ thing, token }, ctx);
				try {
					return credentialOf(JSON.parse(new TextDecoder().decode(bytes)), DEFAULT_BASE_URL);
				} finally {
					bytes.fill(0);
				}
			};

			return {
				info: object.derive([row], ([{ rows }]): ModelProviderInfo => {
					const settings = settingsFromEnv();
					return {
						providerType: NEWAPI_PROVIDER as ProviderTypeId,
						providerName: settings.providerName,
						method: "api_key",
						status: rows[0] !== undefined && rows[0].failedAt > 0 ? "signInAgain" : "signedIn",
						catalog: { kind: "listed" },
					};
				}),
				models: object.list("models", offered.rows).value,
				authorize: async (_args, ctx): Promise<RequestAuth> => {
					const current = await currentRow(ctx);
					if (current === null) throw newApiError("notSignedIn");
					const credential = await readCredential(current.token, ctx);
					const settings = settingsFromEnv();
					const headers = withDefaultUserAgent(resolvedHeaders(settings.extraHeaders), settings.userAgent);
					return {
						auth: { apiKey: credential.key, headers },
						env: { NEWAPI_SESSION_ID_HEADER: settings.sessionIdHeader },
					};
				},
				signInAgain: async ({ attempt }, ctx) => {
					if (caller.kind !== "person" || caller.person === undefined) {
						throw invalid("args", "myroam.newapi: a person signs in again");
					}
					const person = caller.person;
					const before = await currentRow(ctx);
					const flow = flowOf(GatewayKind);
					const settings = settingsFromEnv();
					const { token, metadata } = await saveSignInCredential(
						{ person, attempt, flow, thing, binding: "unbound" },
						(raw) => {
							const prepared = prepareSignIn(raw, settings, defaultBaseUrl());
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
						},
						ctx,
					);
					return null;
				},
				modelsRefreshedAt: object.derive([row], ([{ rows }]): ModelsRefreshedAt => {
					const settings = settingsFromEnv();
					if (!settings.fetchModels || !settings.networkRefresh) return { kind: "none" };
					const at = rows[0]?.fetchedAt ?? 0;
					return at > 0 ? { kind: "refreshed", at: at as EpochMs } : { kind: "never" };
				}),
				refreshModels: async (_args, ctx) => {
					const settings = settingsFromEnv();
					if (!settings.fetchModels || !settings.networkRefresh) {
						throw newApiError(
							"refreshFailed",
							"model discovery is off (NEWAPI_FETCH_MODELS or NEWAPI_MODEL_CACHE_REFRESH)",
						);
					}
					const current = await currentRow(ctx);
					if (current === null) throw newApiError("notSignedIn");
					const credential = await readCredential(current.token, ctx);
					let ids: string[];
					const metadata = await fetchMetadata(settings, ctx.abortSignal);
					try {
						ids = await fetchGatewayModelIds(credential.key, credential.baseUrl, settings, ctx.abortSignal);
					} catch (error) {
						throw newApiError("refreshFailed", messageOf(error));
					}
					const models =
						ids.length > 0
							? modelsFromIds(ids, metadata, credential.baseUrl, settings)
							: modelsFromEnvironment(metadata, credential.baseUrl, settings);
					await store.setCatalog({ provider: thing, models, fetchedAt: Date.now() }, ctx);
					return null;
				},
				promptCache: promptCache.value,
				setPromptCache: (change, ctx) => setPromptCache(promptCache, change, ctx),
			};
		},
		making: async ({ thing, input, by }, ctx) => {
			if (by.kind !== "person" || by.person === undefined) {
				throw invalid("args", "myroam.newapi: a person signs in to the NewAPI gateway");
			}
			const settings = settingsFromEnv();
			const flow = flowOf(GatewayKind);
			const { token, metadata } = await saveSignInCredential(
				{ person: by.person, attempt: input.attempt, flow, thing, binding: "unbound" },
				(raw) => {
					const prepared = prepareSignIn(raw, settings, defaultBaseUrl());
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
			kind: GatewayKind.name,
			definition: async (provider, model, ctx) => {
				const offered = await ctx.get(Offered, { provider });
				return ((await offered.definition({ model }, ctx)) ?? undefined) as JsonValue | undefined;
			},
		},
	]);
	self.contribute(CredentialFlows, [newApiFlow()]);
});

/** The gateway's fallback base URL: NEWAPI_BASE_URL, else localhost:3000. */
function defaultBaseUrl(): string {
	return normalizeGatewayBaseUrl(process.env.NEWAPI_BASE_URL?.trim() || DEFAULT_BASE_URL);
}

/** The credential flow: a person enters the gateway API key and its base URL. */
export function newApiFlow(): CredentialFlow {
	return {
		flow: flowOf(GatewayKind),
		methods: [{ method: "api_key", label: messages.message("methodApiKey") }],
		failures: "own",
		run: async (interaction, _options, ctx) => {
			const enteredKey = (await interaction.prompt({ type: "secret", message: "NewAPI Gateway API key" })).trim();
			const key = enteredKey || process.env.NEWAPI_API_KEY?.trim() || "";
			if (!key) throw new Error("A NewAPI Gateway API key is required.");
			const enteredBaseUrl = (
				await interaction.prompt({
					type: "text",
					message: "NewAPI Gateway base URL",
					placeholder: defaultBaseUrl(),
				})
			).trim();
			const baseUrl = normalizeGatewayBaseUrl(enteredBaseUrl || defaultBaseUrl());
			const settings = settingsFromEnv();
			const discovery = await discoverCatalog(key, baseUrl, settings, ctx.abortSignal);
			const catalog: CatalogSnapshot = {
				models: discovery.models,
				fetchedAt: discovery.fetchedAt,
				...(discovery.listed ? { listed: true } : {}),
			};
			const result = { credential: { key, baseUrl }, catalog };
			return result as unknown as JsonValue;
		},
	};
}

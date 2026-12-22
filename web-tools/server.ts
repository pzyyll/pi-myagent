// The web tools plugin on the server: the DeepSeek Search and Fetch calls for a session's worker (`WebTools`), the web
// tools kind's switches (`serveToolSwitches`), and the seeded configuration thing whose endpoint and vault-held API
// key the tools use. The key is entered through `pi.auth`'s sign-in form and kept in `pi.secrets` (Pi's vault); the
// worker never receives it. Without a saved key, the official endpoint reuses the session's DeepSeek model provider
// credential, only while the provider and its request auth both point at https://api.deepseek.com.

import {
	allow,
	type Caller,
	type Ctx,
	constant,
	defineFacet,
	deny,
	eq,
	invalid,
	method,
	nul,
	obj,
	type PersonId,
	type PiRoamPrincipal,
	queries,
	query,
	type SessionId,
	str,
	ThingId,
	type Tx,
	union,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	type CredentialFlow,
	CredentialFlows,
	CredentialSignIns,
	saveSignInCredential,
} from "@earendil-works/pi-roam/v1/server/auth";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { type InterfaceHolder, ServerRuntime, thingAs, thingServer } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { startCall, type ToolCall } from "./call.ts";
import {
	buildToolEndpoint,
	DEFAULT_TOOL_BASE_URL,
	isSameOrigin,
	normalizeToolBaseUrl,
	OFFICIAL_TOOL_ORIGIN,
} from "./config.ts";
import { API_KEY_METHOD, WEB_TOOLS_FLOW, WEB_TOOLS_SWITCHES, WebToolsKind, WebToolsSettingsKind } from "./contract.ts";
import {
	fetchWebPage,
	parseFetchUrl,
	parseSearchOptions,
	parseSearchQueries,
	type SearchOptions,
	searchWeb,
	WebToolsError,
} from "./deepseek.ts";
import { messages } from "./messages.ts";
import { boundFetchedPage, boundSearchSources, mergeSources } from "./output.ts";
import { type FetchReply, type SearchReply, WebTools } from "./own.ts";
import { webToolsPlugin } from "./plugin.ts";

/** The web tools kind's switches, a value per thing (`switchesValue`). */
const WebToolsSwitches = webToolsPlugin.thingValue(WebToolsKind, "switches", switchesValue(WEB_TOOLS_SWITCHES));

const CREDENTIAL_GUIDANCE =
	"Set a DeepSeek API key in Web tools settings or configure a DeepSeek model provider in this session.";
const CUSTOM_ENDPOINT_GUIDANCE = "Set a DeepSeek API key in Web tools settings for this endpoint.";
const UNREADABLE_KEY = "The saved API key could not be read. Replace it in Web tools settings.";

/** The one configuration row's key: the plugin seeds one configuration thing, Pi-wide. */
const SETTINGS_SLOT = "pi";

const SettingsTable = webToolsPlugin.table("settings-table", {
	version: 1,
	columns: { slot: str(), baseUrl: str(), token: str(), thing: str() },
	key: ["slot"],
});

/** One configuration row: the endpoint, the vault token of the saved API key (empty: none) and its thing id. */
const StoredSettings = obj({ slot: str(), baseUrl: str(), token: str(), thing: str() });

/** One configuration row (see `StoredSettings`). */
type StoredSettings = { slot: string; baseUrl: string; token: string; thing: string };

/** The server-only store of the configuration thing: one row, keyed `SETTINGS_SLOT`. */
const Store = webToolsPlugin.local("settings-store", {
	version: 1,
	params: {},
	members: {
		rows: queries(StoredSettings, { one: obj({ slot: str() }) }),
		read: method(obj({ slot: str() }), union([StoredSettings, nul()])),
		setBaseUrl: method(obj({ slot: str(), baseUrl: str() }), nul()),
		setCredential: method(obj({ slot: str(), token: str(), thing: str() }), nul()),
		clearCredential: method(obj({ slot: str() }), nul()),
	},
});

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export default defineFacet((host, self) => {
	serveToolSwitches(host, WebToolsKind, WEB_TOOLS_SWITCHES, WebToolsSwitches);
	self.contribute(CredentialFlows, [webToolsFlow()]);

	host.serve(Store, (_params, object) => {
		const table = object.table(SettingsTable);
		const read = (slot: string, tx: Tx) => tx.get(table, { slot });
		return {
			rows: object.queries(
				table,
				{
					map: (found) => ({
						slot: found.slot,
						baseUrl: found.baseUrl,
						token: found.token,
						thing: found.thing,
					}),
					reads: ["slot", "baseUrl", "token", "thing"],
				},
				{ one: ({ slot }) => query(SettingsTable).where((candidate) => eq(candidate.slot, slot)) },
			),
			read: ({ slot }, ctx) => object.tx(async (tx) => (await read(slot, tx)) ?? null, ctx),
			setBaseUrl: async ({ slot, baseUrl }, ctx) => {
				await object.tx(async (tx) => {
					const current = await read(slot, tx);
					tx.put(table, {
						slot,
						baseUrl,
						token: current?.token ?? "",
						thing: current?.thing ?? "",
					});
					return null;
				}, ctx);
				return null;
			},
			setCredential: async ({ slot, token, thing }, ctx) => {
				await object.tx(async (tx) => {
					const current = await read(slot, tx);
					tx.put(table, {
						slot,
						baseUrl: current?.baseUrl ?? DEFAULT_TOOL_BASE_URL,
						token,
						thing,
					});
					return null;
				}, ctx);
				return null;
			},
			clearCredential: async ({ slot }, ctx) => {
				await object.tx(async (tx) => {
					const current = await read(slot, tx);
					if (current === undefined) return null;
					tx.put(table, { slot, baseUrl: current.baseUrl, token: "", thing: "" });
					return null;
				}, ctx);
				return null;
			},
		};
	});

	thingServer(host, WebToolsSettingsKind, {
		implement: ({ thing, caller, self: object }) => {
			const store = object.get(Store, {});
			const secrets = object.get(Secrets, {});
			const row = object.liveQuery(store.rows.one, { slot: SETTINGS_SLOT }, { first: 1 });
			const current = (ctx: Ctx<PiRoamPrincipal>) => store.read({ slot: SETTINGS_SLOT }, ctx);
			return {
				baseUrl: () => object.derive([row], ([{ rows }]) => rows[0]?.baseUrl || DEFAULT_TOOL_BASE_URL),
				signedIn: () => object.derive([row], ([{ rows }]) => (rows[0]?.token ?? "") !== ""),
				setBaseUrl: async ({ baseUrl }, ctx) => {
					personOf(caller, "a person changes the web tools endpoint");
					let normalized: string;
					try {
						normalized = normalizeToolBaseUrl(baseUrl);
					} catch (error) {
						throw invalid("args", messageOf(error));
					}
					await store.setBaseUrl({ slot: SETTINGS_SLOT, baseUrl: normalized }, ctx);
					return null;
				},
				startSignIn: async ({ method }, ctx) => {
					const person = personOf(caller, "a person signs in to the web tools");
					const sign = await ctx.get(CredentialSignIns, { person });
					const { admittedOrigin } = ctx;
					return sign.start(
						{
							flow: WEB_TOOLS_FLOW,
							method,
							thing,
							...(admittedOrigin === undefined ? {} : { browserOrigin: admittedOrigin }),
						},
						ctx,
					);
				},
				signIn: async ({ attempt }, ctx) => {
					const person = personOf(caller, "a person signs in to the web tools");
					const before = await current(ctx);
					const { token } = await saveSignInCredential(
						{ person, attempt, flow: WEB_TOOLS_FLOW, thing, binding: "thing" },
						(credential) => ({ value: { apiKey: apiKeyOf(credential) }, metadata: null }),
						ctx,
					);
					await store.setCredential({ slot: SETTINGS_SLOT, token, thing }, ctx);
					if (before !== null && before.token !== "" && before.token !== token) {
						await secrets.remove({ thing, token: before.token }, ctx).catch(() => undefined);
					}
					// Keep only the selected key's secret: drops an orphan of an interrupted save too.
					await secrets.keepOnly({ thing, tokens: [token] }, ctx).catch(() => undefined);
					return null;
				},
				signOut: async (_args, ctx) => {
					personOf(caller, "a person removes the web tools API key");
					const before = await current(ctx);
					await store.clearCredential({ slot: SETTINGS_SLOT }, ctx);
					if (before !== null && before.token !== "") {
						await secrets.remove({ thing, token: before.token }, ctx).catch(() => undefined);
					}
					return null;
				},
			};
		},
	});

	host.serve(
		WebTools,
		(_params, _principal, admitted, object) => {
			const runtime = object.registry(ServerRuntime);
			const asProvider = thingAs(object, ModelProvider);
			return {
				search: (args, ctx) => searchReply(runtime.value, asProvider, admitted.session, args, ctx),
				fetch: ({ url }, ctx) => fetchReply(runtime.value, asProvider, admitted.session, url, ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "worker"
						? allow({ session: principal.session })
						: deny("web-tools: a session's agents only"),
				),
		},
	);
});

/** The configuration thing's sign-in flow: a person enters the DeepSeek API key, kept in Pi's vault when adopted. */
export function webToolsFlow(): CredentialFlow {
	return {
		flow: WEB_TOOLS_FLOW,
		methods: [{ method: API_KEY_METHOD, label: messages.message("methodApiKey") }],
		failures: "own",
		run: async (interaction) => {
			const key = (await interaction.prompt({ type: "secret", message: "DeepSeek API key" })).trim();
			if (!key) throw new Error("A DeepSeek API key is required.");
			if (/[\s\u0000-\u001f\u007f]/u.test(key)) {
				throw new Error("The API key must not contain whitespace or control characters.");
			}
			return { apiKey: key };
		},
	};
}

function personOf(caller: Caller, what: string): PersonId {
	if (caller.kind !== "person") throw invalid("args", `web-tools: only ${what}`);
	return caller.person;
}

function apiKeyOf(credential: unknown): string {
	const key = (credential as { readonly apiKey?: unknown } | null | undefined)?.apiKey;
	if (typeof key !== "string" || !key.trim()) throw invalid("args", "web-tools: the sign-in returned no API key.");
	return key.trim();
}

/** The Search API fields the worker asks the server to run. */
interface SearchRequest {
	readonly queries: readonly string[];
	readonly count?: number;
	readonly need_content?: boolean;
	readonly ori_question?: string;
	readonly localization?: string;
}

/** Runs the `queries` search and answers their bounded, merged output or a safe error. */
async function searchReply(
	runtime: ServerRuntime,
	asProvider: InterfaceHolder<typeof ModelProvider>,
	session: SessionId,
	request: SearchRequest,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<SearchReply> {
	let parsed: string[];
	let options: SearchOptions;
	try {
		parsed = parseSearchQueries(request.queries);
		options = parseSearchOptions({
			count: request.count,
			need_content: request.need_content,
			ori_question: request.ori_question,
			localization: request.localization,
		});
	} catch (error) {
		return { kind: "error", message: messageOf(error) };
	}
	if (ctx.abortSignal?.aborted) return { kind: "error", message: "Request cancelled." };

	const call = startCall(ctx.abortSignal);
	let baseUrl: string;
	let apiKey: string;
	try {
		const settings = await settingsNow(ctx);
		baseUrl = settings?.baseUrl || DEFAULT_TOOL_BASE_URL;
		apiKey = await resolveApiKey(runtime, asProvider, session, settings, baseUrl, call, ctx);
		call.throwIfStopped();
	} catch (error) {
		return { kind: "error", message: call.describeFailure(error) };
	}

	const batch = new AbortController();
	const requestSignal = AbortSignal.any([call.signal, batch.signal]);
	const endpoint = buildToolEndpoint(baseUrl, "search");
	const distinct = Array.from(new Set(parsed));
	let firstFailure: string | undefined;

	const settled = await Promise.allSettled(
		distinct.map(async (query) => {
			try {
				return await searchWeb({
					endpoint,
					apiKey,
					fetch: globalThis.fetch,
					signal: requestSignal,
					query,
					...options,
				});
			} catch (error) {
				if (firstFailure === undefined) {
					firstFailure = call.describeFailure(error);
					batch.abort();
				}
				throw error;
			}
		}),
	);
	if (firstFailure !== undefined) return { kind: "error", message: firstFailure };

	const resultSets = settled.map((result) => (result.status === "fulfilled" ? result.value : []));
	const merged = mergeSources(resultSets, options.count);
	const bounded = boundSearchSources(merged.sources, merged.hasMore);
	return { kind: "ok", output: bounded.output };
}

/** Fetches the page and answers its bounded output or a safe error. */
async function fetchReply(
	runtime: ServerRuntime,
	asProvider: InterfaceHolder<typeof ModelProvider>,
	session: SessionId,
	rawUrl: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<FetchReply> {
	let url: string;
	try {
		url = parseFetchUrl(rawUrl);
	} catch (error) {
		return { kind: "error", message: messageOf(error) };
	}
	if (ctx.abortSignal?.aborted) return { kind: "error", message: "Request cancelled." };

	const call = startCall(ctx.abortSignal);
	try {
		const settings = await settingsNow(ctx);
		const baseUrl = settings?.baseUrl || DEFAULT_TOOL_BASE_URL;
		const apiKey = await resolveApiKey(runtime, asProvider, session, settings, baseUrl, call, ctx);
		call.throwIfStopped();
		const page = await fetchWebPage({
			endpoint: buildToolEndpoint(baseUrl, "fetch"),
			apiKey,
			fetch: globalThis.fetch,
			signal: call.signal,
			url,
		});
		return { kind: "ok", output: boundFetchedPage(url, page) };
	} catch (error) {
		return { kind: "error", message: call.describeFailure(error) };
	}
}

/** The configuration row now, or `null` when none is stored yet. */
async function settingsNow(ctx: Ctx<PiRoamPrincipal>): Promise<StoredSettings | null> {
	const store = await ctx.get(Store, {});
	return store.read({ slot: SETTINGS_SLOT }, ctx);
}

/** The API key for a call: the saved vault key wins, else the session's DeepSeek provider for the official endpoint. */
async function resolveApiKey(
	runtime: ServerRuntime,
	asProvider: InterfaceHolder<typeof ModelProvider>,
	session: SessionId,
	settings: StoredSettings | null,
	baseUrl: string,
	call: ToolCall,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	call.signal.throwIfAborted();
	const stored = await storedApiKey(settings, ctx);
	if (stored !== undefined) return stored;
	if (!isSameOrigin(baseUrl, OFFICIAL_TOOL_ORIGIN)) throw new WebToolsError(CUSTOM_ENDPOINT_GUIDANCE);

	const key = await deepSeekProviderKey(runtime, asProvider, session, call, ctx);
	call.signal.throwIfAborted();
	if (key === undefined) throw new WebToolsError(CREDENTIAL_GUIDANCE);
	return key;
}

/** The API key kept in Pi's vault for the configuration row, or `undefined` when none is saved. */
async function storedApiKey(settings: StoredSettings | null, ctx: Ctx<PiRoamPrincipal>): Promise<string | undefined> {
	if (settings === null || settings.token === "" || settings.thing === "") return undefined;
	const secrets = await ctx.get(Secrets, {});
	const thing = settings.thing as ThingId;
	try {
		return await withSecret(
			secrets,
			{ thing, token: settings.token },
			(bytes) => {
				const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { readonly apiKey?: unknown };
				const key = parsed.apiKey;
				if (typeof key !== "string" || key.length === 0) throw new Error("missing key");
				return key;
			},
			ctx,
		);
	} catch {
		throw new WebToolsError(UNREADABLE_KEY);
	}
}

/** A DeepSeek provider's key the session's agents may use, only from the official origin; `undefined` when none. */
async function deepSeekProviderKey(
	runtime: ServerRuntime,
	asProvider: InterfaceHolder<typeof ModelProvider>,
	session: SessionId,
	call: ToolCall,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<string | undefined> {
	let models: Awaited<ReturnType<typeof fetchSessionModels>>;
	try {
		models = await fetchSessionModels(ctx, session);
		await until(models.complete, (done) => done, withAbortSignal(call.signal, ctx));
	} catch {
		call.signal.throwIfAborted();
		return undefined;
	}

	for (const provider of models.providers.value) {
		call.signal.throwIfAborted();
		const key = await runtime.host
			.root(
				async (root) => {
					const account = await asProvider({ workspace: session, thing: provider }, root);
					const info = account.info?.value;
					if (info === undefined || info.providerType !== "deepseek" || info.status !== "signedIn") {
						return undefined;
					}
					if (account.authorize === undefined) return undefined;
					const auth = await account.authorize({}, root);
					const endpoint = auth.auth.baseUrl;
					if (endpoint !== undefined && !isSameOrigin(endpoint, OFFICIAL_TOOL_ORIGIN)) return undefined;
					return auth.auth.apiKey ?? undefined;
				},
				withAbortSignal(call.signal, ctx),
			)
			.catch(() => undefined);
		if (typeof key === "string" && key.length > 0) return key;
	}
	return undefined;
}

function fetchSessionModels(ctx: Ctx<PiRoamPrincipal>, session: SessionId) {
	return ctx.get(SessionModels, { workspace: session, agents: "own" });
}

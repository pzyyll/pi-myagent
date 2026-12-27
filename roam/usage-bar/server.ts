// Check session access, or presence and a new session's offer, and personal Read before using the host's own provider grant.
// ServerRuntime.host.root uses the server principal. Never pass a principal override or return RequestAuth.
import { createHash } from "node:crypto";
import { UsageCache } from "./cache.ts";
import { channelOf, fetchUsage } from "./request.ts";
import {
	allow,
	constant,
	type Ctx,
	defineFacet,
	deny,
	forbidden,
	isChordError,
	type PiRoamPrincipal,
	type SessionId,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ModelProvider, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	callerKey,
	ServerRuntime,
	SessionAccess,
	type InterfaceHolder,
	thingAs,
} from "@earendil-works/pi-roam/v1/server";
import { UsageReader, type UsageRead } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((host) => {
	const cache = new UsageCache();
	host.serve(
		UsageReader,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const asProvider = thingAs(self, ModelProvider);
			return {
				readUsage: (args, ctx) => readUsage(runtime.value, cache, asProvider, args, ctx),
				supported: (args, ctx) => supported(asProvider, args, ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal?.kind === "person"
						? allow({})
						: deny("usage-bar: a person reads usage", messages.message("peopleOnly")),
				),
		},
	);
});

/** Where a read is scoped: an existing session, or the place a session would be made. */
type Place =
	| { readonly kind: "session"; readonly id: SessionId }
	| { readonly kind: "place"; readonly id: WorkspaceId };

type ReadArgs =
	| { readonly session: SessionId; readonly provider: ProviderId; readonly refresh: boolean }
	| { readonly workspace: WorkspaceId; readonly provider: ProviderId; readonly refresh: boolean };

type SupportArgs =
	| { readonly session: SessionId; readonly providers: readonly ProviderId[] }
	| { readonly workspace: WorkspaceId; readonly providers: readonly ProviderId[] };

/**
 * The caller's scoped read of one provider. Refuses a provider that place may not use, and a caller without billing
 * access, before reading the account. Only the server uses the refreshed credential.
 */
async function readUsage(
	runtime: ServerRuntime,
	cache: UsageCache,
	asProvider: InterfaceHolder<typeof ModelProvider>,
	args: ReadArgs,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<UsageRead> {
	const caller = ctx.principal;
	if (caller?.kind !== "person") throw notInSession();
	const place = placeOf(args);
	const provider = args.provider;
	const refresh = args.refresh;
	const scope = scoped(place, provider);
	const key = JSON.stringify([callerKey(caller), caller.signIn, place.kind, place.id, provider]);
	const signal = ctx.abortSignal ?? new AbortController().signal;
	const unavailable = { kind: "unavailable", ...scope } as const;
	async function check() {
		if (caller?.kind !== "person") throw notInSession();
		return assertReadable(asProvider, place, provider, ctx);
	}
	try {
		const info = await check();
		const channel = channelOf(info.providerType);
		if (!channel) return { kind: "unsupported", ...scope };
		if (
			info.status !== "signedIn" ||
			info.method !== (channel === "go" || channel === "deepseek" ? "api_key" : "oauth")
		) {
			cache.invalidate(key);
			return { kind: "sign-in", ...scope };
		}
		// A default built-in account accepts an unbound request. A configured route can refuse it;
		// never guess a model revision or send its credential to a different destination.
		const authorize = () =>
			runtime.host
				.root(async (server) => {
					const account = await asProvider({ workspace: place.id, thing: provider }, server);
					const current = account.info.value;
					if (
						!account.authorize ||
						current.providerType !== info.providerType ||
						current.method !== info.method ||
						current.status !== "signedIn"
					)
						return;
					const auth = await account.authorize({}, server);
					// Neither a token nor its claims enter the cache. Rotation also ends reuse.
					const revision = createHash("sha256")
						.update(JSON.stringify([channel, auth.auth, auth.env]))
						.digest("hex");
					return { auth, revision };
				}, ctx)
				.catch(() => undefined);
		const grant = await authorize();
		if (!grant) {
			cache.invalidate(key);
			return unavailable;
		}
		const { result, readAt } = await cache.loadUsage({ key, revision: grant.revision }, refresh, signal, (abort) =>
			fetchUsage(channel, grant.auth, abort),
		);
		signal.throwIfAborted();
		await check();
		if (!result.ok) {
			const failure = result.failure;
			if (failure.kind === "missing-auth" || (failure.kind === "http" && failure.status === 401))
				return { kind: "sign-in", ...scope };
			return unavailable;
		}
		// The sign-in may have changed while the endpoint was answering.
		if ((await authorize())?.revision !== grant.revision) return unavailable;
		return {
			kind: "usage",
			...scope,
			channel,
			windows: [...result.usage.windows],
			...(result.usage.balance ? { balance: result.usage.balance } : {}),
			...(result.usage.wallet ? { wallet: result.usage.wallet } : {}),
			readAt,
		};
	} catch (error) {
		if (!signal.aborted) cache.invalidate(key);
		if (isChordError(error, "forbidden")) throw error;
		signal.throwIfAborted();
		return unavailable;
	}
}

/**
 * The listed providers whose local account type this plugin can read. The check reads no credential and makes no
 * upstream request.
 */
async function supported(
	asProvider: InterfaceHolder<typeof ModelProvider>,
	args: SupportArgs,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<ProviderId[]> {
	const caller = ctx.principal;
	if (caller?.kind !== "person") throw notInSession();
	const place = placeOf(args);
	const found: ProviderId[] = [];
	for (const provider of args.providers) {
		const info = await assertReadable(asProvider, place, provider, ctx);
		if (channelOf(info.providerType)) found.push(provider);
	}
	return found;
}

/** `session` or `workspace`, whichever the call sent. */
function placeOf(args: { readonly session?: SessionId; readonly workspace?: WorkspaceId }): Place {
	if ("session" in args && args.session !== undefined) return { kind: "session", id: args.session };
	if ("workspace" in args && args.workspace !== undefined) return { kind: "place", id: args.workspace };
	throw notInSession();
}

/** The scope a result carries back: the session, or the place. */
function scoped(place: Place, provider: ProviderId) {
	return place.kind === "session" ? { session: place.id, provider } : { workspace: place.id, provider };
}

/**
 * The caller may see `provider` at `place`, and can Read its account. A session requires being let in and the
 * session's own offer. A place, before a session exists, requires the caller to be present and the provider to be one
 * a new session there may use. Either way the account is read only after that.
 */
async function assertReadable(
	asProvider: InterfaceHolder<typeof ModelProvider>,
	place: Place,
	provider: ProviderId,
	ctx: Ctx<PiRoamPrincipal>,
) {
	const caller = ctx.principal;
	if (caller?.kind !== "person") throw notInSession();
	if (place.kind === "session") {
		await assertLetIn(place.id, caller, ctx);
		await assertPermitted(place.id, provider, ctx);
	} else await assertOffered(place.id, provider, ctx);
	return assertBilling(asProvider, place.id, provider, ctx);
}

/** The caller is let in on `session`'s agent thing. */
async function assertLetIn(
	session: SessionId,
	caller: Extract<PiRoamPrincipal, { kind: "person" }>,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(caller) });
	const answer = await until(access.answer, (now) => now !== undefined, ctx);
	if (answer === null) throw notInSession();
}

/** `provider` is one `session`'s own agents may Use. Checked before the account is read. */
async function assertPermitted(session: SessionId, provider: ProviderId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	const models = await ctx.get(SessionModels, { workspace: session, agents: "own" });
	await until(models.complete, (done) => done, ctx);
	if (!models.providers.value.includes(provider)) throw notInSession();
}

/** `provider` is one a new session at `workspace` may Use. Presence is that list's own admission. */
async function assertOffered(workspace: WorkspaceId, provider: ProviderId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	const models = await ctx.get(SessionModels, { workspace, agents: "new" });
	await until(models.complete, (done) => done, ctx);
	if (!models.providers.value.includes(provider)) throw notHere();
}

/** The caller can Read `provider` in `workspace`. Use by agents is not this. */
async function assertBilling(
	asProvider: InterfaceHolder<typeof ModelProvider>,
	workspace: WorkspaceId,
	provider: ProviderId,
	ctx: Ctx<PiRoamPrincipal>,
) {
	try {
		const account = await asProvider({ workspace, thing: provider }, ctx);
		if (account.info === undefined) throw noBilling();
		return account.info.value;
	} catch (error) {
		if (isChordError(error, "forbidden")) throw noBilling();
		throw error;
	}
}

function notInSession() {
	return forbidden("usage-bar: this subscription is not available in this session", {
		message: messages.message("notInSession"),
	});
}

function notHere() {
	return forbidden("usage-bar: this subscription is not available here", {
		message: messages.message("notHere"),
	});
}

function noBilling() {
	return forbidden("usage-bar: you may not see this account's usage", {
		message: messages.message("noBilling"),
	});
}

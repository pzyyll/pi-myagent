// Check session access, session Use and personal Read before using the host's own provider grant.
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
				readUsage: ({ session, provider, refresh }, ctx) =>
					readUsage(runtime.value, cache, asProvider, session, provider, refresh, ctx),
				supported: ({ session, providers }, ctx) => supported(asProvider, session, providers, ctx),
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

/**
 * The caller's scoped read of `provider` in `session`. Refuses another session's provider, and a caller without
 * billing access, before reading the account. Only the server uses the refreshed credential.
 */
async function readUsage(
	runtime: ServerRuntime,
	cache: UsageCache,
	asProvider: InterfaceHolder<typeof ModelProvider>,
	session: SessionId,
	provider: ProviderId,
	refresh: boolean,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<UsageRead> {
	const caller = ctx.principal;
	if (caller?.kind !== "person") throw notInSession();
	const scope = { session, provider };
	const key = JSON.stringify([callerKey(caller), caller.signIn, session, provider]);
	const signal = ctx.abortSignal ?? new AbortController().signal;
	const unavailable = { kind: "unavailable", ...scope } as const;
	async function check() {
		if (caller?.kind !== "person") throw notInSession();
		await assertLetIn(session, caller, ctx);
		await assertPermitted(session, provider, ctx);
		return assertBilling(asProvider, session, provider, ctx);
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
					const account = await asProvider({ workspace: session, thing: provider }, server);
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

/** The caller is let in on `session`'s agent thing. */
/**
 * The listed providers whose local account type this plugin can read. The check reads no credential and makes no
 * upstream request.
 */
async function supported(
	asProvider: InterfaceHolder<typeof ModelProvider>,
	session: SessionId,
	providers: readonly ProviderId[],
	ctx: Ctx<PiRoamPrincipal>,
): Promise<ProviderId[]> {
	const caller = ctx.principal;
	if (caller?.kind !== "person") throw notInSession();
	await assertLetIn(session, caller, ctx);
	const found: ProviderId[] = [];
	for (const provider of providers) {
		await assertPermitted(session, provider, ctx);
		const info = await assertBilling(asProvider, session, provider, ctx);
		if (channelOf(info.providerType)) found.push(provider);
	}
	return found;
}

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

/** The caller can Read `provider` in `session`. Use by the session's agents is not this. */
async function assertBilling(
	asProvider: InterfaceHolder<typeof ModelProvider>,
	session: SessionId,
	provider: ProviderId,
	ctx: Ctx<PiRoamPrincipal>,
) {
	try {
		const account = await asProvider({ workspace: session, thing: provider }, ctx);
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

function noBilling() {
	return forbidden("usage-bar: you may not see this account's usage", {
		message: messages.message("noBilling"),
	});
}

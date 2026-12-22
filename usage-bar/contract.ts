// The usage reader's public snapshot. The page receives this and nothing about credentials.

import {
	arr,
	bool,
	lit,
	method,
	num,
	obj,
	oneOf,
	opt,
	Server,
	type SessionId,
	SessionId as SessionIdSchema,
	type Static,
	union,
} from "@earendil-works/pi-roam/v1";
import { type ProviderId, ProviderId as ProviderIdSchema } from "@earendil-works/pi-roam/v1/providers";
import { usagePlugin } from "./plugin.ts";

/** One allowance window. `resetsAt` is an absolute time in epoch milliseconds. */
export const UsageWindow = obj({
	id: oneOf("five-hour", "week", "month"),
	usedPercent: num(),
	resetsAt: opt(num()),
	rateLimited: opt(bool()),
});

/** A finite balance the response reported. `prepaid` is cents. `credits` is the credit amount. */
export const UsageBalance = obj({
	kind: oneOf("credits", "prepaid"),
	amount: num(),
});

/** A supported channel's numbers for one provider instance. No credential and no upstream body. */
export const UsageSnapshot = obj({
	kind: lit("usage"),
	session: SessionIdSchema,
	provider: ProviderIdSchema,
	channel: oneOf("codex", "go", "grok"),
	windows: arr(UsageWindow),
	balance: opt(UsageBalance),
	readAt: num(),
});

/** The provider has no billing channel this plugin knows. No usage numbers. */
export const UnsupportedUsage = obj({
	kind: lit("unsupported"),
	session: SessionIdSchema,
	provider: ProviderIdSchema,
});

/** The channel could not be read. The previous numbers, if any, are not replaced with a zero. */
export const UnavailableUsage = obj({
	kind: lit("unavailable"),
	session: SessionIdSchema,
	provider: ProviderIdSchema,
});

/** The account needs a sign-in. This is not a usage percent. */
export const SignInUsage = obj({
	kind: lit("sign-in"),
	session: SessionIdSchema,
	provider: ProviderIdSchema,
});

/** A scoped read of one provider instance. */
export const UsageRead = union([UsageSnapshot, UnsupportedUsage, UnavailableUsage, SignInUsage]);

/** A scoped read of one provider instance. */
export type UsageRead = Static<typeof UsageRead>;

/**
 * A person's scoped usage read (`readUsage`). Admitted for a signed-in person. The method checks the session and the
 * account; admission does not grant billing data.
 */
export const UsageReader = usagePlugin.remote("reader", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/**
		 * The caller's usage of provider `provider` in session `session`. `refresh` asks for a new read of a supported
		 * channel. A provider the session may not use is refused before any request.
		 */
		readUsage: method(obj({ session: SessionIdSchema, provider: ProviderIdSchema, refresh: bool() }), UsageRead),
	},
});

export type { ProviderId, SessionId };

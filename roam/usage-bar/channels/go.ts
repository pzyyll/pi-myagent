// OpenCode Go usage: GET https://opencode.ai/zen/go/v1/usage with the provider's bearer key.
// Absent windows stay absent. A rate-limited window keeps its flag and its reset time.

import { parseGoQuota } from "../../../packages/usage-bar/src/channels/opencode-go.ts";
import { bearer } from "../parse.ts";
import type { ParsedUsage } from "../snapshot.ts";
import type { ChannelAuth } from "../request.ts";

export const GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";

/** Go request headers. Only Accept and the bearer key. */
export function goHeaders(
	auth: ChannelAuth,
): { readonly headers: Record<string, string> } | { readonly missing: true } {
	const token = bearer(auth);
	if (token === undefined) return { missing: true };
	return {
		headers: {
			Accept: "application/json",
			Authorization: `Bearer ${token}`,
		},
	};
}

/** The rolling, weekly and monthly windows that the body actually contains, in that order. */
export function parseGo(body: unknown, now: number): ParsedUsage | undefined {
	return parseGoQuota(body, now);
}

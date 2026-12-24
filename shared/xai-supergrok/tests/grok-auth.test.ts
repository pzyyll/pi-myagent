// Shared xAI OAuth request construction and token helpers.
import { afterEach, describe, expect, it } from "bun:test";
import { deviceCodeTiming, requestDeviceCode, refreshAccessToken } from "../grok-auth.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("xAI OAuth requests", () => {
	it("builds the refresh_token request with client headers and principal claims", async () => {
		let seen: { url: string; method?: string; headers: Headers; body: string } | undefined;
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			seen = {
				url: String(input),
				method: init?.method,
				headers: new Headers(init?.headers),
				body: String(init?.body),
			};
			return Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 });
		}) as typeof fetch;

		const tokens = await refreshAccessToken("refresh-1", { principalType: "Team", principalId: "team-9" });

		expect(seen?.url).toBe("https://auth.x.ai/oauth2/token");
		expect(seen?.method).toBe("POST");
		expect(seen?.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
		expect(seen?.headers.get("accept")).toBe("application/json");
		expect(seen?.headers.get("x-grok-client-version")).toBe("1.0.46");
		expect(seen?.headers.get("x-grok-client-surface")).toBe("ui");
		expect(Object.fromEntries(new URLSearchParams(seen?.body))).toEqual({
			grant_type: "refresh_token",
			refresh_token: "refresh-1",
			client_id: "b1a00492-073a-47ea-816f-4c329264a828",
			principal_type: "Team",
			principal_id: "team-9",
		});
		expect(tokens).toEqual({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 });
	});

	it("requests a device code with the grok-build client fields", async () => {
		let seen: { url: string; headers: Headers; body: string } | undefined;
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			seen = { url: String(input), headers: new Headers(init?.headers), body: String(init?.body) };
			return Response.json({
				device_code: "device-1",
				user_code: "USER-1",
				verification_uri: "https://accounts.x.ai/device",
				expires_in: 300,
				interval: 5,
			});
		}) as typeof fetch;

		const device = await requestDeviceCode();

		expect(seen?.url).toBe("https://auth.x.ai/oauth2/device/code");
		expect(seen?.headers.get("x-grok-client-version")).toBe("1.0.46");
		expect(Object.fromEntries(new URLSearchParams(seen?.body))).toEqual({
			client_id: "b1a00492-073a-47ea-816f-4c329264a828",
			scope: "openid profile email offline_access grok-cli:access api:access conversations:read conversations:write workspaces:read workspaces:write",
			referrer: "grok-build",
		});
		expect(device.device_code).toBe("device-1");
		expect(device.user_code).toBe("USER-1");
		expect(device.verification_uri).toBe("https://accounts.x.ai/device");
	});
});

describe("device code timing", () => {
	it("uses 5 second intervals and 5 minute expiry by default", () => {
		expect(deviceCodeTiming({})).toEqual({ intervalSeconds: 5, expiresInSeconds: 300 });
	});

	it("keeps positive seconds and falls back for invalid values", () => {
		expect(deviceCodeTiming({ interval: 10, expires_in: 120 })).toEqual({
			intervalSeconds: 10,
			expiresInSeconds: 120,
		});
		for (const value of [0, -1, "nope", null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(deviceCodeTiming({ interval: value as number, expires_in: value as number })).toEqual({
				intervalSeconds: 5,
				expiresInSeconds: 300,
			});
		}
	});
});

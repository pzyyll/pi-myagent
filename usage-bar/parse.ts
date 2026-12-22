// Shared payload checks for the three billing responses. No rendering.

import type { ChannelAuth } from "./request.ts";

/** A JSON object, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A finite number, including 0. A missing or non-numeric value is absent, not zero. */
export function finite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Clamp a usage percent into 0–100 without rounding. */
export function clampPercent(value: number): number {
	return Math.min(100, Math.max(0, value));
}

/** The first non-empty header value, by case-insensitive name. */
export function header(headers: Readonly<Record<string, string | null>> | undefined, name: string): string | undefined {
	if (headers === undefined) return undefined;
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === lower && typeof value === "string" && value.trim().length > 0) return value.trim();
	}
	return undefined;
}

/** The JWT payload object, or nothing when the token is not a readable JWT. */
export function jwtPayload(token: string): Record<string, unknown> | undefined {
	const part = token.split(".")[1];
	if (part === undefined || part.length === 0) return undefined;
	try {
		const padded = part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (part.length % 4)) % 4);
		const parsed: unknown = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export function bearer(auth: ChannelAuth): string | undefined {
	const fromHeader = header(auth.auth?.headers, "authorization");
	if (fromHeader !== undefined) {
		const match = /^Bearer\s+(\S+)/i.exec(fromHeader);
		if (match?.[1] !== undefined) return match[1];
	}
	const key = auth.auth?.apiKey?.trim();
	return key !== undefined && key.length > 0 ? key : undefined;
}

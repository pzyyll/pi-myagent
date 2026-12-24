// The tools endpoint: its default, validation and operation URLs. The endpoint and API key are configured in Pi
// Roam's settings (the `myroam.web-tools.settings` thing and the vault); no environment variable or config file is read.

export const DEFAULT_TOOL_BASE_URL = "https://api.deepseek.com/v1/tools";
export const OFFICIAL_TOOL_ORIGIN = "https://api.deepseek.com";

/** The host names that are this machine: HTTP is allowed there only. */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type ToolOperation = "search" | "fetch";

export class WebToolsConfigError extends Error {}

function configError(detail: string): WebToolsConfigError {
	return new WebToolsConfigError(`Invalid web-tools setting: ${detail}`);
}

/** A base URL as stored: trimmed, no trailing slash, the default when blank, checked as an absolute URL. */
export function normalizeToolBaseUrl(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) return DEFAULT_TOOL_BASE_URL;

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw configError("the base URL must be an absolute URL.");
	}
	const loopback = LOOPBACK.has(parsed.hostname);
	if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
		throw configError("the base URL must use HTTPS (HTTP is allowed only on a loopback address).");
	}
	if (!parsed.hostname) throw configError("the base URL must include a host.");
	if (parsed.username || parsed.password) throw configError("the base URL must not include credentials.");
	if (/[?#]/u.test(trimmed)) throw configError("the base URL must not include a query or fragment.");

	return trimmed.replace(/\/+$/, "");
}

/** The endpoint of `operation` (`search` or `fetch`) under `baseUrl`. */
export function buildToolEndpoint(baseUrl: string, operation: ToolOperation): string {
	return `${baseUrl.replace(/\/+$/, "")}/${operation}`;
}

/** Whether `value` is an absolute URL with the same origin as `origin`. */
export function isSameOrigin(value: string, origin: string): boolean {
	try {
		return new URL(value).origin === origin;
	} catch {
		return false;
	}
}

// The DeepSeek tools endpoint: default URL, official origin, operation URLs and exact origin checks.

export const DEFAULT_TOOL_BASE_URL = "https://api.deepseek.com/v1/tools";
export const OFFICIAL_TOOL_ORIGIN = "https://api.deepseek.com";

export type ToolOperation = "search" | "fetch";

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

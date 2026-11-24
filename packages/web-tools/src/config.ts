import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_CONFIG_PATH = join(homedir(), ".pi", "agent", "@myagent", "web-tools", "config.json");
export const DEFAULT_TOOL_BASE_URL = "https://api.deepseek.com/v1/tools";
export const OFFICIAL_TOOL_ORIGIN = "https://api.deepseek.com";

export type ToolOperation = "search" | "fetch";

export interface WebToolsConfig {
  baseUrl?: string;
  apiKey?: string;
}

export class WebToolsConfigError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function configError(path: string, detail: string): WebToolsConfigError {
  return new WebToolsConfigError(`Invalid web-tools config at ${path}: ${detail}`);
}

function readBaseUrl(value: unknown, path: string): string {
  if (typeof value !== "string") throw configError(path, '"baseUrl" must be a string.');
  const trimmed = value.trim();
  if (!trimmed) throw configError(path, '"baseUrl" must not be empty.');

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw configError(path, '"baseUrl" must be an absolute HTTPS URL.');
  }
  if (parsed.protocol !== "https:") throw configError(path, '"baseUrl" must use HTTPS.');
  if (!parsed.hostname) throw configError(path, '"baseUrl" must include a host.');
  if (parsed.username || parsed.password) throw configError(path, '"baseUrl" must not include credentials.');
  if (/[?#]/u.test(trimmed)) throw configError(path, '"baseUrl" must not include a query or fragment.');

  return trimmed.replace(/\/+$/, "");
}

function readApiKey(value: unknown, path: string): string {
  if (typeof value !== "string") throw configError(path, '"apiKey" must be a string.');
  const trimmed = value.trim();
  if (!trimmed) throw configError(path, '"apiKey" must not be empty.');
  if (/[\s\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw configError(path, '"apiKey" must not contain whitespace or control characters.');
  }
  return trimmed;
}

export function readConfig(path = DEFAULT_CONFIG_PATH): WebToolsConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw new WebToolsConfigError(`Cannot read web-tools config at ${path}.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw configError(path, "expected a JSON object.");
  }
  if (!isRecord(parsed)) throw configError(path, "expected a JSON object.");

  const config: WebToolsConfig = {};
  if ("baseUrl" in parsed) config.baseUrl = readBaseUrl(parsed.baseUrl, path);
  if ("apiKey" in parsed) config.apiKey = readApiKey(parsed.apiKey, path);
  return config;
}

export function resolveToolBaseUrl(config: WebToolsConfig): string {
  return config.baseUrl ?? DEFAULT_TOOL_BASE_URL;
}

export function buildToolEndpoint(baseUrl: string, operation: ToolOperation): string {
  return `${baseUrl.replace(/\/+$/, "")}/${operation}`;
}

export function isSameOrigin(value: string, origin: string): boolean {
  try {
    return new URL(value).origin === origin;
  } catch {
    return false;
  }
}

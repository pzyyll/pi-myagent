export const MAX_URL_CODE_POINTS = 8192;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SearchSource {
  url: string;
  title?: string;
  snippet?: string;
  summary?: string;
  publishedAt?: string;
}

export interface FetchedPage {
  title?: string;
  content: string;
}

export class WebToolsError extends Error {}

export class WebToolsAbortError extends Error {}

const SEARCH_RESULT_COUNT = 10;

interface RequestOptions {
  endpoint: string;
  apiKey: string;
  fetch: FetchLike;
  signal: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function pageUrlIssue(value: string): string | undefined {
  if (!value) return "must not be blank.";
  if (Array.from(value).length > MAX_URL_CODE_POINTS)
    return `must be at most ${MAX_URL_CODE_POINTS} Unicode code points.`;

  const parsed = URL.parse(value);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password
  ) {
    return "must be an absolute HTTP(S) URL with a host and no credentials.";
  }
}

function invalidResponse(): WebToolsError {
  return new WebToolsError("DeepSeek returned an invalid response.");
}

function statusError(status: number): WebToolsError {
  if (status === 401)
    return new WebToolsError("DeepSeek tools API rejected the API key (HTTP 401). Check the configured key.");
  if (status === 402) {
    return new WebToolsError("DeepSeek tools API reported insufficient balance (HTTP 402). Check the account balance.");
  }
  if (status === 429) {
    return new WebToolsError("DeepSeek tools API rate limit reached (HTTP 429). Retry later.");
  }
  return new WebToolsError(`DeepSeek tools API returned HTTP ${status}.`);
}

function transportError(signal: AbortSignal): WebToolsError {
  return signal.aborted
    ? new WebToolsAbortError("Request aborted.")
    : new WebToolsError("Network error while contacting the DeepSeek tools API.");
}

async function postJson(options: RequestOptions, body: Record<string, unknown>): Promise<unknown> {
  let response: Response;
  try {
    response = await options.fetch(options.endpoint, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: options.signal,
    });
  } catch {
    throw transportError(options.signal);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new WebToolsError("DeepSeek tools API returned an unexpected redirect.");
  }
  if (response.status !== 200) throw statusError(response.status);

  let text: string;
  try {
    text = await response.text();
  } catch {
    throw transportError(options.signal);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw invalidResponse();
  }
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalidResponse();
  return value;
}

function readSearchResult(value: unknown): SearchSource {
  if (!isRecord(value) || typeof value.url !== "string" || pageUrlIssue(value.url.trim())) {
    throw invalidResponse();
  }

  const source: SearchSource = { url: value.url };
  const title = optionalString(value.title);
  const snippet = optionalString(value.snippet);
  const summary = optionalString(value.summary);
  const publishedAt = optionalString(value.date);
  if (title !== undefined) source.title = title;
  if (snippet !== undefined) source.snippet = snippet;
  if (summary !== undefined) source.summary = summary;
  if (publishedAt !== undefined && publishedAt.trim()) source.publishedAt = publishedAt.trim();
  return source;
}

function readSearchResponse(body: unknown): SearchSource[] {
  if (!isRecord(body) || !Array.isArray(body.results)) throw invalidResponse();
  return body.results.map(readSearchResult);
}

function readFetchResponse(body: unknown): FetchedPage {
  if (!isRecord(body) || typeof body.title !== "string" || typeof body.content !== "string") {
    throw invalidResponse();
  }
  return { title: body.title, content: body.content };
}

export async function searchWeb(options: RequestOptions & { query: string }): Promise<SearchSource[]> {
  const body = await postJson(options, { query: options.query, count: SEARCH_RESULT_COUNT, need_content: false });
  return readSearchResponse(body);
}

export async function fetchWebPage(options: RequestOptions & { url: string }): Promise<FetchedPage> {
  const body = await postJson(options, { url: options.url });
  return readFetchResponse(body);
}

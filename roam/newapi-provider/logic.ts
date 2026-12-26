// Pure NewAPI gateway logic: models.dev metadata, model rows, API routing, compat flags and thinking-level maps.
// No I/O here: the server fetches and stores; the worker sends.

/** This plugin's pi-ai provider id (its definitions' `provider` and its request code's id). */
export const NEWAPI_PROVIDER = "newapi" as const;
export const DEFAULT_BASE_URL = "http://localhost:3000";
export const DEFAULT_MODELS_DEV_URL = "https://models.dev/catalog.json";

export type ModelInput = "text" | "image";
export type NewApiBackendApi =
	| "openai-completions"
	| "openai-responses"
	| "anthropic-messages"
	| "google-generative-ai";
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ThinkingLevelMap = Partial<Record<ThinkingLevel, string | null>>;
export type MaxTokensField = "max_tokens" | "max_completion_tokens";
export type ThinkingFormat = "openai" | "openrouter" | "deepseek" | "together" | "zai" | "qwen" | "qwen-chat-template";
export type SessionAffinityFormat = "openai" | "openai-nosession" | "openrouter";

export interface PublicModelMetadata {
	id?: string;
	name?: string;
	reasoning?: boolean;
	reasoningEfforts?: string[];
	input?: ModelInput[];
	contextWindow?: number;
	maxTokens?: number;
}

/** One cached metadata entry: a lookup id and what models.dev says about it. */
export interface PublicModelMetadataEntry {
	lookupId: string;
	metadata: PublicModelMetadata;
}

export interface NewApiCompat {
	supportsDeveloperRole: boolean;
	maxTokensField: MaxTokensField;
	supportsReasoningEffort?: boolean;
	thinkingFormat?: ThinkingFormat;
	sendSessionAffinityHeaders?: boolean;
	sessionAffinityFormat?: SessionAffinityFormat;
	supportsLongCacheRetention?: boolean;
	supportsTemperature?: boolean;
	forceAdaptiveThinking?: boolean;
}

/** One model as the plugin defines it for pi-ai (plain JSON). */
export interface NewApiModelConfig {
	id: string;
	name: string;
	provider: typeof NEWAPI_PROVIDER;
	api: NewApiBackendApi;
	baseUrl: string;
	thinkingLevelMap?: ThinkingLevelMap;
	reasoning: boolean;
	input: ModelInput[];
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	contextWindow: number;
	maxTokens: number;
	compat: NewApiCompat;
}

/** What the plugin reads from the server's environment (read at each request/refresh, so tests may set it). */
export interface NewApiSettings {
	providerName: string;
	defaultContextWindow: number;
	defaultMaxTokens: number;
	defaultReasoning: boolean;
	defaultInput: ModelInput[];
	sessionIdHeader: string;
	userAgent: string;
	extraHeaders: Record<string, string>;
	fallbackModels: string;
	fetchModels: boolean;
	fetchModelMetadata: boolean;
	modelsDevUrl: string;
	networkRefresh: boolean;
}

/** The server's NewAPI environment settings (defaults match the original pi extension). */
export function settingsFromEnv(env: Record<string, string | undefined> = process.env): NewApiSettings {
	return {
		providerName: env.NEWAPI_PROVIDER_NAME?.trim() || "NewAPI Gateway",
		defaultContextWindow: parsePositiveInteger(env.NEWAPI_CONTEXT_WINDOW, 128_000),
		defaultMaxTokens: parsePositiveInteger(env.NEWAPI_MAX_TOKENS, 4096),
		defaultReasoning: parseBoolean(env.NEWAPI_REASONING, false),
		defaultInput: parseInputs(env.NEWAPI_INPUTS || "text"),
		sessionIdHeader: env.NEWAPI_SESSION_ID_HEADER?.trim() || "x-session-id",
		userAgent: `pi/newapi-provider (node/${process.version}; ${process.platform}; ${process.arch})`,
		extraHeaders: parseHeaders(env.NEWAPI_HEADERS),
		fallbackModels: env.NEWAPI_MODELS || "gpt-4o-mini",
		fetchModels: env.NEWAPI_FETCH_MODELS !== "false",
		fetchModelMetadata: env.NEWAPI_FETCH_MODEL_METADATA !== "false",
		modelsDevUrl: env.NEWAPI_MODELS_DEV_URL?.trim() || DEFAULT_MODELS_DEV_URL,
		networkRefresh: !["0", "false", "no", "off", "none"].includes(
			(env.NEWAPI_MODEL_CACHE_REFRESH ?? "").trim().toLowerCase(),
		),
	};
}

export const OFFICIAL_MODELS_DEV_PATTERNS: Array<{ provider: string; model: RegExp }> = [
	{ provider: "deepseek", model: /^deepseek/i },
	{ provider: "openai", model: /^(?:gpt|o\d)/i },
	{ provider: "google", model: /^gemini/i },
	{ provider: "anthropic", model: /^claude/i },
	{ provider: "moonshotai", model: /^kimi/i },
	{ provider: "zhipuai", model: /^glm/i },
	{ provider: "minimax", model: /^minimax/i },
	{ provider: "alibaba", model: /^qwen/i },
	{ provider: "xiaomi", model: /^mimo/i },
	{ provider: "xai", model: /^grok/i },
];

export function parsePublicModelMetadataEntries(payload: Record<string, unknown>): PublicModelMetadataEntry[] {
	const entries: PublicModelMetadataEntry[] = [];
	const models = asRecord(payload.models) ?? payload;
	for (const [key, value] of Object.entries(models)) {
		if (!isOfficialModelsDevId(key)) continue;
		const model = asRecord(value);
		if (!model) continue;
		const metadata = toPublicModelMetadata(model);
		for (const lookupId of getPublicModelLookupIds(key, metadata.id ?? key)) {
			entries.push({ lookupId: normalizeModelLookupId(lookupId), metadata });
		}
	}

	const metadataById = toPublicModelMetadataMap(entries);
	const providers = asRecord(payload.providers) ?? (entries.length === 0 ? payload : undefined);
	if (providers) {
		for (const [providerId, value] of Object.entries(providers)) {
			const providerModels = asRecord(asRecord(value)?.models);
			if (!providerModels) continue;
			for (const [modelId, value] of Object.entries(providerModels)) {
				const key = `${providerId}/${modelId}`;
				if (!isOfficialModelsDevId(key)) continue;
				const model = asRecord(value);
				if (!model) continue;
				const providerMetadata = toPublicModelMetadata(model);
				const metadata = { ...(metadataById.get(normalizeModelLookupId(key)) ?? providerMetadata) };
				if (providerMetadata.reasoningEfforts !== undefined)
					metadata.reasoningEfforts = providerMetadata.reasoningEfforts;
				// Keep canonical IDs for routing even when the provider uses a bare model ID.
				metadata.id = key;
				for (const lookupId of getPublicModelLookupIds(key, key)) {
					entries.push({ lookupId: normalizeModelLookupId(lookupId), metadata });
				}
			}
		}
	}
	return entries;
}

export function toPublicModelMetadataMap(entries: PublicModelMetadataEntry[]): Map<string, PublicModelMetadata> {
	const metadataById = new Map<string, PublicModelMetadata>();
	for (const entry of entries) metadataById.set(normalizeModelLookupId(entry.lookupId), entry.metadata);
	return metadataById;
}

export function toPublicModelMetadata(model: Record<string, unknown>): PublicModelMetadata {
	const metadata: PublicModelMetadata = {};
	const id = readString(model, "id");
	const name = readString(model, "name");
	const modalities = asRecord(model.modalities);
	const limit = asRecord(model.limit);
	const input = parsePublicModelInputs(modalities?.input);
	const contextWindow = readPositiveInteger(limit, "context");
	const maxTokens = readPositiveInteger(limit, "output");

	if (id) metadata.id = id;
	if (name) metadata.name = name;
	if (typeof model.reasoning === "boolean") metadata.reasoning = model.reasoning;
	if (Array.isArray(model.reasoning_options)) {
		const efforts = model.reasoning_options
			.map(asRecord)
			.filter((option) => option?.type === "effort" && Array.isArray(option.values));
		if (efforts.length > 0) {
			metadata.reasoningEfforts = [
				...new Set(
					efforts.flatMap((option) =>
						(option!.values as unknown[]).filter(
							(value): value is string => typeof value === "string" && value !== "null",
						),
					),
				),
			];
		}
	}
	if (input) metadata.input = input;
	if (contextWindow) metadata.contextWindow = contextWindow;
	if (maxTokens) metadata.maxTokens = maxTokens;
	return metadata;
}

export function findPublicModelMetadata(
	id: string,
	publicModelMetadata: Map<string, PublicModelMetadata>,
): PublicModelMetadata | undefined {
	return (
		publicModelMetadata.get(normalizeModelLookupId(id)) ??
		publicModelMetadata.get(normalizeModelLookupId(stripProviderPrefix(id)))
	);
}

export function getPublicModelLookupIds(key: string, id: string): string[] {
	return [
		...new Set(
			[key, id, stripProviderPrefix(key), stripProviderPrefix(id)].filter((lookupId) => lookupId.length > 0),
		),
	];
}

export function isOfficialModelsDevId(id: string): boolean {
	const slashIndex = id.indexOf("/");
	if (slashIndex <= 0 || slashIndex === id.length - 1) return false;
	const provider = id.slice(0, slashIndex).toLowerCase();
	const model = id.slice(slashIndex + 1);
	return OFFICIAL_MODELS_DEV_PATTERNS.some((pattern) => pattern.provider === provider && pattern.model.test(model));
}

export function stripProviderPrefix(id: string): string {
	const slashIndex = id.indexOf("/");
	return slashIndex === -1 ? id : id.slice(slashIndex + 1);
}

export function normalizeModelLookupId(id: string): string {
	return id.trim().toLowerCase();
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function readString(record: Record<string, unknown>, key: string): string | undefined {
	const value = record[key];
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function readHeaderRecord(value: unknown): Record<string, string> | undefined {
	const record = asRecord(value);
	if (!record) return undefined;
	const headers = Object.fromEntries(
		Object.entries(record).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
	);
	return Object.keys(headers).length > 0 ? headers : undefined;
}

export function readPositiveInteger(record: Record<string, unknown> | undefined, key: string): number | undefined {
	if (!record) return undefined;
	const value = record[key];
	return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

export function parsePublicModelInputs(value: unknown): ModelInput[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const inputs = value.filter((input): input is ModelInput => input === "text" || input === "image");
	return inputs.length > 0 ? [...new Set(inputs)] : undefined;
}

export function getModelRoute(
	id: string,
	metadata: PublicModelMetadata | undefined,
	baseUrlOverride?: string,
): { api: NewApiBackendApi; baseUrl: string } {
	const candidates = getModelRouteCandidates(id, metadata);
	const gatewayBaseUrl = baseUrlOverride ?? DEFAULT_BASE_URL;
	if (candidates.some(isClaudeModelId)) return { api: "anthropic-messages", baseUrl: gatewayBaseUrl };
	if (candidates.some(isGoogleModelId))
		return { api: "google-generative-ai", baseUrl: getGatewayBaseUrl("v1beta", gatewayBaseUrl) };
	if (candidates.some(supportsOpenAiResponsesApi))
		return { api: "openai-responses", baseUrl: getOpenAiBaseUrl(gatewayBaseUrl) };
	return { api: "openai-completions", baseUrl: getOpenAiBaseUrl(gatewayBaseUrl) };
}

export function getModelRouteCandidates(id: string, metadata: PublicModelMetadata | undefined): string[] {
	return [
		...new Set(
			[
				id,
				stripProviderPrefix(id),
				metadata?.id,
				metadata?.id ? stripProviderPrefix(metadata.id) : undefined,
				metadata?.name,
			]
				.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
				.map(normalizeModelLookupId),
		),
	];
}

export function isClaudeModelId(id: string): boolean {
	return id.startsWith("anthropic/claude") || id.startsWith("claude");
}

export function isGoogleModelId(id: string): boolean {
	return id.startsWith("google/gemini") || id.startsWith("gemini");
}

export function supportsOpenAiResponsesApi(id: string): boolean {
	return (
		id.startsWith("openai/gpt-5") ||
		id.startsWith("gpt-5") ||
		/^openai\/o\d/.test(id) ||
		/^o\d/.test(id) ||
		isGrok45ModelId(id) ||
		isGrok420MultiAgentModelId(id)
	);
}

export function getModelCompat(
	id: string,
	metadata: PublicModelMetadata | undefined,
	reasoning: boolean,
): NewApiCompat {
	const candidates = getModelRouteCandidates(id, metadata);
	const thinkingFormat = getThinkingFormat(candidates);
	return {
		supportsDeveloperRole: candidates.some(isOpenAiModelId),
		maxTokensField: getMaxTokensField(candidates),
		sendSessionAffinityHeaders: true,
		sessionAffinityFormat: "openai",
		...(reasoning ? { supportsReasoningEffort: supportsReasoningEffort(candidates) } : {}),
		...(thinkingFormat ? { thinkingFormat } : {}),
		...(candidates.some(usesClaudeAdaptiveThinking) ? { forceAdaptiveThinking: true } : {}),
		...(candidates.some(isClaudeAdaptiveTemperatureUnsupported) ? { supportsTemperature: false } : {}),
	};
}

export function getThinkingFormat(candidates: string[]): ThinkingFormat | undefined {
	if (candidates.some(isDeepSeekModelId)) return "deepseek";
	if (candidates.some(isQwenModelId)) return "qwen";
	if (candidates.some(isGlmModelId)) return "zai";
	return undefined;
}

export const PI_THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The thinking levels a model offers, matching pi-ai's getSupportedThinkingLevels for its map. */
export function thinkingLevelsFor(reasoning: boolean, map: ThinkingLevelMap | undefined): ThinkingLevel[] {
	if (!reasoning) return ["off"];
	return PI_THINKING_LEVELS.filter((level) => {
		const mapped = map?.[level];
		if (mapped === null) return false;
		if (level === "xhigh" || level === "max") return mapped !== undefined;
		return true;
	});
}

export function getThinkingLevelMap(
	id: string,
	metadata: PublicModelMetadata | undefined,
): ThinkingLevelMap | undefined {
	const candidates = getModelRouteCandidates(id, metadata);
	if (metadata?.reasoningEfforts !== undefined) return getEffortThinkingLevelMap(metadata.reasoningEfforts);
	const geminiBudgetMap = getGeminiBudgetThinkingLevelMap(candidates);
	if (geminiBudgetMap) return geminiBudgetMap;
	if (candidates.some(isGoogleModelId)) return getEffortThinkingLevelMap([]);
	if (candidates.some(isDeepSeekModelId) || candidates.some(isGlmModelId)) {
		return { minimal: null, low: null, medium: null, high: "high", xhigh: null, max: "max" };
	}
	return (
		getClaudeThinkingLevelMap(candidates) ??
		getOpenAiThinkingLevelMap(candidates) ??
		getGrokThinkingLevelMap(candidates) ??
		getKimiThinkingLevelMap(candidates)
	);
}

export function getEffortThinkingLevelMap(values: string[]): ThinkingLevelMap {
	const efforts = new Set(values);
	const map: ThinkingLevelMap = {};
	for (const level of PI_THINKING_LEVELS) map[level] = efforts.has(level) ? level : null;
	if (efforts.has("none")) map.off = "none";
	return map;
}

export function getGrokThinkingLevelMap(candidates: string[]): ThinkingLevelMap | undefined {
	if (candidates.some(isGrok45ModelId)) {
		return { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null };
	}
	if (candidates.some(isGrok420MultiAgentModelId)) {
		return { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null };
	}
	return undefined;
}

export function getKimiThinkingLevelMap(candidates: string[]): ThinkingLevelMap | undefined {
	if (candidates.some(isKimiK3ModelId)) {
		return { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: "max" };
	}
	return undefined;
}

export function getGeminiBudgetThinkingLevelMap(candidates: string[]): ThinkingLevelMap | undefined {
	const modelId = candidates.find(isGemini25ModelId);
	if (!modelId) return undefined;
	const map: ThinkingLevelMap = { ...(isGemini25ProModelId(modelId) ? { off: null } : {}), xhigh: null, max: null };
	for (const level of ["minimal", "low", "medium", "high"] as const)
		map[level] = String(getGemini25ThinkingBudget(modelId, level));
	return map;
}

export function getClaudeThinkingLevelMap(candidates: string[]): ThinkingLevelMap | undefined {
	if (candidates.some(isClaudeOpus47OrLaterModelId) || candidates.some(isClaudeSonnet5OrLaterModelId)) {
		return { minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
	}
	if (candidates.some(isClaudeAdaptiveMaxModelId)) {
		return { minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: "max" };
	}
	if (candidates.some(isClaudeEffortModelId)) {
		return { minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null };
	}
	return undefined;
}

export function getOpenAiThinkingLevelMap(candidates: string[]): ThinkingLevelMap | undefined {
	if (candidates.some(isGptProReasoningModelId)) {
		return { off: null, minimal: null, low: null, medium: null, high: "high", xhigh: null, max: null };
	}
	if (candidates.some(isGpt51CodexMaxModelId)) {
		return { off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null };
	}
	if (candidates.some(isGpt51ReasoningModelId)) {
		return { off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null };
	}
	if (candidates.some(isGpt56ReasoningModelId)) {
		return { off: "none", minimal: "null", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
	}
	if (candidates.some(isLatestGptReasoningModelId)) {
		return { off: "none", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null };
	}
	if (candidates.some(isGpt5ReasoningModelId)) {
		return { off: null, minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: null, max: null };
	}
	if (candidates.some(isOpenAiOModelId)) {
		return { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null };
	}
	return undefined;
}

export function getMaxTokensField(candidates: string[]): MaxTokensField {
	if (candidates.some(usesMaxTokensField)) return "max_tokens";
	return "max_completion_tokens";
}

export function supportsReasoningEffort(candidates: string[]): boolean {
	return (
		candidates.some(isOpenAiReasoningModelId) ||
		candidates.some(isDeepSeekModelId) ||
		candidates.some(isGlmModelId) ||
		candidates.some(isGrok45ModelId) ||
		candidates.some(isGrok420MultiAgentModelId)
	);
}

export function supportsThinking(id: string): boolean {
	return (
		isOpenAiReasoningModelId(id) ||
		isDeepSeekModelId(id) ||
		isGeminiThinkingModelId(id) ||
		isClaudeThinkingModelId(id) ||
		isGlmModelId(id) ||
		isGrokModelId(id)
	);
}

export function isOpenAiModelId(id: string): boolean {
	return id.startsWith("openai/gpt") || id.startsWith("gpt") || isOpenAiOModelId(id);
}
export function isOpenAiReasoningModelId(id: string): boolean {
	return isGpt5ReasoningModelId(id) || isOpenAiOModelId(id);
}
export function isOpenAiOModelId(id: string): boolean {
	return /^openai\/o\d/.test(id) || /^o\d/.test(id);
}
export function isGpt5ReasoningModelId(id: string): boolean {
	return id.startsWith("openai/gpt-5") || id.startsWith("gpt-5");
}
export function isGpt56ReasoningModelId(id: string): boolean {
	return /^(?:openai\/)?gpt-5\.6(?:$|[-_/])/.test(id);
}
export function isLatestGptReasoningModelId(id: string): boolean {
	return /^(?:openai\/)?gpt-5\.(?:4|5)(?:$|[-_/])/.test(id);
}
export function isGpt51ReasoningModelId(id: string): boolean {
	return /^(?:openai\/)?gpt-5\.1(?:$|[-_/])/.test(id);
}
export function isGpt51CodexMaxModelId(id: string): boolean {
	return /^(?:openai\/)?gpt-5\.1-codex-max(?:$|[-_/])/.test(id);
}
export function isGptProReasoningModelId(id: string): boolean {
	return /^(?:openai\/)?gpt-5(?:\.\d+)?-pro(?:$|[-_/])/.test(id);
}
export function usesMaxTokensField(id: string): boolean {
	return (
		id.startsWith("moonshotai/kimi") ||
		id.startsWith("kimi") ||
		id.startsWith("minimax/") ||
		id.startsWith("minimax") ||
		id.startsWith("zhipuai/glm") ||
		id.startsWith("glm") ||
		id.startsWith("alibaba/qwen") ||
		id.startsWith("qwen") ||
		id.startsWith("deepseek/deepseek") ||
		id.startsWith("deepseek")
	);
}
export function isKimiK3ModelId(id: string): boolean {
	return id.startsWith("moonshotai/kimi-k3") || id.startsWith("kimi-k3");
}
export function isGrokModelId(id: string): boolean {
	return id.startsWith("xai/grok") || id.startsWith("grok");
}
export function isGrok45ModelId(id: string): boolean {
	return /^(?:xai\/)?grok-4\.5(?:$|[-_/])/i.test(id);
}
export function isGrok420MultiAgentModelId(id: string): boolean {
	return /^(?:xai\/)?grok-4\.20-multi-agent(?:$|[-_/])/i.test(id);
}
export function isDeepSeekModelId(id: string): boolean {
	return id.startsWith("deepseek/deepseek") || id.startsWith("deepseek");
}
export function isQwenModelId(id: string): boolean {
	return id.startsWith("alibaba/qwen") || id.startsWith("qwen");
}
export function isGlmModelId(id: string): boolean {
	return id.startsWith("zhipuai/glm") || id.startsWith("glm");
}
export function isGeminiThinkingModelId(id: string): boolean {
	return isGemini25ModelId(id) || isGemini3ModelId(id);
}
export function isGemini25ModelId(id: string): boolean {
	return id.includes("gemini-2.5-");
}
export function isGemini25ProModelId(id: string): boolean {
	return id.includes("gemini-2.5-pro");
}
export function isGemini3ModelId(id: string): boolean {
	return /gemini-3(?:\.\d+)?-/.test(id);
}
export function isClaudeThinkingModelId(id: string): boolean {
	const version = getClaudeVersion(id);
	return (
		id.includes("claude-mythos") || !!(version && (version.major >= 4 || (version.major === 3 && version.minor >= 7)))
	);
}
export function usesClaudeAdaptiveThinking(id: string): boolean {
	const version = getClaudeVersion(id);
	if (id.includes("claude-mythos")) return true;
	if (!version) return false;
	if (version.family === "opus") return version.major > 4 || (version.major === 4 && version.minor >= 6);
	if (version.family === "sonnet") return version.major > 4 || (version.major === 4 && version.minor >= 6);
	return false;
}
export function isClaudeAdaptiveTemperatureUnsupported(id: string): boolean {
	const version = getClaudeVersion(id);
	return (
		id.includes("claude-mythos") ||
		!!(version?.family === "opus" && (version.major > 4 || (version.major === 4 && version.minor >= 7)))
	);
}
export function isClaudeOpus47OrLaterModelId(id: string): boolean {
	const version = getClaudeVersion(id);
	return !!(version?.family === "opus" && (version.major > 4 || (version.major === 4 && version.minor >= 7)));
}
export function isClaudeSonnet5OrLaterModelId(id: string): boolean {
	const version = getClaudeVersion(id);
	return !!(version?.family === "sonnet" && version.major > 4);
}
export function isClaudeAdaptiveMaxModelId(id: string): boolean {
	const version = getClaudeVersion(id);
	if (id.includes("claude-mythos")) return true;
	return !!(
		version &&
		((version.family === "opus" && version.major === 4 && version.minor === 6) ||
			(version.family === "sonnet" && version.major === 4 && version.minor === 6))
	);
}
export function isClaudeEffortModelId(id: string): boolean {
	const version = getClaudeVersion(id);
	return id.includes("claude-mythos") || !!(version?.family === "opus" && version.major === 4 && version.minor >= 5);
}
export function getClaudeVersion(
	id: string,
): { family: "opus" | "sonnet" | "haiku"; major: number; minor: number } | undefined {
	const match = /claude-(opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?/.exec(id);
	if (!match) return undefined;
	return {
		family: match[1] as "opus" | "sonnet" | "haiku",
		major: Number(match[2]),
		minor: match[3] ? Number(match[3]) : 0,
	};
}

export function getOpenAiBaseUrl(baseUrl: string = DEFAULT_BASE_URL): string {
	return getGatewayBaseUrl("v1", baseUrl);
}

export function getGatewayBaseUrl(path: string, baseUrl: string = DEFAULT_BASE_URL): string {
	return `${baseUrl}/${path.replace(/^\/+/, "")}`;
}

export function normalizeGatewayBaseUrl(value: string): string {
	return normalizeBaseUrl(value).replace(/\/v1(?:beta)?$/i, "");
}

export function normalizeBaseUrl(value: string): string {
	return value.trim().replace(/\/+$/, "");
}

export function parseBoolean(value: string | undefined, fallback: boolean): boolean {
	if (value === undefined) return fallback;
	if (["1", "true", "yes", "on"].includes(value.toLowerCase())) return true;
	if (["0", "false", "no", "off"].includes(value.toLowerCase())) return false;
	return fallback;
}

export function parsePositiveInteger(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseInputs(value: string): ModelInput[] {
	const inputs = value
		.split(",")
		.map((input) => input.trim())
		.filter((input): input is ModelInput => input === "text" || input === "image");
	return inputs.length > 0 ? [...new Set(inputs)] : ["text"];
}

export function parseHeaders(value: string | undefined): Record<string, string> {
	if (!value) return {};
	try {
		const parsed = JSON.parse(value) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return Object.fromEntries(
			Object.entries(parsed)
				.filter((entry): entry is [string, string] => typeof entry[0] === "string" && typeof entry[1] === "string")
				.map(([key, headerValue]) => [key, headerValue]),
		);
	} catch {
		return {};
	}
}

export function hasHeaderIgnoreCase(headers: Record<string, string>, name: string): boolean {
	const target = name.toLowerCase();
	return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

export function withDefaultUserAgent(
	headers: Record<string, string> | undefined,
	userAgent: string,
): Record<string, string> {
	const merged = { ...headers };
	if (!hasHeaderIgnoreCase(merged, "User-Agent")) merged["User-Agent"] = userAgent;
	return merged;
}

export function formatModelName(id: string): string {
	return id
		.split(/[._/-]+/)
		.filter(Boolean)
		.map((part) => (part.length <= 3 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
		.join(" ");
}

/** One model definition for `id`, composed from models.dev metadata and the gateway base URL. */
export function toModelDefinition(
	id: string,
	publicModelMetadata: Map<string, PublicModelMetadata>,
	baseUrl: string,
	settings: NewApiSettings,
): NewApiModelConfig {
	const metadata = findPublicModelMetadata(id, publicModelMetadata);
	const route = getModelRoute(id, metadata, baseUrl);
	const candidates = getModelRouteCandidates(id, metadata);
	const reasoning = metadata?.reasoning ?? (settings.defaultReasoning || candidates.some(supportsThinking));
	const compat = getModelCompat(id, metadata, reasoning);
	const thinkingLevelMap = getThinkingLevelMap(id, metadata);
	return {
		id,
		name: metadata?.name ?? formatModelName(id),
		provider: NEWAPI_PROVIDER,
		api: route.api,
		baseUrl: route.baseUrl,
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
		reasoning,
		input: metadata?.input ?? settings.defaultInput,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: metadata?.contextWindow ?? settings.defaultContextWindow,
		maxTokens: metadata?.maxTokens ?? settings.defaultMaxTokens,
		compat,
	};
}

/** Model definitions for `ids` (each once, in order). */
export function modelsFromIds(
	ids: string[],
	publicModelMetadata: Map<string, PublicModelMetadata>,
	baseUrl: string,
	settings: NewApiSettings,
): NewApiModelConfig[] {
	return [...new Set(ids)].map((id) => toModelDefinition(id, publicModelMetadata, baseUrl, settings));
}

/** The fallback models named by NEWAPI_MODELS (default `gpt-4o-mini`). */
export function modelsFromEnvironment(
	publicModelMetadata: Map<string, PublicModelMetadata>,
	baseUrl: string,
	settings: NewApiSettings,
): NewApiModelConfig[] {
	const ids = settings.fallbackModels
		.split(",")
		.map((id) => id.trim())
		.filter((id) => id.length > 0);
	return modelsFromIds(ids, publicModelMetadata, baseUrl, settings);
}

// ---------------------------------------------------------------------------------------------------------------
// Google thinking config (kept for the pure conversion tests; pi-ai's own streamSimple applies the map now)

export type GoogleThinkingLevel = "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";

export const GOOGLE_THINKING_LEVELS: Partial<Record<string, GoogleThinkingLevel>> = {
	minimal: "MINIMAL",
	low: "LOW",
	medium: "MEDIUM",
	high: "HIGH",
	xhigh: "HIGH",
	max: "HIGH",
};

export function getGoogleThinkingConfig(
	model: { id: string; thinkingLevelMap?: ThinkingLevelMap },
	reasoning: ThinkingLevel | undefined,
): { enabled: boolean; budgetTokens?: number; level?: GoogleThinkingLevel } {
	if (!reasoning || reasoning === "off") {
		return isGemini25ProModelId(model.id)
			? { enabled: true, budgetTokens: getGemini25ThinkingBudget(model.id, "minimal") }
			: { enabled: false };
	}
	const effort = model.thinkingLevelMap?.[reasoning];
	const level = effort ? GOOGLE_THINKING_LEVELS[effort] : undefined;
	if (level) return { enabled: true, level };
	if (isGemini25ModelId(model.id)) {
		const budgetTokens = effort === undefined ? getGemini25ThinkingBudget(model.id, reasoning) : Number(effort);
		if (effort !== null && Number.isInteger(budgetTokens) && budgetTokens > 0) return { enabled: true, budgetTokens };
	}
	throw new Error(`Unsupported Google thinking level "${reasoning}" for model "${model.id}"`);
}

export function getGemini25ThinkingBudget(modelId: string, reasoning: ThinkingLevel): number {
	const level = reasoning === "off" ? "minimal" : reasoning;
	if (isGemini25ProModelId(modelId)) {
		const budgets = { minimal: 128, low: 2048, medium: 8192, high: 32768, xhigh: 32768, max: 32768 };
		return budgets[level as keyof typeof budgets];
	}
	if (modelId.includes("gemini-2.5-flash-lite")) {
		const budgets = { minimal: 512, low: 2048, medium: 8192, high: 24576, xhigh: 24576, max: 24576 };
		return budgets[level as keyof typeof budgets];
	}
	const budgets = { minimal: 128, low: 2048, medium: 8192, high: 24576, xhigh: 24576, max: 24576 };
	return budgets[level as keyof typeof budgets];
}

// The auto-naming logic shared by the server, worker, page and tests: the settings' defaults and bounds, the
// built-in prompts, title cleanup, the automatic name the sessions plugin gives a session, and parsing a model
// reference. The behavior follows the Pi CLI extension `cli/auto-session-name` (@myagent/auto-session-name).

/** How a title reads: a short topic, or the topic and outcome. */
export type NamingStyle = "concise" | "descriptive";

export const MAX_LENGTH_MIN = 1;
export const MAX_LENGTH_MAX = 120;
export const MAX_LENGTH_DEFAULT = 40;
export const STYLE_DEFAULT: NamingStyle = "concise";
/** A user message shorter than this says too little to name the session from. */
export const MIN_USER_CHARS = 8;
/** Longest custom prompt the settings take. */
export const MAX_PROMPT_CHARS = 2000;
/** Longest model reference the settings take: a provider (its id or name), a slash, the model's id. */
export const MAX_MODEL_REF_CHARS = 400;
/** Most fallback models the settings take. */
export const MAX_FALLBACK_MODELS = 10;
/** How many characters the sessions plugin keeps of the first message's name. */
export const FIRST_MESSAGE_NAME_MAX = 100;

export const DEFAULT_PROMPTS: Record<NamingStyle, string> = {
	concise:
		"Generate a short title (max {max} characters) summarizing the user's intent in this conversation. " +
		"Use the same language as the user. Return ONLY the title, no quotes, no punctuation at the end, no explanation.",
	descriptive:
		"Generate a descriptive title (max {max} characters) capturing the topic and outcome of this conversation. " +
		"Use the same language as the user. Return ONLY the title, no quotes, no trailing punctuation, no explanation.",
};

/** The settings the worker names a session with (a plain JSON value: it travels as the naming task's input). */
export type AutoNameSettings = {
	enabled: boolean;
	maxLength: number;
	style: NamingStyle;
	/** A custom prompt; empty: use the built-in prompt of `style`. */
	prompt: string;
	/** A preferred model reference; empty: the main conversation's current model. */
	model: string;
	fallbackModels: string[];
};

export function defaultSettings(): AutoNameSettings {
	return {
		enabled: true,
		maxLength: MAX_LENGTH_DEFAULT,
		style: STYLE_DEFAULT,
		prompt: "",
		model: "",
		fallbackModels: [],
	};
}

/** One conversation's text the title comes from, as the CLI extension collects it. */
export type Conversation = {
	readonly userText: string;
	readonly assistantText: string;
	readonly combined: string;
	/** The first input's said text, which the sessions plugin names the session from. */
	readonly firstSaid: string;
};

/** Whether the conversation has enough text to name a session from. */
export function isReady(conversation: Conversation): boolean {
	return conversation.userText.length >= MIN_USER_CHARS && conversation.assistantText.length > 0;
}

/** The prompt template in effect for `settings`, its `{max}` filled in. */
export function promptFor(settings: Pick<AutoNameSettings, "prompt" | "style" | "maxLength">): string {
	const custom = settings.prompt.trim() !== "";
	const template = custom ? settings.prompt : DEFAULT_PROMPTS[settings.style];
	return template.replace("{max}", String(settings.maxLength));
}

/** The one-shot model's user message: the prompt, then the conversation inside `<conversation>` tags. */
export function namingPrompt(
	settings: Pick<AutoNameSettings, "prompt" | "style" | "maxLength">,
	conversation: Pick<Conversation, "combined">,
): string {
	return [promptFor(settings), "", "<conversation>", conversation.combined, "</conversation>"].join("\n");
}

/** A model's title as a session name: one line, no quotes or trailing punctuation, cut to `maxLength` with `…`. */
export function sanitizeTitle(raw: string, maxLength: number): string {
	let title = raw.trim();
	// Drop leading/trailing quotes the model often adds.
	title = title.replace(/^["'`「『《]+|["'`」』》]+$/g, "").trim();
	// Take the first non-empty line only.
	title =
		title
			.split(/\r?\n/)
			.find((line) => line.trim().length > 0)
			?.trim() ?? "";
	// Strip trailing punctuation.
	title = title.replace(/[.。，,;；:：!！?？\s]+$/u, "").trim();
	if (title === "") return "";
	const chars = [...title];
	if (chars.length <= maxLength) return title;
	return `${chars.slice(0, Math.max(1, maxLength - 1)).join("")}…`;
}

/**
 * The name the sessions plugin gives a session from its first message: control characters and runs of whitespace
 * become one space, cut at 100 characters, never inside a surrogate pair (the plugin's `nameFrom`). A session keeps
 * this name until someone chooses another, which is when auto-naming may replace it.
 */
export function nameFromFirstMessage(said: string): string {
	const words = said.replace(/[\s\p{Cc}]+/gu, " ").trim();
	if (words.length <= FIRST_MESSAGE_NAME_MAX) return words;
	// A high surrogate at the cut would leave half a character.
	const end = /[\uD800-\uDBFF]/.test(words[FIRST_MESSAGE_NAME_MAX - 1]!)
		? FIRST_MESSAGE_NAME_MAX - 1
		: FIRST_MESSAGE_NAME_MAX;
	return words.slice(0, end).trimEnd();
}

/** Parses `provider/modelId` at the first slash; `undefined` if the reference is malformed. */
export function parseModelRef(ref: string): { provider: string; modelId: string } | undefined {
	const trimmed = ref.trim();
	const slash = trimmed.indexOf("/");
	if (slash <= 0 || slash >= trimmed.length - 1) return undefined;
	return { provider: trimmed.slice(0, slash), modelId: trimmed.slice(slash + 1) };
}

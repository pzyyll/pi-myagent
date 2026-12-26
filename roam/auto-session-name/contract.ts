// The auto-name plugin's contract: one seeded settings thing in Pi, read by every session's worker and edited on
// its Settings face. Data only: the server, worker and page facets all import it.

import {
	arr,
	bool,
	editor,
	int,
	method,
	obj,
	oneOf,
	opt,
	Session,
	SessionId,
	str,
	type Static,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { MyAgent } from "../my-agent-setting/contract.ts";
import { messages } from "./messages.ts";
import {
	MAX_FALLBACK_MODELS,
	MAX_LENGTH_MAX,
	MAX_LENGTH_MIN,
	MAX_MODEL_REF_CHARS,
	MAX_PROMPT_CHARS,
} from "./naming.ts";
import { autoNamePlugin } from "./plugin.ts";

/** How a title reads: a short topic, or the topic and outcome. */
export const NamingStyle = oneOf("concise", "descriptive");

/** A settings thing's whole value. */
export const AutoNameSettingsSchema = obj({
	enabled: bool(),
	maxLength: int({ min: MAX_LENGTH_MIN, max: MAX_LENGTH_MAX }),
	style: NamingStyle,
	prompt: str({ max: MAX_PROMPT_CHARS }),
	model: str({ max: MAX_MODEL_REF_CHARS }),
	fallbackModels: arr(str({ max: MAX_MODEL_REF_CHARS }), { max: MAX_FALLBACK_MODELS }),
});

/** A change of the settings: each field given replaces its own, each left out is kept. */
export const AutoNameSettingsChange = obj({
	enabled: opt(bool()),
	maxLength: opt(int({ min: MAX_LENGTH_MIN, max: MAX_LENGTH_MAX })),
	style: opt(NamingStyle),
	prompt: opt(str({ max: MAX_PROMPT_CHARS })),
	model: opt(str({ max: MAX_MODEL_REF_CHARS })),
	fallbackModels: opt(arr(str({ max: MAX_MODEL_REF_CHARS }), { max: MAX_FALLBACK_MODELS })),
});
export type AutoNameSettingsChange = Static<typeof AutoNameSettingsChange>;

/**
 * The auto-name plugin's settings thing (kind `myroam.auto-session-name.settings`, seeded once in Pi): whether
 * auto-naming is on, the title's length and style, the custom prompt and the summary model references. People at
 * Editor change the values through `configure`; a session's worker reads them.
 */
export const AutoNameSettingsKind = autoNamePlugin.thing("settings", {
	implements: MyAgent,
	version: 1,
	state: {
		enabled: bool(),
		maxLength: int({ min: MAX_LENGTH_MIN, max: MAX_LENGTH_MAX }),
		style: NamingStyle,
		prompt: str({ max: MAX_PROMPT_CHARS }),
		model: str({ max: MAX_MODEL_REF_CHARS }),
		fallbackModels: arr(str({ max: MAX_MODEL_REF_CHARS }), { max: MAX_FALLBACK_MODELS }),
	},
	methods: {
		/** Changes the fields given in the value's transaction, the others kept. Answers all values then. */
		configure: method(AutoNameSettingsChange, AutoNameSettingsSchema),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["enabled", "maxLength", "style", "prompt", "model", "fallbackModels"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "configure"],
			atLeast: editor,
		},
	},
	input: AutoNameSettingsChange,
	seed: { name: "Auto-name settings", input: {} },
});

/**
 * The manual auto-rename control on session `session`'s worker: the coding rail row's item and the command call it.
 * `rename` names the session now from its main conversation: it ignores the settings' `enabled` flag, the one-attempt
 * record and any name someone chose. People with Configure (Editor) on the session's agent thing hold `configure`,
 * which gives `rename`; the session's own worker and the server hold it too.
 */
export const AutoNameControl = autoNamePlugin.remote("control", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		/** Renames the session now; refuses when the conversation is not ready or no model produced a title. */
		rename: method(obj({})),
	},
	ticks: { configure: { gives: ["rename"] } },
});

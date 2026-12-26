// The web tools plugin's names: the agent tools kind (`myroam.web-tools.tools`, one switch per tool) and the seeded
// configuration thing (`myroam.web-tools.settings`): its endpoint and whether a DeepSeek API key is saved in the vault.
// Data only: every facet imports it.

import { bool, editor, type IdOf, method, nul, obj, str, viewer } from "@earendil-works/pi-roam/v1";
import { AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { MyAgent } from "../my-agent-setting/contract.ts";
import { messages } from "./messages.ts";
import { webToolsPlugin } from "./plugin.ts";

// The plugin's message catalog, for translations (`translations`).
export { messages } from "./messages.ts";

/** The web tools' switches, in the order Settings shows them. */
export const WEB_TOOLS_SWITCHES = ["search", "fetch"] as const;

/** The web tools: one switch per tool; Use gives the agents those switched on. */
export const WebToolsKind = webToolsPlugin.thing("tools", toolSwitches(WEB_TOOLS_SWITCHES, "Web tools"));

/** A web tools thing's id. */
export type WebToolsId = IdOf<typeof WebToolsKind>;

/** The API key's sign-in method in the configuration thing's flow. */
export const API_KEY_METHOD = "api_key";

/**
 * The web tools configuration: its endpoint (`baseUrl`) and whether a DeepSeek API key is saved in Pi's vault
 * (`signedIn`; the key itself is never state). Seeded once in Pi. People at Editor change the endpoint and the key;
 * agents read neither and can neither change the endpoint nor see the key.
 */
export const WebToolsSettingsKind = webToolsPlugin.thing("settings", {
	implements: MyAgent,
	version: 1,
	state: { baseUrl: str(), signedIn: bool() },
	methods: {
		/** Changes the endpoint (`""`: the official endpoint). Answers nothing. */
		setBaseUrl: method(obj({ baseUrl: str({ max: 2_048 }) }), nul()),
		/** Starts the caller's sign-in for the API key; answers its attempt id, which the page hands to `signIn`. */
		startSignIn: method(obj({ method: str({ min: 1, max: 100 }) }), AttemptId),
		/** Saves the caller's finished sign-in's key in Pi's vault and selects it. Answers nothing. */
		signIn: method(obj({ attempt: AttemptId }), nul()),
		/** Removes the saved key from Pi's vault. Answers nothing. */
		signOut: method(obj({}), nul()),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["baseUrl", "signedIn"], atLeast: viewer },
		configure: {
			label: messages.message("tickConfigure"),
			for: "people",
			gives: ["read", "setBaseUrl"],
			atLeast: editor,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["configure", "startSignIn", "signIn", "signOut"],
			atLeast: editor,
		},
	},
	seed: { name: "Web tools settings", input: {} },
});

/** A web tools configuration thing's id. */
export type WebToolsSettingsId = IdOf<typeof WebToolsSettingsKind>;

/** The configuration thing's sign-in flow name (`CredentialFlows`). */
export const WEB_TOOLS_FLOW = flowOf(WebToolsSettingsKind);

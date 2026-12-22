// The web tools plugin's texts people see: its tools kind's Settings and its configuration thing's Settings.

import { webToolsPlugin } from "./plugin.ts";

/** The web tools plugin's texts, by key. */
export const messages = webToolsPlugin.messages({
	en: {
		kindTitle: "Web tools",
		// Its tools kind's Settings (`switchesPage`): the note, what hiding it means, a row per switch.
		toolsNote: "Agents can search the web and fetch web pages through the DeepSeek Search and Fetch APIs.",
		toolsHidden: "Disabled here: agents here and below get no web tools.",
		toolSearch: "Search the web",
		toolSearchLine: "Accepts 1-10 queries and returns ranked sources with URLs, titles and summaries.",
		toolFetch: "Fetch a web page",
		toolFetchLine: "Returns a page's title and Markdown content.",
		// Its configuration thing's Settings: the endpoint, the API key in the vault and the tick names.
		settingsTitle: "Web tools settings",
		baseUrl: "API address",
		baseUrlLine: "The DeepSeek tools endpoint. Leave empty for the official endpoint.",
		save: "Save",
		apiKey: "DeepSeek API key",
		keyStored: "Saved in the vault",
		keyNone: "Not set",
		setKey: "Set API key",
		replaceKey: "Replace API key",
		signInName: "DeepSeek web tools",
		signOut: "Remove API key",
		keyNote: "The key is stored in Pi's vault and sent only by the server to the API address.",
		methodApiKey: "DeepSeek API key",
		tickRead: "View the web tools endpoint and whether an API key is saved",
		tickConfigure: "Change the web tools endpoint",
		tickEdit: "Set or remove the web tools API key",
	},
});

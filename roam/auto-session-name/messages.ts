// The texts people read: the settings face and the settings kind's tick labels.

import { autoNamePlugin } from "./plugin.ts";

export const messages = autoNamePlugin.messages({
	en: {
		settingsTitle: "Auto Session Name settings",
		autoRename: "Auto rename",
		notAllowed: "You may not auto-rename this session.",
		renameNotReady: "Not enough conversation yet to name this session.",
		renameFailed: (reasons: string) => `Could not name this session: ${reasons}`,
		tickRead: "View the auto-name settings",
		tickEdit: "Change the auto-name settings",
		save: "Save",
		enabled: "Name new sessions automatically",
		enabledLine:
			"Rename a session from its first exchange while its name is still the automatic first-message name. A name someone chose stays.",
		style: "Title style",
		styleLine: "The built-in prompt to use while no custom prompt is set.",
		styleConcise: "Concise",
		styleDescriptive: "Descriptive",
		maxLength: "Maximum length",
		maxLengthLine: "A whole number from 1 to 120. A longer title ends with an ellipsis.",
		prompt: "Custom prompt",
		promptLine: "Leave empty for the built-in prompt. Use {max} for the character limit.",
		model: "Summary model",
		modelLine:
			"The model that writes the title. The list shows the models configured model providers offer to new sessions here; Session model uses the main conversation's current model.",
		fallbackModels: "Fallback models",
		fallbackModelsLine:
			"Tried in order when the summary model is missing or fails. Add them from the configured model providers.",
		fallbackPosition: (position: number) => `Fallback ${position}`,
		addFallback: "Add fallback model",
		chooseModel: "Choose a model…",
		removeFallback: (model: string) => `Remove ${model}`,
		modelOption: (model: string, provider: string) => `${model} (${provider})`,
		noModelsLine: "No model providers offer models to new sessions here.",
		allModelsChosen: "Every configured model is already a fallback.",
		fallbackLimit: (max: number) => `At most ${max} fallback models.`,
		none: "None",
		builtInPrompt: "Built-in",
		sessionModel: "Session model",
		invalidMaxLength: (min: number, max: number) => `Enter a whole number from ${min} to ${max}.`,
		promptTooLong: (max: number) => `Enter at most ${max} characters.`,
	},
});

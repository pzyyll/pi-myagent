import { watchdogPlugin } from "./plugin.ts";

export const messages = watchdogPlugin.messages({
	en: {
		settingsTitle: "Watchdog settings",
		save: "Save",
		invalidTimeout: (min: number, max: number) => `Enter a whole number from ${min} to ${max}.`,
		timeout: "Default Bash timeout (minutes)",
		timeoutLine: "Changes apply to the next Bash command on this Pi that does not specify a timeout.",
		tickRead: "View the default Bash timeout",
		tickEdit: "Change the default Bash timeout",
	},
});

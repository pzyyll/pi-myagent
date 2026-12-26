// The my-agent plugin's texts people see: the heading its settings group shows in a place's Settings.

import { myAgentPlugin } from "./plugin.ts";

/** The my-agent plugin's texts, by key. */
export const messages = myAgentPlugin.messages({
	en: {
		// The heading of its group in a place's Settings (`interfaceHeading`).
		heading: "My Agent Setting",
	},
});

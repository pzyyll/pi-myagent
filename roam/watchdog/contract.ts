import { editor, int, method, nul, obj, viewer } from "@earendil-works/pi-roam/v1";
import { MyAgent } from "../my-agent-setting/contract.ts";
import { messages } from "./messages.ts";
import { watchdogPlugin } from "./plugin.ts";
import { BASH_TIMEOUT_MAX_MINUTES, BASH_TIMEOUT_MIN_MINUTES } from "./policy.ts";

export { messages } from "./messages.ts";

export const BashTimeoutMinutes = int({ min: BASH_TIMEOUT_MIN_MINUTES, max: BASH_TIMEOUT_MAX_MINUTES });

export const WatchdogSettingsKind = watchdogPlugin.thing("settings", {
	implements: MyAgent,
	version: 1,
	state: { bashTimeoutMinutes: BashTimeoutMinutes },
	methods: { setBashTimeoutMinutes: method(obj({ bashTimeoutMinutes: BashTimeoutMinutes }), nul()) },
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["bashTimeoutMinutes"], atLeast: viewer },
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "setBashTimeoutMinutes"],
			atLeast: editor,
		},
	},
	seed: { name: "Watchdog settings", input: {} },
});

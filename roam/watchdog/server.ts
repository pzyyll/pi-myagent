import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { BashTimeoutMinutes, WatchdogSettingsKind } from "./contract.ts";
import { watchdogPlugin } from "./plugin.ts";
import { BASH_TIMEOUT_DEFAULT_MINUTES } from "./policy.ts";

const timeout = watchdogPlugin.thingValue(WatchdogSettingsKind, "bash-timeout", {
	version: 1,
	schema: BashTimeoutMinutes,
	empty: BASH_TIMEOUT_DEFAULT_MINUTES,
});

export default defineFacet((host) => {
	thingServer(host, WatchdogSettingsKind, {
		values: [timeout],
		implement: ({ thing, self }) => {
			const minutes = timeout.at(self, thing);
			return {
				bashTimeoutMinutes: () => minutes.value,
				setBashTimeoutMinutes: ({ bashTimeoutMinutes }, ctx) => minutes.update(() => bashTimeoutMinutes, ctx),
			};
		},
	});
});

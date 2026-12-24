// The ext-prompts plugin on a session's worker: one always-installed extension with the prompt sections every
// conversation gets while their condition holds (`windows-bash.ts`). No tools and no server or page facet.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { extPromptsPlugin } from "./plugin.ts";
import { windowsBashSection } from "./windows-bash.ts";

export default defineFacet((_host, self) => {
	self.contribute(HarnessPlugins, [
		defineExtension({
			name: extPromptsPlugin.id("agent"),
			sections: [windowsBashSection()],
		}),
	]);
});

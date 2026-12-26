// The web tools plugin on a session's worker: the web tools (`search` and `fetch`) through the web tools thing in
// effect, each while its switch is on (`switchedTools`), in the kind's namespace `myroam__web_tools__tools` with its
// own make, config and switch. Code mode lists the namespace in every request in one line; how to use it comes on
// demand (`api("myroam__web_tools__tools")`).

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchedTools, switchesTools, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { WEB_TOOLS_SWITCHES, WebToolsKind, WebToolsSettingsKind } from "./contract.ts";
import { WEB_TOOLS_DESCRIPTION, WEB_TOOLS_INSTRUCTIONS, webTools } from "./tools.ts";

export default defineFacet((_host, self) => {
	// A kind implementing an interface registers on every host (a holder through the interface needs it).
	thingHarness(self, WebToolsSettingsKind);
	switchedTools(self, WebToolsKind, webTools());
	switchesTools(self, WebToolsKind, {
		description: WEB_TOOLS_DESCRIPTION,
		instructions: WEB_TOOLS_INSTRUCTIONS,
		names: WEB_TOOLS_SWITCHES,
		seed: "Web tools",
	});
});

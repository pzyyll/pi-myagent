// The my-agent plugin on the page: the heading of its settings group in a place's Settings, counted only from this
// plugin, the interface's owner.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { interfaceHeading, ShapesIcon } from "@earendil-works/pi-roam/v1/web";
import { MyAgent } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	// Every kind implementing it groups under one heading in Settings, as the agent tools do.
	interfaceHeading(self, MyAgent, {
		title: messages.message("heading"),
		icon: ShapesIcon,
		face: { share: false },
	});
});

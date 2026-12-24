// The web tools plugin on the page: its tools kind's page (`switchesPage`: the switches in Settings), its configuration
// thing's Settings part (the endpoint and the API key in the vault), and its texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, PublicIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { WEB_TOOLS_SWITCHES, WebToolsKind, WebToolsSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { SETTINGS_READ, WebToolsSettings } from "./settings.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	switchesPage(self, WebToolsKind, {
		makeRow: CheckRow,
		title: messages.message("kindTitle"),
		icon: PublicIcon,
		switches: WEB_TOOLS_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			search: { label: messages.message("toolSearch"), line: messages.message("toolSearchLine") },
			fetch: { label: messages.message("toolFetch"), line: messages.message("toolFetchLine") },
		},
	});
	thingPage(self, WebToolsSettingsKind, {
		title: messages.message("settingsTitle"),
		icon: PublicIcon,
		views: [],
		configuration: true,
		settings: { component: WebToolsSettings, read: SETTINGS_READ },
	});
});

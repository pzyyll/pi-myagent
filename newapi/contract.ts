// The kind of this plugin: one NewAPI gateway account, a model provider made by a person who signed in with its
// API key and base URL.

import { editor, obj } from "@earendil-works/pi-roam/v1";
import { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { newapiPlugin } from "./plugin.ts";

/** A model provider for one NewAPI gateway. Its auth is per account, not per model. */
export const GatewayKind = newapiPlugin.thing("gateway", {
	implements: ModelProvider,
	version: 1,
	// A person signs in; an agent asks.
	make: { atLeast: editor, for: "people" },
	ticks: {},
	input: obj({ attempt: AttemptId }),
});

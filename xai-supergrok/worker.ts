// The SuperGrok account kind on a session's worker: it is held as a model provider, and its request code is this
// plugin's pi-ai provider speaking the SuperGrok wire contract. Auth comes from the server's `authorize`.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { GrokAccountKind } from "./contract.ts";
import { superGrokProvider } from "./provider-code.ts";

export default defineFacet((_host, self) => {
	thingHarness(self, GrokAccountKind);
	self.contribute(ModelProviderCode, [{ kind: GrokAccountKind.name, load: async () => superGrokProvider() }]);
});

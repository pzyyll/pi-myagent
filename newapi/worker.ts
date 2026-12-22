// The NewAPI gateway kind on a session's worker: it is held as a model provider, and its request code routes each
// model through pi-ai's implementation of the API its definition names.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { GatewayKind } from "./contract.ts";
import { newApiProvider } from "./requests.ts";

export default defineFacet((_host, self) => {
	thingHarness(self, GatewayKind);
	self.contribute(ModelProviderCode, [{ kind: GatewayKind.name, load: async () => newApiProvider() }]);
});

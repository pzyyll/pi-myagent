import { defineFacet, forbidden } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { NotificationAddress } from "./address.ts";

export default defineFacet((host) => {
	host.serve(NotificationAddress, (_params, principal, self) => {
		if (principal.kind !== "worker") throw forbidden("notifications: only a session worker can read the local port");
		const runtime = self.registry(ServerRuntime);
		return { port: async () => runtime.value.listening()?.port ?? 0 };
	});
});

// Temporary local copy of EventCenterAvailability until the next @pzyyll/event-center-pi-roam-provider release.
// Do NOT change package.json or bun.lock to depend on an unpublished local package.
import { method, obj, plugin, str } from "@earendil-works/pi-roam/v1";

const eventCenterPlugin = plugin("event.center");

/** Local availability wake signal keyed by consuming plugin. Matches packages/pi-roam-provider/contract.server.ts. */
export const EventCenterAvailability = eventCenterPlugin.local("availability", {
	version: 1,
	params: { plugin: str({ min: 1, max: 100 }) },
	members: {
		waitForChange: method(obj({ after: str({ max: 200 }) }), obj({ revision: str({ min: 1, max: 200 }) })),
	},
});

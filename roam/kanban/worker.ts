// Worker facet placeholder for `myroam.kanban`.
// Deliberately does NOT expose cross-session read/write tools to arbitrary model sessions (plan §4.1);
// bound Orchestrator / Worker callbacks will attach here once a user configures the dedicated Orchestrator session.

import { defineFacet } from "@earendil-works/pi-roam/v1";

export default defineFacet((_host, _self) => {
	// Intentionally minimal in default manual mode so no model receives unconfigured Kanban authority.
});

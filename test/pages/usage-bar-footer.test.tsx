// roam-test: server test/pages/server-minimal.ts
// The usage composer footer part draws nothing without a session conversation.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { UsageBar } from "../../roam/usage-bar/web.tsx";

it("renders nothing outside a session conversation", async () => {
	const page = await componentPage({ builtIns: ["things", "transcript", "preferences"] });
	page.render(<UsageBar where={{ workspace: ids.workspace("pi") }} insert={() => {}} focus={() => {}} />);
	await page.loaded();
	assert.equal(document.querySelector("button"), null);
});

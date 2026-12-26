// roam-test: server test/pages/server-minimal.ts
// The output-speed composer footer part draws nothing outside a conversation and contributes its footer part.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { TokSpeed } from "../../roam/ext-status/web.tsx";

it("renders nothing outside a conversation", async () => {
	const page = await componentPage({ builtIns: ["things", "transcript", "preferences"] });
	page.render(<TokSpeed where={{ workspace: ids.workspace("pi") }} insert={() => {}} focus={() => {}} />);
	await page.loaded();
	assert.equal(document.querySelector("[data-tok-speed]"), null);
	assert.equal(document.querySelector("button"), null);
});

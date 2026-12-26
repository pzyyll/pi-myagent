// The my-agent plugin on the server: the owner of the `myroam.my-agent-setting.my-agent` interface, its history, which the kinds
// implementing it are compared with. One owner per interface.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingInterface } from "@earendil-works/pi-roam/v1/server";
import { MyAgent } from "./contract.ts";

export default defineFacet((host) => {
	thingInterface(host, MyAgent);
});

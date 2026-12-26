// The grouping of this suite's settings things (`myroam.my-agent-setting.my-agent`): no members and no ticks, so a
// place's Settings shows every kind implementing it together under one heading, "My Agent Setting", as the agent tools
// are. This plugin
// owns it (`thingInterface` in `server.ts`, `interfaceHeading` in `web.tsx`); the settings kinds implement it.
// Data only: every host imports it.

import { myAgentPlugin } from "./plugin.ts";

/**
 * The grouping of this suite's settings things: no members and no ticks. A place's Settings shows every kind
 * implementing it together under one heading, "My Agent Setting".
 */
export const MyAgent = myAgentPlugin.interface("my-agent", { version: 1, ticks: {} });

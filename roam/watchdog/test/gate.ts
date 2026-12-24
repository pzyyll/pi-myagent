// Test-only fixture: a tool that parks for a given time, so a code-mode script can wait longer than the watchdog's
// active-script budget without spending that budget.

import { num, obj } from "@earendil-works/pi-roam/v1";
import { defineExtension, defineTool } from "@earendil-works/pi-roam/v1/worker";

/** An extension with the test gate tool. */
export function gateExtension() {
	return defineExtension({
		name: "watchdog.test-gate",
		tools: [
			defineTool({
				name: "watchdog_test_gate",
				description: "Test gate: parks for the given milliseconds, then succeeds.",
				parameters: obj({ ms: num() }),
				execute: async (args, api) => {
					if (api.wake === undefined && args.ms > 0) return { kind: "sleep", until: api.now() + args.ms };
					return { output: [{ type: "text", text: "gate-open" }] };
				},
			}),
		],
	});
}

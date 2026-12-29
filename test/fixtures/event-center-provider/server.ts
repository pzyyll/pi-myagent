// Test-only provider host using the published EventCenterProvider contract. Delivery I/O is injected by the test.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { EventCenterProvider } from "@pzyyll/event-center-pi-roam-provider/contract.server";

type FixtureControl = {
	subscribe(input: unknown): void;
	claim(input: unknown, signal: AbortSignal | undefined): Promise<unknown>;
	ack(input: unknown): Promise<void>;
	nack(input: unknown): Promise<void>;
};

export default defineFacet((host) => {
	host.serve(
		EventCenterProvider,
		({ plugin }) => {
			const control = () =>
				(globalThis as Record<symbol, unknown>)[Symbol.for("myroam.kanban.test.event-center")] as
					| FixtureControl
					| undefined;
			const requireControl = () => {
				const found = control();
				if (found === undefined) throw new Error("Event Center fixture control is not installed");
				return found;
			};
			return {
				ensureConsumer: async () => {
					requireControl();
					return { consumerId: "fixture-consumer" };
				},
				subscribe: async (input) => {
					requireControl().subscribe({ ...input, plugin });
					return { subscriptionId: `fixture-subscription:${plugin}:${input.sourceId}` };
				},
				claim: async (input, ctx) => requireControl().claim(input, ctx.abortSignal) as never,
				ack: async (input) => {
					await requireControl().ack(input);
					return { status: "acknowledged" as const };
				},
				nack: async (input) => {
					await requireControl().nack(input);
					return { status: "retry" as const };
				},
			};
		},
		{ untraced: true },
	);
});

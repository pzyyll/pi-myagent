// Test-only provider host using the published EventCenterProvider contract plus the temporary local copy of
// EventCenterAvailability until the next provider package release. Delivery I/O is injected by the test.

import { defineFacet, method, obj, plugin, str } from "@earendil-works/pi-roam/v1";
import { EventCenterProvider } from "@pzyyll/event-center-pi-roam-provider/contract.server";

// Temporary local copy matching packages/pi-roam-provider/contract.server.ts until the next package release.
const EventCenterAvailability = plugin("event.center").local("availability", {
	version: 1,
	params: { plugin: str({ min: 1, max: 100 }) },
	members: {
		waitForChange: method(obj({ after: str({ max: 200 }) }), obj({ revision: str({ min: 1, max: 200 }) })),
	},
});

type FixtureControl = {
	subscribe(input: unknown): void;
	waitForChange?(input: { readonly after: string }, signal: AbortSignal | undefined): Promise<{ revision: string }>;
	onAvailabilityOpen?(): void;
	onAvailabilityRelease?(): void;
	claim(input: unknown, signal: AbortSignal | undefined): Promise<unknown>;
	ack(input: unknown): Promise<void>;
	nack(input: unknown): Promise<void>;
};

export default defineFacet((host) => {
	const control = () =>
		(globalThis as Record<symbol, unknown>)[Symbol.for("myroam.kanban.test.event-center")] as
			| FixtureControl
			| undefined;
	const requireControl = () => {
		const found = control();
		if (found === undefined) throw new Error("Event Center fixture control is not installed");
		return found;
	};
	host.serve(
		EventCenterProvider,
		({ plugin }) => ({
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
		}),
		{ untraced: true },
	);
	host.serve(
		EventCenterAvailability,
		(_params, self) => {
			self.open(
				async () => {
					control()?.onAvailabilityOpen?.();
					return {};
				},
				async () => {
					control()?.onAvailabilityRelease?.();
				},
			);
			return {
				waitForChange: async (input, ctx) => {
					const ctrl = requireControl();
					if (!ctrl.waitForChange) {
						throw new Error("Fixture control does not implement waitForChange");
					}
					return ctrl.waitForChange(input, ctx.abortSignal);
				},
			};
		},
		{ untraced: true },
	);
});

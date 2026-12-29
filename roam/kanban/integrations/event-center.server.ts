// Independent Event Center consumer adapter for Kanban.
// Note: Pi Roam 1.12.0 and this repository do not currently ship an Event Center plugin contract, so this adapter
// isolates the consumer boundary and guarantees ACK happens ONLY after transactional commit succeeds.

import type { IngestResult } from "../ingest.server.ts";

export const EVENT_CENTER_CONSUMER_ID = "myroam.kanban.consumer";

export type EventCenterDeliveryOutcome = {
	readonly acked: boolean;
	readonly status?: IngestResult["status"];
	readonly cardId?: string;
	readonly error?: string;
};

export type EventCenterConsumer = {
	readonly consumerId: string;
	handle(raw: unknown, ack: () => Promise<void>): Promise<EventCenterDeliveryOutcome>;
};

/**
 * Wraps an atomic server `commit` callback so Event Center delivery is acknowledged strictly AFTER persistence
 * commits. Commit failures never ACK, allowing the upstream source to retry safely.
 */
export function createEventCenterConsumer(options: {
	readonly consumerId?: string;
	readonly commit: (raw: unknown) => Promise<Pick<IngestResult, "status" | "cardId" | "acked">>;
}): EventCenterConsumer {
	const consumerId = options.consumerId ?? EVENT_CENTER_CONSUMER_ID;
	return {
		consumerId,
		async handle(raw, ack) {
			try {
				const result = await options.commit(raw);
				if (!result.acked) {
					return { acked: false, status: result.status, cardId: result.cardId };
				}
				await ack();
				return { acked: true, status: result.status, cardId: result.cardId };
			} catch (error) {
				return {
					acked: false,
					error: error instanceof Error ? error.message : String(error),
				};
			}
		},
	};
}

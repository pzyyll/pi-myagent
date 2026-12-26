// Timestamped, immutable events: what happened to a tree and who did it. The tree keeps them oldest first; the
// Activity view shows them newest first.

import { arr, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-roam/v1";
import { type EpochMs, EpochMs as EpochMsSchema } from "@earendil-works/pi-roam/v1";
import {
	Actor,
	type Actor as ActorType,
	CommentId as CommentIdSchema,
	CommandId as CommandIdSchema,
	COMMENT_MAX,
	EVENTS_MAX,
	EventId as EventIdSchema,
	type CommandId,
	type EventId,
	RequestId as RequestIdSchema,
	TaskId as TaskIdSchema,
	TaskStage,
} from "./task.ts";

export const TaskEventKind = oneOf(
	"create",
	"update",
	"stage",
	"order",
	"archive",
	"restore",
	"comment",
	"delivery",
	"request",
	"acknowledge",
	"reject",
	"settings",
);
export type TaskEventKind = Static<typeof TaskEventKind>;

/** One event of a tree's log. `seq` rises by one per event; `at` is epoch milliseconds. */
export const TaskEvent = obj({
	id: EventIdSchema,
	seq: int({ min: 1 }),
	at: EpochMsSchema,
	actor: Actor,
	kind: TaskEventKind,
	task: opt(TaskIdSchema),
	request: opt(RequestIdSchema),
	comment: opt(CommentIdSchema),
	from: opt(TaskStage),
	to: opt(TaskStage),
	fields: opt(arr(str({ max: 40 }), { max: 20 })),
	text: opt(str({ max: COMMENT_MAX })),
	commandId: CommandIdSchema,
});
export type TaskEvent = Static<typeof TaskEvent>;

/** What an event is made of before the log gives it its id, sequence and time. */
export type TaskEventInput = Omit<TaskEvent, "id" | "seq" | "at" | "actor" | "commandId">;

/** What ticks the log: who acted, when, how to mint an id and the command the event belongs to. */
export type EventMeta = {
	readonly actor: ActorType;
	readonly now: EpochMs;
	readonly newId: (kind: "event") => string;
	readonly commandId: CommandId;
};

/** The next event of `events` (oldest first), with the next `seq`. */
export function makeEvent(events: readonly TaskEvent[], input: TaskEventInput, meta: EventMeta): TaskEvent {
	const last = events[events.length - 1];
	const event: TaskEvent = {
		...input,
		id: meta.newId("event") as EventId,
		seq: (last?.seq ?? 0) + 1,
		at: meta.now,
		actor: meta.actor,
		commandId: meta.commandId,
	};
	// The event log is persisted through Chord's strict JSON document; optional fields that are absent must not be
	// written as explicit `undefined` values (whole-plan control requests have no task, requests no from/to, etc.).
	for (const field of ["task", "request", "comment", "from", "to", "fields", "text"] as const) {
		if (event[field] === undefined) delete event[field];
	}
	return event;
}

/** Appends `event`, dropping the oldest past `EVENTS_MAX`. */
export function appendEvent(events: TaskEvent[], event: TaskEvent): void {
	events.push(event);
	if (events.length > EVENTS_MAX) events.splice(0, events.length - EVENTS_MAX);
}

/** Events newest first, as Activity shows them. */
export function newestFirst(events: readonly TaskEvent[]): TaskEvent[] {
	return [...events].reverse();
}

/** One event's detail text cut for a stored line (the stored text is already bounded by the schema). */
export function eventText(event: TaskEvent): string | undefined {
	return event.text;
}

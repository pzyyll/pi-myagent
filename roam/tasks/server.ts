// The tasks plugin on the server: the session boards (one persisted keyed document per session, every plan keyed by
// its tree id), the read model the page and the worker hold, and the one command path both write through. Each
// accepted command and its events commit in one document transaction; stale revisions and refusals write nothing.

import {
	type Admission,
	type AdmitSelf,
	allow,
	constant,
	type Ctx,
	defineFacet,
	deny,
	EpochMs as EpochMsSchema,
	epochNow,
	forbidden,
	invalid,
	int,
	isChordError,
	type JsonObject,
	keyed,
	method,
	obj,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	SessionId as SessionIdSchema,
	type Watchable,
	until,
	uuidv7,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { callerKey, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Actor,
	Actor as ActorSchema,
	type Command,
	Command as CommandSchema,
	type CommandId,
	type CommandOutcome,
	CommandOutcome as CommandOutcomeSchema,
	type DeliveryOutcome,
	DEFAULT_TOOL_MODE,
	emptyBoard,
	emptyTree,
	type SessionBoard,
	SessionBoard as SessionBoardSchema,
	type TaskCommentEntryData,
	TaskCommentEntry,
	TasksBoard,
	TreeId as TreeIdSchema,
	snapshotOf,
} from "./contract.ts";
import { errorMessage, type TaskErrorKey } from "./messages.ts";
import { applyCommand } from "./domain/transitions.ts";
import { TaskError } from "./domain/task.ts";
import { tasksPlugin } from "./plugin.ts";

/** One persisted document per session: its active tree and every plan by tree id. */
export const Boards = tasksPlugin.document("boards", {
	schema: SessionBoardSchema,
	version: 2,
	keyed: true,
	persist: true,
	initial: () => emptyBoard(),
	migrate: migrateBoards,
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});

/** Version 1 trees stored no tool mode: add the default (`direct`) to each tree's settings. */
export function migrateBoards(old: JsonObject, from: number): SessionBoard {
	if (from !== 1) throw new Error(`myroam.tasks: no migration of boards from version ${from}`);
	const board = old as unknown as SessionBoard;
	const trees = Object.fromEntries(
		Object.entries(board.trees).map(([id, tree]) => [
			id,
			{ ...tree, settings: { ...tree.settings, toolMode: DEFAULT_TOOL_MODE } },
		]),
	);
	return { ...board, trees };
}

/** The server's store contract: the keyed boards, one transaction per command and a revision read. */
const TasksStore = tasksPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		board: keyed(SessionBoardSchema),
		execute: method(
			obj({
				session: SessionIdSchema,
				actor: ActorSchema,
				now: EpochMsSchema,
				command: CommandSchema,
			}),
			CommandOutcomeSchema,
		),
		revision: method(obj({ session: SessionIdSchema, tree: TreeIdSchema }), int({ min: 0 })),
	},
});

export default defineFacet((host) => {
	host.serve(TasksStore, (_params, self) => {
		const boards = self.document(Boards);
		return {
			board: boards,
			execute: async ({ session, actor, now, command }, ctx): Promise<CommandOutcome> => {
				const outcome = await boards.change(
					session,
					(draft) => {
						// A plain copy of the stored board: the domain rules run on plain JSON and never on a draft proxy.
						const current = JSON.parse(JSON.stringify(draft)) as SessionBoard;
						if (!Object.hasOwn(current.trees, command.tree)) {
							current.trees[command.tree] = emptyTree(command.tree);
							if (Object.keys(current.trees).length === 1) current.active = command.tree;
						}
						const tree = current.trees[command.tree]!;
						let applied;
						try {
							applied = applyCommand(tree, command, {
								actor,
								now,
								newId: () => uuidv7(),
							});
						} catch (error) {
							throw toChordError(error);
						}
						if (applied.tree !== tree) {
							draft.trees = { ...current.trees, [command.tree]: applied.tree };
							if (draft.active !== current.active) draft.active = current.active;
						}
						return {
							tree: command.tree,
							revision: applied.tree.revision,
							result: applied.result,
							...(applied.duplicate ? { duplicate: true } : {}),
						};
					},
					ctx,
				);
				return outcome;
			},
			revision: async ({ session, tree }, ctx) => {
				const board = await boards.get(session, ctx);
				return board?.trees[tree]?.revision ?? 0;
			},
		};
	});

	host.serve(
		TasksBoard,
		({ session }, _principal, _admitted, self) => {
			const store = self.get(TasksStore, {});
			const runtime = self.registry(ServerRuntime);
			const board = store.board.at(session);
			return {
				snapshot: self.derive([board], ([value]) => snapshotOf(session, value as SessionBoard)),
				execute: (args, ctx) => executeBoard(runtime.value, session, store, args.command, ctx),
			};
		},
		{ admit },
	);
});

/** Admits people let in on session `session`'s agent thing, its own worker, and the server. */
function admit(
	{ session }: { readonly session: SessionId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	switch (principal.kind) {
		case "server":
			return constant(allow({}));
		case "worker":
			return constant(
				principal.session === session ? allow({}) : deny("myroam.tasks: a worker reaches no other session's tasks"),
			);
		case "person": {
			const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
			return self.derive([answer], ([given]) =>
				given === null ? deny("myroam.tasks: no access to this session") : allow({}),
			);
		}
	}
}

function actorOf(principal: PiRoamPrincipal | undefined): Actor {
	if (principal?.kind === "person") return { kind: "person", name: principal.name };
	if (principal?.kind === "worker") return { kind: "agent", name: "Agent" };
	return { kind: "plugin", name: "myroam.tasks" };
}

function toChordError(error: unknown): unknown {
	if (!(error instanceof TaskError)) return error;
	const message = errorMessage(error.key as TaskErrorKey);
	return error.reason === "forbidden"
		? forbidden(error.message, { message })
		: invalid("args", error.message, { message });
}

/** Ticks on the session's agent thing that show a person may change the plan (Participant or above). */
const WRITE_TICKS = new Set(["send", "stop", "archive", "configure"]);

/** Refuses task, review, control and settings writes from a viewer; discussion comments keep their own delivery check. */
async function assertCanWrite(session: SessionId, command: Command, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	const principal = ctx.principal;
	if (principal?.kind !== "person" || command.kind === "comment") return;
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (answer === null || !answer.ticks.some((tick) => WRITE_TICKS.has(tick))) {
			throw forbidden("myroam.tasks: this caller may only read the plan", { message: errorMessage("readOnly") });
		}
	} finally {
		access.release();
	}
}

/** The server object the board contract calls: check write permission, apply the command, then deliver an explicit comment if asked. */
async function executeBoard(
	runtime: ServerRuntime,
	session: SessionId,
	store: Reference<typeof TasksStore>,
	command: Command,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<CommandOutcome> {
	await assertCanWrite(session, command, ctx);
	const outcome = await store.execute({ session, actor: actorOf(ctx.principal), now: epochNow(), command }, ctx);
	if (
		command.kind !== "comment" ||
		command.deliver !== true ||
		outcome.result.kind !== "commented" ||
		outcome.duplicate === true
	)
		return outcome;
	const comment = outcome.result.comment;
	const data: TaskCommentEntryData = {
		tree: command.tree,
		task: command.task,
		comment,
		text: command.text.trim(),
	};
	const delivery = await deliverComment(runtime, session, data, ctx);
	let revision = outcome.revision;
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const current = await store.revision({ session, tree: command.tree }, ctx);
			const updated = await store.execute(
				{
					session,
					actor: { kind: "plugin", name: "myroam.tasks" },
					now: epochNow(),
					command: {
						kind: "delivery",
						commandId: `${command.commandId}:delivery` as CommandId,
						tree: command.tree,
						expectedRevision: current,
						comment,
						status: delivery.status,
						...(delivery.failure === undefined ? {} : { failure: delivery.failure }),
					},
				},
				ctx,
			);
			revision = updated.revision;
			break;
		} catch (error) {
			// Another write moved the revision between the two commits: try again with the revision now.
			if (attempt < 2 && isChordError(error, "invalid")) continue;
			break;
		}
	}
	return { ...outcome, revision, delivery };
}

/**
 * Sends an explicit comment to the session's agent through the sessions plugin's `SessionControl`, as the person who
 * wrote it and only while they hold Send on the session's agent thing. The stored comment stays saved either way.
 */
async function deliverComment(
	runtime: ServerRuntime,
	session: SessionId,
	data: TaskCommentEntryData,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<DeliveryOutcome> {
	const principal = ctx.principal;
	if (principal?.kind !== "person") return { status: "failed", failure: "forbidden" };
	let access;
	try {
		access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	} catch (error) {
		if (isChordError(error, "forbidden")) return { status: "failed", failure: "forbidden" };
		return { status: "failed", failure: "failed" };
	}
	const watching = new AbortController();
	const lost = new AbortController();
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (answer === null || !answer.ticks.includes("send")) return { status: "failed", failure: "forbidden" };
		const canSend = (now: { readonly ticks: readonly string[] } | null) => now?.ticks.includes("send") === true;
		void until(access.answer, (now) => !canSend(now), withAbortSignal(watching.signal, ctx)).then(
			() => lost.abort(),
			() => {
				if (!watching.signal.aborted) lost.abort();
			},
		);
		await runtime.host.root(
			async (root) =>
				(await root.get(SessionControl, { session })).send(
					{
						text: commentEnvelope(data),
						author: { kind: "person", person: principal.person, name: principal.name },
						entry: { kind: TaskCommentEntry.kind, data },
						requestId: `myroam.tasks:${data.tree}:${data.comment}`,
						whenBusy: "followUp",
					},
					root,
				),
			withAbortSignal(lost.signal, ctx),
		);
		return { status: "sent" };
	} catch (error) {
		if (lost.signal.aborted || isChordError(error, "forbidden")) return { status: "failed", failure: "forbidden" };
		if (
			isChordError(error, "released") ||
			isChordError(error, "gone") ||
			isChordError(error, "unavailable") ||
			isChordError(error, "not_ready")
		)
			return { status: "failed", failure: "unavailable" };
		return { status: "failed", failure: "failed" };
	} finally {
		watching.abort();
		access.release();
	}
}

/** `data`'s comment as data the model reads: stored text escaped inside a tag, never agent instructions. */
function commentEnvelope(data: TaskCommentEntryData): string {
	return `<task-comment tree="${escapeMarkup(data.tree)}" task="${escapeMarkup(data.task)}" comment="${escapeMarkup(data.comment)}">${escapeMarkup(data.text)}</task-comment>`;
}

function escapeMarkup(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

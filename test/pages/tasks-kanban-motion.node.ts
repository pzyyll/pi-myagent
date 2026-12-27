import {
	BACKGROUND_CONTEXT as context,
	type PersonId,
	type SessionId,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import {
	type Command,
	type CommandId,
	type TaskId,
	type TaskStage,
	TasksBoard,
	type TasksSnapshot,
} from "../../roam/tasks/contract.ts";

type MoveInput = {
	readonly task: TaskId;
	readonly stage?: TaskStage;
	readonly order?: number;
};

type UpdateStageInput = {
	readonly task: TaskId;
	readonly stage: TaskStage;
};

/** Applies one command on `session`'s active board as the session's worker (actor.kind === "agent"). */
export async function agentCommand(
	session: SessionId,
	build: (snapshot: TasksSnapshot) => Omit<Command, "commandId" | "tree" | "expectedRevision">,
): Promise<void> {
	const server = caseServer();
	const client = await server.client({ kind: "worker", session }, context, {
		host: `127.0.0.1:${server.port}`,
	});
	try {
		await client.root(async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const snapshot = board.snapshot.value as TasksSnapshot;
				const command = {
					...build(snapshot),
					commandId: uuidv7() as CommandId,
					tree: snapshot.tree.id,
					expectedRevision: snapshot.tree.revision,
				} as Command;
				await board.execute({ command }, ctx);
			} finally {
				board.release();
			}
		}, context);
	} finally {
		await client.close(context);
	}
}

/** Moves one task as the session's agent (worker principal). */
export async function agentMoveTask(session: SessionId, input: MoveInput): Promise<void> {
	await agentCommand(session, () => ({ kind: "move", ...input }));
}

/** Updates one task's stage as the session's agent (worker principal), triggering ancestor reopening when applicable. */
export async function agentUpdateStage(session: SessionId, input: UpdateStageInput): Promise<void> {
	await agentCommand(session, () => ({ kind: "update", ...input }));
}

/** Moves one task as a person principal (not an agent update). */
export async function personMoveTask(
	session: SessionId,
	person: PersonId,
	name: string,
	input: MoveInput,
): Promise<void> {
	const server = caseServer();
	await server.host.root(
		async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const snapshot = board.snapshot.value as TasksSnapshot;
				const command = {
					kind: "move",
					commandId: uuidv7() as CommandId,
					tree: snapshot.tree.id,
					expectedRevision: snapshot.tree.revision,
					...input,
				} as Command;
				await board.execute({ command }, ctx);
			} finally {
				board.release();
			}
		},
		context,
		{ principal: { kind: "person", person, name } },
	);
}

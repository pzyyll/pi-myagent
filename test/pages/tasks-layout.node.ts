import {
	BACKGROUND_CONTEXT as context,
	type PersonId,
	type SessionId,
	sessionOf,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import {
	type Command,
	type CommandId,
	type TaskDraft,
	TasksBoard,
	type TasksSnapshot,
} from "../../roam/tasks/contract.ts";

/** Makes a real session in `workspace` as `person`, for the Tasks pages to hold. */
export async function makeTasksSession(workspace: WorkspaceId, person: PersonId, name: string): Promise<SessionId> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace, name, input: { model: null }, by: { kind: "person", person } },
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
}

/** Creates `drafts` in the session's active plan through the real board contract, as `person`. */
export async function seedTasks(
	session: SessionId,
	person: PersonId,
	name: string,
	drafts: readonly TaskDraft[],
): Promise<void> {
	const server = caseServer();
	await server.host.root(
		async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const snapshot = board.snapshot.value as TasksSnapshot;
				const command = {
					kind: "create",
					commandId: `seed-${snapshot.tree.revision}` as CommandId,
					tree: snapshot.tree.id,
					expectedRevision: snapshot.tree.revision,
					tasks: [...drafts],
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

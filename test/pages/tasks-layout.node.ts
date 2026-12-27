import {
	BACKGROUND_CONTEXT as context,
	type PersonId,
	type SessionId,
	sessionOf,
	uuidv7,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import {
	type Command,
	type CommandId,
	type PlanCommand,
	type PlanCommandOutcome,
	type TaskDraft,
	TasksBoard,
	type TasksSnapshot,
	type TreeId,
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

/** Creates one named plan as `person`, optionally seeding its drafts, and returns its stable id. */
export async function createPlan(
	session: SessionId,
	person: PersonId,
	name: string,
	title: string,
	drafts: readonly TaskDraft[] = [],
): Promise<TreeId> {
	const server = caseServer();
	return server.host.root(
		async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const snapshot = board.snapshot.value as TasksSnapshot;
				const command = {
					kind: "plan-create",
					commandId: uuidv7() as CommandId,
					expectedBoardRevision: snapshot.boardRevision,
					title,
				} as PlanCommand;
				const outcome = await (
					board as unknown as {
						plan(args: { command: PlanCommand }, ctx: unknown): Promise<PlanCommandOutcome>;
					}
				).plan({ command }, ctx);
				if (drafts.length > 0) {
					await board.execute(
						{
							command: {
								kind: "create",
								commandId: uuidv7() as CommandId,
								tree: outcome.tree,
								expectedRevision: 0,
								tasks: [...drafts],
							} as Command,
						},
						ctx,
					);
				}
				return outcome.tree;
			} finally {
				board.release();
			}
		},
		context,
		{ principal: { kind: "person", person, name } },
	);
}

/** Activates an existing plan as `person` through the board contract. */
export async function activatePlan(session: SessionId, person: PersonId, name: string, tree: TreeId): Promise<void> {
	const server = caseServer();
	await server.host.root(
		async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				const snapshot = board.snapshot.value as TasksSnapshot;
				const command = {
					kind: "plan-activate",
					commandId: uuidv7() as CommandId,
					expectedBoardRevision: snapshot.boardRevision,
					tree,
				} as PlanCommand;
				await (
					board as unknown as {
						plan(args: { command: PlanCommand }, ctx: unknown): Promise<PlanCommandOutcome>;
					}
				).plan({ command }, ctx);
			} finally {
				board.release();
			}
		},
		context,
		{ principal: { kind: "person", person, name } },
	);
}

/** Reads the live board snapshot as `person`, for asserting which plan stays active. */
export async function boardSnapshot(session: SessionId, person: PersonId, name: string): Promise<TasksSnapshot> {
	const server = caseServer();
	return server.host.root(
		async (ctx) => {
			const board = await ctx.get(TasksBoard, { session });
			try {
				return board.snapshot.value as TasksSnapshot;
			} finally {
				board.release();
			}
		},
		context,
		{ principal: { kind: "person", person, name } },
	);
}

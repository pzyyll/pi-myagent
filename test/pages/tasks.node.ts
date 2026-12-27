import {
	BACKGROUND_CONTEXT as context,
	type PersonId,
	type ThingId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { caseServer, testModelProvider } from "@earendil-works/pi-roam/v1/testing";
import { type TaskSettings, type TasksSettingsChange, TasksSettingsKind } from "../../roam/tasks/contract.ts";

export async function configureTasksSettings(workspace: WorkspaceId, thing: ThingId, change: TasksSettingsChange) {
	const server = caseServer();
	await server.host.root(async (ctx) => {
		const ref = await ctx.get(TasksSettingsKind.contract, { workspace, thing });
		await ref.configure!(change, ctx);
	}, context);
}

export async function readTasksSettings(workspace: WorkspaceId, thing: ThingId): Promise<TaskSettings> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const ref = await ctx.get(TasksSettingsKind.contract, { workspace, thing });
		try {
			return {
				planning: ref.planning!.value,
				reminderInterval: ref.reminderInterval!.value,
				toolMode: ref.toolMode!.value,
				verification: ref.verification!.value,
				...(ref.reviewer!.value === null ? {} : { reviewer: ref.reviewer!.value }),
			};
		} finally {
			ref.release();
		}
	}, context);
}

export async function addSettingsTestProvider(
	workspace: WorkspaceId,
	person: PersonId,
	name: string,
): Promise<string> {
	const server = caseServer();
	return testModelProvider(server, { workspace, by: { kind: "person", person, name }, name }, context);
}

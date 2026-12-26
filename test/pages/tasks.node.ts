import { BACKGROUND_CONTEXT as context, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import { type TasksSettingsChange, TasksSettingsKind } from "../../roam/tasks/contract.ts";

export async function configureTasksSettings(workspace: WorkspaceId, thing: ThingId, change: TasksSettingsChange) {
	const server = caseServer();
	await server.host.root(async (ctx) => {
		const ref = await ctx.get(TasksSettingsKind.contract, { workspace, thing });
		await ref.configure!(change, ctx);
	}, context);
}

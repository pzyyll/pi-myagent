import { BACKGROUND_CONTEXT as context, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import { WatchdogSettingsKind } from "../../roam/watchdog/contract.ts";

export async function setWatchdogMinutes(workspace: WorkspaceId, thing: ThingId, minutes: number) {
	const server = caseServer();
	await server.host.root(async (ctx) => {
		const ref = await ctx.get(WatchdogSettingsKind.contract, { workspace, thing });
		await ref.setBashTimeoutMinutes!({ bashTimeoutMinutes: minutes }, ctx);
	}, context);
}

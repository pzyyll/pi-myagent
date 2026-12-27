// Session helpers for the Quote Selection page tests: real session workspaces on the case server with a scripted test
// model provider, whose workers run as real processes when the page sends its first message.

import {
	BACKGROUND_CONTEXT as context,
	type PersonId,
	type SessionId,
	sessionOf,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { caseServer, ids, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

/** The test server: a scripted faux model provider and no ssh plugin. */
export function server() {
	return { options: { leaveOut: ["ssh"], plugins: [TEST_MODEL_PROVIDER] } };
}

/** Creates a real session whose test model provider answers each request from `answers` in order. */
export async function makeQuoteSession(
	workspace: WorkspaceId,
	person: PersonId,
	personName: string,
	title: string,
	answers: string | readonly string[],
): Promise<{ readonly session: SessionId; readonly conversation: ConversationKey }> {
	const server = caseServer();
	const provider = await testModelProvider(
		server,
		{
			workspace,
			by: { kind: "person", person, name: personName },
			script: Array.isArray(answers) ? [...answers] : [answers],
			name: `Faux ${title}`,
		},
		context,
	);
	const session = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace,
				name: title,
				input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
				by: { kind: "person", person },
			},
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
	return { session, conversation: "1" as ConversationKey };
}

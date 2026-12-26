import {
	BACKGROUND_CONTEXT as context,
	type PersonId,
	type RequestId,
	Question,
	Request,
	sessionOf,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { agentAsks, caseServer } from "@earendil-works/pi-roam/v1/testing";

export async function makeNotifySession(workspace: string, person: PersonId, name: string): Promise<SessionId> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: workspace as never,
				name,
				input: { model: null },
				by: { kind: "person", person },
			},
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
}

export async function askQuestion(session: string, question: string): Promise<RequestId> {
	return agentAsks(
		caseServer().host,
		session as SessionId,
		Question,
		{ input: { question }, why: "notifications test" },
		context,
	);
}

export async function answerQuestion(person: PersonId, name: string, request: string): Promise<void> {
	const server = caseServer();
	await server.host.root(
		async (ctx) => {
			const ref = await ctx.get(Request, { request: request as RequestId });
			try {
				await ref.answer!({ answer: { text: "Done" } }, ctx);
			} finally {
				ref.release();
			}
		},
		context,
		{ principal: { kind: "person", person, name } },
	);
}

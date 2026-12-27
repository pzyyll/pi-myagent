import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import {
	BACKGROUND_CONTEXT as context,
	type PersonId,
	type RequestId,
	Question,
	Request,
	type SessionId,
	sessionOf,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import {
	agentAsks,
	caseServer,
	owner as machineOwner,
	person as makeTestingPerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import { RunNotificationRelay } from "../../roam/notifications/address.ts";
import { mirroredRoamRepository } from "../../test/roam-repository.ts";

/** The worker's OS boundary in the mirrored copy: captures native deliveries instead of showing banners. */
const NATIVE_STUB =
	"export function deliverNative(notice) { const g = globalThis; (g.__myroamNotifications ??= []).push(notice); return Promise.resolve(true); }\n";

type SharedCase = {
	mirror?: ReturnType<typeof mirroredRoamRepository>;
	runs: TestHarness[];
	prepared: Map<string, { readonly harness: TestHarness; readonly session: SessionId; readonly name: string }>;
};
const shared = (): SharedCase => {
	const g = globalThis as Record<string, unknown>;
	return (g.__myroamNotifyCase ??= { runs: [], prepared: new Map() }) as SharedCase;
};

/** What the component test's server starts with: a mirror of this plugin with the native boundary captured. */
export function server() {
	const mirror = mirroredRoamRepository(["notifications"]);
	writeFileSync(join(mirror.plugin("notifications"), "native.ts"), NATIVE_STUB);
	const state = shared();
	state.mirror = mirror;
	(globalThis as Record<string, unknown>).__myroamNotifications = [];
	return {
		options: { leaveOut: ["ssh"], plugins: [mirror.root, TEST_MODEL_PROVIDER] },
		close: async () => {
			await closeNotifyRuns();
			state.mirror?.close();
			state.mirror = undefined;
		},
	};
}

function notificationPluginDir(): string {
	const mirror = shared().mirror;
	if (mirror === undefined) throw new Error("notifications.node: the case server has not started");
	return mirror.plugin("notifications");
}

/** A browser sign-in token for a page tab opened at the case server's origin. */
export async function issueNotifySignIn(
	person: PersonId,
	name: string,
): Promise<{ token: string; origin: string; signIn: string }> {
	const server = caseServer();
	const issued = await server.host.root(
		async (ctx) =>
			(await ctx.get(SignIns, {})).issue(
				{ person, name, provider: "test", subject: person, label: "browser test", kind: "browser" },
				ctx,
			),
		context,
	);
	return { token: issued.token, origin: `http://127.0.0.1:${server.port}`, signIn: String(issued.signIn) };
}

/** Revokes a browser sign-in on the case server, ending its links as a sign-out does. */
export async function revokeNotifySignIn(person: PersonId, signIn: string): Promise<boolean> {
	const server = caseServer();
	return server.host.root(async (ctx) => {
		const ref = await ctx.get(SignIns, {});
		try {
			return await ref.revoke({ person, signIn: signIn as never }, ctx);
		} finally {
			ref.release();
		}
	}, context);
}

let preparedCounter = 0;

async function workspaceName(session: SessionId): Promise<string> {
	return caseServer().host.root(async (ctx) => {
		const ref = await ctx.get(Workspace, { workspace: session });
		try {
			return ref.info.value.name;
		} finally {
			ref.release();
		}
	}, context);
}

/** Starts a session worker on the case server without starting its run yet. */
export async function prepareNotifyRun(): Promise<{ id: string; session: SessionId; name: string }> {
	const harness = await testHarness(caseServer(), { plugins: [notificationPluginDir()] }, context);
	const name = await workspaceName(harness.session);
	const id = `run-${++preparedCounter}`;
	shared().prepared.set(id, { harness, session: harness.session, name });
	return { id, session: harness.session, name };
}

/** Lets the prepared session's main conversation finish one run. */
export async function finishNotifyRun(
	id: string,
	answer = "Private answer text.",
): Promise<{ session: SessionId; name: string }> {
	const prepared = shared().prepared.get(id);
	if (prepared === undefined) throw new Error(`notifications.node: no prepared run ${id}`);
	shared().prepared.delete(id);
	const { harness, session, name } = prepared;
	shared().runs.push(harness);
	harness.respond([fauxAssistantMessage([fauxText(answer)])]);
	const settled = await harness.ask("Confidential prompt: launch the secret.", context);
	if (settled.status !== "done") throw new Error(`notifications.node: the notify run settled as ${settled.status}`);
	return { session, name };
}

/** Starts a session worker on the case server and lets its main conversation finish one run. */
export async function startNotifyRun(answer = "Private answer text."): Promise<{ session: SessionId; name: string }> {
	const prepared = await prepareNotifyRun();
	return finishNotifyRun(prepared.id, answer);
}

/** Closes every session worker started by prepareNotifyRun or startNotifyRun. */
export async function closeNotifyRuns(): Promise<void> {
	const state = shared();
	for (const { harness } of state.prepared.values()) {
		try {
			await harness.close(context);
		} catch {
			// Cleanup of a case's worker is best effort.
		}
	}
	state.prepared.clear();
	for (const harness of state.runs.splice(0)) {
		try {
			await harness.close(context);
		} catch {
			// Cleanup of a case's worker is best effort.
		}
	}
}

/** Announces a run end directly through the server relay as a session worker (for page-access experiments). */
export async function announceRunAsWorker(
	session: SessionId,
	run: string,
	title: string,
	body: string,
): Promise<{ accepted: boolean }> {
	const server = caseServer();
	const client = await server.client({ kind: "worker", session }, context, {
		host: `127.0.0.1:${server.port}`,
	});
	try {
		return await client.root(async (ctx) => {
			const ref = await ctx.get(RunNotificationRelay, {});
			try {
				return (await ref.announce({ session, run, title, body }, ctx)) as { accepted: boolean };
			} finally {
				ref.release();
			}
		}, context);
	} finally {
		await client.close(context);
	}
}

export async function nativeNotices(): Promise<unknown[]> {
	return ((globalThis as Record<string, unknown>).__myroamNotifications as unknown[] | undefined) ?? [];
}

export async function clearNativeNotices(): Promise<void> {
	(globalThis as Record<string, unknown>).__myroamNotifications = [];
}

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

/** Runs one call on the server relay as a local loopback page of `person`, the public page API a tab uses. */
async function withRelay<T>(
	person: PersonId,
	name: string,
	call: (
		relay: {
			readonly revision: { readonly value: number };
			pending: (args: object, ctx: never) => Promise<{ notice: string; session: SessionId }[]>;
			offer: (args: object, ctx: never) => Promise<unknown>;
			accepted: (args: object, ctx: never) => Promise<boolean>;
			failed: (args: object, ctx: never) => Promise<boolean>;
			withdraw: (args: object, ctx: never) => Promise<boolean>;
			seen: (args: object, ctx: never) => Promise<boolean>;
			checkAccess: (args: object, ctx: never) => Promise<boolean>;
		},
		ctx: never,
	) => Promise<T>,
): Promise<T> {
	const server = caseServer();
	const client = await server.client({ kind: "person", person, name }, context, {
		host: `127.0.0.1:${server.port}`,
	});
	try {
		return await client.root(async (ctx) => {
			const ref = await ctx.get(RunNotificationRelay, {});
			try {
				return await call(ref as never, ctx as never);
			} finally {
				ref.release();
			}
		}, context);
	} finally {
		await client.close(context);
	}
}

export async function relayPending(person: PersonId, name: string): Promise<{ notice: string; session: SessionId }[]> {
	return withRelay(person, name, (relay, ctx) => relay.pending({}, ctx));
}

export async function waitRelayPending(
	person: PersonId,
	name: string,
	timeoutMs: number,
): Promise<{ notice: string; session: SessionId }[]> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const pending = await relayPending(person, name);
		if (pending.length > 0 || Date.now() >= deadline) return pending;
		await delay(25);
	}
}

export async function relayOffer(
	person: PersonId,
	name: string,
	args: { readonly notice: string; readonly tab: string; readonly target: boolean; readonly active: number },
): Promise<unknown> {
	return withRelay(person, name, (relay, ctx) => relay.offer(args, ctx));
}

export async function relayAccepted(
	person: PersonId,
	name: string,
	args: { notice: string; tab: string },
): Promise<boolean> {
	return withRelay(person, name, (relay, ctx) => relay.accepted(args, ctx));
}

export async function relayFailed(
	person: PersonId,
	name: string,
	args: { notice: string; tab: string },
): Promise<boolean> {
	return withRelay(person, name, (relay, ctx) => relay.failed(args, ctx));
}

export async function relayWithdraw(
	person: PersonId,
	name: string,
	args: { notice: string; tab: string },
): Promise<boolean> {
	return withRelay(person, name, (relay, ctx) => relay.withdraw(args, ctx));
}

export async function relaySeen(person: PersonId, name: string, args: { notice: string }): Promise<boolean> {
	return withRelay(person, name, (relay, ctx) => relay.seen(args, ctx));
}

export async function relayCheckAccess(person: PersonId, name: string, session: SessionId): Promise<boolean> {
	return withRelay(person, name, (relay, ctx) => relay.checkAccess({ session }, ctx));
}

export async function makeNoAccessPerson(): Promise<{ person: PersonId; name: string }> {
	const made = await makeTestingPerson(caseServer(), { name: "No Access Page" }, context);
	return { person: made.person, name: made.name };
}

export async function waitNativeNotices(count: number, timeoutMs: number): Promise<unknown[]> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const notices = ((globalThis as Record<string, unknown>).__myroamNotifications as unknown[] | undefined) ?? [];
		if (notices.length >= count || Date.now() >= deadline) return [...notices];
		await delay(25);
	}
}

/** Creates a session workspace in `workspace` as the machine owner, for role-revocation page tests. */
export async function makeOwnedNotifySession(workspace: string, name: string): Promise<SessionId> {
	const server = caseServer();
	const by = await machineOwner(server, context);
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: workspace as never, name, input: { model: null }, by: { kind: "person", person: by.person } },
			ctx,
		);
		return sessionOf(made.workspace);
	}, context);
}

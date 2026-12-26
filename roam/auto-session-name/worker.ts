// The auto-name plugin on a session's worker: after the main conversation's run answers, a durable task names the
// session once from its first exchange with a one-shot summary model call. It renames through the session workspace
// (Rename, which the session's own agents hold) only while the name is still the automatic first-message name the
// sessions plugin gave it, so a name someone chose stays. The attempt is recorded in a session document before the
// model call: a session is tried once, and a failure leaves the automatic name without retrying on later runs.
//
// A person may also ask for a name by hand (the coding rail row's Auto rename item, and the command): the
// `AutoNameControl` object on this worker starts the same naming task in its manual mode, which ignores the settings'
// `enabled` flag, the one-attempt record and a chosen name, and answers once the session is renamed (or refuses).

import {
	type Context,
	contribute,
	defineFacet,
	invalid,
	type SessionId,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type ProviderRows, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import {
	admitBySessionAccess,
	type AssistantMessage,
	chord,
	type ConversationId,
	type Cursor,
	defineDoc,
	defineExtension,
	defineTask,
	type EntryRecord,
	type Extension,
	GenerationTask,
	hook,
	hookTask,
	type Message,
	ProviderDoc,
	recordUsage,
	type TaskRuntime,
	type Usage,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	type HeldThing,
	SessionHarness,
	SessionSettings,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { AutoNameControl, AutoNameSettingsKind } from "./contract.ts";
import { assistantText, collectConversation } from "./conversation.ts";
import { messages } from "./messages.ts";
import { collectModelCandidates, isOffered } from "./models.ts";
import {
	type AutoNameSettings,
	defaultSettings,
	isReady,
	nameFromFirstMessage,
	namingPrompt,
	sanitizeTitle,
} from "./naming.ts";
import { autoNamePlugin } from "./plugin.ts";

/** How many entries one read of the conversation takes. */
const PAGE = 100;

type AutoNameInput = {
	readonly session: SessionId;
	readonly settings: AutoNameSettings;
	/** Manual: ignores the attempt record, the settings' enabled flag and a chosen name (the rail item and command). */
	readonly manual?: boolean;
};
type AutoNameState = { readonly phase: "name" };
type AutoNameResult =
	| { readonly kind: "named"; readonly name: string }
	| { readonly kind: "skipped"; readonly reason: "not-ready" | "name-chosen" }
	| { readonly kind: "failed"; readonly reasons: readonly string[] };

type AutoNameTask = TaskRuntime<AutoNameInput, AutoNameState, AutoNameResult, object>;

type SpentUsage = { readonly key: string; readonly usage: Usage };

/** Whether a session already spent its naming attempt: one per session, across conversations. */
const AutoNameAttemptedDoc = defineDoc<{ attempted: boolean }>({
	kind: autoNamePlugin.id("attempted"),
	version: 1,
	scope: "session",
	initial: () => ({ attempted: false }),
	checkpointWhen: () => true,
});

/** Every entry of the task's conversation, oldest first. */
async function readEntries(runtime: AutoNameTask, context: Context): Promise<EntryRecord[]> {
	const entries: EntryRecord[] = [];
	let cursor: Cursor | undefined;
	for (;;) {
		const page = await runtime.entries({ order: "ascending" }, PAGE, cursor, context);
		entries.push(...page.items);
		if (page.next === undefined) return entries;
		cursor = page.next;
	}
}

/** The session workspace's name now, read as the session's own agents. */
function currentName(session: SessionId, context: Context): Promise<string> {
	return chord(async (ctx) => {
		const ref = await ctx.get(Workspace, { workspace: session });
		try {
			return ref.info.value.name;
		} finally {
			ref.release();
		}
	}, context);
}

/**
 * Renames the session as its own agents. With `expected` given, only while the name is still that (`changed`
 * otherwise); without it (a manual rename), whatever the name is now.
 */
async function renameSession(
	session: SessionId,
	title: string,
	expected: string | undefined,
	context: Context,
): Promise<"renamed" | "changed" | "no-rename"> {
	return chord(async (ctx) => {
		const ref = await ctx.get(Workspace, { workspace: session });
		try {
			const rename = withTicks(ref, "rename");
			if (rename === undefined) return "no-rename";
			if (expected !== undefined && ref.info.value.name !== expected) return "changed";
			await rename.setName({ name: title }, ctx);
			return "renamed";
		} finally {
			ref.release();
		}
	}, context);
}

/**
 * The main conversation's provider session ID (`ProviderDoc`), as Durable's own requests carry it; a legacy
 * conversation without one gets it in a commit first. Providers such as OpenCode Go require it on each request
 * (`x-opencode-session`), and pi-ai puts it there from the request's `sessionId`.
 */
async function providerSessionId(runtime: AutoNameTask, context: Context): Promise<string> {
	const existing = await runtime.snapshot(ProviderDoc, runtime.conversationId, context);
	if (existing !== undefined) return existing.sessionId;
	let sessionId = "";
	await runtime.commit(async (tx) => {
		sessionId = (await tx.doc(ProviderDoc, runtime.conversationId)).sessionId;
		return undefined;
	}, context);
	if (sessionId === "")
		throw new Error(`auto-session-name: conversation ${runtime.conversationId} has no provider session ID`);
	return sessionId;
}

/** The models the session's agents may use now (`SessionModels.list`); `undefined` when the list cannot be read. */
async function offeredRows(session: SessionId, context: Context): Promise<readonly ProviderRows[] | undefined> {
	try {
		return await chord(async (ctx) => {
			const ref = await ctx.get(SessionModels, { workspace: session, agents: "own" });
			try {
				return await ref.list!({}, ctx);
			} finally {
				ref.release();
			}
		}, context);
	} catch {
		return undefined;
	}
}

/** Finishes the naming task, recording the model usage of the calls it made. */
async function settle(
	runtime: AutoNameTask,
	context: Context,
	result: AutoNameResult,
	spent: readonly SpentUsage[],
): Promise<void> {
	await runtime.commit(async (tx) => {
		for (const { key, usage } of spent) await recordUsage(tx, runtime.conversationId, "models", key, usage);
		return { status: "terminal", outcome: { status: "completed", result } };
	}, context);
}

/**
 * The naming task: one phase that reads the conversation, spends the session's attempt (automatic only), tries the
 * models in order and renames the session once. A conversation that is not ready yet leaves the attempt unspent, so
 * a later run tries again.
 */
function autoNameTask() {
	return defineTask<AutoNameInput, AutoNameState, AutoNameResult>({
		name: autoNamePlugin.id("name"),
		version: 1,
		initial: () => ({ phase: "name" }),
		phases: {
			name: async (task, runtime, context) => {
				const { session, settings } = task.input;
				const manual = task.input.manual === true;
				const conversation = collectConversation(await readEntries(runtime, context));
				runtime.signal.throwIfAborted();
				if (!isReady(conversation)) {
					await settle(runtime, context, { kind: "skipped", reason: "not-ready" }, []);
					return;
				}
				let automatic: string | undefined;
				if (!manual) {
					// Spend the session's one attempt before any model call.
					await runtime.commit(async (tx) => {
						(await tx.doc(AutoNameAttemptedDoc)).attempted = true;
					}, context);
					runtime.signal.throwIfAborted();

					automatic = nameFromFirstMessage(conversation.firstSaid);
					const name = await currentName(session, context);
					runtime.signal.throwIfAborted();
					if (automatic === "" || name !== automatic) {
						await settle(runtime, context, { kind: "skipped", reason: "name-chosen" }, []);
						return;
					}
				}

				const agent = await runtime.agent(context);
				const { candidates, unresolved } = collectModelCandidates(runtime.models, agent.model, settings);
				// The worker's Models hold only the models this session has in use: a configured model it does not use is
				// skipped (said so when the offered list confirms it offers that model); the active model is the last resort.
				const offered = unresolved.length === 0 ? undefined : await offeredRows(session, context);
				const failures = unresolved.map((ref) =>
					offered !== undefined && isOffered(offered, ref)
						? `${ref}: not in use in this session`
						: `${ref}: not found`,
				);
				const spent: SpentUsage[] = [];
				if (candidates.length === 0) {
					failures.push("no model");
				} else {
					// The request options Durable's own generation and compaction use: the conversation's provider session
					// ID (providers such as OpenCode Go require it: `x-opencode-session`), its telemetry, and no prompt cache.
					const { deferred: _deferred, ...forwarded } = runtime.settings.stream;
					const options = {
						...forwarded,
						cacheRetention: "none" as const,
						signal: runtime.signal,
						telemetry: context.telemetry,
						sessionId: await providerSessionId(runtime, context),
					};
					const messages: Message[] = [
						{
							role: "user",
							content: [{ type: "text", text: namingPrompt(settings, conversation) }],
							timestamp: runtime.now(),
						},
					];
					for (const { label, model } of candidates) {
						runtime.signal.throwIfAborted();
						let answer: AssistantMessage;
						try {
							answer = await runtime.models.completeSimple(model, { messages }, options);
						} catch (error) {
							if (runtime.signal.aborted) runtime.signal.throwIfAborted();
							failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
							continue;
						}
						runtime.signal.throwIfAborted();
						spent.push({ key: `${answer.provider}/${answer.model}`, usage: answer.usage });
						if (answer.stopReason === "error" || answer.stopReason === "aborted") {
							failures.push(`${label}: ${answer.errorMessage?.trim() || answer.stopReason}`);
							continue;
						}
						const title = sanitizeTitle(assistantText(answer.content), settings.maxLength);
						if (title === "") {
							failures.push(`${label}: empty title`);
							continue;
						}
						const outcome = await renameSession(session, title, automatic, context);
						runtime.signal.throwIfAborted();
						if (outcome === "renamed") {
							await settle(runtime, context, { kind: "named", name: title }, spent);
						} else if (outcome === "changed") {
							await settle(runtime, context, { kind: "skipped", reason: "name-chosen" }, spent);
						} else {
							failures.push(`${label}: no Rename on the session`);
							await settle(runtime, context, { kind: "failed", reasons: failures }, spent);
						}
						return;
					}
				}
				await settle(runtime, context, { kind: "failed", reasons: failures }, spent);
			},
		},
		abort: async (_task, runtime, context) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
		},
	});
}

/**
 * The extension naming `session` once: its after-run hook asks for the naming task while the settings are on, the
 * run is the main conversation's and the session has not spent its attempt.
 */
function autoNameExtension(
	naming: ReturnType<typeof autoNameTask>,
	session: SessionId,
	readSettings: () => AutoNameSettings,
	isMain: (conversation: ConversationId) => boolean,
): Extension {
	return defineExtension({
		name: autoNamePlugin.id("agent"),
		tasks: [naming],
		hooks: [
			hook(GenerationTask, {
				afterRun: async (_run, api, context) => {
					const settings = readSettings();
					if (!settings.enabled) return undefined;
					if (!isMain(api.conversationId)) return undefined;
					if ((await api.snapshot(AutoNameAttemptedDoc, context))?.attempted === true) return undefined;
					return { tasks: [hookTask(naming, { session, settings })] };
				},
			}),
		],
	});
}

export default defineFacet((host, self) => {
	/** The nearest auto-name settings thing the session's agents hold, from the `thingHarness` part below. */
	let settingsThing: HeldThing<typeof AutoNameSettingsKind> | undefined;
	/** The settings now: the nearest held settings thing's read values, the defaults without one. */
	const readSettings = (): AutoNameSettings => {
		const ref = settingsThing?.ref;
		const read = ref?.state.value.kind === "live" ? withTicks(ref, "read") : undefined;
		if (read === undefined) return defaultSettings();
		return {
			enabled: read.enabled.value,
			maxLength: read.maxLength.value,
			style: read.style.value,
			prompt: read.prompt.value,
			model: read.model.value,
			fallbackModels: read.fallbackModels.value,
		};
	};
	const naming = autoNameTask();
	// A kind implementing an interface registers on every host (a holder through the interface needs it).
	thingHarness(self, AutoNameSettingsKind, (things) => {
		settingsThing = things.at(-1);
		return {};
	});
	contribute(host, autoNamePlugin.id("agent"), (part) => {
		const session = part.registry(WorkerRuntime).value.session;
		const settings = part.registry(SessionSettings);
		const isMain = (conversation: ConversationId): boolean => {
			const now = settings.value;
			return now?.known === true && now.main === conversationKey(conversation);
		};
		part.contribute(HarnessPlugins, [autoNameExtension(naming, session, readSettings, isMain)]);
	});
	host.serve(
		AutoNameControl,
		({ session }, _principal, _admitted, served) => {
			const harness = served.registry(SessionHarness);
			const settings = served.registry(SessionSettings);
			const refused = (reasons: string) =>
				invalid("args", `auto-session-name: ${reasons}`, {
					message: messages.message("renameFailed", reasons),
				});
			return {
				rename: async (_args, ctx) => {
					const opened = (await until(harness, (value) => value !== undefined, ctx))!;
					await opened.ready(ctx);
					const now = await until(settings, (value) => value?.known === true, ctx);
					if (now?.known !== true)
						throw invalid("args", "auto-session-name: the session's settings are not known");
					const main = conversationId(now.main);
					const conversation = await opened.durable.conversation(main, ctx);
					if (conversation === undefined)
						throw invalid("args", `auto-session-name: no conversation ${now.main} here`);
					const task = await conversation.commit(
						(tx) =>
							tx.createTask(
								naming,
								{ session, settings: readSettings(), manual: true },
								{ ownership: { kind: "conversation" }, conversationId: main, background: true },
							),
						ctx,
					);
					const { outcome } = (await opened.durable.waitForTask(task, ctx)).state;
					switch (outcome.status) {
						case "completed": {
							const result = outcome.result;
							if (result.kind === "named") return null;
							if (result.kind === "skipped" && result.reason === "not-ready")
								throw invalid("args", "auto-session-name: not enough conversation yet", {
									message: messages.message("renameNotReady"),
								});
							const reasons = result.kind === "failed" ? result.reasons.join("; ") : result.reason;
							throw refused(reasons);
						}
						case "aborted":
							return null;
						case "failed":
						case "faulted":
							throw refused(outcome.error.message);
						case "orphaned":
							throw refused(outcome.reason);
					}
				},
			};
		},
		{ admit: admitBySessionAccess(AutoNameControl) },
	);
});

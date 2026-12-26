// The auto-name plugin through the real harness: a session named from its first exchange, names someone chose kept,
// settings honored, one attempt per session and the summary model's usage recorded.

import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as context,
	PI_WORKSPACE,
	type ThingId,
	type PiRoamPrincipal,
	until,
	withTicks,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { AgentDoc, fauxAssistantMessage, fauxText, UsageDoc, type UsageState } from "@earendil-works/pi-roam/v1/worker";
import type { HeldThing } from "@earendil-works/pi-roam/v1/worker/harness";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { AutoNameControl, type AutoNameSettingsChange, AutoNameSettingsKind } from "../contract.ts";
import { type AutoNameSettings, nameFromFirstMessage } from "../naming.ts";

function answer(text: string) {
	return fauxAssistantMessage([fauxText(text)]);
}

type Fixture = {
	readonly t: TestServer;
	readonly h: TestHarness;
	readonly settings: ThingId;
	/** Sends an input as a person and waits until the run and the tasks it asked for (the naming task) ended. */
	ask(text: string): Promise<void>;
	renameSession(name: string): Promise<void>;
	sessionName(): Promise<string>;
	configure(change: AutoNameSettingsChange): Promise<void>;
	waitForSettings(check: (settings: AutoNameSettings) => boolean): Promise<void>;
	activeModel(): Promise<{ readonly provider: string; readonly modelId: string } | undefined>;
	usage(): Promise<UsageState>;
};

function heldSettings(held: HeldThing): AutoNameSettings | undefined {
	const ref = (held as unknown as HeldThing<typeof AutoNameSettingsKind>).ref;
	if (ref.state.value.kind !== "live") return undefined;
	const read = withTicks(ref, "read");
	if (read === undefined) return undefined;
	return {
		enabled: read.enabled.value,
		maxLength: read.maxLength.value,
		style: read.style.value,
		prompt: read.prompt.value,
		model: read.model.value,
		fallbackModels: read.fallbackModels.value,
	};
}

/** Calls the session worker's manual rename, as a person (the machine's owner unless given). */
async function renameNow(f: Fixture, principal?: PiRoamPrincipal): Promise<void> {
	const who = principal ?? (await owner(f.t, context));
	await f.h.host.root(
		async (ctx) => {
			const ref = await ctx.get(AutoNameControl, { session: f.h.session });
			try {
				await ref.rename!({}, ctx);
			} finally {
				ref.release();
			}
		},
		context,
		{ principal: who },
	);
}

/** Waits until `check` is true, or fails after 10 s. */
async function eventually(check: () => Promise<boolean>, what: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	for (;;) {
		if (await check()) return;
		if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
		await delay(25);
	}
}

async function withAutoName(body: (fixture: Fixture) => Promise<void>): Promise<void> {
	const repository = mirroredRoamRepository(["auto-session-name"]);
	let t: TestServer | undefined;
	let h: TestHarness | undefined;
	try {
		t = await testServer({ plugins: [repository.root, TEST_MODEL_PROVIDER] }, context);
		h = await testHarness(t, { plugins: [repository.plugin("auto-session-name")] }, context);
		const server = t;
		const harness = h;
		const principal = await owner(server, context);
		const settings = await server.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: AutoNameSettingsKind.name });
			await until(one.thing, (id) => id !== "", within("Auto-name settings", ctx));
			return one.thing.value as ThingId;
		}, context);
		const fixture: Fixture = {
			t: server,
			h: harness,
			settings,
			ask: async (text) => {
				const settled = await harness.ask(text, context);
				assert.equal(settled.status, "done");
				// The run answered; the generation task then runs the after-run hooks and waits for their tasks.
				const open = await harness.harness(context);
				await open.durable.waitForIdle(context);
			},
			renameSession: async (name) => {
				await server.host.root(
					async (ctx) => {
						const ref = await ctx.get(Workspace, { workspace: harness.workspace });
						try {
							await withTicks(ref, "rename")!.setName({ name }, ctx);
						} finally {
							ref.release();
						}
					},
					context,
					{ principal },
				);
			},
			sessionName: () =>
				server.host.root(
					async (ctx) => {
						const ref = await ctx.get(Workspace, { workspace: harness.workspace });
						try {
							return ref.info.value.name;
						} finally {
							ref.release();
						}
					},
					context,
					{ principal },
				),
			configure: async (change) => {
				await server.host.root(
					async (ctx) => {
						const ref = await ctx.get(AutoNameSettingsKind.contract, {
							workspace: PI_WORKSPACE,
							thing: settings,
						});
						try {
							await ref.configure!(change, ctx);
						} finally {
							ref.release();
						}
					},
					context,
					{ principal },
				);
			},
			waitForSettings: (check) =>
				harness
					.held(
						settings,
						(held) => {
							const values = heldSettings(held);
							return values !== undefined && check(values);
						},
						context,
					)
					.then(() => undefined),
			activeModel: async () => {
				const open = await harness.harness(context);
				const root = await open.durable.root(context);
				return root.commit(async (tx) => {
					const model = (await tx.doc(AgentDoc, root.id)).model;
					return model === undefined ? undefined : { provider: model.provider, modelId: model.modelId };
				}, context);
			},
			usage: async () => {
				const open = await harness.harness(context);
				const root = await open.durable.root(context);
				return root.commit(
					async (tx) => JSON.parse(JSON.stringify(await tx.doc(UsageDoc, root.id))) as UsageState,
					context,
				);
			},
		};
		// The settings thing reaches the worker's holding before the first run.
		await fixture.waitForSettings((values) => values.enabled && values.maxLength === 40);
		await body(fixture);
	} finally {
		try {
			await h?.close(context);
		} finally {
			try {
				await t?.close(context);
			} finally {
				repository.close();
			}
		}
	}
}

it("names a session from its first exchange", async () => {
	await withAutoName(async (f) => {
		const question = "Please explain how auto naming works.";
		await f.renameSession(nameFromFirstMessage(question));
		f.h.respond([answer("It names a session from its first exchange."), answer("Auto naming overview")]);
		await f.ask(question);
		assert.equal(await f.sessionName(), "Auto naming overview");
	});
});

it("keeps a name someone chose and calls no model", async () => {
	await withAutoName(async (f) => {
		await f.renameSession("My chosen name");
		let called = 0;
		f.h.respond([
			answer("An answer to the question."),
			() => {
				called += 1;
				return answer("Unused title");
			},
		]);
		await f.ask("Please explain how auto naming works.");
		assert.equal(await f.sessionName(), "My chosen name");
		assert.equal(called, 0);
	});
});

it("waits until the conversation has enough text, then names on a later run", async () => {
	await withAutoName(async (f) => {
		// The automatic name comes from the first message, which is too short to name from.
		await f.renameSession(nameFromFirstMessage("Hi"));
		let calledEarly = 0;
		f.h.respond([
			answer("Hello there."),
			() => {
				calledEarly += 1;
				return answer("Unused title");
			},
		]);
		await f.ask("Hi");
		assert.equal(await f.sessionName(), "Hi");
		assert.equal(calledEarly, 0);

		let calledLate = 0;
		f.h.respond([
			answer("It names sessions from their first exchange."),
			() => {
				calledLate += 1;
				return answer("Auto naming explanation");
			},
		]);
		await f.ask("Please tell me about auto naming.");
		assert.equal(await f.sessionName(), "Auto naming explanation");
		assert.equal(calledLate, 1);
	});
});

it("does not retry after the title call produced no title", async () => {
	await withAutoName(async (f) => {
		const question = "Please explain how auto naming works.";
		const automatic = nameFromFirstMessage(question);
		await f.renameSession(automatic);
		let called = 0;
		f.h.respond([
			answer("First answer."),
			() => {
				called += 1;
				return answer("   ");
			},
		]);
		await f.ask(question);
		assert.equal(await f.sessionName(), automatic);
		assert.equal(called, 1);

		let retried = 0;
		f.h.respond([
			answer("Second answer."),
			() => {
				retried += 1;
				return answer("Late title");
			},
		]);
		await f.ask("Another question about the plugin.");
		assert.equal(await f.sessionName(), automatic);
		assert.equal(retried, 0);
	});
});

it("skips naming while the settings are off, then names when they are on again", async () => {
	await withAutoName(async (f) => {
		await f.configure({ enabled: false });
		await f.waitForSettings((values) => !values.enabled);
		const question = "Please explain how auto naming works.";
		await f.renameSession(nameFromFirstMessage(question));
		let called = 0;
		f.h.respond([
			answer("First answer."),
			() => {
				called += 1;
				return answer("Unused title");
			},
		]);
		await f.ask(question);
		assert.equal(await f.sessionName(), nameFromFirstMessage(question));
		assert.equal(called, 0);

		await f.configure({ enabled: true, style: "descriptive" });
		await f.waitForSettings((values) => values.enabled && values.style === "descriptive");
		f.h.respond([answer("Second answer."), answer("Named after enabling")]);
		await f.ask("Now tell me more about it.");
		assert.equal(await f.sessionName(), "Named after enabling");
	});
});

it("tries the configured summary model and records its usage", async () => {
	await withAutoName(async (f) => {
		const active = await f.activeModel();
		assert.ok(active !== undefined, "the session has an active model");
		const ref = `${active.provider}/faux-thinking`;
		await f.configure({ model: ref });
		await f.waitForSettings((values) => values.model === ref);
		const question = "Please explain how auto naming works.";
		await f.renameSession(nameFromFirstMessage(question));
		f.h.respond([answer("First answer."), answer("Thinking model title")]);
		await f.ask(question);
		assert.equal(await f.sessionName(), "Thinking model title");
		await eventually(
			async () => Object.keys((await f.usage()).models).some((key) => key.endsWith("/faux-thinking")),
			"the configured model's usage",
		);
	});
});

it("uses the configured fallback model when the preferred model is not found", async () => {
	await withAutoName(async (f) => {
		const active = await f.activeModel();
		assert.ok(active !== undefined, "the session has an active model");
		const fallback = `${active.provider}/faux-thinking`;
		await f.configure({ model: "missing/nope", fallbackModels: [fallback] });
		await f.waitForSettings((values) => values.model === "missing/nope" && values.fallbackModels[0] === fallback);
		const question = "Please explain how auto naming works.";
		await f.renameSession(nameFromFirstMessage(question));
		f.h.respond([answer("First answer."), answer("Fallback model title")]);
		await f.ask(question);
		assert.equal(await f.sessionName(), "Fallback model title");
		await eventually(
			async () => Object.keys((await f.usage()).models).some((key) => key.endsWith("/faux-thinking")),
			"the fallback model's usage",
		);
	});
});

it("uses the session's active model when the configured model resolves nothing", async () => {
	await withAutoName(async (f) => {
		await f.configure({ model: "missing/nope" });
		await f.waitForSettings((values) => values.model === "missing/nope");
		const question = "Please explain how auto naming works.";
		await f.renameSession(nameFromFirstMessage(question));
		f.h.respond([answer("First answer."), answer("Active model title")]);
		await f.ask(question);
		assert.equal(await f.sessionName(), "Active model title");
	});
});

it("keeps a name someone chose while the title call was in flight", async () => {
	await withAutoName(async (f) => {
		const question = "Please explain how auto naming works.";
		const automatic = nameFromFirstMessage(question);
		await f.renameSession(automatic);
		f.h.respond([
			answer("First answer."),
			async () => {
				await f.renameSession("Chosen during naming");
				return answer("Too late title");
			},
		]);
		await f.ask(question);
		assert.equal(await f.sessionName(), "Chosen during naming");
	});
});

it("a person's manual rename renames a session with a chosen name, even with automatic naming off", async () => {
	await withAutoName(async (f) => {
		await f.configure({ enabled: false });
		await f.waitForSettings((values) => !values.enabled);
		await f.renameSession("Chosen name");
		f.h.respond([answer("First answer.")]);
		await f.ask("Please explain how auto naming works.");
		assert.equal(await f.sessionName(), "Chosen name");

		f.h.respond([answer("Manual title")]);
		await renameNow(f);
		assert.equal(await f.sessionName(), "Manual title");
	});
});

it("a manual rename refuses a conversation without enough text", async () => {
	await withAutoName(async (f) => {
		await assert.rejects(() => renameNow(f), /not enough conversation/i);
	});
});

it("a manual rename refuses when no title was produced", async () => {
	await withAutoName(async (f) => {
		f.h.respond([answer("First answer.")]);
		await f.ask("Please explain how auto naming works.");
		f.h.respond([answer("   ")]);
		await assert.rejects(() => renameNow(f), /empty title/i);
	});
});

it("a manual rename leaves the automatic attempt unspent", async () => {
	await withAutoName(async (f) => {
		const question = "Please explain how auto naming works.";
		const automatic = nameFromFirstMessage(question);
		await f.configure({ enabled: false });
		await f.waitForSettings((values) => !values.enabled);
		f.h.respond([answer("First answer.")]);
		await f.ask(question);
		await f.renameSession(automatic);

		f.h.respond([answer("Manual title")]);
		await renameNow(f);
		assert.equal(await f.sessionName(), "Manual title");

		// With the settings on again and the automatic name back, a later run still names the session automatically.
		await f.renameSession(automatic);
		await f.configure({ enabled: true });
		await f.waitForSettings((values) => values.enabled);
		f.h.respond([answer("Second answer."), answer("Auto title")]);
		await f.ask("Another question about it.");
		assert.equal(await f.sessionName(), "Auto title");
	});
});

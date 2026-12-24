import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type Ctx,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { OneThing, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { mirroredRoamRepository } from "../../../test/roam-repository.ts";
import { API_KEY_METHOD, WebToolsSettingsKind } from "../contract.ts";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SEARCH_TOOL = "myroam__web_tools__tools__search";
const FETCH_TOOL = "myroam__web_tools__tools__fetch";

interface CapturedRequest {
	url: string;
	method: string;
	headers: Record<string, string | string[] | undefined>;
	body: Record<string, unknown>;
}

interface StandInReply {
	status?: number;
	body?: unknown;
	raw?: string;
}

type Responder = (request: CapturedRequest) => StandInReply;

let t: TestServer;
let repository: ReturnType<typeof mirroredRoamRepository>;
let me: PagePerson;
let settingsThing: ThingId;
let h: TestHarness | undefined;
let server: Server;
let port: number;
let requests: CapturedRequest[];
let responder: Responder;

before(async () => {
	repository = mirroredRoamRepository(["web-tools"]);
	t = await testServer({ plugins: [repository.root, TEST_MODEL_PROVIDER] }, context);
	me = await owner(t, context);
	settingsThing = await t.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: WebToolsSettingsKind.name });
		await until(one.thing, (id) => id !== "", within("the web tools settings thing", ctx));
		return one.thing.value as ThingId;
	}, context);
	requests = [];
	responder = () => ({ body: { results: [] } });
	server = createServer((request, response) => {
		void handle(request, response);
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	port = (server.address() as AddressInfo).port;
});

after(async () => {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	await t.close(context);
	repository.close();
});

beforeEach(async () => {
	requests = [];
	responder = () => ({ body: { results: [] } });
	await configure("");
	h = await testHarness(t, { plugins: [repository.plugin("web-tools")] }, context);
});

afterEach(async () => {
	await configure("").catch(() => undefined);
	await removeKey().catch(() => undefined);
	try {
		await h?.close(context);
	} finally {
		h = undefined;
	}
});

function asOwner<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return t.host.root(fn, context, { principal: me });
}

async function settingsRef(ctx: Ctx<PiRoamPrincipal>) {
	return ctx.get(WebToolsSettingsKind.contract, { workspace: PI_WORKSPACE, thing: settingsThing });
}

async function configure(baseUrl: string) {
	await asOwner(async (ctx) => {
		await (
			await settingsRef(ctx)
		).setBaseUrl!({ baseUrl }, ctx);
	});
}

async function removeKey() {
	await asOwner(async (ctx) => {
		await (
			await settingsRef(ctx)
		).signOut!({}, ctx);
	});
}

/** Saves the API key through the real sign-in flow and the vault. */
async function saveApiKey(apiKey: string) {
	await asOwner(async (ctx) => {
		const settings = await settingsRef(ctx);
		const attempt = await settings.startSignIn!({ method: API_KEY_METHOD }, ctx);
		const signIns = await ctx.get(CredentialSignIns, { person: me.person });
		await until(
			signIns.attempt,
			(state) => state?.status === "working" && state.attempt === attempt && state.prompt !== null,
			within("the API key prompt", ctx),
		);
		const working = signIns.attempt.value;
		if (working?.status !== "working" || working.prompt === null) {
			throw new Error("the sign-in did not ask for the API key");
		}
		await signIns.answer({ prompt: working.prompt.prompt, value: apiKey }, ctx);
		await until(
			signIns.attempt,
			(state) => state?.status === "done" && state.attempt === attempt,
			within("the finished sign-in", ctx),
		);
		await settings.signIn!({ attempt }, ctx);
	});
}

function localBaseUrl() {
	return `http://127.0.0.1:${port}/v1/tools`;
}

function readBody(request: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		let text = "";
		request.setEncoding("utf8");
		request.on("data", (chunk: string) => {
			text += chunk;
		});
		request.on("end", () => resolve(text));
		request.on("error", reject);
	});
}

async function handle(request: IncomingMessage, response: ServerResponse) {
	const text = await readBody(request);
	let body: Record<string, unknown>;
	try {
		body = text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
	} catch {
		body = {};
	}
	const captured: CapturedRequest = {
		url: request.url ?? "",
		method: request.method ?? "",
		headers: request.headers,
		body,
	};
	requests.push(captured);
	const reply = responder(captured);
	const payload = reply.raw ?? JSON.stringify(reply.body ?? {});
	response.writeHead(reply.status ?? 200, { "Content-Type": "application/json" }).end(payload);
}

async function runScript(code: string): Promise<Record<string, unknown>> {
	const harness = h;
	assert.ok(harness !== undefined);
	harness.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("done")]),
	]);
	const settled = await harness.ask("Run the script.", context);
	assert.equal(settled.status, "done");
	const result = harness.results()[0];
	assert.ok(result !== undefined);
	assert.equal(result.isError, false);
	const text = result.text;
	return JSON.parse(text.slice(text.indexOf("{"))) as Record<string, unknown>;
}

async function scriptErrorOutput(code: string): Promise<string> {
	const harness = h;
	assert.ok(harness !== undefined);
	harness.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("done")]),
	]);
	const settled = await harness.ask("Run the script.", context);
	assert.equal(settled.status, "done");
	const result = harness.results()[0];
	assert.ok(result !== undefined);
	return result.text;
}

it("discovers every Roam plugin from the repository root", async () => {
	const mirror = mkdtempSync(join(tmpdir(), "pi-roam-root-"));
	cpSync(join(REPOSITORY_ROOT, "package.json"), join(mirror, "package.json"));
	cpSync(join(REPOSITORY_ROOT, "roam"), join(mirror, "roam"), { recursive: true });
	cpSync(join(REPOSITORY_ROOT, "packages"), join(mirror, "packages"), { recursive: true });
	const server = await testServer({ plugins: [mirror, TEST_MODEL_PROVIDER] }, context);
	try {
		const { plugins } = (await server.host.registry(ServerRuntime, context)).value;
		const names = plugins
			.rows()
			.all.filter((row) => row.verdict.kind === "chosen" && row.manifest?.name.startsWith("myroam."))
			.map((row) => row.manifest!.name)
			.sort();
		assert.deepEqual(names, [
			"myroam.ext-prompts",
			"myroam.ext-status",
			"myroam.ext-theme",
			"myroam.newapi",
			"myroam.supergrok",
			"myroam.usage-bar",
			"myroam.web-tools",
		]);
	} finally {
		await server.close(context);
		rmSync(mirror, { recursive: true, force: true });
	}
});

describe("web-tools agent tools", () => {
	it("searches and fetches through the configured endpoint with the vault-held key", async () => {
		await configure(localBaseUrl());
		await saveApiKey("plugin-key");
		responder = (request) => {
			if (request.url.endsWith("/search")) {
				if (request.body.query === "alpha") {
					return {
						body: {
							results: [
								{ url: "https://example.com/1", title: "One", summary: "first" },
								{ url: "https://example.com/2", title: "Two", snippet: "shared" },
								{ url: "https://example.com/3", title: "Three", snippet: "third" },
							],
						},
					};
				}
				return {
					body: {
						results: [
							{ url: "https://example.com/2", title: "Two", snippet: "shared" },
							{ url: "https://example.com/4", title: "Four", snippet: "fourth" },
						],
					},
				};
			}
			if (request.url.endsWith("/fetch")) {
				return { body: { title: "Example", content: "# Article\n\nBody" } };
			}
			return { status: 404, raw: "not found" };
		};

		const output = await runScript(
			`const search = await tools.${SEARCH_TOOL}({ queries: ["alpha", "beta", "alpha"] });
			 const fetched = await tools.${FETCH_TOOL}({ url: "  https://example.com/article  " });
			 return { search, fetched };`,
		);

		assert.deepEqual(output.search, {
			sources: [
				{ url: "https://example.com/1", title: "One", summary: "first" },
				{ url: "https://example.com/2", title: "Two", snippet: "shared" },
				{ url: "https://example.com/4", title: "Four", snippet: "fourth" },
				{ url: "https://example.com/3", title: "Three", snippet: "third" },
			],
			truncated: false,
		});
		assert.deepEqual(output.fetched, {
			url: "https://example.com/article",
			statusCode: 200,
			title: "Example",
			body: { kind: "text", content: "# Article\n\nBody" },
			truncated: false,
		});

		const searches = requests.filter((request) => request.url.endsWith("/search"));
		assert.deepEqual(searches.map((request) => request.body.query).sort(), ["alpha", "beta"]);
		for (const request of requests) {
			assert.equal(request.method, "POST");
			assert.equal(request.headers.authorization, "Bearer plugin-key");
			assert.equal(request.headers["content-type"], "application/json");
		}
		const fetchRequest = requests.find((request) => request.url.endsWith("/fetch"));
		assert.deepEqual(fetchRequest?.body, { url: "https://example.com/article" });
		assert.deepEqual(requests.map((request) => request.url).sort(), [
			"/v1/tools/fetch",
			"/v1/tools/search",
			"/v1/tools/search",
		]);
		const codemode = h?.sections().get("codemode") ?? "";
		assert.ok(codemode.includes("Web search and page fetch through the DeepSeek Search and Fetch APIs."));
	});

	it("rejects invalid arguments before any request", async () => {
		await configure(localBaseUrl());
		await saveApiKey("plugin-key");
		const output = await runScript(
			`const errors = {};
			 for (const [name, call] of [
			   ["blank", () => tools.${SEARCH_TOOL}({ queries: ["   "] })],
			   ["count", () => tools.${SEARCH_TOOL}({ queries: ["q"], count: 51 })],
			   ["countZero", () => tools.${SEARCH_TOOL}({ queries: ["q"], count: 0 })],
			   ["needContent", () => tools.${SEARCH_TOOL}({ queries: ["q"], need_content: "yes" })],
			   ["ori", () => tools.${SEARCH_TOOL}({ queries: ["q"], ori_question: "x".repeat(10001) })],
			   ["url", () => tools.${FETCH_TOOL}({ url: "ftp://example.com/file" })],
			   ["credentials", () => tools.${FETCH_TOOL}({ url: "https://user:pass@example.com/page" })],
			 ]) {
			   try { await call(); errors[name] = "ok"; } catch (error) { errors[name] = String(error); }
			 }
			 return errors;`,
		);
		assert.equal(requests.length, 0, JSON.stringify(output));
		assert.match(String(output.blank), /blank entries/);
		assert.notEqual(output.count, "ok");
		assert.notEqual(output.countZero, "ok");
		assert.notEqual(output.needContent, "ok");
		assert.notEqual(output.ori, "ok");
		assert.match(String(output.url), /HTTP\(S\) URL/);
		assert.match(String(output.credentials), /credentials/);
	});

	it("passes the optional search parameters and returns every result field", async () => {
		await configure(localBaseUrl());
		await saveApiKey("plugin-key");
		responder = (request) => {
			assert.deepEqual(request.body, {
				query: "options",
				count: 2,
				need_content: true,
				ori_question: "original question",
				localization: "1.2.3.4",
			});
			return {
				body: {
					results: [0, 1, 2].map((index) => ({
						url: `https://example.com/${index}`,
						title: `Result ${index}`,
						snippet: "Short snippet",
						summary: "Long summary",
						content: `# Page ${index}`,
						date: "2026-06-01T00:00:00+00:00",
						rerank_score: 2.4,
						site_name: "Example",
						site_icon: "https://example.com/favicon.ico",
						authority: 3,
					})),
				},
			};
		};
		const output = await runScript(
			`return await tools.${SEARCH_TOOL}({ queries: ["options"], count: 2, need_content: true, ` +
				`ori_question: "original question", localization: "1.2.3.4" });`,
		);
		assert.equal(requests.length, 1);
		assert.equal(output.truncated, true);
		const sources = output.sources as Record<string, unknown>[];
		assert.equal(sources.length, 2);
		assert.deepEqual(sources[0], {
			url: "https://example.com/0",
			title: "Result 0",
			snippet: "Short snippet",
			summary: "Long summary",
			content: "# Page 0",
			publishedAt: "2026-06-01T00:00:00+00:00",
			rerankScore: 2.4,
			siteName: "Example",
			siteIcon: "https://example.com/favicon.ico",
			authority: 3,
		});
	});

	it("requires a saved key for a custom endpoint", async () => {
		await configure(localBaseUrl());
		await removeKey();
		const text = await scriptErrorOutput(
			`try { await tools.${SEARCH_TOOL}({ queries: ["q"] }); return { ok: true }; } catch (error) { return { error: String(error) }; }`,
		);
		assert.match(text, /Web tools settings/);
		assert.match(text, /DeepSeek API key/);
		assert.equal(requests.length, 0);
	});

	it("reuses a DeepSeek model provider only when one is in the session", async () => {
		await configure("");
		await removeKey();
		const text = await scriptErrorOutput(
			`try { await tools.${FETCH_TOOL}({ url: "https://example.com" }); return { ok: true }; } catch (error) { return { error: String(error) }; }`,
		);
		assert.match(text, /Web tools settings/);
		assert.match(text, /DeepSeek model provider/);
		assert.equal(requests.length, 0);
	});

	it("rejects an invalid address without storing it", async () => {
		await assert.rejects(
			() => configure("ftp://example.com/tools"),
			(error: unknown) => error instanceof Error && error.message.includes("base URL"),
		);
		const text = await scriptErrorOutput(
			`try { await tools.${FETCH_TOOL}({ url: "https://example.com" }); return { ok: true }; } catch (error) { return { error: String(error) }; }`,
		);
		assert.match(text, /DeepSeek model provider/);
		assert.equal(requests.length, 0);
	});

	it("removes the saved key", async () => {
		await configure(localBaseUrl());
		await saveApiKey("plugin-key");
		await removeKey();
		const text = await scriptErrorOutput(
			`try { await tools.${SEARCH_TOOL}({ queries: ["q"] }); return { ok: true }; } catch (error) { return { error: String(error) }; }`,
		);
		assert.match(text, /Web tools settings/);
		assert.equal(requests.length, 0);
	});

	it("reports upstream failures without the response body", async () => {
		await configure(localBaseUrl());
		await saveApiKey("plugin-key");
		responder = () => ({ status: 500, raw: "upstream body sk-key-sentinel" });
		const text = await scriptErrorOutput(
			`try { await tools.${SEARCH_TOOL}({ queries: ["failure"] }); return { ok: true }; } catch (error) { return { error: String(error) }; }`,
		);
		assert.match(text, /HTTP 500/);
		assert.doesNotMatch(text, /sk-key-sentinel/);
		assert.equal(requests.length, 1);
	});
});

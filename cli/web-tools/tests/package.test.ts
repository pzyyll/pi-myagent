// ABOUTME: Verifies that Pi discovers the web-tools extension from the package and repository root.
// ABOUTME: Uses the real resource loader without a model request.
import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

const cleanups: Array<() => void> = [];
const packageDir = resolve(import.meta.dir, "..");
const repositoryRoot = resolve(packageDir, "../..");
const ROOT_EXTENSION_FOLDERS = [
	"auto-session-name",
	"claude-indicator",
	"responsive-footer",
	"tools-manager",
	"mythemes",
	"xai-supergrok",
	"usage-bar",
	"web-tools",
] as const;

function normalized(path: string): string {
	return path.replaceAll("\\", "/");
}

const expectedRootExtensionPaths = ROOT_EXTENSION_FOLDERS.map((folder) =>
	normalized(resolve(repositoryRoot, "cli", folder, "src", "index.ts")),
).sort();

function seedAssistant(manager: SessionManager) {
	manager.appendMessage({
		role: "assistant",
		content: [{ type: "text", text: "ready" }],
		api: "openai-completions",
		provider: "fixture",
		model: "fixture",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	});
}

async function loadFrom(target: string) {
	const cwd = mkdtempSync(join(tmpdir(), "web-tools-package-"));
	cleanups.push(() => rmSync(cwd, { recursive: true, force: true }));

	const manager = SessionManager.inMemory(cwd);
	seedAssistant(manager);
	const settingsManager = SettingsManager.inMemory();
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: cwd,
		settingsManager,
		additionalExtensionPaths: [target],
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();

	const modelRuntime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		refreshOnCreate: false,
	});
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		sessionManager: manager,
		settingsManager,
		resourceLoader,
		modelRuntime,
		model: modelRuntime.getModels()[0],
	});
	cleanups.push(() => session.dispose());
	await session.bindExtensions({ mode: "print" });

	const loaded = resourceLoader.getExtensions();
	return {
		session,
		errors: loaded.errors,
		extensionPaths: loaded.extensions.map((extension) => normalized(extension.path)).sort(),
	};
}

afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

describe("web-tools package loading", () => {
	it.each([
		["package", packageDir],
		["repository root", repositoryRoot],
	])("loads from the %s", async (name, target) => {
		const { session, errors, extensionPaths } = await loadFrom(target);

		expect(errors).toEqual([]);
		if (name === "repository root") expect(extensionPaths).toEqual(expectedRootExtensionPaths);
		expect(session.getActiveToolNames()).toEqual(expect.arrayContaining(["web_search", "web_fetch"]));

		const search = session.getToolDefinition("web_search");
		const searchParameters = search?.parameters as {
			required?: string[];
			properties?: Record<string, unknown>;
		};
		expect(searchParameters.required).toEqual(["queries"]);
		expect(Object.keys(searchParameters.properties ?? {}).sort()).toEqual([
			"count",
			"localization",
			"need_content",
			"ori_question",
			"queries",
		]);
		expect(searchParameters.properties).toMatchObject({
			queries: { type: "array" },
			count: { type: "integer" },
			need_content: { type: "boolean" },
			localization: { type: "string" },
		});
		expect(JSON.stringify(searchParameters.properties?.ori_question)).toContain('"type":"string"');
		expect(JSON.stringify(searchParameters.properties?.ori_question)).toContain('"type":"null"');
		expect(search?.outputSchema).toMatchObject({
			type: "object",
			required: ["sources", "truncated"],
			properties: {
				sources: { type: "array" },
				truncated: { type: "boolean" },
			},
		});

		const fetch = session.getToolDefinition("web_fetch");
		expect(fetch?.parameters).toMatchObject({
			type: "object",
			required: ["url"],
			properties: { url: { type: "string" } },
		});
		expect(fetch?.outputSchema).toMatchObject({
			type: "object",
			required: ["url", "statusCode", "body", "truncated"],
			properties: {
				url: { type: "string" },
				statusCode: { type: "number", const: 200 },
				body: { type: "object" },
				truncated: { type: "boolean" },
			},
		});
	});
});

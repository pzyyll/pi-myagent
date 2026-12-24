import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type ExecutionEnv, NodeExecutionEnv, RemoteExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { envIsWindows, WINDOWS_BASH_SECTION, WINDOWS_BASH_TEXT, windowsBashSection } from "../windows-bash.ts";

/** A remote environment whose daemon reports system `os`. */
function remoteEnv(os: string): RemoteExecutionEnv {
	const env = Object.create(RemoteExecutionEnv.prototype) as RemoteExecutionEnv;
	Object.defineProperty(env, "connection", { value: { info: async () => ({ os }) } });
	return env;
}

/** Renders the section as one request would, with the tools offered and environment given. */
async function render(options: {
	tools?: readonly string[];
	env?: ExecutionEnv;
	shown?: Record<string, string>;
}): Promise<string | undefined> {
	const input = {
		agent: { tools: (options.tools ?? []).map((name) => ({ name })) },
		env: options.env,
		shown: options.shown ?? {},
	};
	return windowsBashSection().render(input as never, context);
}

describe("windows-bash prompt section", () => {
	it("tells the model to use /dev/null on Windows while bash is offered", async () => {
		assert.equal(
			await render({ tools: ["read", "write", "edit", "bash"], env: remoteEnv("windows") }),
			WINDOWS_BASH_TEXT,
		);
	});

	it("adds nothing on other systems or without bash", async () => {
		assert.equal(await render({ tools: ["bash"], env: remoteEnv("linux") }), undefined);
		assert.equal(await render({ tools: ["bash"], env: remoteEnv("macos") }), undefined);
		assert.equal(await render({ tools: ["read", "write", "edit"], env: remoteEnv("windows") }), undefined);
	});

	it("keeps the text shown last while the environment is missing", async () => {
		const shown = {
			[WINDOWS_BASH_SECTION]: `<${WINDOWS_BASH_SECTION}>\n${WINDOWS_BASH_TEXT}\n</${WINDOWS_BASH_SECTION}>`,
		};
		assert.equal(await render({ tools: ["bash"], shown }), WINDOWS_BASH_TEXT);
		assert.equal(await render({ tools: ["bash"] }), undefined);
		assert.equal(await render({ tools: ["read"], shown }), undefined);
	});

	it("tells Windows from the daemon's system for remote environments", async () => {
		assert.equal(await envIsWindows(remoteEnv("windows"), context), true);
		assert.equal(await envIsWindows(remoteEnv("linux"), context), false);
		assert.equal(await envIsWindows(remoteEnv("macos"), context), false);
	});

	it("tells a local environment by this machine's platform, and knows no other", async () => {
		const local = Object.create(NodeExecutionEnv.prototype) as ExecutionEnv;
		assert.equal(await envIsWindows(local, context), process.platform === "win32");
		assert.equal(await envIsWindows({} as ExecutionEnv, context), undefined);
	});
});

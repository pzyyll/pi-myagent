// The Windows bash prompt section: on Windows the coding `bash` tool runs a bash shell (Git Bash by default, possibly
// another bash found on Windows), where `nul` is not the null device but a regular file (`> nul`, `> NUL`, `> nul:`
// create it). The section renders before each request and reads the request's tools and environment: only while
// `bash` is offered and the conversation's machine is Windows does it tell the model to redirect to `/dev/null`. Its
// text is fixed, so it changes only when the condition does, keeping the provider's prompt cache.

import type { Context } from "@earendil-works/pi-roam/v1";
import { type ExecutionEnv, NodeExecutionEnv, RemoteExecutionEnv, section } from "@earendil-works/pi-roam/v1/worker";
import { shownText } from "@earendil-works/pi-roam/v1/worker/harness";

/** The section's key (`<windows-bash>…</windows-bash>`). */
export const WINDOWS_BASH_SECTION = "windows-bash";

/** What the model is told while a Windows machine runs its commands through `bash` (English: prompts are never translated). */
export const WINDOWS_BASH_TEXT =
	"On Windows the bash tool runs a bash shell (Git Bash when pi-env finds it, possibly another bash), not cmd.exe " +
	"or PowerShell. `nul` is not a null device in bash: redirecting to `nul`, `NUL` or `nul:` creates a regular file " +
	"with that name in the working directory. To discard output, always redirect to `/dev/null` (for example " +
	"`command > /dev/null 2>&1`), never to `nul`. If a `nul` file already exists, remove it with `rm -- ./nul`.";

/**
 * Whether `env`'s machine runs Windows, or `undefined` when its environment is not one whose platform is known.
 * Remote environments (SSH hosts, Radius machines, This device through pi-env) report their system in the daemon's
 * `hello`; local environments run on this machine. A custom machine kind's environment is unknown.
 */
export async function envIsWindows(env: ExecutionEnv, context: Context): Promise<boolean | undefined> {
	if (env instanceof RemoteExecutionEnv) return (await env.connection.info(context.abortSignal)).os === "windows";
	// LocalExecutionEnv and DaemonCommandsExecutionEnv extend NodeExecutionEnv.
	if (env instanceof NodeExecutionEnv) return process.platform === "win32";
	return undefined;
}

/**
 * The `windows-bash` section: the warning while the request offers `bash` and the conversation's environment runs
 * Windows; nothing otherwise. While no environment is there yet (a cold worker), the text shown last stays, so it is
 * not dropped and added again.
 */
export function windowsBashSection() {
	return section(WINDOWS_BASH_SECTION, async ({ agent, env, shown }, context) => {
		if (!agent.tools.some((tool) => tool.name === "bash")) return undefined;
		if (env === undefined) return shownText(shown, WINDOWS_BASH_SECTION);
		return (await envIsWindows(env, context)) === true ? WINDOWS_BASH_TEXT : undefined;
	});
}

# Ext Prompts

Prompt hints for the agents. Each hint is a prompt section that is rendered before every request and only injects
its text while its condition holds.

## What it adds

One always-installed extension in a session's worker, with the prompt sections below:

- **`windows-bash`**: while `bash` is offered to the model and the conversation's machine runs Windows, tells the
  model that the `bash` tool there runs a bash shell (Git Bash when pi-env finds it, possibly another bash), not
  cmd.exe or PowerShell, and that `nul` is not a null device in bash: `> nul`, `> NUL` and `> nul:` create a regular
  file named `nul` in the working directory. It asks the model to discard output with `/dev/null` (for example
  `command > /dev/null 2>&1`) and to remove an existing `nul` file with `rm -- ./nul`.

The plugin has no tools and no settings. Turn it on or off on the Plugins page.

## How the condition is decided

- **bash is used**: the `bash` tool is among the tools offered in the request (`agent.tools`). Switching `bash` off in
  the place's coding tools, or a place without coding tools, removes the section from the next request.
- **the platform is Windows**: read from the conversation's environment. A remote environment (an SSH host, a Radius
  machine, This device through pi-env) reports `os: "windows"` in the daemon's `hello`; a local environment uses
  `process.platform === "win32"`. The section runs no command to find out. An environment of another kind that does
  not tell its platform gets no hint.
- **which bash**: on Windows pi-env runs Git Bash under Program Files when it finds one, else the first `bash.exe` on
  `PATH` (a legacy WSL `bash.exe`, MSYS2, Cygwin). The hint does not depend on the flavour: only cmd.exe and
  PowerShell treat `nul` as a null device; bash uses `/dev/null`.
- While no environment is there yet (a cold worker), the text shown last stays, so the section is not dropped and
  added again.

The text is fixed, so it changes only when the condition does and does not cost the provider's prompt cache.

## Limits

- The hint is advice, not enforcement: the model can still redirect to `nul`.
- The condition is that the `bash` tool is offered in the request, not that the model calls it in that request.
- The hint reaches every conversation of the session, subagents included.

# Pi Roam plugins

Julian's Pi Roam plugins live under `roam/` in the monorepo. The root `package.json` lists them under `chord.plugins`
(`roam/*`, excluding `roam/docs`); each folder is one plugin with its own `plugin.json`, facets and tests. Dependencies
install once at the repository root.

| Folder                    | Plugin                     | What it is                                                                                                                                                        |
| ------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roam/xai-supergrok/`     | `myroam.supergrok`         | SuperGrok / X Premium subscription OAuth over cli-chat-proxy, as a model provider separate from the built-in xAI provider.                                        |
| `roam/newapi-provider/`   | `myroam.newapi`            | NewAPI gateway accounts: model discovery, models.dev metadata, per-model API routing and thinking levels.                                                         |
| `roam/usage-bar/`         | `myroam.usage-bar`         | Remaining quota in the composer and a panel for authorized Codex, OpenCode Go, SuperGrok and DeepSeek accounts.                                                   |
| `roam/ext-status/`        | `myroam.ext-status`        | Output speed (tok/s) at the end of the session composer's footer: the last message's TPS, updated as each message ends, and a three-row detail popover.           |
| `roam/ext-prompts/`       | `myroam.ext-prompts`       | Prompt hints for the agents: on Windows with the `bash` tool offered, use `/dev/null` instead of `nul`.                                                           |
| `roam/web-tools/`         | `myroam.web-tools`         | `search` and `fetch` agent tools through the DeepSeek Search and Fetch APIs, configured in Settings.                                                              |
| `roam/ext-theme/`         | `myroam.ext-theme`         | Extra theme tweaks: terminal text in MonoLisa Nerd Font.                                                                                                          |
| `roam/tasks/`             | `myroam.tasks`             | One task tree per active plan: Kanban, List and Timeline views in a session side pane, a detail drawer, comments and control requests, and four agent task tools. |
| `roam/watchdog/`          | `myroam.watchdog`          | Execution limits for unattended tools: bounded `bash` timeouts, active code-mode budget, repeated traceback detection, and a per-run recovery limit.              |
| `roam/auto-session-name/` | `myroam.auto-session-name` | Names a session from its first exchange with a one-shot summary model while its name is still the automatic first-message name.                                   |
| `roam/notifications/`     | `myroam.notifications`     | Desktop alerts for a session run ending (native worker hook) and for new actionable Inbox requests (browser notifications while a page is open).                  |

Each plugin's README has its settings, environment variables and rules. The model providers (`xai-supergrok`, `newapi-provider`)
are made under Settings → + New → Model provider and sign in there; `usage-bar` and `ext-status` add to Pi Roam's page with nothing to
configure; `web-tools` is configured under Settings → This Pi → Things → Web tools settings, with its API key kept
in Pi's vault (and reuses the session's DeepSeek model provider for the official endpoint when no key is saved).

Shared protocol and quota code lives under `shared/` and is imported directly from source through repository-relative
paths. Each adapter keeps its host registrations, vault access, headers, polling, permissions and retry behavior. The
shared Web Tools and SuperGrok behavior follows original `pi-myroam` commit `83c335b`.

## Install into a Pi

The repository root is the supported installation unit. From a terminal, with the Pi running:

```sh
pi-roam plugin install <repository root>
```

Or add the repository root as a source on the Plugins page. The Pi's own dependencies are the ones the plugins run on;
this repository installs `@earendil-works/pi-roam` only for types and tests. A raw `roam/<plugin>` folder is not a
portable standalone repository because its relative imports need this checkout's `shared/`. Do not register a second
source with the same plugin identities.

## Development

Run from the repository root (not this folder):

```sh
bun install --frozen-lockfile   # one root install for both hosts
mise run check:roam             # tsc for roam/* plus pi-roam plugin check .
mise run test:shared            # shared domain tests (bun test ./shared/)
mise run test:roam              # server and logic tests (node --test)
mise run test:roam:page         # page tests (*.test.tsx)
mise run check                  # all type checks, plugin check, Oxlint and Oxfmt check
```

`mise.toml` at the root pins Node 26.15.1, the version `pi-roam` commands need. Formatting and linting are shared
with the CLI packages (`.oxfmtrc.json`, `.oxlintrc.json`). Roam tests load plugins through the repository root manifest
using the mirror helper in `test/roam-repository.ts`, which copies `shared/` beside tested plugins.

# pi-myroam

Julian's Pi Roam plugins. One repository, several plugins: the root `package.json` lists them under
`chord.plugins`, and each folder is one plugin with its own `plugin.json`, facets and tests. Dependencies install
once at the root.

| Folder             | Plugin               | What it is                                                                                                                                              |
| ------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `xai-supergrok/`   | `myroam.supergrok`   | SuperGrok / X Premium subscription OAuth over cli-chat-proxy, as a model provider separate from the built-in xAI provider.                              |
| `newapi-provider/` | `myroam.newapi`      | NewAPI gateway accounts: model discovery, models.dev metadata, per-model API routing and thinking levels.                                               |
| `usage-bar/`       | `myroam.usage-bar`   | Remaining quota in the composer and a panel for authorized Codex, OpenCode Go, SuperGrok and DeepSeek accounts.                                         |
| `ext-status/`      | `myroam.ext-status`  | Output speed (tok/s) at the end of the session composer's footer: the last message's TPS, updated as each message ends, and a three-row detail popover. |
| `ext-prompts/`     | `myroam.ext-prompts` | Prompt hints for the agents: on Windows with the `bash` tool offered, use `/dev/null` instead of `nul`.                                                 |
| `web-tools/`       | `myroam.web-tools`   | `search` and `fetch` agent tools through the DeepSeek Search and Fetch APIs, configured in Settings.                                                    |
| `ext-theme/`       | `myroam.ext-theme`   | Extra theme tweaks: terminal text in MonoLisa Nerd Font.                                                                                                |

Each plugin's README has its settings, environment variables and rules. The model providers (`xai-supergrok`, `newapi-provider`)
are made under Settings → + New → Model provider and sign in there; `usage-bar` and `ext-status` add to Pi Roam's page with nothing to
configure; `web-tools` is configured under Settings → This Pi → Things → Web tools settings, with its API key kept
in Pi's vault (and reuses the session's DeepSeek model provider for the official endpoint when no key is saved).

## Install into a Pi

From a terminal, with the Pi running:

```sh
pi-roam plugin install <this folder>
```

Or add the repository as a source on the Plugins page. The Pi's own dependencies are the ones the plugins run on;
this repository installs `@earendil-works/pi-roam` only for types and tests.

## Development

```sh
mise run setup           # Node 26.15.1 (mise.toml) and npm install --ignore-scripts
mise run format          # oxfmt writes the repository's formatting (.oxfmtrc.json)
mise run check           # tsc, oxfmt --check and pi-roam plugin check
mise run test            # server and logic tests (node --test)
mise run test:page       # page tests (*.test.tsx), when there are any
```

The tasks live in `.mise/tasks/`; `mise tasks` lists them. `mise.toml` pins Node 26.15.1, the version
`pi-roam` commands need. Oxfmt formats only; there is no linter in this repository.

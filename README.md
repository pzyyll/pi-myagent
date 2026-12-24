# myagent-monorepo

Mr. Julian's monorepo of Pi CLI extensions and Pi Roam plugins. One checkout, one root manifest, one Bun lockfile, one toolchain; both hosts load TypeScript source directly with no build step.

## Layout

| Path       | What it holds                                                                                          | Loader              |
| ---------- | ------------------------------------------------------------------------------------------------------ | ------------------- |
| `cli/*`    | Pi CLI extensions and themes, listed in root `package.json` `pi.extensions`, `pi.themes`, `pi.prompts` | Pi CLI              |
| `roam/*`   | Pi Roam plugins, listed in root `package.json` `chord.plugins`                                         | Pi Roam             |
| `shared/*` | Host-independent domain TypeScript imported by both adapters through relative `.ts` paths              | repository-relative |
| `test/`    | Shared test helpers (Roam repository mirror)                                                           | tests               |

The Roam adapters keep registrations, credentials, storage, UI and lifecycle in each host. The shared folders hold common Web Tools, SuperGrok and Usage Bar domain code and tests under `shared/*/tests/`. Shared Web Tools and SuperGrok behavior uses `pi-myroam` commit `83c335b` as its reference.

### CLI packages (`cli/`)

`auto-session-name`, `claude-indicator`, `mythemes` (`@myagent/ansi-themes`), `responsive-footer`, `system-prompts`, `tools-manager`, `usage-bar`, `web-tools`, `xai-supergrok`. See each package's `README.md`.

### Roam plugins (`roam/`)

`xai-supergrok`, `newapi-provider`, `usage-bar`, `ext-status`, `ext-prompts`, `web-tools`, `ext-theme`. See `roam/README.md` and each plugin's `README.md`.

## Development

Requires Node 26.15.1 (`mise.toml`) and Bun. Dependencies install once at the root; `bunfig.toml` uses the hoisted linker so the host package types resolve for both hosts.

```bash
mise install                    # Node 26.15.1 and Bun
bun install --frozen-lockfile   # install workspace links and tools
mise run check                  # tsc (CLI, Roam, shared), pi-roam plugin check, Oxlint, Oxfmt check
mise run test                   # CLI, shared, Roam, Roam page suites
mise run format                 # Oxfmt write
```

Targeted commands:

```bash
mise run check:cli              # tsc -p tsconfig.cli.json
mise run check:shared           # tsc -p tsconfig.json
mise run check:roam             # tsc -p tsconfig.roam.json && pi-roam plugin check .
mise run test:cli               # bun test ./cli/
mise run test:shared            # bun test ./shared/
mise run test:roam              # node --test Roam server and logic tests
mise run test:roam:page         # node --test Roam page tests
```

## Loading into Pi

The whole checkout is the supported installation unit. From this checkout root, register the repository as a source for the host you use:

```sh
pi install .                 # Pi CLI: enables the eight cli/* extension entries
pi-roam plugin install .     # Pi Roam: loads the seven roam/* plugins
```

`pi install .` is the Pi CLI alternative to `pi install ./cli/<extension>`; `pi-roam plugin install .` is the Pi Roam alternative to registering a `roam/<plugin>` folder. Do not install or register individual subfolders or another checkout with the same extension or plugin identities. To avoid duplicate sources, replace any previously registered source for the same identities with this checkout instead of keeping both; never register two copies at once. Tests and checks never register a live source.

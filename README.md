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
bun run check                   # tsc (CLI, Roam, shared), pi-roam plugin check, Oxlint, Oxfmt check
bun run test                    # CLI, shared, Roam, Roam page suites
bun run format                  # Oxfmt write
```

Targeted commands:

```bash
bun run check:cli               # tsc -p tsconfig.cli.json
bun run check:shared            # tsc -p tsconfig.json
bun run check:roam              # tsc -p tsconfig.roam.json && pi-roam plugin check .
bun run test:cli                # bun test ./cli/
bun run test:shared             # bun test ./shared/
bun run test:roam               # node --test Roam server and logic tests
bun run test:roam:page          # node --test Roam page tests
```

## Loading into Pi

The whole checkout is the supported installation unit. Raw individual folders are not portable standalone sources, because their relative imports reach `shared/`.

- Pi CLI discovers the enabled CLI packages from the repository root manifest (`pi.extensions`). In-tree checks can load the repository root or an individual source folder within this checkout through the Node loader.
- Pi Roam discovers the seven plugins from the root manifest (`chord.plugins`: `roam/*`, excluding `roam/docs`). Install the repository root folder with `pi-roam plugin install <this folder>` or add it as a source on the Plugins page. The Roam tests load through the same root manifest. Do not register a second source with the same plugin identities.

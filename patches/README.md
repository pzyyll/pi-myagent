# Local Bun patches

These patches are applied by Bun from `package.json` → `patchedDependencies` and locked in `bun.lock`.
They hold two temporary fixes for `@earendil-works/pi-roam` 1.12.0: hidden console windows on Windows, and the
usage bar reading a reset provider configuration.

## Windows: hidden console windows

Why: on Windows, Pi Roam forks session workers without a console. Any console program those workers start without
`windowsHide` gets its own console, and Windows Terminal shows it as a flashing window.

Version 1.12.0 now includes the upstream `pi-env` fix (PR #13537): `spawnTransport()`, `ssh` and `ssh-keygen` spawns,
and the bundled copies in `pi-roam`'s `dist/main.js` and `dist/worker.js` all set `windowsHide`. The remaining patches
cover code that still lacks it in 1.12.0:

| Patch package                    | Files                                                            | What it fixes                                                                                                                                                                                                                                          |
| -------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@earendil-works/pi-roam@1.12.0` | `dist/main.js`, `plugins/ssh/*.ts`, `plugins/providers/*.ts`     | The bundled chord base-child `fork` (the bundled pi-env copies are fixed upstream in 1.12.0), the built-in SSH plugin spawns (`ssh-agent`, `ssh`, `ssh-keygen`) that upstream PR #13537 did not touch, and the empty provider configuration fix below. |
| `@earendil-works/chord@1.12.0`   | `dist/node/surfaces/base-process.js`, `dist/node/tui/actions.js` | `fork()` for the base child, and the browser opener `spawn()`. The 1.12.0 worker fork moved to Pi Roam's runner and already sets `windowsHide`. Not covered by upstream PR #13537.                                                                     |

Upstream references:

- Issue #13517 (same daemon `windowsHide` report, auto-closed by bot): https://github.com/earendil-works/pi/issues/13517
- PR #13537 (merged to `main` 2026-12-22, shipped in `pi-env` 1.12.0): https://github.com/earendil-works/pi/pull/13537
- Issue #13670 (reported the remaining spawns in released 1.11.0; the files listed above still lack `windowsHide` in 1.12.0): https://github.com/earendil-works/pi/issues/13670

## Usage bar: reset provider configuration

`roam/usage-bar` reads a built-in provider's account through `ModelProvider.authorize({})`. Pi Roam 1.12.0 refuses
that call with `pi.providers.needs-model` whenever a `pi.providers` configuration row exists, even when the row is
empty (no connection, headers, models or overrides). Resetting model overrides in Settings writes such an empty row,
so OpenCode Go and DeepSeek usage stayed `Unavailable`.

The patch adds `isEmptyStoredConfig` in `plugins/providers/provider-config.ts` and lets `authorize({})` pass for an
empty app configuration in `plugins/providers/model-provider.ts` and `plugins/providers/model-provider-store.ts`. A
provider with any real configuration (a route, header, custom model or override) still needs the model and its
revision, so its key never goes to the default billing endpoint. `pi-roam apply` does not rebuild the built-in
`pi.providers` plugin; restart Pi Roam (`pi-roam restart`) after the patch is applied to an installed copy.

Removal: drop this hunk when Pi Roam treats an empty configuration as no configuration, or gives the usage bar a
supported way to authorize with the model revision.

## Removal of the Windows fixes

Upgrade the packages once a release contains the fixes, then delete the matching entry from
`package.json` → `patchedDependencies` and the matching patch file, and run `bun install`. Recheck with
`grep windowsHide node_modules/@earendil-works/...` before dropping a patch for chord or the pi-roam SSH plugin.

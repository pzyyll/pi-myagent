# Local Bun patches

These patches are applied by Bun from `package.json` → `patchedDependencies` and locked in `bun.lock`.
They are temporary Windows fixes: start every child process without a visible console window (`windowsHide: true`).

Why: on Windows, Pi Roam forks session workers without a console. Any console program those workers start without
`windowsHide` gets its own console, and Windows Terminal shows it as a flashing window.

Version 1.12.0 now includes the upstream `pi-env` fix (PR #13537): `spawnTransport()`, `ssh` and `ssh-keygen` spawns,
and the bundled copies in `pi-roam`'s `dist/main.js` and `dist/worker.js` all set `windowsHide`. The remaining patches
cover code that still lacks it in 1.12.0:

| Patch package                    | Files                                                            | What it fixes                                                                                                                                                                                              |
| -------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@earendil-works/pi-roam@1.12.0` | `dist/main.js`, `plugins/ssh/*.ts`                               | The bundled chord base-child `fork` (the bundled pi-env copies are fixed upstream in 1.12.0), and the built-in SSH plugin spawns (`ssh-agent`, `ssh`, `ssh-keygen`) that upstream PR #13537 did not touch. |
| `@earendil-works/chord@1.12.0`   | `dist/node/surfaces/base-process.js`, `dist/node/tui/actions.js` | `fork()` for the base child, and the browser opener `spawn()`. The 1.12.0 worker fork moved to Pi Roam's runner and already sets `windowsHide`. Not covered by upstream PR #13537.                         |

Upstream references:

- Issue #13517 (same daemon `windowsHide` report, auto-closed by bot): https://github.com/earendil-works/pi/issues/13517
- PR #13537 (merged to `main` 2026-12-22, shipped in `pi-env` 1.12.0): https://github.com/earendil-works/pi/pull/13537
- Issue #13670 (reported the remaining spawns in released 1.11.0; the files listed above still lack `windowsHide` in 1.12.0): https://github.com/earendil-works/pi/issues/13670

Removal: upgrade the packages once a release contains the fixes, then delete the matching entry from
`package.json` → `patchedDependencies` and the matching patch file, and run `bun install`. Recheck with
`grep windowsHide node_modules/@earendil-works/...` before dropping a patch for chord or the pi-roam SSH plugin.

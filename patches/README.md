# Local Bun patches

These patches are applied by Bun from `package.json` → `patchedDependencies` and locked in `bun.lock`.
They are temporary Windows fixes: start every child process without a visible console window (`windowsHide: true`).

Why: on Windows, Pi Roam forks session workers without a console. Any console program those workers start without
`windowsHide` gets its own console, and Windows Terminal shows it as a flashing window. The upstream fix is merged on
`main` but was not in any release when these patches were written (2026-12-26).

| Patch package                    | Files                                                                                            | What it fixes                                                                                                                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@earendil-works/pi-env@1.11.0`  | `dist/connection.js`, `dist/ssh.js`                                                              | `spawnTransport()` starting the local `pi-env.exe serve` daemon; `ssh` and `ssh-keygen` spawns. This is upstream PR #13537.                                                                                                                                           |
| `@earendil-works/pi-roam@1.11.0` | `dist/main.js`, `dist/worker.js`, `plugins/ssh/*.ts`                                             | The bundled copies of the same pi-env code (the daemon spawn lives inline in `main.js` and `worker.js`), the bundled chord base-child `fork`, and the built-in SSH plugin spawns (`ssh-agent`, `ssh`, `ssh-add`, `ssh-keygen`) that upstream PR #13537 did not touch. |
| `@earendil-works/chord@1.11.0`   | `dist/node/surfaces/base-process.js`, `dist/node/workers/process.js`, `dist/node/tui/actions.js` | `fork()` for the base child and workers (the worker fork is `detached: true`, so it otherwise opens its own console), and the browser opener `spawn()`. Not covered by upstream PR #13537.                                                                            |

Upstream references:

- Issue #13517 (same daemon `windowsHide` report, auto-closed by bot): https://github.com/earendil-works/pi/issues/13517
- PR #13537 (merged to `main` 2026-12-22, not yet released as of 1.11.0): https://github.com/earendil-works/pi/pull/13537
- Issue #13670 (still present in released 1.11.0, auto-closed): https://github.com/earendil-works/pi/issues/13670

Removal: upgrade the packages once a release contains the fixes, then delete the matching entry from
`package.json` → `patchedDependencies` and the matching patch file, and run `bun install`. Recheck with
`grep windowsHide node_modules/@earendil-works/...` before dropping a patch for chord or the pi-roam SSH plugin.

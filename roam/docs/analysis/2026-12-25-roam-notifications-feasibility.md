# Feasibility Check: Pi Roam System Notifications

**Date:** 2026-12-25
**Scope:** Pi Roam only. Pi CLI extensions are out of scope.
**Question:** Can a Pi Roam plugin send a system notification when a session ends, when a person must handle something, or when the Inbox gets a new request? Does it work on Windows, macOS, and Linux?

**Result (short):**

- **Feasible now, page open:** a web facet can use the browser `Notification` API on the current loopback origin (`http://127.0.0.1:8799`). The public `/v1` API exposes the Inbox (`RequestInbox`) and session status (`Selection`, `markOf`).
- **Feasible now, native Windows toast:** a Node child process that runs a PowerShell WinRT toast shows a notification on this machine. The Pi Roam server and worker facets are trusted Node code.
- **Not feasible from the server side:** no public `/v1` API observes new Inbox requests. The built-in Inbox is a page-side hold.
- **Blocked on this machine for the browser path:** Windows notifications for Chrome are off (`Enabled = 0`), and Chrome has no site permission for `http://127.0.0.1:8799` yet. An end-to-end browser toast was not shown.
- **Not tested:** macOS and Linux (no such host in this check).

## Environment Checked

- Pi Roam 1.11.0, `pi-roam.js server`, Node v26.15.1, Windows, user `czllo`, session 2.
- Server listens on `127.0.0.1:8799` only (`port.json`: `{ "port": 8799 }`).
- Pi Roam page is open in Google Chrome 159 (profile "Profile 1") at `http://127.0.0.1:8799/...`.
- Data folder: `C:\Users\czllo\AppData\Local\Pi\pis\default`.
- Plugin API checked: installed `@earendil-works/pi-roam` 1.11.0 and `@earendil-works/pi-durable` 1.11.0.

## Test 1: Native Windows Toast from Node (Passed)

**Method:** A Node v26.15.1 script (same binary as the server) called `child_process.spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script])`. The script loaded `Windows.UI.Notifications.ToastNotificationManager` (WinRT), built a `ToastText02` toast from environment values, and called `Show()`. AppUserModelID: the Windows PowerShell one (`{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe`).

**Observed:**

- Exit code 0, empty stderr.
- `ToastNotificationManager.History.GetHistory(appId)` returned 1 entry with the exact title and body (Chinese text intact).
- The app registry key `HKCU\...\Notifications\Settings\{1AC14E77-...}\WindowsPowerShell\v1.0\powershell.exe` has a fresh `LastNotificationAddedTime`.
- Process start plus WinRT type load, without `Show`: about 456 ms.

**Notes:**

- The toast is labelled "Windows PowerShell". A custom app name needs a Start Menu shortcut with its own AppUserModelID, or a helper such as SnoreToast (`node-notifier`).
- Do Not Disturb can hide the banner. The history entry shows that the notification platform accepted the toast.
- The process must run as the signed-in desktop user in the same session. The Pi Roam server meets this on this machine.
- Server and worker facets can import `node:child_process`. Built-in `pi.shell-env` does: `plugins/shell-env/server.ts` -> `env-watch.ts` -> `registry-watch.ts` (`spawn`).

**Other systems (not tested here):**

- macOS: `osascript -e 'display notification ... with title ...'` or `terminal-notifier` (`node-notifier` bundles it).
- Linux: `notify-send` (libnotify) on the session D-Bus.

## Test 2: Browser Notification API in Chrome (Passed, with conditions)

**Method:** A local HTTP server on port 0 and headless Chrome 159 (`--headless=new --dump-dom`) read `window.isSecureContext`, `"Notification" in window`, `Notification.permission`, and `"serviceWorker" in navigator`.

| Origin                    | `isSecureContext` | `Notification` in window | Permission | Service worker |
| ------------------------- | ----------------- | ------------------------ | ---------- | -------------- |
| `http://127.0.0.1:<port>` | true              | yes                      | `default`  | yes            |
| `http://localhost:<port>` | true              | yes                      | `default`  | yes            |
| `http://<LAN-IP>:<port>`  | false             | yes                      | `denied`   | no             |

**Conditions on the current machine:**

1. The current origin is `http://127.0.0.1:8799` -> secure context. The API is available.
2. Chrome site permission for `http://127.0.0.1:8799` is not set (Profile 1 `Preferences`: the only notification exception is `https://app.infini.money`). `Notification.permission` is `default`. A click must call `Notification.requestPermission()`.
3. **Windows blocks Chrome notifications:** `HKCU\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\Chrome` has `Enabled = 0`. Windows Settings -> System -> Notifications -> Google Chrome must be turned on before a browser toast appears.
4. A closed page gets nothing. Pi Roam's `sw.js` handles only the offline shell (no `push`, no `notificationclick`). The `host-bridge` capabilities are `pointer`, `route`, `signIn`, and `fileDrag` only. The page (tab, background allowed) must stay open.

## Test 3: Trigger Sources for a Third-Party Plugin (Passed by exports and built-in usage)

| Trigger                              | Public API                                                                                                                                                                                                                                                                                                                                                            | Evidence                                                                                                                                                                                                   | Limit                                                                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| New Inbox request / waiting requests | `RequestInbox` from `/v1`; `useHeld(RequestInbox, {}, ["revision"])` and `pageHold(self, Hold)` from `/v1/web`                                                                                                                                                                                                                                                        | Built-in coding Inbox uses the same hold: `plugins/coding/inbox-data.ts` (`useInbox`) reads `count()` and `actionablePage()` when `revision` changes. Docs: target-api §13, `pageHold` in `page-holds.ts`. | Page only. Works only for the signed-in person.                                                                                       |
| Session ended, failed, or unread     | `markOf(row)` and `reasonOf(row)` from `/v1/web/sessions` (`failed`, `working`, `unread`, `idle`); `SessionSummary` fields `run`, `reason`, `busy`, `answeredAt`; `ReadAt` mark; selection helpers `attention`, `unread(ReadAt, SessionSummary.field("answeredAt"))`, `anyOf`, `allOf`, `touchedWithin`; `serveSelections` (`/v1/server`); `useSelection` (`/v1/web`) | `plugins/sessions/contract.ts`, `plugins/sessions/status.ts`, target-api §14 "Selections".                                                                                                                 | `attention: "needs-you"` has no producer for sessions (`plugins/sessions/facts.ts`). "Needs a person" equals a waiting Inbox request. |
| Run end inside a session worker      | Installed pi-durable 1.11.0 `GenerationHooks.onRunEnd(end, api, context)`; mounted with `self.contribute(HarnessPlugins, [defineExtension({ name, hooks: [hook(GenerationTask, { onRunEnd })] })])`                                                                                                                                                                   | `pi-durable/dist/harness/types.d.ts` (`GenerationHooks`, `RunEnd`: `kind: "answered" \| "unanswered"`); same install pattern as `roam/watchdog/worker.ts`.                                                 | Observe-only, once per run end, never awaited. A crash before the call loses it. Runs in the session worker process.                  |
| New Inbox request, server side       | None found                                                                                                                                                                                                                                                                                                                                                            | `/v1/server` exports only `raiseAsServer`, `serveRequestTypes`, and `RequestOutcomeOf` (one known request). `inboxChanges` belongs to the private `ThingsStore` contract.                                  | Server-side Inbox watching is not feasible with public APIs.                                                                          |

## Evaluation

**Option A: web facet, page open (recommended first step).**

- Covers Inbox requests and session status with public APIs.
- Needs: one `pageHold` component, a permission button (`Notification.requestPermission()`), a per-person or per-device preference, and the Windows Chrome notifications toggle on.
- Limits: page open; loopback or HTTPS origin; Android Chrome does not support the `Notification` constructor.

**Option B: server facet, native toast (page closed).**

- Sending is verified on Windows from Node. On macOS and Linux it is the standard command per system, not tested.
- Session end and failure need a server-side observer (for example a server-held `SelectionList`, or a worker hook that reports to a plugin server object). Not probed.
- Inbox requests have no public server-side trigger. A server-only notifier cannot cover "new Inbox request".
- The toast appears on This device (the Pi's machine), not on a phone or another computer.

## Open Items

1. Turn on Google Chrome in Windows notification settings, click a permission prompt for `http://127.0.0.1:8799` in Chrome, then confirm an end-to-end browser toast.
2. Choose the scope: page open only, or page closed too.
3. Test the macOS and Linux commands on those systems.
4. Decide where notification preferences live (browser localStorage vs. a settings thing).

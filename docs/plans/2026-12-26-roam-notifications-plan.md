# Implementation Plan

**Goal:** Send two desktop alerts for Pi Roam: a session run ended and a new actionable Inbox request arrived.

**Inputs:** Julian's two alerts, the Windows Toast probe, and the repository's Pi Roam 1.12.0 contracts.

**Assumptions:**

- Session means the main conversation of each session. Report a final answer or failure, not manual stop, reset, or a subagent result. A terminated run is not proof of success. Use neutral wording for it.
- Notify the signed-in desktop user on the Pi machine even with no page open. Inbox alerts are for the current browser user only while a page is open. Do not replay pending requests at page startup. The server retains Inbox requests independently.

**Architecture:** Use a worker hook for native session alerts. Use a page hold and browser notifications for Inbox alerts. Neither channel requires a change to Pi Roam itself.

**Tech Stack:** TypeScript, Pi Roam public v1 APIs, Node, browser Notifications API, Bun and mise.

---

## File Map and Seams

Create `roam/notifications/` with `plugin.json` and `plugin.ts` for `myroam.notifications`. The root `package.json` already selects `roam/*`. Add `worker.ts` for run events, `native.ts` for desktop delivery, `web.tsx` for the Inbox hold and permission command, `messages.ts` for user text, and `README.md` for setup. Add one entry in `roam/README.md`.

Use `roam/notifications/test/native.test.ts` for the process boundary and `roam/notifications/test/worker.test.ts` for run delivery. Use `test/pages/notifications.test.tsx` for page behavior, as required by `.mise/tasks/test/roam/page`. Follow `test/pages/watchdog-settings.test.tsx` for the page harness. Do not change the loader.

## Tasks

Use the TDD skill. For each behavior below, run the specified command, observe the expected failure, implement only that behavior, then repeat until green. Use isolated test hosts. Do not send real alerts from automated tests.

1. **Native delivery.** Run `mise exec -- node --import @earendil-works/pi-roam/v1/testing/register --test roam/notifications/test/native.test.ts`. Verify the delivery function starts the correct program with literal data, including quotes, XML characters and Unicode. Implement asynchronous `spawn` without a shell. Windows: hidden Windows PowerShell, WinRT ToastText02, Windows PowerShell AppUserModelID from the installed Start app, text nodes or escaped XML. macOS: fixed AppleScript via `osascript` with argv. Linux: `notify-send` with `--` before text. Verify missing commands and nonzero exits do not break runs.
2. **Session end.** Run `mise exec -- node --import @earendil-works/pi-roam/v1/testing/register --test roam/notifications/test/worker.test.ts`. Verify a main run with tool steps emits one alert without a web client. Use `HarnessPlugins` and `hook(GenerationTask, { onRunEnd })` as the event source. Check current `SessionSettings.main` as in `roam/auto-session-name/worker.ts:351`. Test failure wording, termination, interrupted after-answer work, and the exclusions above separately. Identify the session with a short ID, not its prompt. Do not wait for the OS in the hook.
3. **Inbox.** Run `mise run test:roam:page`. Verify an existing request is silent, then a new actionable request produces one alert. Register `pageHold`, check `useMe`, hold `RequestInbox.revision`, and read `actionablePage` through `useAction` on change. See `node_modules/@earendil-works/pi-roam/plugins/coding/inbox-data.ts`. Track IDs per person across pages, not counts. Test replacement at equal count, repeated revisions, removal, stale replies and remount. Use a stable per-request notification tag and coordinate same-origin tabs to avoid duplicate alerts. Release subscriptions on cleanup. Only request permission from a user-invoked command. Test unavailable and denied permissions without prompting automatically. Skip alerts without permission. No server polling, private store access, or Web Push.
4. **Verify and document.** Run `mise run check`, `mise run test:roam`, and `mise run test:roam:page`. Record results, including any pre-existing failures. Document OS prerequisites, browser permissions, and where each alert appears. Check actual banners separately on available desktops; distinguish simulated OS boundaries from a real delivery. Do not change OS or browser settings, apply plugins to the live Pi, push, or modify CLI files.

## Privacy and Risks

Keep notification content generic. Never include a command, answer, question, credentials, or private session name. Delivery is best effort: a worker crash can lose an event. Windows accepted a standalone Toast in the earlier probe, not a plugin integration. Chrome notifications were disabled in Windows during that probe. macOS and Linux still need real desktop checks.

## Handoff

Worker: implement the four tasks in this checkout. Commit only the relevant files locally. Report commit IDs, test output, platform gaps and any blockers to the requesting session. No implementation was made at planning time.

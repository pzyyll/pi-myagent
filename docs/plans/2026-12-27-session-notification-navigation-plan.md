# Implementation Plan

**Goal:** On Windows, a click on a run notification opens the correct Coding session in an existing Pi Roam tab when possible.

**Inputs:** Julian's tab reuse request, the Home landing report, commit `f787428`, and `docs/plans/2026-12-26-roam-notifications-plan.md`.

**Assumptions:**

- Select a tab when the notice is shown. Prefer one already showing the target in Coding. Break ties by most recent user activity, then stable tab ID. Otherwise use the most recently active eligible tab. Only a click may navigate.
- Browser focus is subject to OS and browser policy. A Windows protocol launch alone cannot choose a tab. Do not open a second tab just because focus was refused.
- Limit browser delivery to a verified local desktop recipient with session access. Do not broadcast private summaries to all signed-in people, remote clients or other devices. When eligibility cannot be proven, keep native delivery.

**Architecture:** Separate the run event (session ID, title, summary) from navigation. Use one eligible page to own the browser notification and handle the click directly in that tab. Keep the Windows protocol toast as the fallback when no page accepts delivery. A future desktop client can replace the navigation operation; do not invent a desktop protocol now.

**Tech Stack:** TypeScript, Pi Roam v1, browser Notifications, Windows WinRT, Node tests, Edge, mise.

---

## File Map

- Create `roam/notifications/navigation.ts`: session target and Coding URL, no arbitrary launch URLs.
- Modify `roam/notifications/worker.ts` and `roam/notifications/native.ts`: preserve run filters, title, summary and native fallback. Keep macOS and Linux behavior.
- Modify `roam/notifications/address.ts` and `roam/notifications/server.ts` only as needed for an authorized, transient worker-to-page handoff. Keep the existing port lookup.
- Modify `roam/notifications/web.tsx`: tab selection, browser delivery and click handling. Keep Inbox behavior separate.
- Test `roam/notifications/test/worker.test.ts`, `roam/notifications/test/native.test.ts`, `test/pages/notifications.test.tsx` and its `test/pages/notifications.node.ts` helper. Update `roam/notifications/README.md` with verified limits.

## Execution

Use the TDD skill. For each slice run the indicated command first with the new assertion (expect failure for the stated reason), then after the smallest implementation (expect pass).

- **N:** `node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 "roam/notifications/test/*.test.ts"`
- **P:** `mise run test:roam:page`

1. **Click seam (P).** Prove the browser path first. With one eligible tab, capture a run notification and exercise its click. Assert no navigation on delivery; on click, focus the owning window synchronously and open the target with Pi Roam's supported page links, explicitly selecting `pi.coding.app`. Check both the session ID and visible chat, not just the URL. Do not reload an already correct view. Check a real Edge page starting on Home. A simulated click cannot prove OS focus.
2. **Native seam (N).** Drive two different session IDs through run delivery. Verify the fallback derives `http://127.0.0.1:<actual-port>/at/w/<session>?app=pi.coding.app` from trusted runtime data, never message text. Keep a plain alert if no port exists. Extract only the shared navigation decision; no unused client implementation.
3. **Delivery seam (N, P).** First verify the installed public APIs can identify a local eligible page and enforce access server-side. If not, stop and report the missing capability before transmitting data or changing the delivery guarantee. Use a short-lived, single-winner claim per session and run, with a bounded deadline and no persistent payload. An accepted browser delivery suppresses native delivery. No open page, denied permission, construction failure or expired claim must keep native fallback. Reject late claims and stale events. Do not delay run completion, poll, request permission automatically, or change host files. Document the race if a page closes after displaying a notification.
4. **Multiple tabs (P).** Verify target-first selection and recency fallback with two tabs. Only the winner displays and navigates. Recheck identity and access on click. Clean up on sign-out, unmount and tab close. Test simultaneous runs, a stale tab and denied access. No navigation in unrelated tabs; no duplicate notifications in normal delivery.

## Acceptance and handoff

Run `mise run check`, `mise run test:roam`, `mise run test:roam:page` and `git diff --check` on the scoped changes. Verify tab count, final session, Coding UI and focus separately. Report which checks used simulated notifications and what still needs a real Windows click. Do not use the user's live browser, install, apply, restart or push. Commit only the scoped implementation. Return the commit, test evidence, fallback limits and any blocking API or permission issue. Do not register a competing service worker, install an extension or substitute a redirect tab without approval.

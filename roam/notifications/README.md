# Notifications

Desktop alerts for Pi Roam, in two separate channels:

- **Session run ended**: the session worker sends one best-effort desktop alert when its main conversation's run
  finishes, fails, or is interrupted. Manual stops, resets, nothing-to-answer runs and subagent runs stay silent. The
  alert title is `Pi Roam - <session name>` (or `Pi Roam` before the session has a name); the body is a one-line
  summary of the last assistant message text, at most 120 code points. If that message has no text, the body falls back
  to neutral run status (finished, ended, interrupted or failed). Prompt text, tool arguments and results are not part
  of the summary.
   - **Foreground session stays quiet**: when a local Pi Roam tab that is signed in, has read access to the session,
     is visible with keyboard focus and already shows the target session in Coding, the run end shows no alert at all:
     no browser notification and no Windows toast. The tab reports the notice as seen without waiting for a payload.
     This does not require browser notification permission.
   - **On Windows with an eligible local page**: otherwise, one existing Pi Roam tab that is signed in, local to this
     Pi, has read access to the session and has browser notification permission already granted owns the alert. The
     browser notification is shown by that tab. A click focuses that tab's window synchronously where the browser or
     OS allows it and opens the session in Coding (`pi.coding.app`) without opening another tab. If the tab already
     shows the target session in Coding, the click does not reload or navigate it. Delivery itself never navigates or
     focuses.
   - **Windows fallback**: when no page accepts delivery and no foreground tab reports the session as seen — no
     eligible tab, permission denied or unavailable without a foreground target, browser construction failure, or an
     expired claim — the worker sends the Windows toast (Windows PowerShell). The toast opens
     `http://127.0.0.1:<actual-port>/at/w/<session>?app=pi.coding.app` from trusted runtime data only; if the local port
     is unavailable, the alert is plain with no link. macOS (`osascript`) and Linux (`notify-send`) keep their existing
     native notifications and do not ask a browser page.
- **New actionable Inbox request** (browser, only while a page is open): a page hold watches the signed-in person's
  actionable request IDs. Existing requests at page load are silent; each new request gets one browser notification,
  tagged by request ID. Same-origin tabs coordinate through local storage so only one alerts. No server polling, private
  store reads or Web Push are used. Requests are read through `RequestInbox` (`revision` hold and `actionablePage`).

## Setup

- Linux: install `notify-send` (libnotify). macOS: `osascript` is built in. Windows: Windows PowerShell and the
  installed Windows PowerShell Start app provide the toast registration.
- Browser notifications (run alerts on Windows and Inbox alerts everywhere) need permission for this Pi Roam origin.
  Run the page command **Enable desktop notifications for Inbox** from the command menu, or grant the origin's
  notification permission in browser settings. Permission is never requested automatically; run alerts never prompt.
  Without granted permission, a page does not offer to own a run alert and the native alert is kept, except that a
  page showing the target session in the foreground still reports it as seen and keeps the alert silent.
- A run alert's browser tab must be open to Pi Roam on this machine. No service worker, browser extension, desktop
  protocol handler or additional redirect tab is registered or opened by this plugin.

## How a run alert picks its tab

The session worker announces the run end to the server relay after the run has ended; run completion is never delayed
by waiting for a page. The announcement carries the session ID, the run ID, the bounded title and the bounded body.

1. The server verifies the caller is that session's own worker.
2. Local signed-in pages watch a numeric relay revision, whether or not browser notification permission is granted.
   Only pages whose call link has a loopback origin for this server's actual port and whose signed-in person currently
   has the session's `SessionAccess` read tick receive the open notice's opaque notice ID and session ID.
3. A page that currently shows the target session in Coding while its document is visible and has keyboard focus
   (`document.visibilityState === "visible"` and `document.hasFocus()`) reports the notice as seen. The server closes
   the notice as handled at once: no title or summary is sent, no browser `Notification` is created, and the worker
   sends no native toast. The report carries only the opaque notice ID; the server rechecks the page's origin and the
   person's current `SessionAccess` read tick.
4. Otherwise, each eligible tab with browser notification permission granted offers to own the notice with three
   values: whether it currently shows the target session in Coding, its last local user-activity time (pointer, key,
   focus or visible state, in milliseconds), and its stable per-document tab ID.
5. The server collects offers for a short selection window (120 ms) and chooses one winner: a tab already showing the
   target in Coding first; otherwise the most recent user activity; ties break by stable tab ID (then person). Only
   the winning local page receives the title, summary and target session. The single-winner claim is per session and
   run; duplicate announcements for the same session and run share one notice.
6. The winner constructs one browser `Notification` (tag `myroam.notifications.run.<session>.<notice>`) and confirms
   it to the server. A handled notice — a displayed browser delivery or a seen foreground report — suppresses native
   delivery. The notice payload is then deleted from server memory; the relay's contract state holds only a number.

Deadlines are short: a notice accepts offers, an acceptance or a seen report for 1000 ms after announcement. Late
offers, late acceptances, late seen reports, offers or seen reports from another person without access, offers or
seen reports from remote origins and withdrawn offers are rejected. If no page handles the notice within the deadline
(including no open page, denied/default/unavailable permission without a foreground target, a constructor failure or
an expired claim), the worker sends the native fallback. A tab that closes after it displayed and accepted the
notification is a known race: the accepted claim already suppressed native delivery, and the browser removes or drops
the page-owned notification. A foreground report that misses the deadline also keeps the native fallback.

## Click and cleanup behavior

- Only a click on the displayed browser notification can navigate. Delivery, selection and revision updates never
  navigate or focus.
- In the click handler, the window focus request happens synchronously. Web content cannot force OS focus: the
  browser or Windows may refuse it. The plugin never opens a second tab just because focus was refused.
- Before navigating, the click rechecks that this document is still mounted and signed in as the person that owned the
  alert, then asks the server to recheck the current `SessionAccess` read right. A revoked session, a signed-out page
  or a stale notification does nothing.
- Navigation uses Pi Roam's supported page links with the session target and explicitly selects `pi.coding.app`. If
  the page view already shows that session in Coding, no navigation or reload happens.
- Unmount, sign-out, tab close (`pagehide`) and teardown close notifications owned by this tab and withdraw its pending
  offers. A later click on a notification from a torn-down hold does nothing. There is one hold per page document, so
  a closed tab's pending offer is withdrawn before the next tab can win, or expires to the native fallback.

## Privacy and limits

- The relay state visible to pages is only a numeric revision. Titles, summaries and session IDs are held transiently
  in server memory and only delivered to a verified local signed-in page with current session read access; the full
  payload goes only to the single winner. No persistent payload, private store read, Web Push, external notification or
  host file is used. Seen reports, cancellation and claims use server-issued notice IDs, never message text.
- Browser delivery and foreground suppression use the Windows page relay; macOS and Linux native delivery is
  unchanged and never consults a page. The foreground check uses the browser's `document.visibilityState` and
  `document.hasFocus()` for a page showing the target session in Coding; browser or OS policy can report focus
  differently, and an in-app route drawn over the session (such as Inbox or Settings) still counts as showing it.
  Automated tests use a stubbed browser `Notification` and real Chromium/Edge pages with a real isolated server. A
  simulated notification click verifies the handler, focus call, final URL, Coding UI and tab count, but cannot prove
  that Windows or Edge actually gives the tab OS focus. A real Windows notification click still needs a manual desktop
  check.
- Timing limits are bounded and intentionally short. A background or very slow page can miss the 120 ms offer window
  or the 1 s claim deadline; the native fallback is kept in that case. Observer/connection delays can also fall back.
- Delivery is best effort: missing commands, non-zero exits, worker crashes, closed pages and browser limitations can
  drop an alert without affecting a run or Inbox request.

## Development

Run from the repository root:

```sh
node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 "roam/notifications/test/*.test.ts"
mise run test:roam:page
```

The Node tests replace only the OS process boundary with fake spawns/captured native delivery; they exercise the real
server relay, worker hook and fallback URLs. The page tests use a mirrored plugin copy with the native boundary
captured, real Edge/Chromium pages (the component test page and real popup tabs at Home) and stubbed browser
`Notification` objects. No real desktop banner or live Windows protocol click is sent by the tests.

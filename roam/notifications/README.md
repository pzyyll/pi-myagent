# Notifications

Desktop alerts for Pi Roam, in two separate channels:

- **Session run ended** (native, no page open): the session worker sends one best-effort desktop alert when its main
  conversation's run finishes, fails, or is interrupted. It shows on the Pi's machine for the signed-in desktop user:
  Windows toast (Windows PowerShell), macOS notification (`osascript`), or Linux `notify-send`. Manual stops, resets,
  nothing-to-answer runs and subagent runs stay silent. The alert title is `Pi Roam - <session name>` (or `Pi Roam` before the session has a name); the body is a one-line summary of the last assistant message text, at most 120 code points.
  If that message has no text, the body falls back to neutral run status (finished, ended, interrupted or failed).
  Prompt text, tool arguments and results are not part of the summary.
- **New actionable Inbox request** (browser, only while a page is open): a page hold watches the signed-in person's
  actionable request IDs. Existing requests at page load are silent; each new request gets one browser notification,
  tagged by request ID. Same-origin tabs coordinate through local storage so only one alerts. No server polling, private
  store reads or Web Push are used. Requests are read through `RequestInbox` (`revision` hold and `actionablePage`).

## Setup

- Linux: install `notify-send` (libnotify). macOS: `osascript` is built in. Windows: Windows PowerShell and the
  installed Windows PowerShell Start app provide the toast registration.
  Click a Windows run notification to open its session in the default browser on this device. If the local server port is unavailable, the notification has no link.
- Browser Inbox alerts need browser notification permission for the Pi Roam origin. Run the page command **Enable
  desktop notifications for Inbox** from the command menu; permission is never requested automatically. When permission
  is denied or unavailable, Inbox alerts are skipped without prompting.

Delivery is best effort: missing commands, non-zero exits, worker crashes and browser limitations can drop an alert
without affecting a run or Inbox request. Automated tests exercise the OS process boundary with fake spawns and the
page with a stubbed browser `Notification`, never real desktop banners. Real banner checks on macOS and Linux still
need a desktop run; Windows showed a standalone PowerShell toast in the earlier probe, not a live plugin banner.

# pi-responsive-footer

A [pi coding agent](https://github.com/badlogic/pi-mono) extension that mirrors Pi's native footer
on narrow terminals, and adds two stats of its own.

## What it does

Replaces Pi's footer on `session_start` with a renderer that:

- draws the native footer layout — cwd (`~`-relative path, with git branch and session name) on the
  first line, stats on the left and the model on the right on the second line, with the same usage
  totals (input/output, cache read/write, cache-hit rate, cost, context-window percentage),
- prepends two stats to the stats segment: average generation speed as `42 tok/s` (measured live
  from assistant message start/end events, reset on each new session), and the system-prompt size
  estimate as `S5.2k`,
- puts `usage-bars` / `pi-usage-bars` extension statuses on their own line,
- word-wraps any remaining extension statuses onto as many lines as needed, instead of letting a
  single over-long status truncate or push content off-screen.

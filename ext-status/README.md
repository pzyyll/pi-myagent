# Status

A small Pi Roam plugin that shows the model's output speed (tok/s) at the end of the session composer's footer.

## What it adds

- **The tok/s figure** (a `footer` composer part, after the location icon and the figures): the newest completed
  assistant message's exact output speed, updated as each message ends (every model request, not waiting for the whole
  turn). While a message streams, the last completed message's value stays up; `– tok/s` before the first message. It
  draws nothing outside a session's conversation.
- **The detail popover** (a click on the figure): three rows — model time, time to first token on average (TTFT), and
  output speed (TPS).

## How the numbers are worked out

- **Output speed (TPS)**: `usage.output ÷ (durationMs − TTFT)` — output tokens (reasoning included) over generation
  time, not counting the wait for the first token. Without a TTFT observation for that message it falls back to
  `usage.output ÷ durationMs`.
- **Model time**: the message's `durationMs` (request start to response end).
- **Time to first token, average (TTFT)**: Pi Roam's committed messages carry no TTFT, so the plugin observes it on the
  page: when `pi.live` first publishes content for an in-flight message, `Date.now() − message.timestamp` is that
  message's TTFT (within about 100 ms, the partial commit interval). Only messages the page watched from before their
  first token (while `pi.live` showed the generation waiting) get an observation; one the page joined mid-stream or
  never watched has none. The average covers the observations kept for this conversation in this browser's
  `localStorage` (`myroam.ext-status.ttft.v1`, the newest 200 messages); the popover shows `–` until one is seen.

## Rules

- The plugin reads only the conversation's own `AgentConversation` view (the same held reference the built-in footer
  figures use): no network requests, no server facet, and nothing stored beyond the TTFT numbers above.
- Outside a conversation (a new-session screen's composer) it draws nothing.

## Development

`mise run check`, `mise run test` and `mise run test:page` at the repository root.

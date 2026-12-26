# Changelog

## [0.1.0]

- First release: name a session from its first exchange with a one-shot summary model while the name is still the automatic first-message name, with settings for the title style, length, prompt and summary model choices picked from the configured model providers.
- Manual auto-rename from the coding rail's session row menu (Auto rename) and the command menu (Cmd+K).
- One-shot requests carry the conversation's provider session ID, telemetry and no prompt cache, as Durable's own requests do (providers such as OpenCode Go require the session ID).

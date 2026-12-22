# xAI SuperGrok

A Pi Roam model provider for SuperGrok / X Premium subscription OAuth over xAI's cli-chat-proxy (the Grok Build
session path), separate from the built-in xAI API-key provider.

## What it adds

- **xAI SuperGrok account** (kind `myroam.supergrok.account`, a model provider): one SuperGrok sign-in, made by a
  person under Settings → + New → Model provider. Sign in by OAuth device code, or import an existing Grok Build
  session from `~/.grok/auth.json` on the Pi's machine (read-only). Tokens live in the vault; the model catalog lives
  in the plugin's own row.
- **Dynamic model catalog**: the first sign-in, a Refresh, and the provider's account read the models that
  cli-chat-proxy returns for the subscription's entitlements, with the fallback models `grok-4.5` and `grok-build`
  when the proxy is unreachable (or a warm start from `~/.grok/models_cache.json`). Requests use
  `openai-responses` against cli-chat-proxy with grok-build's headers and payload shape.

## Using it

1. Settings → + New → Model provider → xAI SuperGrok.
2. Choose **OAuth device login** and finish in the browser, or **Import from ~/.grok/auth.json** on this machine.
3. Pick a model of the provider in the composer. Refresh the list in the account's Settings.

`GROK_OAUTH_USE_API_URL=1` on the server routes the OAuth session to `https://api.x.ai/v1` instead of the proxy.
`GROK_HOME` moves the read-only Grok Build folder. Pi Roam never writes `~/.grok`. The public API-key path stays on
Pi Roam's built-in xAI provider.

## Rules

- A person signs in; agents ask. Sign in again and Refresh models are the account's Manage (Admin's, its maker).
- The wire contract applied to every request: no `prompt_cache_key`/`prompt_cache_retention`, `reasoning.summary`
  `concise` (effort stripped for always-on composer models), `system` role only, grok-shell product and attribution
  headers, and `X-XAI-Token-Auth` only on the proxy.
- The catalog prices are list-price estimates from xAI's public rates; SuperGrok billing is not metered API billing.

## Development

`mise run check`, `mise run test` and `mise run test:page` at the repository root.

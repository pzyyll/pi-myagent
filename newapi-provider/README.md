# NewAPI Gateway

A Pi Roam model provider for NewAPI gateways: one account per gateway, its models discovered from the gateway's
`/v1/models` and enriched with models.dev metadata, each routed to the API it speaks.

## What it adds

- **NewAPI Gateway account** (kind `myroam.newapi.gateway`, a model provider): made by a person under Settings → +
  New → Model provider with the gateway's API key and base URL. The key lives in the vault; the model list lives in
  the plugin's own row.
- **Model discovery**: the first sign-in and **Refresh models** call `GET <baseUrl>/v1/models` with the key and
  fetch models.dev (context limits, input modalities, reasoning efforts). When discovery is off or fails, the models
  named by `NEWAPI_MODELS` (default `gpt-4o-mini`) are listed.
- **Routing and thinking levels**: Claude models go to `anthropic-messages`, Gemini models to
  `google-generative-ai` (`/v1beta`), GPT-5/o-series and Grok 4.5 to `openai-responses`, everything else to
  `openai-completions`; compat flags and the thinking-level map follow the original pi extension
  (`logic.ts`).

## Server environment

| Variable                                                                          | Meaning                                                                                                 |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `NEWAPI_PROVIDER_NAME`                                                            | Display name (default `NewAPI Gateway`).                                                                |
| `NEWAPI_BASE_URL`                                                                 | Default base URL offered at sign-in (default `http://localhost:3000`).                                  |
| `NEWAPI_API_KEY`                                                                  | Fallback key when the sign-in prompt is left empty.                                                     |
| `NEWAPI_MODELS`                                                                   | Fallback model ids, comma separated (default `gpt-4o-mini`).                                            |
| `NEWAPI_FETCH_MODELS`                                                             | `false`: never call `/v1/models`; list `NEWAPI_MODELS`.                                                 |
| `NEWAPI_FETCH_MODEL_METADATA`                                                     | `false`: skip models.dev metadata.                                                                      |
| `NEWAPI_MODELS_DEV_URL`                                                           | Catalog URL (default `https://models.dev/catalog.json`).                                                |
| `NEWAPI_INPUTS`, `NEWAPI_REASONING`, `NEWAPI_CONTEXT_WINDOW`, `NEWAPI_MAX_TOKENS` | Defaults for models models.dev doesn't describe.                                                        |
| `NEWAPI_HEADERS`                                                                  | JSON object of extra gateway headers; values take `$NAME`/`${NAME}` and `!command` (run on the server). |
| `NEWAPI_SESSION_ID_HEADER`                                                        | Request header that carries the session id (default `x-session-id`).                                    |
| `NEWAPI_MODEL_CACHE_REFRESH`                                                      | `off`: no network refresh; only the fallback models.                                                    |

Unlike the pi CLI extension this does not read `~/.pi/agent/models.json` or pi's `auth.json`: the account's own
sign-in is the configuration, and pi-roam's built-in compatible endpoints cover plain `models.json` setups.

## Rules

- A person signs in; agents ask. Sign in again and Refresh models are the account's Manage (Admin's, its maker).
- Keys never leave the server: `authorize` hands a request its key, headers and the session-id header name in memory.
- `Refresh models` is refused while model discovery is off; a failed gateway answer keeps the listed models.

## Development

`mise run check`, `mise run test` and `mise run test:page` at the repository root.

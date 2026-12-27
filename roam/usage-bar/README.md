# Usage bar

`myroam.usage-bar` reads the remaining quota of a subscription the caller may inspect in the current session. It is not a model provider. It does not sign in, store a key, or choose a model.

Select a supported model. The ring shows the remaining quota for its account. On the start screen, before a session exists, the ring follows the model named in that composer's footer. Until the first reading arrives, a turning square stands in for the ring. Open the ring to see that account. Choose Show all to see the other accounts you can inspect. The bars show the remaining quota, not the amount used. The panel shows a reset time only if the service supplies one. A window keeps its normal color below 70% used, turns yellow from 70% used, and turns red at 90% used or more (the Pi CLI thresholds).

The page calls `UsageReader.readUsage`. It never receives `authorize`, a token, a request header, or an upstream error body.

## Access

A read is allowed only when all of these are true:

- The caller is a person who is let in on the session.
- The provider instance is one that session's own agents may use.
- The caller can read that provider in the session.

Before a session exists, the same read is allowed at the place where the session would be made:

- The caller is present at that place.
- The provider is one a new session's agents there may use.
- The caller can read that provider there.

A provider outside that offer is refused before any account or network read.

## Channels

The request code accepts only these endpoints. It does not follow redirects. It sends only the headers that endpoint requires.

| Provider type   | Channel     | Endpoint                                                    |
| --------------- | ----------- | ----------------------------------------------------------- |
| `openai-codex`  | Codex       | `https://chatgpt.com/backend-api/wham/usage`                |
| `opencode-go`   | OpenCode Go | `https://opencode.ai/zen/go/v1/usage`                       |
| `xai-supergrok` | SuperGrok   | `https://cli-chat-proxy.grok.com/v1/billing?format=credits` |
| `deepseek`      | DeepSeek    | `https://api.deepseek.com/user/balance`                     |

## Authorization and refresh

Sign in through the existing provider. Use OAuth for Codex and SuperGrok, or an API key for OpenCode Go and DeepSeek. The usage bar does not add a second login.

After the access checks, the server uses `ServerRuntime.host.root` with its own principal. It calls `ModelProvider.authorize({})` on the selected instance. The provider refreshes its credential. The page cannot call this method. The server checks access again before it returns a result.

OpenCode Go includes a fixed link to the official usage console, https://opencode.ai/console. DeepSeek includes fixed links to https://platform.deepseek.com/usage and https://platform.deepseek.com/top_up. Each link opens in a new tab without `opener`. No credential or usage value is sent in a link.

DeepSeek has no quota ring. The footer shows the topped-up amount as a whole unit, or the granted amount when nothing has been topped up. The panel shows both amounts with cents.

The visible composer, including the start screen, checks the active account every two minutes. Choose Show all to check the other accounts. Opening the panel does not read them. It checks the local account type, so Show all appears only for Codex, OpenCode Go, SuperGrok and DeepSeek accounts. Refresh bypasses the two-minute cache and joins a request already in progress. The cache stays in memory. It separates users, sign-ins, sessions and places, provider instances and credential revisions. A temporary failure can leave the previous reading in place.

## Troubleshooting

- **No ring:** Check the model named in the footer and your permission to read its provider. Unsupported models have no ring. On the start screen the ring also stays hidden unless that footer names exactly one offered account.
- **Sign-in required:** Sign in again through the model provider.
- **Unavailable:** The provider did not supply a credential or usable billing data. In Pi Roam 1.11.0 a built-in provider with a custom configuration can require a model revision. The usage bar does not guess the revision or send a custom route's key to the default billing service.

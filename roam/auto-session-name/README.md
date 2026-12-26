# Auto Session Name

`myroam.auto-session-name` names a session from its first exchange. It calls a one-shot summary model once and renames the session only while the name is still the automatic first-message name.

## Behavior

- After a run of the session's main conversation answers, a durable task reads the conversation's inputs and assistant text.
- The task waits until an input has at least 8 characters and an assistant answer has text.
- It tries the summary models in order and renames the session to the cleaned title: one line, no quotes, no trailing punctuation, at most `maxLength` characters.
- It renames only while the session's name equals the automatic name that the sessions plugin gives a session from its first message. A name that someone chose stays.
- A session gets one attempt. The attempt is recorded before the model call. A failed call or an empty title keeps the automatic name, and later runs do not try again.
- Only the main conversation starts a naming task. Subagent conversations do not.

## Name a session by hand

- In the coding rail, open a session row's menu (`⋯` or a right click) and choose **Auto rename** (right after
  **Rename**).
- Or open the command menu (`Cmd+K` / `Ctrl+K`) in a session and pick **Auto rename**. It has no default key;
  bind one in your keys if you want.
- A manual rename uses the current settings for the title's style, length, prompt and model choices, but ignores the
  **Name new sessions automatically** switch, the one-attempt record and any name someone chose: the session takes
  the new title.
- It needs Edit (Configure on the session's agent thing). It refuses when the conversation has not enough text yet,
  and reports the reasons when no model produced a title.
- Pi Roam has no slash-command extension point in the composer (only the built-in `/compact` and prompt templates):
  the rail row's item and the command menu are the Roam equivalents of the CLI's `/auto-name`.

## Settings

Open **Settings → This Pi → Things → Auto-name settings**. Only people with Edit access can change the values. A change applies to the next naming attempt in each session.

| Field                       | Default               | Notes                                                                                                                                           |
| --------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Name sessions automatically | On                    | Off: no new naming task starts.                                                                                                                 |
| Title style                 | Concise               | Concise uses the short-topic prompt. Descriptive asks for the topic and outcome.                                                                |
| Maximum length              | 40                    | A whole number from 1 to 120. A longer title ends with `…`.                                                                                     |
| Custom prompt               | empty (Built-in)      | Uses `{max}` as the place for the character limit.                                                                                              |
| Summary model               | empty (Session model) | Chosen from the models the configured model providers offer to new sessions here. **Session model** uses the main conversation's current model. |
| Fallback models             | empty (None)          | Models tried in order when the summary model is missing or fails. Add one from the same list; remove one with its row's button.                 |

### Model order

1. The **Summary model**, when it resolves in the session's models.
2. Each **Fallback model** that resolves, in order.
3. The main conversation's current model, when **Summary model** is set but resolves nothing.

A reference that resolves to no model is skipped and recorded in the failure reasons.

Pi Roam's worker holds only the chat models the session has **in use** (its current model, or a model chosen for one of
its conversations): a configured Summary or Fallback model the session does not have in use cannot be called there and
is skipped with `not in use in this session`. In that case the main conversation's current model names the session. A
reference that is not offered to the session at all is recorded as `not found`.

A model is stored as `<provider id>/<model id>`. A reference saved earlier in another form (for example
`opencode-go/hy4-flash` or `OpenAI/gpt-5-mini`) still works: the picker shows the offered model it names, or its
stored text when no offered model matches.

## Notes

- The model choices come from the providers configured for new sessions at the place the settings thing lives (Pi).
- The title call goes through the session's model providers as the session's agents: the same credentials, the same conversation provider session ID (`sessionId`, so providers such as OpenCode Go accept it) and the same rules as the agent's own requests. Its usage is recorded on the conversation.
- If a person renames the session while the title call is in flight, the task keeps the person's name.
- The plugin adds no agent tools and no composer parts.

## Development

Run from the repository root:

```sh
node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 roam/auto-session-name/test/naming.test.ts roam/auto-session-name/test/harness.test.ts
node --import @earendil-works/pi-roam/v1/testing/page --test --test-timeout=120000 roam/auto-session-name/test/settings.test.tsx
```

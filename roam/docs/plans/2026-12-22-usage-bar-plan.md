# Implementation Plan

**Goal:** Show the active subscription's remaining quota in the Pi Roam composer footer. Open one panel for all authorized subscriptions.

**Inputs:** [Offline prototype](./2026-12-22-usage-bar.html), Julian's three screenshots, `../pi-myagent/packages/usage-bar/src/`, `../dsh-plugins/packages/dsh-usages/src/client/{capsule,index,store}.ts`, and `xai-supergrok/server.ts`.

**Assumptions:**

- Ship Codex, OpenCode Go and SuperGrok. DeepSeek is a wallet example in the prototype only. Do not add payment links, a floating capsule, drag behavior or a second footer row.
- Start with a closed panel. The prototype starts open for review. Its model and theme controls simulate the host. Never ship its data, timers or controls.
- Show only subscriptions the caller may inspect in this session. Hide the trigger for an unsupported active model. Do not guess an account by brand.

**Architecture:** Register `myroam.usage-bar` with `composerPart` in slot `footer`, before the built-in model picker. A privileged reader checks access, resolves one provider instance and sends a fixed billing request. The page receives only safe usage snapshots and uses the same snapshot for the ring and panel.

**Tech Stack:** Pi Roam 1.11.0 development dependency, TypeScript, React, SVG, Node test runner, Pi Roam page tests and mise.

---

## File Map

Paths below start at the repository root. All `usage-bar/` paths are new.

| Path                                                                       | Responsibility                                                                                                                                  |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`, `tsconfig.json`                                            | Add `usage-bar` to `chord.plugins` and `usage-bar/**/*` to `include`. Export the contract as `./usage-bar/contract` if imported across plugins. |
| `.mise/tasks/test`, `.mise/tasks/test-page`                                | Append the new test globs. Keep both existing plugins.                                                                                          |
| `usage-bar/plugin.json`, `usage-bar/plugin.ts`, `usage-bar/contract.ts`    | Manifest, facet registration and public snapshot schema.                                                                                        |
| `usage-bar/server.ts`                                                      | Resolve the caller, session, provider instance and permission to read usage.                                                                    |
| `usage-bar/request.ts`, `usage-bar/channels/{codex,go,grok}.ts`            | Shared HTTP policy and provider-specific headers and parsing.                                                                                   |
| `usage-bar/cache.ts`                                                       | Deduplicate reads and expire successful snapshots.                                                                                              |
| `usage-bar/web.tsx`, `usage-bar/usage.module.css`, `usage-bar/messages.ts` | Session footer, SVG, accessible panel, theme styles and localized strings.                                                                      |
| `usage-bar/test/{access,channels,cache}.test.ts`                           | Access boundaries, HTTP results and cache isolation.                                                                                            |
| `usage-bar/test/footer.test.tsx`                                           | Footer and panel behavior in a session.                                                                                                         |
| `README.md`, `usage-bar/README.md`                                         | Plugin index, supported credentials, refresh rules and troubleshooting.                                                                         |

## Seams

These are proposed plugin interfaces, not Pi Roam APIs. Confirm them before writing tests. Follow `/tdd`: add one failing behavior, make it pass, then repeat for the next case.

- `readUsage(session, provider, refresh)` — scoped read for one provider instance. Derive the caller from the host. Never accept a URL, token or arbitrary headers from the page.
- `fetchUsage(channel, auth, signal)` — privileged HTTP boundary. Return windows with `id`, `usedPercent` and optional absolute `resetsAt` in epoch milliseconds, or a typed failure.
- `loadUsage(scope, refresh, signal)` — one in-flight read per authorized scope, with a two-minute memory cache.
- **Session footer** — observable trigger, tooltip, panel, focus and refresh behavior. Treat `remainingPercent = 100 - usedPercent` as the only fill value.

## Tasks

Run each validation command from the root **before and after** the change. Check the stated failure first, then require a pass. Repeat this loop for each additional case in the task.

### Task 1: Verify the authorization path before porting requests

**Seam:** `readUsage`. **Files:** `usage-bar/{plugin.json,plugin.ts,contract.ts,server.ts,test/access.test.ts}`, `package.json`, `tsconfig.json`, `.mise/tasks/test`.

- [ ] Inspect the installed `plugins/providers/contract.ts` (`ModelProvider`, `RequestAuth`) and `plugins/transcript/contract.web.ts` (`ComposerButtonProps`). `authorize` is an agent Use grant, not a person-facing web method. The footer receives `where`, not a selected model prop. Verify how to resolve the session's current provider instance and an authorized reader with the installed SDK.
- [ ] **Red:** Register the plugin and test glob `usage-bar/test/*.test.ts`. In a Pi Roam test session, request the current subscription as an authorized caller. Expect a scoped result, not a missing reader. Then test that another session's provider ID is refused before network access.
- [ ] **Green:** Bind the session to its permitted provider instances. Require explicit account visibility for billing data as well as a valid provider authorization path. Use the host's credential refresh mechanism. Test that a viewer without billing access gets no values, even after a permitted read.
- [ ] **Gate:** If the SDK does not provide a supported path for both checks, stop integration and document the missing grant. Do not impersonate an agent, read Secrets directly or widen permissions. Independent parser and UI tests can proceed.

**Validation:** `node --import @earendil-works/pi-roam/v1/testing/register --test usage-bar/test/access.test.ts` — missing scoped read or unexpected access → authorized read succeeds and denied calls make no requests.

### Task 2: Read Codex usage

**Seam:** `fetchUsage`. **Files:** `usage-bar/{request.ts,channels/codex.ts,test/channels.test.ts,server.ts,contract.ts}`.

- [ ] **Red:** Adapt sanitized response cases from `../pi-myagent/packages/usage-bar/tests/usage.test.ts`. Assert that 38% primary and 75% secondary usage yield distinct five-hour and weekly windows with absolute reset times.
- [ ] **Green:** Port the parser from `src/usage.ts` and header rules from `src/channels/codex.ts` in that package. For `openai-codex` OAuth only, GET `https://chatgpt.com/backend-api/wham/usage`. Prefer the supplied ChatGPT account ID over the token claim. Preserve finite credit balance when reported. Drop TUI render callbacks.
- [ ] Test cancellation, timeout, malformed payload and HTTP 401 separately. Apply the old `src/retry.ts` policy only to transient transport failures: 12 seconds per attempt, at most three attempts, delays of 8 and 16 seconds. Abort pending waits on cancellation. Do not retry HTTP or parsing errors.

**Validation:** `node --import @earendil-works/pi-roam/v1/testing/register --test usage-bar/test/channels.test.ts` — missing Codex windows → both windows and failure cases pass.

### Task 3: Read OpenCode Go usage

**Seam:** `fetchUsage`. **Files:** `usage-bar/{channels/go.ts,server.ts,test/channels.test.ts}`.

- [ ] **Red:** Test `opencode-go` with rolling, weekly and monthly usage of 7%, 4% and 26%. Test a rate-limited window separately.
- [ ] **Green:** Adapt `../pi-myagent/packages/usage-bar/src/{channels/opencode-go,opencode-go-usage}.ts`. GET `https://opencode.ai/zen/go/v1/usage` with the provider's bearer API key. Keep each reset time and rate-limit flag. Do not synthesize absent windows.

**Validation:** `node --import @earendil-works/pi-roam/v1/testing/register --test usage-bar/test/channels.test.ts` — unsupported Go channel → three distinct windows and correct limit state.

### Task 4: Read SuperGrok usage

**Seam:** `fetchUsage`. **Files:** `usage-bar/{channels/grok.ts,server.ts,test/channels.test.ts}`.

- [ ] **Red:** Test that weekly `creditUsagePercent: 0` is valid. Cover legacy `used` and `monthlyLimit`, optional prepaid balance and missing OAuth separately.
- [ ] **Green:** Adapt `../pi-myagent/packages/usage-bar/src/{channels/grok,grok-usage}.ts`. For `xai-supergrok`, GET `https://cli-chat-proxy.grok.com/v1/billing?format=credits`. Use the refreshed access token from the existing provider, `X-XAI-Token-Auth: xai-grok-cli`, the Grok client headers and optional user ID. Do not implement another login flow.

**Validation:** `node --import @earendil-works/pi-roam/v1/testing/register --test usage-bar/test/channels.test.ts` — missing Grok usage → zero usage remains valid and missing OAuth makes no request.

### Task 5: Share reads without sharing accounts

**Seam:** `loadUsage`. **Files:** `usage-bar/{cache.ts,server.ts,test/cache.test.ts}`.

- [ ] **Red:** With a controlled clock, issue two concurrent reads in the same scope. Expect one request. Repeat with two accounts of one brand and expect separate results.
- [ ] **Green:** Recheck access before every lookup. Scope entries by caller, authorization context, provider instance and account revision. Reuse a successful result for 120 seconds. Manual refresh ignores age but joins an existing request. Save absolute timestamps, not formatted countdowns.
- [ ] Test replacement, sign-out and revoked access. Drop invalid entries and reject late results. If account changes cannot be observed reliably, disable reuse across reads for that provider. Keep stale data only after transient failures within the same authorized scope.

**Validation:** `node --import @earendil-works/pi-roam/v1/testing/register --test usage-bar/test/cache.test.ts` — duplicate reads or cross-account reuse → one read per scope and no stale account disclosure.

### Task 6: Show remaining quota in the footer

**Seam:** Session footer. **Files:** `usage-bar/{web.tsx,usage.module.css,messages.ts,plugin.ts,test/footer.test.tsx}`, `.mise/tasks/test-page`.

- [ ] **Red:** Add `usage-bar/test/*.test.tsx` to the page task. Select Go in a session. Hover the lower-right segment and expect `每周 · 剩余 96%` in Chinese. Verify the trigger precedes the built-in picker without replacing it.
- [ ] **Green:** Register `composerPart` with `slot: "footer"`. Use a 28 px SVG, a center diamond and rounded strokes. For Go, put five hours above, week at bottom right and month at bottom left. For Codex use upper and lower halves. For a single period use one closed ring. Use 22° gaps only between segments. Dim other arcs on hover. Use theme colors for the remaining fill and muted track.
- [ ] Test 0% and 100% remaining, accessible text for all periods, model switches during a request and unsupported models. Poll only the active subscription while visible. On return, check freshness. Cancel timers on unmount. Never let an old result replace the active ring.

**Validation:** `node --import @earendil-works/pi-roam/v1/testing/page --test --test-force-exit usage-bar/test/footer.test.tsx` — missing tooltip → correct remaining value, placement and model changes.

### Task 7: Inspect and refresh all available subscriptions

**Seam:** Session footer. **Files:** `usage-bar/{web.tsx,usage.module.css,messages.ts,test/footer.test.tsx,README.md}`, `README.md`.

- [ ] **Red:** Open the trigger by keyboard. Expect the current subscription first and all other permitted subscriptions below. A failed channel must not remove successful rows.
- [ ] **Green:** Anchor a scrollable panel above the trigger. Load other subscriptions on open, independently. Show used percent above each bar, fill by remaining percent and show remaining percent and local reset countdown below. Omit unknown reset times. Show supplied balances and rate limits only when available.
- [ ] Test that Refresh updates the panel and ring from the same results without changing models. Disable duplicate refresh while pending. Support touch, Escape, outside click and focus return after keyboard dismissal. Document behavior and update the root README to distinguish this plugin from model providers.

**Validation:** `node --import @earendil-works/pi-roam/v1/testing/page --test --test-force-exit usage-bar/test/footer.test.tsx` — missing aggregate panel → correct order, isolated failures and synchronized refresh.

## Final Validation

- `mise run test` — existing and new server and logic tests pass.
- `mise run test:page` — page tests pass, including the new footer suite.
- `mise run check` — TypeScript, formatting and plugin checks pass.
- Compare the session with the offline prototype in light and dark themes at 360 px and desktop widths. Verify the picker and Send remain usable and the panel stays inside the viewport. Test authorized live accounts only after approval; record any unverified channel.

## Failure Behavior

No usable response means unavailable, not 0% used. Mark stale data with the last successful time. On authentication failure clear affected values and suggest signing in again. Keep errors local to the affected channel. Cancellation is silent.

## Privacy and Security

Allow only the three fixed endpoints and required headers. Reject redirects. Never send credentials, raw payloads, account claims, provider environment values or upstream error bodies to the page, logs or transcript. Keep snapshots in memory. Never route a compatible endpoint's key by matching a display name.

## Rollout Notes

Use the repository's existing plugin registration. Do not edit the installed Pi Roam source, replace provider plugins, install, restart or publish as part of this plan.

## Risks and Mitigations

The provider's model-use permission does not establish a person's right to see billing data. Resolve Task 1 before live integration. The prototype is a visual reference, not evidence of SDK access or endpoint compatibility.

## Open Questions

Which supported Pi Roam authorization path permits a session-scoped billing read for each provider without granting the browser access to `authorize`? Record the tested answer or the exact blocker in Task 1.

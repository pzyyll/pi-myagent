# DSH Computer Use Port Feasibility

**Goal:** Decide whether and how to port DeepSeek Harness (DSH) `packages/computer-use` into this monorepo (Pi CLI extensions under `cli/`, Pi Roam plugins under `roam/`, shared domain code under `shared/`).

**Sources:** `F:\workspace\source\deepseek-harness\packages\computer-use` (version `0.4.0-alpha.2`, MIT), the installed DSH desktop app (`%LOCALAPPDATA%\Programs\DeepSeek Harness`), Pi Roam 1.12.0 docs in `node_modules/@earendil-works/pi-roam/docs/`, Pi CLI 1.12.0 docs in `node_modules/@earendil-works/pi-coding-agent/docs/`, and the live MCP configuration `C:\Users\czllo\.config\pi\mcp.json`.

## Conclusion

Feasible, but it is a rewrite of the host adapters, not a copy. Only the native protocol layer and the native helper are reusable as-is. DSH's tools, permissions, skill, attachments, PTC runtime and web client are all DSH services; Pi CLI and Pi Roam each need their own adapter for those.

The cheapest working setup already exists today: this Pi session reaches the DSH CUA server as MCP tools (`mcp__dsh_cua__cua_get_api_reference`, `cua_run_code`, `cua_reset`) through `dsh --profile cua-mcp`. A port is only worth it to drop the DSH install and to get native consent UX inside Pi.

## What the package group contains

Source line counts exclude tests, `lib/` and locale files.

| Package             | Role                                                                                        | Size                  | Portability                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------- | --------------------- | --------------------------------------------------------------------------- |
| `computer-use`      | Exclusive provider-name registry `ctx.computerUse`                                          | 362 TS                | Trivial; replace with a constant or omit.                                   |
| `cua` (server part) | Native protocol, client, coordinates, CUA object API, tools, consent, held inputs, guidance | 5.2k TS               | Core is portable; wiring and consent are DSH-bound.                         |
| `cua` (client part) | React UI: action rows, permission panel, settings page, first-use notice, icons             | 4.1k TSX/TS           | Not portable. DSH slot/RPC/React stack; rebuild in Elanor only if needed.   |
| `cua-windows`       | Windows provider: helper launch, pipe transport, input gap, window watches, WSL bridge      | 1.0k TS + 6.3k C#     | Portable with a small adapter; helper binary reusable.                      |
| `cua-macos`         | macOS provider: Swift Accessibility helper, permissions                                     | 0.9k TS + 10.0k Swift | Only with a Mac and signing; not testable on this machine.                  |
| `cua-mcp`           | MCP stdio server over a whole DSH profile (`cua-mcp`) exposing 3 tools                      | 0.6k TS               | Not portable (boots DSH); not needed if MCP route is kept.                  |
| `app-cast`          | Desktop preview of operated windows (shared textures, native capture helper)                | ~4.0k                 | Out of scope; depends on the DSH Desktop client.                            |
| `cua-animations`    | Border and pointer overlay on operated windows                                              | ~7.7k                 | Out of scope; depends on the DSH Desktop client and its own native helpers. |

### Portable core in `cua`

- `protocol.ts` (226), `native-client.ts` (466), `coordinates.ts` (78), `api.ts` (289), `bridge.ts` (16), `guidance.ts` (120): depend only on Node built-ins, `zod` and one DSH error base class (`HarnessError` in `native-client.ts`). The CUA object API (`createCuaApi`/`connectCua`) is plain TypeScript with no DSH imports.
- `permission-store.ts` (138), `application-identity.ts` (58): only need `dsh-storage-domain` replaced by a JSON file or Pi storage.

### DSH-bound parts in `cua`

- `index.ts` (721) and `tool-registration.ts` (473): Cordis wiring to `ctx.tools`, `ctx.systemPrompt`, `ctx.agents`, `ctx.skills`, `ctx.attachments`, `ctx.llm`, `ctx.subprocess`, `ctx.get('ptcRuntime')`, `ctx.agentPresets`, `ctx.workingDirectory`.
- `access.ts` (401): Typert `@Remote` API for the DSH web client.
- `application-access.ts` (730): per-application consent built on DSH User Questions (`dsh-user-questions`), first-use notice, session and persistent grants, approval timeout.
- `system-input.ts` (73), `held-inputs.ts` (222): system-input approval and held-key/button reminders sent as DSH agent messages (`dsh-agent`, `dsh-llm`, `dsh-tools`).
- `cua-windows/src/recent-activity.ts` (159): window-interruption reminder messages via `dsh-llm`.
- Screenshots: `index.ts` admits captures through `dsh-attachment` (`admitEncodedImages`, `ImageAttachmentRef`) and resolves the model's image route through `dsh-llm`.

## Destination surfaces

| Surface                         | What it gives                                                                                                                                                                                                                          | What it lacks for CUA                                                                                                                                                                          |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi CLI extension (`cli/*`)      | In-process Node extension; `pi.registerTool` with text and image content (`pi-agent-core` `AgentToolResult.content`); events; TUI dialogs (`ctx.ui`); file-based config.                                                               | No web settings UI; no persistent program runtime (codemode is a QuickJS sandbox with JSON-only `store`/`load`); no attachment store or model image-route API; consent must be a TUI dialog.   |
| Pi Roam plugin (`roam/*`)       | `server.ts` (main Node process, can spawn helpers), `worker.ts` (per-session agent tools through the kind harness, text and image tool output), `web.tsx` (Elanor settings and pages), per-session worker maps to DSH per-Agent state. | Same code-mode limit (QuickJS, JSON-only store); no direct port of DSH approval cards, action rows or session app panel; image fitting is handled by the harness, not by DSH's attachment API. |
| MCP client (already configured) | `~/.config/pi/mcp.json` entry `dsh_cua`: `cmd /c dsh --profile cua-mcp`, `DSH_CUA_CONSENT=allow`. Verified live in this session: `mcp__dsh_cua` exposes `cua_get_api_reference`, `cua_run_code`, `cua_reset`.                          | Requires the DSH install and its Electron-as-Node runtime; consent is unattended allow (no per-application prompt); DSH packages must match the helper version.                                |

## Options

### Option 0: Keep DSH as an MCP server (no code)

Status: active in this session. Nothing to port. Add the same entry to Pi CLI's `~/.pi/agent/mcp.json` if Pi CLI should get it too.
Limits: a second runtime per session; no consent UI (`DSH_CUA_CONSENT=allow`); tied to DSH installation paths and versions.

### Option 1: Raw `cua` tool, Windows only (smallest real port)

Scope: `shared/computer-use/` (protocol, native client, coordinates, guidance, permission store) plus `cli/computer-use/` first, optionally `roam/computer-use/` later.

Reused without change: `protocol.ts`, `native-client.ts`, `coordinates.ts`, `guidance.ts`; `cua-windows` transport and runtime logic (`native-runtime.ts`, `native-transport.ts`, `windows-host.ts`, `input-gap.ts`); the `dsh-cua-windows.exe` helper (already in `app.asar.unpacked`, also published as `@deepseek-ai/dsh-cua-windows@0.4.0-alpha.2`, or build with `dotnet publish`; .NET SDK 10.0.301 is installed).

Rewritten per host:

- One `cua` tool with the JSON request schema (`method`, `params`) instead of the Cordis registration; Pi CLI `promptGuidelines` or a Pi Roam namespace carries the guidance text.
- Per-session handle and coordinate state held by the host (the model passes `appHandle`, `windowId` strings back).
- Screenshot: return base64 image content directly; keep pixel dimensions and bounds in `details`/`structuredOutput`; drop DSH attachment admission and model-route checks.
- Consent: Pi CLI TUI confirm or Pi Roam page/thing; always-allow list in a JSON file (identity attributes already in `application-identity.ts`).
- Subprocess: `node:child_process` instead of `dsh-subprocess`; local atomic write instead of `dsh-atomic-write`; plain `Error` instead of `HarnessError`.
- Skip WSL bridging and window-interruption reminders in the first cut.

Not included: `cua_run_code` (persistent TypeScript programs), skill disclosure, action rows, preview and animations, macOS.

Rough size: about 1.5–2.5k lines of adapted TypeScript plus tests.

### Option 2: Add persistent `cua_run_code`

Needs a long-lived Node program per session. DSH uses `dsh-ptc-runtime-node` (3.5k lines, bound to DSH tools/agent/llm) that Pi hosts lack. Either port a reduced version or write a small persistent child process that keeps top-level variables and a `cua` object across calls and bridges `tools.cua`. This is independent of the native helper and can be added after Option 1.

### Option 3: Full parity incl. Roam UI and macOS

Rebuild the DSH client UI (4.1k lines) in Elanor (permission panel, settings, first-use notice, session app list, action rows), port the macOS Swift helper (10k lines, needs a Mac, codesigning, Accessibility and Screen Recording grants), and decide whether `app-cast`/`cua-animations` are wanted at all. Weeks of work; high maintenance.

## Risks and limits

1. **No persistent PTC runtime in Pi.** Both Pi hosts run QuickJS scripts with JSON-only state, so DSH's `cua_run_code` object-retention model does not map. The raw `cua` tool is the practical first target.
2. **Consent is DSH-specific.** User Questions, approval timeout, first-use notice and the profile storage domain must be redesigned per host. A no-UI port would fall back to always-allow, which is what the MCP route does today.
3. **Screenshot pipeline.** DSH's attachment store and model image-route check (`MODEL_DOES_NOT_SUPPORT_IMAGES`) have no direct equivalent; Pi returns images in tool content and Pi Roam fits them to the model.
4. **Helper/protocol version pairing.** The native helper and TS protocol share `protocol.schema.json`; the port must pin one version (the checkout and the installed app are both `0.4.0-alpha.2`; npm `latest` is `0.2.3-alpha.1`, `alpha` is `0.4.0-alpha.2`).
5. **Windows only on this machine.** macOS provider cannot be built or verified here.
6. **License.** DSH is MIT (DeepSeek); the macOS native helper carries a Cua AI, Inc. MIT notice; keep notices when copying source or binaries.
7. **Model cost.** The `cua` schema and guidance text are large; the DSH progressive-disclosure skill (load API text on demand) has no direct Pi equivalent; Pi CLI `promptGuidelines` or Pi Roam on-demand instructions can approximate it.

## Recommendation

1. Keep Option 0 (MCP) for daily use now.
2. If the DSH dependency should go, build Option 1 for Windows as `shared/computer-use/` + `cli/computer-use/`; validate against the existing helper, then add `roam/computer-use/` with a settings page and consent prompts.
3. Treat `cua_run_code`, UI parity, `app-cast`, animations and macOS as later, separate decisions.

# Implementation Plan

**Goal:** Let a person start autonomous work from Tasks or the session composer and select how the agent verifies completion.

**Inputs:** Julian's Goal prototype, revision 6, including the revision 5 copy change; `roam/tasks/`; Pi Roam 1.12.0; the installed Pi Durable generation hooks.

**Assumptions:**

- Start only in an existing session's main agent conversation. Keep ordinary goals in tracking mode. A person must authorize each start or resume. One session can run one goal at a time.
- The global default is agent self-check. Apply changes at the next evaluation. An independent evaluation uses a separate, tool-free call to the selected provider and model, not a change to the working model.
- Pause and Stop affect automatic continuation at a safe boundary. Neither kills a command. Native Stop remains the immediate interruption control. Never restart after a native Stop without a new explicit action.
- No iteration cap, token budget, deadline, slash command, separate settings dialog, or new plugin. Do not add the removed send hint. Prevent repeated **no progress**, not long runs that make progress.

**Architecture:** Keep execution separate from the task tree's weighted progress. The server authorizes and persists a goal-bound execution; the worker evaluates final answers through `GenerationTask.onYield`. Only a matching live execution may continue. Project its state into the existing Tasks panel and composer.

**Tech Stack:** TypeScript, React, Elanor, Pi Roam v1 extensions, Pi Durable, Chord, Bun, Node test runner, Chromium and mise.

---

## File Map

- Modify `roam/tasks/contract.ts` and `roam/tasks/server.ts`: settings, storage migrations, authorized execution commands and idempotent delivery.
- Create `roam/tasks/domain/execution.ts`: execution transitions and progress checks. Keep task transitions in `roam/tasks/domain/transitions.ts`.
- Modify `roam/tasks/worker.ts`; create `roam/tasks/evaluation.ts`: main-run binding, continuation, evidence checks and one-shot model evaluation.
- Modify `roam/tasks/settings.tsx` and `roam/tasks/messages.ts`: global settings rows and localized labels. Use `roam/auto-session-name/web.tsx` and `roam/auto-session-name/worker.ts` as references, not plugin dependencies.
- Modify `roam/tasks/components/TasksPanel.tsx`, `roam/tasks/components/ProgressBar.tsx`, `roam/tasks/components/tasks.module.css` and `roam/tasks/web.tsx`. Create `roam/tasks/components/GoalControl.tsx` and, only after the composer gate passes, `roam/tasks/components/GoalComposer.tsx`.
- Tests: extend `roam/tasks/test/migration.test.ts`, `roam/tasks/test/controls.test.ts`, `test/pages/tasks-settings.test.tsx`, `test/pages/tasks-plans.test.tsx`. Create `roam/tasks/test/execution.test.ts`, `roam/tasks/test/evaluation.test.ts` and `test/pages/tasks-goal-composer.test.tsx`.
- Update `roam/tasks/README.md` for usage, permissions, model cost and recovery. Do not change the loader, CLI, host packages or Watchdog.

## Seams

1. **Composer submission:** an armed send and a normal send through the real session composer.
2. **Settings:** `TasksSettingsKind.configure` and its existing `thingPage` settings face.
3. **Execution:** proposed `TasksBoard.execution` command and observable board snapshot. Existing `execute`, `plan` and `readTree` retain their responsibilities.
4. **Delivery:** authorized main-conversation input via `SessionControl.send`, with a stable request ID.
5. **Generation:** final answers, tool results, queued inputs and run settlement through the real worker harness.
6. **Evaluation:** selected provider/model request, structured verdict and recorded usage through the session's model interface.
7. **Tasks UI:** existing progress row, active goal selector, history and composer controls.

Confirm these seams before writing implementation tests. Proposed names below describe new code, not host APIs.

## Tasks

Run from the repository root. Use the TDD skill. For **each** scenario, run the indicated command once after adding a failing assertion and again after the smallest fix. The first run must fail for the stated behavior, not import, browser or fixture setup. The second must pass. Keep each slice independently reviewable. Use `bun install --frozen-lockfile` only if dependencies are missing.

### 1. Prove the native send boundary first

**Seam:** Composer submission. **Files:** `test/pages/tasks-goal-composer.test.tsx`, `roam/tasks/web.tsx`, `roam/tasks/components/GoalComposer.tsx`.

- [ ] Red: mount a real session composer in the page harness. Arm Goal, type a unique phrase, press Enter, and observe the submitted intent and number of agent inputs. Repeat with Send. Today there is no Goal control or intent.
- [ ] Green gate: register `composerPart` in `controls`. Prove a **supported** way to bind this pane's explicit intent to that exact submitted message before dispatch, preserving the native draft and rejection path. Exercise a second pane, chat-to-people, an upload waiting to land, a rejected send and a normal follow-up. Only the armed main-agent send may carry execution intent. Use a test-local receiver until task 9.
- [ ] Inspect `node_modules/@earendil-works/pi-roam/plugins/transcript/contract.web.ts` (`ComposerButtonProps`, `ComposerProps.send`) and `node_modules/@earendil-works/pi-roam/plugins/transcript/composer.tsx`. The button props expose insertion and focus, not a submit interceptor. `Composer.useActions().getValue()` alone does not capture submission. A token replacement is not a wrapper around the native component.
- [ ] If no public seam passes, keep the failing experiment out of shipped changes. Record the missing hook. Continue tasks 2–8. **Block task 9** and ask for approval for a host submit extension or a revised explicit action. Do not intercept DOM events, replace the composer, parse a text prefix, or arm the next unrelated message on the server.

**Red → green:** `mise run test:roam:page` — missing or double submission → exactly one intent, no accidental send. A blocked gate is not a pass.

### 2. Persist the global verification policy

**Seam:** Settings. **Files:** `roam/tasks/contract.ts`, `roam/tasks/server.ts`, `roam/tasks/test/migration.test.ts`.

- [ ] Red: open a settings v2 fixture with non-default planning, reminder interval and tool mode. Expect self-check with all old fields unchanged. Configure independent review, reopen, switch to self-check and back.
- [ ] Green: migrate `TasksSettingsValue` v2 → v3. Add `verification: self | independent` and optional `reviewer: { provider, model }`. Store stable IDs, never credentials or display names. Retain the last choice when disabled. Reject enabling without a complete selection in the same update or saved state. Preserve partial updates and existing Edit checks. Update affected contract versions according to `pi:data`; do not confuse value and kind versions.

**Red → green:** `mise run test:roam` — missing policy or lost fields → migrated values round-trip; viewers cannot configure.

### 3. Select an actual reviewer in Global Settings

**Seam:** Settings. **Files:** `roam/tasks/settings.tsx`, `roam/tasks/messages.ts`, `test/pages/tasks-settings.test.tsx`, `test/pages/tasks.node.ts` if the existing configure helper needs extension.

- [ ] Red: in Global Settings → Things → Tasks settings, choose independent review. Expect a searchable list grouped by provider. Search by provider and model; distinguish equal names from different providers.
- [ ] Green: extend `SETTINGS_READ` and the existing `RowList` after tool mode. Use a dropdown `PickRow` for verification. Reuse the offered-model lookup pattern from `roam/auto-session-name/web.tsx`. Use the actual allowed catalog, never the prototype snapshot. Show an inline model row only for independent review. Explain the additional call. Do not add a modal or repurpose the reminder Save button.
- [ ] On first selection, keep self-check effective until the user picks a model. Save both fields atomically. Show pending, denied, unavailable, empty and failed states. Reopen to confirm persistence. Switching back hides the row; it does not reset the working model. Use existing English and Chinese message conventions.

**Red → green:** `mise run test:roam:page` — no reviewer row → keyboard selection, persistence and read-only behavior pass.

### 4. Bind execution to a goal, not its percentage

**Seam:** Execution. **Files:** `roam/tasks/contract.ts`, `roam/tasks/server.ts`, `roam/tasks/domain/execution.ts`, `roam/tasks/test/migration.test.ts`, `roam/tasks/test/execution.test.ts`.

- [ ] Red: reopen a v7 board with history and a 100% active tree. Neither starts nor completes an execution. Start once as an authorized person, retry the same command, then submit a stale command after a goal change.
- [ ] Green: migrate `Boards` v7 → v8 with a per-tree execution record, absent meaning tracking. Preserve IDs, receipts, comments, revisions, tasks and history. Expose the active execution in the snapshot. Update affected local and remote contract versions and migration fixtures. Use the existing board transaction and receipt pattern.
- [ ] Add person commands `start`, `pause`, `resume`, `stop`. Check session edit and send permissions and expected active tree/revision. Reject agents, viewers, other sessions, empty goals, conflicting starts and stale requests. Require a nonempty objective from `expectedOutcome`, description or meaningful title. Freeze the objective and constraints for that execution.
- [ ] Record execution ID, tree ID, epoch, initiating person, delivery ID, phase, bound run identity, last decision key, progress fingerprint, consecutive stalls and short reason. Keep the counters separate from task edits. Start → starting → running ↔ evaluating → completed. Pause, blocked and interrupted require explicit resume with a new epoch. Stop invalidates the epoch and retains progress. A fresh start creates a new execution ID. Reject activation, replacement and objective edits while live; allow normal task updates. Ignore late results for old epochs.

**Red → green:** `mise run test:roam` — no execution state → migration, replay, action permissions and stale results pass.

### 5. Deliver one explicit start and bind only its run

**Seam:** Delivery. **Files:** `roam/tasks/server.ts`, `roam/tasks/contract.ts`, `roam/tasks/worker.ts`, `roam/tasks/test/controls.test.ts`.

- [ ] Red: start an existing goal twice with the same command ID. Observe one input and one bound main run. Send an unrelated message before delivery; it must not inherit authorization.
- [ ] Green: persist a starting receipt before sending. Reuse the `SessionAccess` watch and server-root `SessionControl.send` pattern. Use a typed plugin entry with execution ID, epoch and stable request ID. Derive the author from authenticated context. Do not impersonate a person. Reject known busy starts; if delivery queues in a race, bind only on matching entry placement. Never steer another run to start a goal.
- [ ] At the main worker boundary validate `SessionSettings.main`, the stored receipt and caller authority. Do not trust input text. Prove the binding survives Durable's generation handover: do not assume one generation task ID persists across continuations. Use the original input entry identity and carry the execution key through handover. If identity cannot be established, do not continue.
- [ ] Test denial, permission loss, failed delivery, restart between write and send, duplicate delivery and stale queued input. On ambiguous delivery reconcile the same receipt; never issue a fresh automatic start. Mark unresolved starts interrupted and require user action.

**Red → green:** `mise run test:roam` — no matching run → one bound input; retries never start a second run.

### 6. Continue unfinished work and verify self-checks

**Seam:** Generation. **Files:** `roam/tasks/worker.ts`, `roam/tasks/evaluation.ts`, `roam/tasks/domain/execution.ts`, `roam/tasks/test/execution.test.ts`.

- [ ] Red: use a scripted test conversation following `roam/tasks/test/controls.test.ts`. An ordinary goal ends normally. An armed goal returns an early answer with unfinished work. Expect a second generation without a second user submission. A 100% board without objective-level evidence must not pass.
- [ ] Green: extend the existing main-only prompt and `hook(GenerationTask, …)`. Rehydrate the original objective and open requirements after compaction. Ask for a requirement-by-requirement final evidence summary. Keep all user and task data delimited as data. Do not alter ordinary reminder cadence.
- [ ] At `onYield`, return `undefined` outside a bound execution. For a bound answer use `kind: tasks` and a registered `hookTask` to make the decision recoverable. Read current task evidence, answer and relevant tool results. For unfinished work return a `YieldDecision` with `continue` naming the gap and next safe action. For self-check require an explicit completion claim with evidence for the original scope, not just all leaves done. Record a terminal decision before returning `{}`. Never synthesize approval for a human review.
- [ ] Repeat for required review, pending task controls, missing permissions and external blockers. Pause for required human action. Count only repeated equivalent non-progress decisions; ignore status chatter, receipts and timestamps. **Assumption:** block after three consecutive decisions with unchanged material evidence and no verified live work. Reset on new verifiable progress. This is not a total round limit. Prove a progressing run can exceed that count.

**Red → green:** `mise run test:roam` — premature exit → continuation, verified completion and safe blocking. Verify both direct and Code Mode tool paths.

### 7. Evaluate with the selected model

**Seam:** Evaluation. **Files:** `roam/tasks/evaluation.ts`, `roam/tasks/worker.ts`, `roam/tasks/test/evaluation.test.ts`.

- [ ] Red: configure a reviewer distinct from the worker. After a completion claim, return `not_met` with a missing criterion. Expect one continuation containing the reason. Return `met` after new evidence. Verify provider and model IDs, usage accounting and unchanged agent model.
- [ ] Green: run only after the deterministic checks pass. Read the current policy and recheck the model against `SessionModels.list`. Follow `defineTask`, `runtime.models.completeSimple`, abort handling and `recordUsage` in `roam/auto-session-name/worker.ts`. Do not use its fallback model chain. Pass only the objective, criteria, relevant evidence and final claim; no tools. Require a validated verdict `met | not_met | blocked`, a short reason and missing criteria. Treat reviewer text as untrusted feedback, not instructions.
- [ ] Use an attempt key from execution ID, epoch and answer identity. Persist the claim before the external call. Reuse a stored result on replay. If a crash leaves an uncertain paid attempt, block rather than automatically bill again. Commit usage once for each known call. Recheck phase, identity and evidence revision before applying a verdict. Discard stale success. On invalid output, inaccessible model, timeout or provider failure, block with an actionable reason; never silently switch to self-check.

**Red → green:** `mise run test:roam` — missing reviewer request → correct route, verdicts, abort and replay behavior. Use the test harness provider; no paid model calls.

### 8. Expose safe controls on the existing panel

**Seams:** Generation and Tasks UI. **Files:** `roam/tasks/worker.ts`, `roam/tasks/server.ts`, `roam/tasks/components/TasksPanel.tsx`, `roam/tasks/components/ProgressBar.tsx`, `roam/tasks/components/GoalControl.tsx`, `roam/tasks/components/tasks.module.css`, `roam/tasks/messages.ts`, `roam/tasks/test/controls.test.ts`, `test/pages/tasks-plans.test.tsx`.

- [ ] Red: pause during a tool call and stop during evaluation. A late result must not continue. Test native Stop, a queued steer/follow-up, reset, terminal error, Watchdog termination and worker reopen. No unrelated run restarts execution.
- [ ] Green: invalidate continuation authority when the control is accepted. Recheck it at each safe boundary and before returning a decision. Let native queued input win. `onRunEnd` only observes settlement; never use it as a scheduler. Reconcile stale state against the live run on reopen. If no matching run exists, mark interrupted. Do not rely on a guaranteed end callback. Do not mark a goal completed because a run ended.
- [ ] Red → green separately in Chromium: add a compact Run until complete action to the active progress row. Replace it with phase, Pause/Resume and Stop as applicable. Distinguish tree pause requests from autonomous control. Show blocked reasons and the reviewer used. Keep the existing logo, goal picker, New task, progress segments, timeline, list, Kanban, mini bar and history behavior. Hide execution actions in history. Use Elanor controls and semantic tokens. No prototype chrome or settings shortcut in Tasks.

**Red → green:** `mise run test:roam` — stale continuation → none. `mise run test:roam:page` — missing controls → functional controls and unchanged history.

### 9. Connect one-shot Goal mode to submission

**Seams:** Composer submission and Delivery. **Files:** `roam/tasks/components/GoalComposer.tsx`, `roam/tasks/web.tsx`, `roam/tasks/server.ts`, `roam/tasks/contract.ts`, `roam/tasks/messages.ts`, `test/pages/tasks-goal-composer.test.tsx`, `roam/tasks/test/controls.test.ts`.

- [ ] **Requires task 1 to pass.** Red: arm Goal, send by keyboard and by button in separate cases. Expect one new active tree with the submitted objective, one initial actionable task and exactly one main-run input. A second normal message must not create a goal.
- [ ] Green: bind the pressed state to the mounted main composer only. Preserve the draft on toggle. Do not prefill example text or add a send hint. Keep native attachment, quote, chat, IME and Stop behavior. No mode on start screens, subagents or people-only sends. Explicitly refuse unsupported input before consuming the draft.
- [ ] Create the tree, initial task and starting receipt in one transaction using the existing atomic goal creation rules. Use the submitted objective as the first actionable task and retain the full text as the outcome. Reuse task 5's binding and exactly one delivery path; do not also invoke a second send. Reject a conflicting live goal. Clear the toggle on acceptance. On failure restore the draft; retry with the original receipt if already created. Verify simultaneous panes cannot cross-arm or duplicate goals.

**Red → green:** `mise run test:roam:page` and `mise run test:roam` — ordinary or duplicate input → exactly one goal and run, intact native behavior.

## Final Validation

- [ ] Update `roam/tasks/README.md` with the actual delivered entrances, global settings, authority, stop semantics, model use and recovery. Do not claim a blocked entrance works.
- [ ] Run `mise run test:roam`, `mise run test:roam:page`, `mise run check` and `git diff --check`. Expect all to exit 0. The page task uses Chromium or Edge. Check native light/dark themes, narrow panes, keyboard operation and focus restoration.
- [ ] In the isolated test host, start from each supported entrance. Observe incomplete → continuing → evaluating → complete. Repeat with review pending, a rejected verdict, a stale reply and native Stop. Verify a plain tracking goal never starts itself. Record test names, results and any blocked gate.
- [ ] Review scoped changes and commit locally. Do not push, install into the live Pi, restart it or perform a paid smoke test without approval.

## Failure Behavior

Unknown main identity, stale scope, missing settings, revoked access or uncertain delivery must prevent continuation. Keep tasks and evidence available. Surface a concise reason and an explicit recovery action. Never retry a terminal failure in an autonomous loop.

## Privacy and Security

Require the same session authorization as a person sending work. A model cannot authorize its own start or change the global policy. Do not expose a raw model catalog to unauthorized readers. A different provider can receive evaluation data: show that provider before selection, honor session restrictions and minimize evidence. Never send secrets, hidden reasoning or an entire transcript by default. Do not log reviewer prompts or raw provider responses.

## Rollout Notes

Default all upgraded goals to tracking. Test migrations against isolated prior-version fixtures, not live storage. Disable automatic starts before any rollback and retain newer stored data; never open migrated data with an incompatible reader. No new dependency is planned.

## Risks and Mitigations

- `onYield` resets Durable's turn count and the first hook result wins. Test coexistence with installed hooks. Do not infer that a requested continuation ran. The host may choose queued user input instead.
- A model verdict is not deterministic proof. Keep human approvals and required checks authoritative. A user can stop a progressing run; there is no cost ceiling.
- A global reviewer may not be available in every session. Verify access again at evaluation time. Never route around a denied provider.

## Open Questions

The native send seam is unproven. Task 1 makes this a release gate, not an assumed API. If it fails, present the smallest supported integration change for approval before implementing the composer path. The panel and global settings do not depend on that decision.

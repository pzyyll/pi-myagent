# Implementation Plan

**Goal:** Limit unattended tool execution, interrupt a stalled call when evidence is strong, and stop repeated failed recovery attempts without making extra model requests.

**Inputs:** Mr. Julian's three safeguards (time limit, progress detection, recovery limit), the Windows Python error loop, the isolated Pi Roam 1.11.0 experiments, `roam/AGENTS.md`, and Pi Roam docs `pi:harness` and `pi:testing`.

**Assumptions:**

- V1 covers direct and nested `bash` calls and the active execution of `codemode` in each conversation. It does not control interactive terminals, arbitrary MCP calls, provider requests, human approvals, or other agents' runs. A worker must be responsive. There is no guarantee of recovery from a frozen host.
- Use named policy constants for the first release. The values below are initial limits, not measured safe defaults. Test with shorter limits in the isolated worker only. No settings UI, persistent logs, external notifications, additional model, or new dependency.
- Do not replay commands, submit prompts, or restart a session. Only the original agent can choose a new action. The test provider can verify delivery and scheduling, not the quality of that choice.

**Architecture:** A worker facet contributes a `HarnessPlugins` extension and observes `SessionHarness`. Tool hooks set limits and attach diagnostics. A bounded detector evaluates `LiveDoc` updates and elapsed time. A separate run-level counter stops recovery at a tool-round boundary.

**Tech Stack:** Pi Roam 1.11.0 public `/v1`, `/v1/worker`, `/v1/worker/harness`, and `/v1/testing` exports, TypeScript, Node 26.15.1 `node:test`, Bun, mise.

---

## File Map

- Create `roam/watchdog/plugin.json` and `roam/watchdog/plugin.ts` — declare `myroam.watchdog` and its names. Follow `roam/ext-prompts/`. The root manifest already selects `roam/*`.
- Create `roam/watchdog/worker.ts` — register the extension and own its lifetime.
- Create `roam/watchdog/policy.ts` — limits, timeout decisions, and fixed reason codes.
- Create `roam/watchdog/monitor.ts` — track live calls, account for time, and cancel one task.
- Create `roam/watchdog/progress.ts` — classify bounded output samples.
- Create `roam/watchdog/recovery.ts` — count distinct interruptions and end a tool round when necessary.
- Create `roam/watchdog/test/harness.ts` — isolated server, worker and finite command fixtures. Reuse `test/roam-repository.ts` and the device setup in `roam/ext-prompts/test/harness.test.ts`.
- Test `roam/watchdog/test/harness.test.ts`, `roam/watchdog/test/progress.test.ts`, `roam/watchdog/test/recovery.test.ts` — integration, detection and recovery respectively.
- Create `roam/watchdog/README.md` and modify `roam/README.md` — describe operating limits and register the plugin in the list.

## Seams

Confirm these boundaries before writing tests. Use the `/tdd` red-green loop. Do not test private maps or timer counts.

- **Tool round:** `testHarness().ask()` and `results()` show what the next provider request receives. Use the official scripted provider only in tests. Execute real tools.
- **Live execution:** `SessionHarness.durable.observeConversation()`, `LiveDoc`, and Windows PID checks show which call stopped and which work survived. A task mark alone does not prove process exit.
- **Progress:** introduce `evaluateProgress(previous, sample, limits)` in `progress.ts`. Pass elapsed milliseconds, retained output and drop counters. Return the next bounded state and the decision `observe`, `suspect`, or `interrupt`. This does not infer program semantics.
- **Recovery:** introduce `recordIncident(state, event)` in `recovery.ts`. Verify run isolation, deduplication and the stop decision. Verify actual termination separately through the tool round.

## Tasks

For each numbered task, run its validation command **before and after** the minimal change. Require the stated failure first and a pass afterward. Repeat one case at a time for the listed boundary cases. A loader error or missing fixture is not the expected failure. Run from the repository root.

### Task 1: Bound Bash execution

**Seam:** Tool round.

**Outcome:** Direct and nested commands have finite limits even when the model omits `timeout`.

**Files:** Create `roam/watchdog/plugin.json`, `roam/watchdog/plugin.ts`, `roam/watchdog/worker.ts`, `roam/watchdog/policy.ts`, `roam/watchdog/test/harness.ts`, `roam/watchdog/test/harness.test.ts`.

- [ ] Set up a loadable facet with no policy. Use `mirroredRoamRepository(["watchdog"])`, `testServer`, `TEST_MODEL_PROVIDER`, `testHarness`, the built-in tools and environments, and a temporary working directory. Close the harness, server and mirror in `finally`. Use a test worker entry in the mirror to pass short limits to the same extension factory. Do not change installed plugins.
- [ ] **Red:** With a one-second test budget, run `sleep 3; echo unexpected` without a timeout. Expect a timeout error in the next provider request. Initially the command succeeds.
- [ ] **Green:** Register `hook(ToolTask, …)` through `HarnessPlugins`. In `beforeTool`, copy the arguments. Supply 120 seconds if missing; retain a valid explicit value up to 900 seconds. Cap larger values and report the effective limit. Leave invalid values to host validation. Do not rewrite shell text or add a shell wrapper.
- [ ] Repeat for `tools.bash` inside codemode, a shorter explicit timeout, a valid longer timeout, and a command that completes normally. A second hook invocation must not extend the limit. Verify the final applied arguments on nested calls.

**Validation (red → green):** `node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=60000 --test-name-pattern="bash budget" roam/watchdog/test/harness.test.ts` — `unexpected` instead of a timeout → all selected cases pass.

### Task 2: Bound active script time without charging waits

**Seam:** Live execution.

**Outcome:** A script with no active child cannot compute forever. Legitimate waits do not consume the watchdog's script budget.

**Files:** Create `roam/watchdog/monitor.ts`. Modify `roam/watchdog/worker.ts`, `roam/watchdog/policy.ts`, `roam/watchdog/test/harness.ts`, `roam/watchdog/test/harness.test.ts`.

- [ ] **Red:** Give a finite CPU-only codemode script a longer explicit host deadline than the test budget. Require a watchdog interruption before the host deadline. Use an independent test-runner timeout. Do not use the script's deterministic clock for elapsed time.
- [ ] **Green:** Use `contribute(host, …)` for registry access, not the facet's plain `self`. Follow `plugins/sessions/reporter.ts` in the installed Pi Roam package. Attach once per active conversation; read the initial snapshot and subsequent `view.docs[LiveDoc.definition.kind]` updates. Match `tools` and `nestedTools` by conversation and task ID, not by command text.
- [ ] Use a monotonic clock and a one-second tick independent of output. Accumulate at most 300 seconds of script execution across active intervals. Exclude `pending`, `waiting`, `sleeping` and time with unfinished nested calls. Charge managed children separately. Do not insert a wall-clock `timeout_ms` into scripts. Do not override a deadline the caller supplied.
- [ ] Queue cancellation outside the observation callback. Check the latest slot, owner and status again, then call `durable.abortTask(taskId, context)` once. Treat `terminal` as a race, not an interruption. For `marked`, wait for the terminal result. Do not automatically cancel the parent. Release observers and timers on completion, detach or close.
- [ ] Verify a parked approval longer than the test budget survives, as does a parent with an active child. Check resume with the remaining budget, sibling isolation, and natural completion at the boundary. A parent waiting forever on an unmanaged tool is explicitly outside V1.

**Validation (red → green):** `node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=60000 --test-name-pattern="active budget" roam/watchdog/test/harness.test.ts` — host deadline or completion instead of watchdog interruption → active and parked cases pass.

### Task 3: Detect sustained repeated failures

**Seam:** Progress.

**Outcome:** The detector can stop a repeated error loop early without treating silence or volume alone as failure.

**Files:** Create `roam/watchdog/progress.ts`, `roam/watchdog/test/progress.test.ts`. Modify `roam/watchdog/policy.ts`.

- [ ] **Red:** Start with an observe-only decision. Feed complete Python traceback blocks with the same exception and changing timestamps. Expect suspicion after 20 matching blocks in 10 seconds, then interruption only if new matching failures continue through a further five seconds.
- [ ] **Green:** Count complete traceback blocks from the header through the exception line. Normalize only leading timestamps and traceback source line numbers. Preserve exception messages, error codes and progress numbers. Require consecutive matches. Reset the sequence on distinct substantive output. No new matching block after the grace period means no early cancellation.
- [ ] Keep at most 16 KiB of retained text per call and 20 occurrence times. Compare successive windows, using drop counters to avoid recounting the same bytes. Discard partial blocks and restart evidence on an ambiguous overlap or gap. Do not claim exact byte rates from snapshots.
- [ ] Test identical snapshots, a split block, truncated output, changing download percentages, ordinary repeated log lines, and silence. After 60 seconds of silence mark the call suspect only. Unknown progress is not proof of a stall. Other failure patterns still have the hard limit.

**Validation (red → green):** `node --test --test-timeout=10000 roam/watchdog/test/progress.test.ts` — observe instead of interrupt → all cases pass without real sleeps.

### Task 4: Interrupt one call and deliver a useful diagnosis

**Seam:** Live execution and tool round.

**Outcome:** The detector stops only the offending Bash call. The next model request can see the reason without a new user message.

**Files:** Modify `roam/watchdog/monitor.ts`, `roam/watchdog/worker.ts`, `roam/watchdog/test/harness.ts`, `roam/watchdog/test/harness.test.ts`.

- [ ] **Red:** Run a finite Node parent and child that produce repeated exceptions, in parallel with a command that prints `sibling-ok`. Give both commands enough time to finish without the detector. Require an early `WATCHDOG_REPEATED_ERROR` result and a successful sibling. Initially both commands finish normally.
- [ ] **Green:** Route running Bash samples to the detector. Use the cancellation path from task 2. Correlate `afterTool` with the marked task and its actual abort diagnostic. For a timeout imposed by task 1, classify the host timeout separately. Do not label user stops, ordinary failures, or shorter caller-selected limits as watchdog interventions.
- [ ] Preserve error status, partial output and existing diagnostics. Append a fixed error diagnostic and short model-facing text with reason and elapsed time. Tell the agent to check partial effects and change strategy. For structured Bash failures, changing output alone does not guarantee the script receives the message. Test the diagnostic path.
- [ ] Exercise both `Promise.allSettled` and an uncaught rejection. With one `ask`, require the provider to receive the error and a subsequent scripted command to return `next-action-ok`. A script can catch and hide its own error; do not claim guaranteed delivery in that case.
- [ ] On Windows, record shell, parent and child PIDs from the fixture. Check they exist before cancellation and are absent within three seconds of settlement, before their natural exit. Bound the fixture lifetime independently. Never kill an unrelated PID. Report detached descendants as unverified.

**Validation (red → green):** `node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=60000 --test-name-pattern="interrupt one" roam/watchdog/test/harness.test.ts` — missing diagnostic → target stopped, sibling intact, next request received, Windows PID checks pass.

### Task 5: Limit repeated recovery attempts

**Seam:** Recovery.

**Outcome:** A failing run cannot reset its allowance by changing the failed command or moving between tool rounds.

**Files:** Create `roam/watchdog/recovery.ts`, `roam/watchdog/test/recovery.test.ts`. Modify `roam/watchdog/policy.ts`.

- [ ] **Red:** Supply three distinct confirmed watchdog interventions in one run, across three tool rounds. Expect `stop` on the third. Start with a continue-only decision.
- [ ] **Green:** Count distinct managed task IDs per conversation and `LiveRun.first`. Do not use the generation task ID as a stable run ID. Count an aborted child only once, not the propagated parent error. Use a fixed budget of three per run, not a rolling window that slow loops can evade. Reset on a new run or detach. If the run key is missing, keep per-call limits and report that run-level protection is unavailable.
- [ ] Verify duplicates, unrelated command errors, user cancellation, separate subagents, and a new run. A successful sibling must not clear a failure. Do not infer a loop from repeated successful polling.

**Validation (red → green):** `node --test --test-timeout=10000 roam/watchdog/test/recovery.test.ts` — continue on the third intervention → stop exactly once, with no cross-run effects.

### Task 6: Stop at a safe round boundary

**Seam:** Tool round.

**Outcome:** The third intervention ends automatic recovery after active siblings settle. The transcript explains why. A new user request works normally.

**Files:** Modify `roam/watchdog/worker.ts`, `roam/watchdog/recovery.ts`, `roam/watchdog/test/harness.test.ts`, `roam/watchdog/test/harness.ts`.

- [ ] **Red:** Script three interrupted rounds, then a fourth command that creates a marker in the temporary working directory. Require no marker, an explicit stop reason, and a successful separate request. Initially the fourth command runs.
- [ ] **Green:** Feed confirmed incidents from task 4 to task 5. When the limit is reached, block new managed calls for that run. Add `WATCHDOG_RECOVERY_LIMIT` to the outer tool result, including when a script caught the child error. Keep the original error state and do not claim the user's task succeeded.
- [ ] Use `hook(GenerationTask, { afterTools: … })` with a registered `defineTask` and `hookTask` returning `{ terminate: true }` at the round boundary. Do not rely on `afterTool.control` for aborted tools. Do not call `Conversation.abort()` or cancel an entire session. Verify the transcript, not just submission status: termination can settle as `done`.
- [ ] Verify that a second conversation is unaffected. Test repeated observer updates and teardown during cancellation. Do not ship enforcement if the stop reason is invisible or the fourth command runs.

**Validation (red → green):** `node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=90000 --test-name-pattern="recovery limit" roam/watchdog/test/harness.test.ts` — marker exists → no marker, visible reason, next request succeeds.

## Final Validation

- [ ] Create `roam/watchdog/README.md` and update `roam/README.md`. Include defaults, exclusions, interruption messages, partial effects, and the distinction between run termination and task success.
- [ ] Run `mise run check`, `mise run test:roam`, `mise run test:roam:page` and `git diff --check`. Expect successful type checks, plugin loading, lint, formatting, both Roam suites and no whitespace errors. Separate unrelated baseline failures. Ensure the named test filters selected tests.
- [ ] Require a Windows run of task 4. Record durations, reason codes, sibling outcome and PID check results. Never include raw command output in the report. No live model request is needed for these checks.

## Failure Behavior

- Observation fails or loses continuity: discard uncertain evidence. Keep injected Bash limits. Report lost coverage; do not cancel on stale data.
- Cancellation fails or remains unconfirmed for five seconds: report `WATCHDOG_CANCEL_UNCONFIRMED` through the worker error reporter. Do not issue repeated kills or assume the command stopped. A hung host requires operator intervention.
- An approval or user stop wins a race: preserve the host decision. Never bypass a gate, retry an operation, or extend a caller deadline.

## Privacy and Security

Treat all output as untrusted data. Use fixed diagnostic text. Keep only bounded, transient evidence; clear it on settlement. Do not persist or forward commands, paths, output, credentials or exception text. Use host-issued IDs for cancellation, never IDs printed by a command.

## Rollout Notes

Validate in the repository mirror first. Do not install, apply, restart or publish without approval. The existing root plugin glob discovers the new folder. Confirm the defaults before live activation. Disable the plugin through Pi Roam and apply the change to roll back; already launched commands retain their limits.

## Risks and Mitigations

- Long valid jobs can exceed the budget. A deadline limits waiting; it does not prove a hang. Document how to request a longer Bash timeout within the cap.
- Observer folding can hide fast loops. Prefer a missed early interruption to a false positive. Keep the deadline independent of output activity.
- Counters are local to the worker. A restart loses them. V1 does not stop arbitrary loops of successful calls or ordinary non-watchdog errors. Do not promise a global completion guarantee.
- The earlier PoC verified targeted cancellation, not active-time accounting or round termination. Treat tasks 2 and 6 as release gates. If either fails, report the limitation rather than substituting a session-wide stop.

**Open Questions:** None for the isolated implementation. Live activation and changes to the proposed thresholds require a separate decision.

# Watchdog

Limits unattended tool execution in each session's worker. The watchdog interrupts a stalled or repeating call when it has strong evidence. It also stops automatic recovery after repeated watchdog interruptions in one run. It adds no agent tools, persistent logs or dependencies.

## What it controls

V1 controls:

- Direct `bash` tool calls.
- `bash` calls nested in code-mode (`codemode`) scripts (`tools.bash`).
- The active execution of `codemode` scripts.

It does not control interactive terminals, arbitrary MCP tools, model provider requests, human approvals or other agents' runs. A worker that does not respond cannot be recovered by this plugin.

## Set the default Bash timeout

Open **Settings → This Pi → Things → Watchdog settings**. Enter a whole number from **1 to 120** in **Default Bash timeout (minutes)** and select **Save**. Only people with Edit access can change the value. Enter **15** to restore the original default.

The setting is stored on this Pi. The worker reads the current value for new direct and nested Bash calls that omit `timeout`. Running commands keep their original limit. An explicit timeout still takes precedence up to the two-hour cap. If a worker cannot read the setting, it uses 15 minutes.

## Defaults

| Limit                        | Default                   | Behavior                                                                                                                                                                                                                                    |
| ---------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bash default timeout         | 900 s                     | A `bash` call without `timeout` gets this timeout.                                                                                                                                                                                          |
| Bash maximum timeout         | 7200 s                    | A valid explicit `timeout` up to 7200 s stays as the caller set it. A valid larger value is capped to 7200 s, and the result gets a `WATCHDOG_TIMEOUT_CAPPED` warning with the effective limit. Invalid values go to the host's validation. |
| Active code-mode script time | 900 s                     | Charged only while a `codemode` call is `running` and has no unfinished nested call.                                                                                                                                                        |
| Progress window              | 10 s                      | Window for 20 matching traceback blocks.                                                                                                                                                                                                    |
| Repeated failure threshold   | 20 blocks                 | Suspicion starts after 20 consecutive matching blocks in 10 s.                                                                                                                                                                              |
| Repeated failure grace       | 15 s                      | The watchdog interrupts only when a new matching block arrives 15 s or more after suspicion.                                                                                                                                                |
| Silence                      | 600 s                     | Marks the call suspect only. Silence never interrupts a call.                                                                                                                                                                               |
| Progress retention           | 16 KiB and 20 occurrences | Bounded raw text retained per call and bounded occurrence times.                                                                                                                                                                            |
| Recovery limit               | 3 interruptions           | Stops the run at a tool-round boundary after 3 distinct watchdog interruptions without a successful recovery round.                                                                                                                         |
| Cancellation confirmation    | 10 s                      | One deadline covers the cancellation request and confirmation.                                                                                                                                                                              |

All limits except the default Bash timeout are fixed. A test worker entry can pass shorter limits to the same factory. The tick uses a monotonic clock and runs every second independently of output.

## Bash timeout bound

`beforeTool` copies the arguments of each `bash` call, direct or nested, and applies the timeout bound. It does not rewrite the shell text and adds no shell wrapper. A second hook invocation keeps the same effective limit.

The Bash tool enforces the timeout through the environment. A timeout at a watchdog-imposed default or cap is classified as `WATCHDOG_BASH_TIMEOUT`. A shorter timeout that the caller selected explicitly is not a watchdog intervention. Invalid timeout values are left to the host's validation.

## Active script time

The monitor reads each conversation's live state (`LiveDoc`) through one observation per active conversation. It charges a code-mode call only while the call is `running` and no nested tool call below it is unfinished. It does not charge time in `pending`, `waiting` or `sleeping`, a parked approval, or time with an unfinished nested call. A parent resumes with its remaining budget. Nested managed calls have their own limits.

The monitor does not insert `timeout_ms` into a script and does not override a caller-supplied deadline. When the active budget is reached, the monitor checks the latest slot, owner and status. After the asynchronous `getTask` check it rechecks the current observation: the same observation, the slot still running, an active code-mode call with no unfinished nested call, or still-valid repeated-error evidence for Bash. A new child task or resumed normal output cancels that queued interruption without harm, and detection can run again later. The monitor then calls `abortTask()` once for that task only and waits for its terminal result. `terminal` is treated as a race, not an interruption. The parent call is not cancelled automatically.

## Repeated failure detection

The detector counts complete Python traceback blocks from the header line through the exception line. Recognition is conservative: a block needs at least one well-formed `File "...", line N` frame and an exception-looking ending such as `ValueError: message`, `ZeroDivisionError: message` or a bare standard exception name. Ordinary text after a header or a frame, and incomplete blocks without a valid ending, are never counted. It normalizes only leading timestamps and traceback frame line numbers. It preserves exception messages, error codes and progress numbers. Matches must be consecutive: distinct substantive output resets the sequence.

It compares successive retained windows, uses host drop counters to avoid recounting the same bytes, discards partial blocks and restarts evidence on an ambiguous overlap or gap. It does not estimate byte rates from snapshots. A split block counts once when its exception line completes. An oversized block that does not fit the retention bound is discarded.

The detector marks a call suspect after 20 consecutive matching blocks in 10 s. It interrupts only if a new matching block arrives after the further 15 s grace. No new matching block after the grace period means no early interruption. After 600 s without new output the call is suspect only; unknown progress is not proof of a stall. Other failure patterns keep the hard limits above.

## Interruption messages

The watchdog keeps existing output, diagnostics and error status. It appends a fixed error diagnostic and fixed model-facing text:

- `WATCHDOG_ACTIVE_TIME`: `Watchdog interrupted this call: WATCHDOG_ACTIVE_TIME after N s of active script time. Check partial effects, then change strategy.`
- `WATCHDOG_REPEATED_ERROR`: `Watchdog interrupted this call: WATCHDOG_REPEATED_ERROR after N s. Check partial effects, then change strategy.`
- `WATCHDOG_BASH_TIMEOUT`: `Watchdog interrupted this call: WATCHDOG_BASH_TIMEOUT after N s. Check partial effects, then change strategy.`

The next model request sees the error and text. No new user message is necessary. For a nested `bash` call, the error diagnostic also reaches the script's rejection path (`Promise.allSettled`, `await` or an uncaught rejection). A script can catch and hide its own error, so delivery is not guaranteed in that case.

User stops (unmarked aborts), ordinary failures such as a nonzero exit code, and shorter caller-selected timeouts are not labeled as watchdog interventions.

## Recovery limit and run termination

The worker counts distinct confirmed watchdog interventions by host-issued tool task ID, per conversation and per run. The run key is `LiveRun.first`, not the generation task ID. An aborted nested child counts once; the propagated parent error does not count again. Three interruptions without recovery reach the limit. There is no cumulative limit across successful recoveries.

A later tool round resets the count only if at least one managed call succeeds and no tool in that round reports an error. A successful sibling in the interrupted round cannot reset the count. A failed nested command prevents a reset even if the script handles its error. A round with only unmanaged tools cannot reset the count. This rule measures tool outcomes, not whether the original task is complete.

At the limit:

- New managed calls (`bash`, nested `bash` and `codemode`) for that run are blocked with the same fixed reason.
- The outer tool result gets the `WATCHDOG_RECOVERY_LIMIT` diagnostic and text, including when a code-mode script caught the interrupted child error. The original `isError` state is kept.
- The `GenerationTask` `afterTools` hook asks a registered task (`myroam.watchdog.termination`) that completes with `{ terminate: true }`. The run ends at the tool-round boundary without another model request. The watchdog does not call `Conversation.abort()` and does not stop the session.

The fixed text is: `Watchdog stopped automatic recovery for this run (WATCHDOG_RECOVERY_LIMIT) after 3 watchdog interruptions without a successful recovery round. The run ended at the tool-round boundary and the task is not complete. Check partial effects, then start a new request to continue.`

Run termination is not task success. The terminated run can settle with status `done`; the transcript shows the stop reason and the user's task is not complete. A new user request starts a new run with a new allowance and works normally.

Counts are local to the worker and are transient. A new run resets the count for its conversation. Detaching the conversation or closing the monitor resets its count. A worker restart loses all counts. If the run key is missing, per-call limits stay in effect and run-level protection is unavailable; the worker reports `WATCHDOG_RUN_LEVEL_UNAVAILABLE` once for that conversation.

## Failure behavior

- If observation cannot attach or its stream breaks abnormally, the worker reports `WATCHDOG_OBSERVATION_LOST` once for that outage, discards stale live state and evidence, and keeps the injected Bash limits. A failed observation never throws from `beforeTool` and never blocks a Bash call. The observer stays available so later updates start detection again. Normal shutdown and detach report nothing.
- If `abortTask()` or `waitForTask()` fails or does not finish within the one 10 s cancellation deadline, the monitor reports `WATCHDOG_CANCEL_UNCONFIRMED` once through the worker error reporter. The same deadline covers both calls. It does not send repeated kills and does not assume the command stopped.
- An approval or user stop that wins a race keeps the host's decision. The watchdog never bypasses a gate, retries an operation or extends a caller deadline.
- Observers and timers are released on completion, detach and close.

## Partial effects

An interruption stops the call; it does not undo work that already ran. Commands and scripts can have created files, changed state or produced output. Partial output and existing diagnostics are preserved. The next model request sees the fixed text that asks the agent to check partial effects and change strategy. The watchdog never replays a command, submits a prompt or restarts a session. Only the original agent chooses the next action.

## Limits and exclusions

- Long valid jobs can hit the budgets. A deadline limits waiting; it does not prove a hang. Ask for a longer Bash timeout within the 7200 s cap, or run long work where the watchdog does not apply.
- Observer folding can hide fast loops. The detector prefers a missed early interruption to a false positive. The hard limits remain independent of output activity.
- A parent that waits forever on an unmanaged tool is outside V1.
- Detached descendants are unverified. On Windows, the task 4 test records the shell, parent and child PIDs. It verifies that they exist before cancellation and are gone within 3 s of settlement, before the fixture's natural exit.
- The watchdog does not stop arbitrary loops of successful calls or ordinary non-watchdog errors. It does not give a global completion guarantee.
- Output is untrusted data. Diagnostics use fixed text. Evidence is bounded, transient and cleared on settlement. Commands, paths, output, credentials and exception text are not persisted or forwarded. Cancellation uses host-issued task IDs, never IDs printed by a command.

## Development

Run from the repository root:

```sh
node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=60000 --test-name-pattern="bash budget" roam/watchdog/test/harness.test.ts
node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=60000 --test-name-pattern="active budget" roam/watchdog/test/harness.test.ts
node --test --test-timeout=10000 roam/watchdog/test/progress.test.ts
node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=60000 --test-name-pattern="interrupt one" roam/watchdog/test/harness.test.ts
node --test --test-timeout=10000 roam/watchdog/test/recovery.test.ts
node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=90000 --test-name-pattern="recovery limit" roam/watchdog/test/harness.test.ts
```

The harness mirrors the repository into a temporary directory. The settings test uses the production worker. Tests with custom limits replace the mirror's `worker.ts` with a test entry that calls `setupWatchdog` and adds a test gate tool. The installed plugin is never changed.

## Rollout and rollback

Do not activate or apply the plugin without approval. The root manifest already selects `roam/*`. To roll back, disable the plugin through Pi Roam and apply the change. Already launched commands keep the limits they received.

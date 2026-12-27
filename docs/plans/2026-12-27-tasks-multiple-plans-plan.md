# Implementation Plan

**Goal:** Give each work goal its own progress and history in a long-running Tasks session.

**Inputs:** Julian's approved multiple-plan proposal, the 12-of-14 example, and the existing Tasks board, worker and page contracts.

**Assumptions:**

- One session has one shared active plan. Each open panel can inspect another plan without changing it.
- A plan is an existing task tree, not a parent task. History is read-only until explicit activation.
- Do not add phases, global percentages, automatic archival, deletion, bulk moves or inferred splits of legacy tasks.

**Architecture:** Persist the active ID and plans in the existing session board. Keep active data live and load history on demand. Use the same plan commands for people and agents, separate from task transitions.

**Tech Stack:** TypeScript, Pi Roam, Chord, React, Elanor, Bun, Node test runner and Chromium.

---

## File Map

Create `roam/tasks/components/PlanPicker.tsx` for navigation. Modify `roam/tasks/README.md` for workflow and compatibility. The task file lists below map existing contract, server, worker, UI and test files to each change.

## Seams

- **TasksBoard snapshot:** persisted data, migration and isolated progress.
- **TasksBoard plan commands:** atomic creation, activation, authorization and conflict handling.
- **Agent tools:** active-plan routing and public results in both tool modes.
- **Agent reminders and control:** prompts, delivery and plan identity.
- **TasksPanel:** visible navigation, history and user actions.
- **TasksPanel and Tasks Mini:** view scope versus execution scope.

## Goal selection

Reuse the active plan for related additions, fixes and follow-up validation, even after completion. On first use, name the first real plan for the goal. For an independent goal, create a new plan without archiving old work. If old work remains, switch only on clear intent to change goals; ask when ambiguous. Resume a named earlier goal by ID. Clarify duplicate titles. Do not create plans for questions or analysis alone. Neither 100% nor a new turn triggers a switch. These are agent instructions, not a text classifier.

## Tasks

Use the TDD skill. Run each validation command before and after its slice. Confirm the failure concerns the stated behavior, not setup. Repeat the loop for each edge case.

### Task 1: Preserve existing plans

**Seam:** TasksBoard snapshot

**Outcome:** Preserve existing plans without changing unrelated plans.

**Files:** `roam/tasks/contract.ts`, `roam/tasks/server.ts`, `roam/tasks/test/store.test.ts`, `roam/tasks/test/migration.test.ts`.

**Steps:**

- [ ] **Red:** Load a version 4 session with two trees, one with 12 done tasks and one with two tasks at 0%. Expect separate counts, percentages and waiting counts, not 85.7%.
- [ ] **Green:** Extend TreeSummary with percent, completed, total, waiting and last-used time. Use measureTree and pendingReviewCount per tree. A plan is complete only if total > 0 and all counted roots are done. Keep the existing active snapshot shape. Introduce a board revision, use timestamps and plan-command receipts in Boards v5. Migrate v1–4 through existing rules; preserve IDs, task revisions, events, sign-offs and the active ID. Fall back to the latest task update or zero for legacy recency. Do not split existing tasks.

**Validation:** Run `mise run test:roam` twice. First expect the new scenario to fail; then expect it and existing cases to pass.

### Task 2: Create a plan

**Seam:** TasksBoard plan commands

**Outcome:** Create a plan without changing unrelated plans.

**Files:** `roam/tasks/contract.ts`, `roam/tasks/server.ts`, `roam/tasks/messages.ts`, `roam/tasks/test/store.test.ts`.

**Steps:**

- [ ] **Red:** Create a named plan from a completed one. Retry the command. Expect a single new active ID, zero tasks and unchanged history.
- [ ] **Green:** Add a separate plan command interface with command ID and expected board revision. In one boards.change transaction, validate a trimmed nonempty title, create a fresh server ID via uuidv7, set title, activate and record use. Do not persist an unused synthetic main tree. Return the same receipt on an authorized identical retry before checking revision. Reject ID reuse with different input. Increment board revision for successful plan changes, not for browsing.

**Validation:** Run `mise run test:roam` twice. First expect the new scenario to fail; then expect it and existing cases to pass.

### Task 3: Switch safely

**Seam:** TasksBoard plan commands

**Outcome:** Switch safely without changing unrelated plans.

**Files:** `roam/tasks/server.ts`, `roam/tasks/contract.ts`, `roam/tasks/test/store.test.ts`.

**Steps:**

- [ ] **Red:** Switch A to B, then send an old A write and a stale activation. Expect no cross-plan write or silent switch. Reactivating A restores its exact tasks.
- [ ] **Green:** Add explicit activate by existing ID. Check target, access and board revision atomically. Guard user-facing task mutations against inactive IDs in the transaction; preserve existing per-tree revision checks and internal multi-tree storage support. Keep normal default-tree bootstrap. Reject switching with unresolved control requests. Switching neither pauses nor completes work. Preserve pending reviews. Re-selecting the active ID is a no-op.

**Validation:** Run `mise run test:roam` twice. First expect the new scenario to fail; then expect it and existing cases to pass.

### Task 4: Expose plans to the agent

**Seam:** Agent tools

**Outcome:** Expose plans to the agent without changing unrelated plans.

**Files:** `roam/tasks/worker.ts`, `roam/tasks/web.tsx`, `roam/tasks/messages.ts`, `roam/tasks/test/tools.test.ts`, `roam/tasks/test/modes.test.ts`.

**Steps:**

- [ ] **Red:** List plans, create B, add a task, reactivate A and verify task_list returns only A. Check direct and code modes.
- [ ] **Green:** Add plan_list, plan_create and plan_activate alongside the four task tools. Return stable IDs, active ID, board revision and summaries from list. Require expected board revision for plan writes. Reuse the main-conversation restriction and tool registration paths. Show plan title in tool results and cards. Pin task writes to the observed tree and revision; never retry a stale operation against a new active plan. Never pair an A result with B progress.

**Validation:** Run `mise run test:roam` twice. First expect the new scenario to fail; then expect it and existing cases to pass.

### Task 5: Keep work control in scope

**Seam:** Agent reminders and control

**Outcome:** Keep work control in scope without changing unrelated plans.

**Files:** `roam/tasks/worker.ts`, `roam/tasks/server.ts`, `roam/tasks/test/controls.test.ts`.

**Steps:**

- [ ] **Red:** Queue an A reminder, activate B and request progress. Expect B only. Verify a late A control message cannot act on B.
- [ ] **Green:** Scope reminder state by conversation and active tree; discard obsolete queued reminders on activation changes. Include active plan title and ID in progress context. Preserve per-tree pause state and check tree identity on request and settlement. Keep global settings unchanged. Add the goal-selection guidance below to worker instructions.

**Validation:** Run `mise run test:roam` twice. First expect the new scenario to fail; then expect it and existing cases to pass.

### Task 6: Browse without activating

**Seam:** TasksPanel

**Outcome:** Browse without activating without changing unrelated plans.

**Files:** `roam/tasks/contract.ts`, `roam/tasks/server.ts`, `roam/tasks/components/TasksPanel.tsx`, `roam/tasks/components/PlanPicker.tsx`, `roam/tasks/components/tasks.module.css`, `roam/tasks/messages.ts`, `test/pages/tasks-layout.node.ts`, `test/pages/tasks-layout.test.tsx`.

**Steps:**

- [ ] **Red:** Open completed A while B is active. Expect A at 100% and B still active at 0%. Return to B without a write.
- [ ] **Green:** Create PlanPicker.tsx. Replace / this session with / <plan title> and a chevron. Use a base-kit menu or popover. Show active first, then up to five recent others grouped by completion, with percent and waiting badges. All plans shows the full list, including unfinished inactive plans. Keep viewed ID local; default to following active. Fetch only the selected history tree via an authorized read and ignore stale responses. Show a read-only banner with Return to active plan. Never mutate active on browse.

**Validation:** Run `mise run test:roam:page` twice. First expect the new scenario to fail; then expect it and existing cases to pass.

### Task 7: Start or resume from the panel

**Seam:** TasksPanel

**Outcome:** Start or resume from the panel without changing unrelated plans.

**Files:** `roam/tasks/components/PlanPicker.tsx`, `roam/tasks/components/TasksPanel.tsx`, `roam/tasks/messages.ts`, `test/pages/tasks-layout.test.tsx`.

**Steps:**

- [ ] **Red:** Create B from the picker and explicitly activate A from history. Verify keyboard access, disabled duplicate submission and correct active marker.
- [ ] **Green:** Use New plan with a required name and a distinct Make active action. Confirm before leaving unfinished work; explain that switching does not stop running work. Do not discard unsaved edits. Follow the new active plan only after success. Keep the current selection on failure and offer refresh. Use localized English and Chinese labels. Keep the existing title row and New task position.

**Validation:** Run `mise run test:roam:page` twice. First expect the new scenario to fail; then expect it and existing cases to pass.

### Task 8: Scope all views and Mini

**Seam:** TasksPanel and Tasks Mini

**Outcome:** Scope all views and Mini without changing unrelated plans.

**Files:** `roam/tasks/components/TasksPanel.tsx`, `roam/tasks/components/Timeline.tsx`, `roam/tasks/components/Kanban.tsx`, `roam/tasks/components/List.tsx`, `roam/tasks/components/TaskDetails.tsx`, `roam/tasks/components/TasksMini.tsx`, `test/pages/tasks-layout.test.tsx`.

**Steps:**

- [ ] **Red:** View A across Timeline, Activity, List and Kanban while B is active. Expect A data only, no edits or plan controls, and Mini still showing B. Verify switching back clears A selections.
- [ ] **Green:** Derive the header, waiting count, filters, stale banners, events and task details from the viewed tree. Keep the unified bar and tree order. Disable all history mutations including drag, quick actions and detail edits; allow inspection and folding. Reset transient selections on tree change. Keep Mini and its actions bound to active. Surface waiting reviews elsewhere in the picker even if active has none. Use Elanor tokens and preserve narrow layouts.

**Validation:** Run `mise run test:roam:page` twice. First expect the new scenario to fail; then expect it and existing cases to pass.

## Final Validation

- Run `mise run check`, `mise run test:roam` and `mise run test:roam:page`. Expect no failures.
- Use real page fixtures at 390 and 1280 CSS pixels in light and dark themes. Check long titles, menu focus, no overflow, empty plans and browser reload. With two equal-weight new tasks at zero, expect 0/2 and 0%, then 1/2 and 50% after one completes. History stays at 12/12. Check another session cannot see these plans.
- Update `roam/tasks/README.md` including tool modes, goal selection and the distinction between viewing and activating. Report local commit IDs, red/green evidence and any limitations. Do not push.

## Failure Behavior

Reject blank titles, missing IDs, stale writes and pending-control conflicts without side effects. Never fall back to displaying active content under a historical title. If a historical read fails, offer retry and return. Show conflicts rather than replaying user edits.

## Privacy and Security

Use existing session read and write permissions. Derive actors from trusted context. Validate IDs against own entries in the session map. Do not expose history in unrelated prompts. Keep human approval restrictions on every plan.

## Rollout Notes

Migrate on access. Test a copy of legacy data; never reset live boards. Old plans remain intact. Verify compatibility before loading the new schema on a live session.

## Risks and Mitigations

Same task numbers recur across plans; use stable IDs and plan titles. Avoid sending all task bodies with each update. Test two panels switching concurrently and late responses after navigation.

**Open Questions:** None for the first release.

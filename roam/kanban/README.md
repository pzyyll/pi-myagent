# Kanban

Global Kanban board and orchestration layer for Pi Roam. Global cards track source events, priority, authorized project bindings, background dispatches, Inbox approvals, and acceptance. `myroam.tasks` stays the source of truth for each Worker session's Goal, weighted progress, evidence, and human sign-off (`requiresReview`).

## Files

- `contract.ts` — schemas, `# 101` numbering helper (`formatCardNumber`), four workflow stages (`backlog`, `in_progress`, `review`, `done`), `KanbanBoardKind`, and `KanbanApprovalRequest`.
- `store.server.ts` — persisted single-document store (`myroam.kanban.board`) and pure immutable transitions for create, update (with manual override locking), move (with stale-version, approval, and sync-error guards), archive, batch archive, restore, delete with tombstone, accept, return, config, and bindings.
- `ingest.server.ts` — unified `ingest(envelope)` pipeline: validation & dead-letter quarantine, `(sourceInstance, eventId)` deduplication, trusted `(provider, repoId, objectType, objectNumber)` correlation, stale-evidence invalidation on newer commits, archived reopen on substantive changes, and deleted-tombstone protection.
- `integrations/event-center.server.ts` — independent Event Center consumer boundary guaranteeing ACK only after transactional commit succeeds. Note: Pi Roam 1.12.0 does not currently ship an Event Center plugin contract; this adapter stays decoupled without assuming an installed source plugin.
- `integrations/tasks.server.ts` — server-side `TasksBoard` v6 adapter reusing `measureTree` and `pendingReviewCount` from `roam/tasks/domain/`, enforcing unique `(sessionId, goalId)` bindings, keeping task-level `requiresReview` in `in_progress`, promoting 100% Goals with evidence to `review`, reopening on regression, flagging sync errors, and redacting private fields for unauthorized readers.
- `policy.server.ts` — server-resolved dispatch targets, authorization checks, pause gating, and per-project concurrency caps (default 1 active card).
- `dispatch.server.ts` — transactional dispatch intents with stable `requestId = "<cardId>:g<gen>:<sessionId>"`, exponential backoff escalation, and `SessionControl.send` execution decoupled from page requests.
- `approvals.server.ts` — native Inbox `RequestType` (`raiseAsServer`, `RequestOutcomeOf`) bound to card version, parameter digest, approver, and expiry; consumed at most once; rejected decisions are not re-requested verbatim.
- `tools.ts` & `worker.ts` — role-guarded Orchestrator and Worker handlers plus a real `HarnessPlugins` extension backed by session-scoped `KanbanAgentBridge`. Workers can bind their active dispatch Goal, submit evidence, or report blockers only on their own card. Orchestrator tools (`kanban_list_cards`, `kanban_prioritize`, `kanban_followup_blocked`, `kanban_return_review`, `kanban_accept_low_risk`, `kanban_request_approval`, `kanban_dispatch_card`, `kanban_archive_duplicate`) attach only for the configured `orchestratorSessionId` outside `manual` mode, with server-side enforcement of `orchestratorSessionId`, `runMode`, `paused`, and budget limits. Neither Workers nor the Orchestrator can delete cards or clear Tasks `requiresReview`.
- `server.ts` — serves `KanbanBoardKind` with live `SessionAccess`-scoped reactive redaction (`self.follow`), live `TasksBoard` busy-session checks before dispatch, `KanbanAgentBridge` remote contract, and an owned background loop (`storeSelf.open`) running `syncGoals`, `reconcileBoard`, and coalesced Orchestrator wakeups.
- `scheduler.server.ts` & `recovery.server.ts` — board lease management, model-free Done auto-archive sweep (default 7 days), and crash/restart reconciliation.
- `web.tsx`, `board.tsx`, `board.module.css`, `archive.tsx`, `goal-summary.tsx`, `bindings.tsx`, `approval-form.tsx` — Elanor/Pi Roam UI:
   - Rail entry in `CodingRailSections` (`slot: "header"`, `order: 3`) below Search.
   - Main view header kept to one row (`Board | Archive`, search, Filters popover with project/repo/source/priority/decision filters, base-kit `Menu`, `New`).
   - Minimal cards: `# 101` number, optional top-right Worker chip (`SmartToyIcon`, clickable to open Session, hidden when restricted), 2-line title, inline 4px segmented bar + percentage (`stale %` dimmed on sync error), single priority dot, at most one primary badge, and hover/focus keyboard move buttons.
   - Card detail modal exposes sanitized `sourceLink`, approval history, manual Dispatch, and native Inbox `Request approval`.
   - `bindings.tsx` uses only Pi Roam base-kit settings rows (`RowHeading`, `RowList`, `RowNote`, `InputRow`, `SwitchRow`, `PickRow`, `ActionRow`, `ValueRow`) to manage `runMode`, `paused`, `autoArchiveDays`, `orchestratorSessionId`, and project bindings.
   - Native Inbox approval form via `requestForm`.
   - Board Archive subview is separate from Pi Roam's workspace Archive rail section.

## Limits

- Default mode is `manual`; automatic Orchestrator model wakeups require configuring `orchestratorSessionId` and switching `runMode` away from `manual`.
- External dependency blocker: `@earendil-works/pi-roam` `1.12.0` and this repository do not ship an Event Center plugin contract, so `integrations/event-center.server.ts` isolates the consumer boundary (`claim`/commit/ACK-only-after-commit) and awaits an upstream Event Center provider.
- Direct deep-linking to a specific `goalId` inside Tasks is not yet exposed by Pi Roam; `View Tasks` opens the bound Worker session and names the Goal to select.
- Real-browser visual checks across light/dark themes and phone/desktop widths against an isolated `--dir` instance should still be run before enabling autonomous modes.

## Validation

```sh
node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 "roam/kanban/test/*.test.ts"
node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 "test/pages/kanban.test.tsx"
mise run test:roam
mise run test:roam:page
mise run check
```

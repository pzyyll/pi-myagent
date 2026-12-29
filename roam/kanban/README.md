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
- `tools.ts` & `worker.ts` — role-guarded Orchestrator and Worker handlers. Workers can submit evidence or report blockers only on their own card. Neither Workers nor the Orchestrator can delete cards or clear Tasks `requiresReview`. `worker.ts` intentionally exposes no cross-session model tools in default manual mode.
- `scheduler.server.ts` & `recovery.server.ts` — board lease management, model-free Done auto-archive sweep (default 7 days), and crash/restart reconciliation.
- `web.tsx`, `board.tsx`, `board.module.css`, `archive.tsx`, `goal-summary.tsx`, `bindings.tsx`, `approval-form.tsx` — Elanor/Pi Roam UI:
   - Rail entry in `CodingRailSections` (`slot: "header"`, `order: 3`) below Search.
   - Main view header kept to one row (`Board | Archive`, search, Filters popover, More menu, `New`).
   - Minimal cards: `# 101` number, optional top-right Worker chip (`SmartToyIcon`, clickable to open Session, hidden when restricted), 2-line title, inline 4px segmented bar + percentage (`stale %` dimmed on sync error), single priority dot, at most one primary badge, and hover/focus keyboard move buttons.
   - Native Inbox approval form via `requestForm`.
   - Board Archive subview is separate from Pi Roam's workspace Archive rail section.

## Limits

- Default mode is `manual`; automatic Orchestrator model wakeups and Event Center subscriptions require operator configuration and an installed Event Center provider.
- Direct deep-linking to a specific `goalId` inside Tasks is not yet exposed by Pi Roam; `View Tasks` opens the bound Worker session and names the Goal to select.
- Real-browser visual checks against an isolated `--dir` instance should still be run before enabling autonomous modes.

## Validation

```sh
node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 "roam/kanban/test/*.test.ts"
mise run test:roam
mise run test:roam:page
mise run check
```

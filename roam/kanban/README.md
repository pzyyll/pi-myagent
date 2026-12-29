# Kanban

Global Kanban board and orchestration layer for Pi Roam. Global cards track source events, priority, authorized project bindings, background dispatches, Inbox approvals, and acceptance. `myroam.tasks` stays the source of truth for each Worker session's Goal, weighted progress, evidence, and human sign-off (`requiresReview`).

## Files

- `contract.ts` — schemas, `# 101` numbering helper (`formatCardNumber`), four workflow stages (`backlog`, `in_progress`, `review`, `done`), `KanbanBoardKind`, and `KanbanApprovalRequest`.
- `store.server.ts` — persisted single-document store (`myroam.kanban.board`) and pure immutable transitions for create, update (with manual override locking), move (with stale-version, approval, and sync-error guards), archive, batch archive, restore, delete with tombstone, accept, return, config, and bindings.
- `ingest.server.ts` — unified `ingest(envelope)` pipeline: validation & dead-letter quarantine, `(sourceInstance, eventId)` deduplication, trusted `(provider, repoId, objectType, objectNumber)` correlation, stale-evidence invalidation on newer commits, archived reopen on substantive changes, and deleted-tombstone protection.
- `integrations/event-center.server.ts` — consumes the published `@pzyyll/event-center-pi-roam-provider/contract.server` GitHub Packages contract as fixed plugin `myroam.kanban`. The background poller subscribes authorized `eventCenterSourceIds`, maps normalized GitHub Issue/PR events into the ingest envelope, persists card/dedup/wake before ACK, quarantines unsupported events durably, and NACKs revoked sources or failed writes with fixed reason codes. Cancellation aborts long polling; transport failures back off and retry.
- `integrations/tasks.server.ts` — server-side `TasksBoard` v6 adapter reusing `measureTree` and `pendingReviewCount` from `roam/tasks/domain/`, enforcing unique `(sessionId, goalId)` bindings, keeping task-level `requiresReview` in `in_progress`, promoting 100% Goals with evidence to `review`, reopening on regression, flagging sync errors, and redacting private fields for unauthorized readers.
- `policy.server.ts` — server-resolved dispatch targets, run-mode action policy, authorization checks, pause gating, and per-project concurrency caps (default 1 active card). Approval/orchestrator/action-grant configuration is restricted to the Pi owner or a workspace administrator.
- `dispatch.server.ts` — transactional dispatch intents with stable `requestId = "<cardId>:g<gen>:<sessionId>"`, exponential backoff escalation, and `SessionControl.send` execution decoupled from page requests.
- `approvals.server.ts` — native Inbox `RequestType` (`raiseAsServer`, `RequestOutcomeOf`) bound to card version, parameter digest, approver, and expiry; consumed at most once; rejected decisions are not re-requested verbatim.
- `tools.ts` & `worker.ts` — role-guarded Orchestrator and Worker handlers plus a real `HarnessPlugins` extension backed by session-scoped `KanbanAgentBridge`. Workers can bind their active dispatch Goal, submit evidence, or report blockers only on their own card and active dispatch generation; evidence and blocker calls require the trusted `dispatchId` from the dispatch header. Orchestrator tools (`kanban_list_cards`, `kanban_prioritize`, `kanban_followup_blocked`, `kanban_return_review`, `kanban_accept_low_risk`, `kanban_request_approval`, `kanban_dispatch_card`, `kanban_archive_duplicate`) attach only for the configured `orchestratorSessionId` outside `manual` mode, with server-side enforcement of `orchestratorSessionId`, `runMode`, explicit `allowedAutoActions`, `paused`, and budget limits. AI acceptance also rechecks the live Tasks Goal and human sign-off state. Neither Workers nor the Orchestrator can delete cards or clear Tasks `requiresReview`.
- `server.ts` — serves `KanbanBoardKind` with live `SessionAccess`-scoped reactive redaction (`self.follow`), live `TasksBoard` busy-session checks before dispatch, `KanbanAgentBridge` remote contract, and an owned background loop (`storeSelf.open`) running `syncGoals`, `reconcileBoard`, coalesced Orchestrator wakeups and the optional Event Center provider poller. Shutdown cancels both loops.
- `scheduler.server.ts` & `recovery.server.ts` — board lease management, model-free Done auto-archive sweep (default 7 days), and crash/restart reconciliation.
- `web.tsx`, `board.tsx`, `board.module.css`, `archive.tsx`, `goal-summary.tsx`, `bindings.tsx`, `approval-form.tsx` — Elanor/Pi Roam UI:
   - Rail entry in `CodingRailSections` (`slot: "header"`, `order: 3`) below Search.
   - Main view header kept to one row (`Board | Archive`, search, Filters popover with project/repo/source/priority/decision filters, base-kit `Menu`, `New`).
   - Minimal cards: `# 101` number, optional top-right Worker chip (`SmartToyIcon`, clickable to open Session, hidden when restricted), 2-line title, inline 4px segmented bar + percentage (`stale %` dimmed on sync error), single priority dot, at most one primary badge, and hover/focus keyboard move buttons.
   - Card detail modal exposes sanitized `sourceLink`, approval history, manual Dispatch, and native Inbox `Request approval`.
   - `bindings.tsx` uses only Pi Roam base-kit settings rows (`RowHeading`, `RowList`, `RowNote`, `InputRow`, `SwitchRow`, `PickRow`, `ActionRow`, `ValueRow`) to manage `runMode`, explicit autonomous action grants, `paused`, `autoArchiveDays`, `orchestratorSessionId`, `approverPersonId`, authorized `eventCenterSourceIds`, and project bindings.
   - Native Inbox approval form via `requestForm`.
   - Board Archive subview is separate from Pi Roam's workspace Archive rail section.

## Limits

- Default mode is `manual`. `manual` blocks all Orchestrator actions; `suggest` allows only `list_cards` and `followup_blocked`. `limited` allows reads/suggestion notes and only the actions explicitly listed in `allowedAutoActions`; an empty or missing list grants no mutations. Deletion and clearing Tasks sign-off can never be granted. Changing the mode, grants, approver, or Orchestrator requires the owner or a workspace administrator.
- External-event autonomous dispatch is disabled by default. Caller-supplied `toolIsolationVerified` was removed, and legacy persisted claims are ignored. `source === "event_center"` cards cannot be queued for automatic AI dispatch or retried by the scheduler until the server can verify real Worker tool restrictions. Human dispatch remains available through the authorized binding; use Inbox approvals for important decisions. Event ingestion/R10 still need a real isolated model drill.
- Event Center provider package: `@pzyyll/event-center-pi-roam-provider@0.7.0` is installed from GitHub Packages; `.npmrc` uses the `NODE_AUTH_TOKEN` environment variable (read:packages required, never commit a token). The plugin reuses `event.center`'s global URL/Vault credentials and never stores tokens itself. Only sources explicitly listed by an owner/workspace administrator in `eventCenterSourceIds` are accepted. Removing a source immediately blocks/NACKs future commits, but the current provider contract has no unsubscribe method, so the upstream subscription may remain until removed in Event Center administration.
- Direct deep-linking to a specific `goalId` inside Tasks is not exposed by Pi Roam; `View Tasks` opens the bound Worker session and names the Goal to select.
- Real-browser visual checks across light/dark themes and phone/desktop widths against an isolated `--dir` instance have not been run yet.

## Live Closed-Loop Drill Procedure (R10 — not yet executed)

Prerequisites (must be authorized before running):

1. Published `@pzyyll/event-center-pi-roam-provider@0.7.0` installed with registry access, real `event.center` plugin, and isolated local Event Center + temporary PostgreSQL.
2. Isolated Pi Roam `--dir` instance (never a daily instance) with an authorized test project, `approverPersonId`, `orchestratorSessionId`, and `runMode: "limited"`. External-event automatic dispatch is intentionally unavailable until server-enforced Worker tool isolation exists; do not bypass that gate for the drill.
3. Approved model budget for real Orchestrator and Worker LLM calls.

Drill steps:

1. Close the browser and send a signed webhook event to the local Event Center instance.
2. Verify card creation and persisted Orchestrator wakeup through the real provider, and confirm external-event auto-dispatch remains refused. Then use an authorized manual dispatch with trusted `[Kanban Dispatch]` header to verify real Worker Goal creation/reuse, `kanban_bind_goal`, evidence report, and sync to `review`.
3. Request an Inbox approval, restart the isolated Pi Roam server process while pending, reopen the Tasks Goal, and verify the old approval is invalidated and cannot move the card to `done`.
4. Complete the Goal again, approve the new Inbox request as `approverPersonId`, and verify single execution to `done` and subsequent archive.
5. Record a redacted timeline linking event ID, card ID, dispatch ID, Goal ID, approval ID, restart point, auth refusals, ACK status, and final state. Label local signed webhooks separately from public GitHub webhooks.

## Validation

```sh
node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 --test-force-exit "roam/kanban/test/*.test.ts"
node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 --test-force-exit test/pages/kanban.test.tsx
mise run check
mise run test:roam
mise run test:roam:page
git diff --check
```

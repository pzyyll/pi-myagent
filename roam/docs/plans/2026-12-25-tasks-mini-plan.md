# Tasks Mini: left sidebar

**Deferred.** Start only after the [Tasks v5](./2026-12-25-tasks.html) UI fixes pass visual acceptance across all views. Do not include this change in that repair.

## Approved design

Use **Tasks Mini · 左侧栏预览**, Widget v1 (`01a2a9a1-3e0b-76ee-86db-2a7ce29197f9`), as the visual reference. Only the Mini section is in scope. The chat, navigation and preview dialogs are not plugin UI.

```text
──────────────────────────────────
⌄  Tasks                 66.7%  ↗
━━━━━━━━━━━━━━━━━━━━──────────
2 / 3 已完成               1 进行中
ⓥ  加载 Tasks 正式插件
ⓥ  重启 Pi Roam 并验证任务持久化…
◉  按 Widget v5 逐屏验收 Tasks 全部界面
──────────────────────────────────
[existing sidebar tools]
```

- Anchor the section above the bottom tools, outside the scrolling navigation list. Use a top divider, not a floating card. Keep the host controls intact.
- Use a thin segmented bar, green outlined checks and muted text for completed rows, and an accent ring with bold text for the current task. Truncate long completed titles. Let the current title wrap. Keep the full title accessible.
- The chevron and title toggle the list. When collapsed, show `› Tasks · 2/3`, the thin bar and the open button. The square with an outgoing arrow opens the full Tasks pane in either state. A task title opens that task's details, not a preview dialog.
- The example is a snapshot, not a data source. Use the current session only. Do not import Widget state or change the task model.

## Integration gate

After v5 acceptance, check `pi:ui-extension-points` and the installed Pi Roam coding rail implementation. Verify that the section can stay above the tools, resolve the active session and open its pane on desktop and phone. `CodingRailSections` header/body rows alone do not establish a pinned slot. Check `RailFootView` composition without discarding the host footer. Do not assume the composer's `useSessionSide()` context exists in the rail. If a supported route is missing, stop and report the constraint before removing the shortcut. Do not patch Pi Roam or inject DOM nodes.

## Implementation and tests

For each step, add one behavior test to `roam/tasks/test/views.test.tsx`. Run `mise run test:roam:page` and confirm the new assertion fails. Make the smallest change and rerun the same command until it passes. Use the existing footer test as the starting point.

1. **Session binding.** Switch from a session with tasks to an empty session. Expect no old titles or counts. Create `roam/tasks/components/TasksMini.tsx` and register it in `roam/tasks/web.tsx` at the verified rail location. Read `TasksBoard` through `useHeld`. Hide the section without an active session, access, a ready snapshot or visible tasks.
2. **Progress.** Complete a task of weight 3 next to one of weight 1. Expect 75% and 1/2, with the same segments and review status as the full pane. Reuse `measureTree`, `pendingReviewCount` and the accepted v5 progress components. Show active top-level rows in tree order. Exclude archived tasks. Use `roam/tasks/messages.ts` and `roam/tasks/components/tasks.module.css` for localized labels and Elanor semantic tokens.
3. **Collapse.** Activate the title by keyboard. Expect the compact summary and bar, no task rows, and an accessible open button. Toggle again to restore the list. Keep collapse state local. Limit list scrolling to the available height.
4. **Open full view.** Activate the arrow while collapsed. Expect the existing `TasksPane` for the active session, with no duplicate pane. Reuse the host navigation route verified above. Add a localized tooltip and accessible name for the icon button.
5. **Open details.** Select a task title. Expect the matching drawer in `roam/tasks/components/TasksPanel.tsx`. Route by session and task ID. If the task is no longer available, show the current pane without stale details.
6. **Move the shortcut.** Verify that the rail remains usable and the composer no longer shows Tasks progress. Remove only the Tasks footer registration in `roam/tasks/web.tsx` and retire `roam/tasks/components/TaskFooter.tsx` and its unused styles and labels. Update `roam/tasks/README.md`.

## Release checks

Run `mise run check`, `mise run check:roam`, `mise run test:roam` and `mise run test:roam:page`. Compare rendered expanded and collapsed screenshots with Widget v1 in light and dark themes, desktop and phone. Check a long navigation list, a short viewport, session switches and live task updates. Confirm the bottom tools remain reachable, the arrow opens the full pane and the composer has no duplicate progress. Record discrepancies before acceptance.

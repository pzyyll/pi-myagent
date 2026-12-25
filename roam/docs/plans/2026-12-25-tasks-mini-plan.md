# Tasks Mini: composer bar

The left-sidebar Mini is withdrawn. Do not add a rail section and do not replace `RailFootView`.

## Approved design

Use **Tasks Mini · 左侧栏预览**, Widget version 4 (`01a2a9a1-3e0b-76ee-86db-2a7ce29197f9`), as the visual reference. Only the bar is plugin UI. The composer mock and the preview dialog are not.

Place one progress bar in the composer `below` slot. That slot sits outside the rounded composer card, directly under it, and centers its contents. It is not the `footer` row inside the card, and it is not the `header` above the field.

```text
┌──────────────────────────────────────┐
│ Message Pi…                          │
│ +                          模型    ● │
└──────────────────────────────────────┘
  按 Widget v5 ...  ━━━━━━━━──────  66.7%  ↗
                    tooltip: 按 Widget v5 逐屏验收 Tasks 全部界面
```

- The bar is one button. From left to right it shows the current task title, a thin segmented track, the plan percent, and an arrow icon.
- The title shows at most 12 characters. When the title is longer, show those 12 characters followed by ` ...`. Hover or focus on the title shows a tooltip with the full title. The button's accessible name includes the full title.
- The track uses the same measure as the Tasks pane. Green is the done share. Blue is the in-progress share. The remainder stays empty. Do not paint the remainder blue.
- The percent uses the same display rule as the pane.
- The current task is the first top-level, non-archived `in_progress` task in tree order. If none is in progress, use the first top-level task that is not `done`. If every visible task is `done`, use the last done top-level task.
- Activate the bar to open that task's existing centered detail dialog. Do not open a second preview dialog, and do not open the full pane from this bar.
- The example numbers are a snapshot, not a data source. Use the current session only. Do not import Widget state or change the task model.

## Integration

`composerPart` slot `below` is the supported place (`pi:ui-extension-points`). The composer is inside the session area, so `where.session` and `useSessionSide()` are available there. Do not read the session from the rail. `useSessionSide()` is undefined in the rail.

Register the bar from `roam/tasks/web.tsx`. Read `TasksBoard` through `useHeld`. Hide the bar when there is no session, no access, no ready snapshot, or no visible task.

Open the detail with `useSessionSide().open` on the existing `TasksPane`. The pane token is `sidePart<undefined>("pane")`. Extend that same token with a route for an optional task id. If the task is gone, show the pane without stale details. Do not add a second pane.

Do not patch Pi Roam or inject DOM nodes.

## Implementation and tests

For each step, add one behavior test to `roam/tasks/test/views.test.tsx`. Run `mise run test:roam:page` and confirm the new assertion fails. Make the smallest change and rerun the same command until it passes. Use the existing footer test as the starting point.

1. **Session binding.** Switch from a session with tasks to an empty session. Expect no old title, percent, or tooltip. Create `roam/tasks/components/TasksMini.tsx` and register it at `composerPart` slot `below`. Hide it for the cases in Integration.
2. **Progress and title.** Complete a task of weight 3 next to one of weight 1. Expect 75% and the same done and in-progress segments as the pane. The title is the current task under the rule above. A title longer than 12 characters shows the 12-character form plus ` ...`, and the tooltip and accessible name keep the full title. Exclude archived tasks. Use `measureTree`, `messages.ts`, and `tasks.module.css` semantic tokens.
3. **Open details.** Activate the bar from the keyboard and with a click. Expect the matching detail dialog in `roam/tasks/components/TasksPanel.tsx` for that session and task id. If the task is no longer available, expect the pane without stale details.
4. **Remove the old shortcut.** Expect the composer footer to show no Tasks progress. Remove only the Tasks footer registration in `roam/tasks/web.tsx`. Retire `roam/tasks/components/TaskFooter.tsx` and its unused styles and labels. Update `roam/tasks/README.md`.

## Release checks

Run `mise run check`, `mise run check:roam`, `mise run test:roam`, and `mise run test:roam:page`. Compare the bar with Widget version 4 in light and dark themes, on desktop and phone. Check a long title, a session switch, and a live task update. Confirm the bar stays under the composer card, the tooltip shows the full title, the detail dialog opens, and the footer has no second progress. Record discrepancies before acceptance.

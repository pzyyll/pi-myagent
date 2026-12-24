# Implementation Plan

**Goal:** Build `myroam.tasks` for Pi Roam. Give people and agents one task tree per active plan, with Kanban, List and Timeline views.

**Inputs:** [Tasks Widget v5](./2026-12-25-tasks.html), the [embedded source](#appendix-widget-v5-source), [DeepSeek Harness Timeline](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/experimental/timeline), `roam/AGENTS.md`, and the Pi Roam docs `pi:ui-extension-points` and `pi:harness`.

**Assumptions:**

- This is a plan, not a shipped plugin. Keep all work in `roam/tasks/` unless a step names another path.
- A session can hold several plans. Start with one active tree. Never merge sessions or import the widget state automatically.
- Use Timeline by default. Start with Auto planning. Manual requires a request. Auto covers multi-step work. Always requests a plan for each job. Do not run a second model to classify jobs.
- Do not require a person to approve routine work. Set `requiresReview` for work that needs human approval.

**Architecture:** The server owns task state and the event log. Apply each accepted command and its event in one transaction. The worker and the web page use the same commands. The three views read one session snapshot. Keep search, view selection and collapsed nodes local.

**Tech Stack:** TypeScript, Pi Roam 1.11.0 development APIs, React, Elanor, Node tests, Bun and mise. Do not add a database or a second plugin source.

---

## Prototype guide

Read the HTML source for layout and behavior. Use the live widget for interaction. The Files preview disables scripts and cannot show the task data. A browser tab has no Pi state bridge. For a **new, empty** widget only, initialize its state once before opening it:

```json
[
	["s", ["cards"], {}],
	["s", ["events"], {}]
]
```

Pass the operations to `pi__html_widgets__widget__change_state`. Never run them on an existing board. The HTML has no task data, tokens or sample conversation. The live v5 board keeps its v4 state.

| Inspect in the HTML            | Prototype behavior                                                                    | Native requirement                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `tree`, `fraction`, `badge`    | Vertical dots, connecting lines, folding, weighted segments, priority and hold labels | Recursive tasks and ordered siblings. Use real child IDs, not checkbox text. |
| `item`, `render`, `switchView` | Board drag and drop, compact rows, tree or event history                              | One projection. Offer keyboard and touch alternatives to drag.               |
| `openTask`, `commit`, `checks` | Edit weight, priority, block reason, checklist, evidence and status                   | Use a native Drawer. The server validates every write.                       |
| `post`, `comments`             | Save to the board or explicitly send feedback with `pi.send`                          | Check permissions and preserve delivery status and replies.                  |
| `#pause`, `duration`           | Pause or resume board time only                                                       | Use requests and agent acknowledgement. Never infer a stopped process.       |
| `alerts`                       | While open, check every 30 seconds. Choose off, 15, 30 (default) or 60 minutes.       | Count active iterations, not elapsed wall time.                              |

Review path: create two tasks of weights 3 and 1. Complete the first with evidence. Confirm 75% in Timeline and one of two tasks complete in the count. Add a checklist to the second. Fold it, change the order in Kanban, then inspect Activity. Pause and resume an active task. Post a board-only comment. Do not send test messages to a live agent.

The widget iframe cannot inherit theme variables. Its CSS includes a resolved subset of the official Pi light and dark tokens from `@earendil-works/design-tokens` 0.2.3. For the native plugin, use the host variables directly. Do not copy the token definitions or create a custom palette. Use `--semantic-color-background-fill-primary` for the logo, primary action and active progress segment.

The prototype uses inline styles, local clocks and a flat card map. Copy behavior, not the storage format, CSS values or authorization model. A checklist can report at most 99.9% until the task is done. V1 must implement the rules below.

## File map

All paths in this table are new and relative to `roam/tasks/`.

| Files                                                                                                  | Responsibility                                                            |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `plugin.json`, `plugin.ts`, `contract.ts`                                                              | Register the plugin, versioned schema, commands and read model.           |
| `domain/task.ts`, `domain/progress.ts`, `domain/transitions.ts`, `domain/events.ts`                    | Hierarchy, weights, state rules, immutable events.                        |
| `server.ts`, `worker.ts`                                                                               | Session storage, access checks, agent tools, controls and reminder hooks. |
| `web.tsx`, `messages.ts`, `components/tasks.module.css`                                                | Session and composer entries, localized strings and semantic tokens.      |
| `components/TasksPanel.tsx`, `components/Kanban.tsx`, `components/List.tsx`, `components/Timeline.tsx` | Shared filters, ordering and projections.                                 |
| `components/TaskDetails.tsx`, `components/ProgressBar.tsx`, `components/TaskFooter.tsx`                | Detail drawer, progress and session shortcut.                             |
| `test/progress.test.ts`, `test/transitions.test.ts`, `test/store.test.ts`                              | Domain and storage contracts.                                             |
| `test/tools.test.ts`, `test/controls.test.ts`, `test/views.test.tsx`                                   | Agent tools, requests, reminders and page behavior.                       |
| `README.md`                                                                                            | Setup, commands, privacy and limitations. Also update `roam/README.md`.   |

## Implementation sequence

Use the TDD skill. For each numbered step, add the first named behavioral test. Run its command below and confirm failure for the missing behavior. Implement the smallest change. Repeat the same command until green. Repeat for each remaining scenario. Commands run from the repository root. The test files and public interfaces below are proposed, not host APIs.

```bash
# Steps 1–3, 5–6: server and domain
mise run test:roam
# Steps 4–6: page behavior
mise run test:roam:page
```

### 0. Check the host before implementation

Read `node_modules/@earendil-works/pi-roam/docs/ui-extension-points.md`, the installed sessions and harness docs, `roam/ext-status/web.tsx` and `roam/ext-status/test/footer.test.tsx`. Check session storage, worker tools, transcript cards, iteration hooks, message delivery and safe control boundaries against the installed version. Record the supported paths in the plugin README. If a hook is missing, report it and defer that feature. Do not patch the host, poll transcripts or treat a timer as an iteration counter.

### 1. Compute progress

In `test/progress.test.ts`, test `measureTree(tree)` from `domain/progress.ts`. Define IDs, parent IDs, sibling order, weight, priority, stage, execution state, owner and steps in `domain/task.ts`.

- Default weight is 1. Accept integers 1–100. Reject invalid weights, duplicate IDs, cycles and missing parents.
- At each level divide the sum of weight times progress by the sum of sibling weights. Exclude archived nodes. An empty tree gives 0%. A 3:1 split with the first task done gives 75%. Splitting that task into completed children must not change 75%.
- Leaves use completed steps divided by total steps. No steps means zero progress until done. Preserve earned progress on pause or block. Cap unfinished display values below 100%. Count top-level completed tasks separately. Filters never change the denominator.

### 2. Validate and persist transitions

Test `applyCommand` in `test/transitions.test.ts`, then session reads and writes in `test/store.test.ts`. Implement the domain transitions, events, plugin registration, contract and server files.

- Stages: `todo`, `in_progress`, `review`, `done`. Execution: `normal`, `paused`, `blocked`. Require a reason for a block. Stop active time on hold. Resume without counting the gap.
- Require a verifiable result for completion. Reject unresolved required children, a blocked task and agent approval of review-only work. On reopen, recalculate ancestors. Archive instead of deleting history.
- Persist tasks, evidence, comments, settings, control requests and timestamped events by session and tree ID. Reject stale revisions and unauthorized changes without an event. Retry a command ID without duplicating events. Reopen a session and check isolation from a second session.

### 3. Give the agent one task interface

Test the worker through `test/tools.test.ts`. Register `task_create` (one or a batch), `task_update` (status, steps, evidence and results), `task_list` (scope and filters) and `task_get` (detail, history and discussion). Return stable IDs and revisions. A bad child must reject the entire batch. Enforce the same rules as page writes. Keep task text as data. Do not create a second Markdown checklist.

### 4. Build the session views

Use `test/views.test.tsx` with Pi Roam page test helpers. Register a side pane via `SessionParts` and `sidePart`. Implement the panel and detail components from the file map. Use Elanor controls and semantic tokens. Test a board move, the same item in List, a tree update and one Activity event. Test collapsed children, search, owner and priority filters, a rejected completion and archive/restore. Keep the original tree order in Timeline and chronological event order (newest first) in Activity.

Add the `composerPart` footer shortcut. Test that it opens the correct session, shows progress and pending reviews, and stays out of unrelated sessions. Add expandable transcript progress cards only through a verified extension point.

### 5. Add discussions and execution control

Use `test/controls.test.ts` and `test/views.test.tsx`. A board-only comment must not send a message. An explicit send must check access, retain the saved comment on failure and show the delivery result. Store replies under the same task. Never convert stored text to agent instructions automatically.

For a task or tree, submit a pause or resume request. Show pending until the owning agent acknowledges at a safe boundary. Test rejection, duplicates, resume and an agent that cannot interrupt an active command. Do not claim cancellation of a process. If the host cannot support acknowledgement, disable the live control.

### 6. Remind without starting a model run

Use `test/controls.test.ts` and `test/views.test.tsx`. Test the three planning modes and a configurable reminder interval (default 24). Count consecutive active iterations within a turn since the last successful task update. At 23, send nothing. At 24, queue one reminder for the next eligible request. Reset after delivery, a successful update or a new turn. Skip idle, paused and empty work. Never trigger a separate model request.

### Release checks

Run `mise run check:roam`, `mise run test:roam`, `mise run test:roam:page` and `mise run check`. Check phone and desktop widths in both themes. Confirm that reopening the session restores the tree and discussions. Document unsupported hooks and any untested permission paths.

Defer automatic Git and test attribution, subagent assignment, import/export, cross-session views and scheduled model reports. A working-copy diff does not identify the task that made each edit.

## Appendix: Widget v5 source

The block below must match [the HTML file](./2026-12-25-tasks.html) byte for byte. Update both from the same widget revision. Do not include saved state.

<!-- prettier-ignore -->
```html
<!doctype html>
<html lang="zh-CN">
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width,initial-scale=1" />
	<title>Tasks</title>
	<style>
		/* Pi Roam widget only: @earendil-works/design-tokens 0.2.3, dist/pi/tokens.css (resolved subset).
ISC License

Copyright (c) 2026 Earendil Inc.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
*/
		:root {
			--semantic-color-background-canvas: oklch(99.14% 0 0);
			--semantic-color-text-primary: oklch(17.76% 0 0);
			--semantic-color-border-edge: oklch(17.76% 0 0 / 0.1);
			--semantic-color-text-link: oklch(48.15% 0.075 231.49);
			--semantic-color-focus-ring: oklch(56.88% 0.0921 231.49);
			--semantic-color-background-fill-primary: oklch(48.15% 0.075 231.49);
			--semantic-color-icon-on-primary-fill: oklch(97.31% 0 0);
			--semantic-color-text-secondary: oklch(48.15% 0 0);
			--semantic-color-text-on-primary-fill: oklch(97.31% 0 0);
			--semantic-color-background-fill-primary-hover: oklch(44.62% 0.0663 231.49);
			--semantic-color-text-positive: oklch(48.15% 0.0826 158.68);
			--semantic-color-background-fill-secondary: oklch(94.85% 0 0);
			--semantic-color-background-surface: oklch(98.28% 0 0);
			--semantic-shadow-popup: 2px 2px 8px 0px rgb(0% 0% 0% / 0.15);
			--semantic-color-text-information: oklch(48.15% 0.075 231.49);
			--semantic-color-text-on-secondary-fill-warning: oklch(48.15% 0.0971 82.36);
			--semantic-color-text-negative: oklch(48.15% 0.1571 25);
			--semantic-color-background-backdrop: oklch(17.76% 0 0 / 0.15);
			--semantic-color-border-secondary: oklch(91.41% 0 0);
			--semantic-color-border-primary: oklch(56.88% 0 0);
		}
		@media (prefers-color-scheme: dark) {
			:root {
				--semantic-color-background-canvas: oklch(22.27% 0 0);
				--semantic-color-text-primary: oklch(97.31% 0 0);
				--semantic-color-border-edge: oklch(97.31% 0 0 / 0.12);
				--semantic-color-text-link: oklch(74.2% 0.077 231.49);
				--semantic-color-focus-ring: oklch(65.56% 0.0959 231.49);
				--semantic-color-background-fill-primary: oklch(48.15% 0.075 231.49);
				--semantic-color-icon-on-primary-fill: oklch(97.31% 0 0);
				--semantic-color-text-secondary: oklch(74.2% 0 0);
				--semantic-color-text-on-primary-fill: oklch(97.31% 0 0);
				--semantic-color-background-fill-primary-hover: oklch(51.65% 0.0828 231.49);
				--semantic-color-text-positive: oklch(74.2% 0.0946 158.68);
				--semantic-color-background-fill-secondary: oklch(30.15% 0 0);
				--semantic-color-background-surface: oklch(20.1% 0 0);
				--semantic-shadow-popup: 2px 4px 16px 0px rgb(0% 0% 0% / 0.5);
				--semantic-color-text-information: oklch(74.2% 0.077 231.49);
				--semantic-color-text-on-secondary-fill-warning: oklch(82.81% 0.1101 82.36);
				--semantic-color-text-negative: oklch(74.2% 0.1087 25);
				--semantic-color-background-backdrop: oklch(17.76% 0 0 / 0.15);
				--semantic-color-border-secondary: oklch(39.29% 0 0);
				--semantic-color-border-primary: oklch(65.56% 0 0);
			}
		}
		/* End Pi tokens */
		:root {
			color-scheme: light dark;
		}
		* {
			box-sizing: border-box;
		}
		body {
			margin: 0;
			background: var(--semantic-color-background-canvas);
			color: var(--semantic-color-text-primary);
			font:
				13px/1.55 system-ui,
				"Microsoft YaHei",
				sans-serif;
			padding: clamp(12px, 2.2vw, 30px);
		}
		button,
		input,
		textarea,
		select {
			font: inherit;
			color: inherit;
			background: transparent;
			border: 1px solid var(--semantic-color-border-edge);
			border-radius: 8px;
			padding: 7px 10px;
			min-width: 0;
		}
		button,
		select {
			cursor: pointer;
		}
		button:hover,
		select:hover {
			border-color: var(--semantic-color-text-link);
		}
		:focus-visible {
			outline: 2px solid var(--semantic-color-focus-ring);
		}
		button:disabled {
			opacity: 0.5;
		}
		header,
		nav,
		.flex,
		footer,
		.tools {
			display: flex;
			align-items: center;
			gap: 9px;
		}
		.grow {
			flex: 1;
			min-width: 0;
		}
		.logo {
			display: flex;
			gap: 3px;
			align-items: flex-start;
			background: var(--semantic-color-background-fill-primary);
			padding: 7px;
			border-radius: 10px;
			height: 32px;
		}
		.logo i {
			width: 4px;
			height: 18px;
			background: var(--semantic-color-icon-on-primary-fill);
			border-radius: 2px;
		}
		.logo i:nth-child(2) {
			height: 10px;
		}
		.logo i:last-child {
			height: 14px;
		}
		h1 {
			font-size: 23px;
			letter-spacing: -0.8px;
			margin: 0;
		}
		small,
		.mut,
		footer {
			font-size: 12px;
			color: var(--semantic-color-text-secondary);
		}
		.primary {
			border: none;
			background: var(--semantic-color-background-fill-primary);
			color: var(--semantic-color-text-on-primary-fill);
			font-weight: 600;
			padding: 8px 14px;
		}
		.primary:hover {
			background: var(--semantic-color-background-fill-primary-hover);
		}
		#progress {
			display: flex;
			gap: 9px;
			align-items: center;
			margin: 13px 0 20px;
		}
		progress {
			width: 125px;
			height: 6px;
			accent-color: var(--semantic-color-text-positive);
			border: 0;
			border-radius: 5px;
			overflow: hidden;
		}
		progress::-webkit-progress-bar {
			background: var(--semantic-color-border-edge);
		}
		progress::-webkit-progress-value {
			background: var(--semantic-color-text-positive);
		}
		nav {
			gap: 2px;
			background: var(--semantic-color-background-fill-secondary);
			padding: 3px;
			border-radius: 10px;
		}
		nav button {
			border: 0;
			padding: 6px 12px;
			color: var(--semantic-color-text-secondary);
			font-weight: 550;
		}
		nav button[aria-pressed="true"] {
			background: var(--semantic-color-background-surface);
			box-shadow: var(--semantic-shadow-popup);
			color: var(--semantic-color-text-link);
		}
		nav button:hover {
			color: var(--semantic-color-text-link);
		}
		.tools {
			flex-wrap: wrap;
			margin-bottom: 16px;
		}
		#q {
			width: 140px;
		}
		.grid {
			display: grid;
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 12px;
		}
		.lane {
			background: var(--semantic-color-background-fill-secondary);
			border-radius: 13px;
			padding: 10px;
			min-height: max(300px, calc(100vh - 230px));
		}
		.lane.over {
			outline: 2px dashed var(--semantic-color-text-link);
		}
		.lane h3 {
			margin: 3px 4px 13px;
			font-size: 13px;
		}
		.lane h3 span {
			color: var(--semantic-color-text-secondary);
			font-weight: 500;
		}
		.todo {
			--c: var(--semantic-color-text-secondary);
		}
		.doing {
			--c: var(--semantic-color-text-information);
		}
		.wait {
			--c: var(--semantic-color-text-on-secondary-fill-warning);
		}
		.done {
			--c: var(--semantic-color-text-positive);
		}
		.dot {
			color: var(--c);
			font: bold 17px/1 system-ui;
		}
		.card,
		.row,
		.event {
			display: block;
			text-align: left;
			width: 100%;
			overflow-wrap: anywhere;
			border-radius: 10px;
			background: var(--semantic-color-background-surface);
			padding: 13px;
			margin-bottom: 9px;
		}
		.card {
			cursor: grab;
		}
		.card b {
			font-size: 14px;
			display: block;
			margin: 7px 0;
		}
		.card p {
			margin: 0 0 10px;
			display: -webkit-box;
			-webkit-line-clamp: 3;
			-webkit-box-orient: vertical;
			overflow: hidden;
		}
		.meta {
			font:
				11px/1.6 ui-monospace,
				Consolas,
				monospace;
			color: var(--semantic-color-text-secondary);
		}
		.tag {
			background: var(--semantic-color-background-fill-secondary);
			border-radius: 5px;
			padding: 2px 6px;
			font-size: 11px;
			color: var(--semantic-color-text-link);
		}
		.green {
			color: var(--semantic-color-text-positive);
		}
		.red,
		#error {
			color: var(--semantic-color-text-negative);
		}
		.chips {
			display: flex;
			flex-wrap: wrap;
			gap: 5px;
			margin: 8px 0;
		}
		.empty {
			text-align: center;
			padding: 16px 4px;
			color: var(--semantic-color-text-secondary);
			font-size: 12px;
		}
		.row,
		.event {
			display: flex;
			align-items: center;
			gap: 12px;
			margin: 0;
			border: none;
			border-bottom: 1px solid var(--semantic-color-border-edge);
			border-radius: 0;
			box-shadow: none;
		}
		.row:hover,
		.event:hover {
			background: var(--semantic-color-background-fill-secondary);
		}
		.group {
			margin: 16px 0 6px;
			font-weight: 600;
		}
		.event {
			background: transparent;
			align-items: flex-start;
		}
		.event .dot {
			margin-top: 2px;
		}
		.event time {
			width: 50px;
			flex: none;
		}
		.event small {
			display: block;
			margin-top: 2px;
		}
		footer {
			margin-top: 16px;
			flex-wrap: wrap;
		}
		aside {
			position: fixed;
			inset: 0;
			background: var(--semantic-color-background-backdrop);
			z-index: 3;
		}
		aside[hidden] {
			display: none;
		}
		form {
			margin-left: auto;
			background: var(--semantic-color-background-canvas);
			box-shadow: var(--semantic-shadow-popup);
			width: min(455px, 100%);
			height: 100%;
			overflow: auto;
			padding: 20px;
		}
		label {
			display: block;
			font-size: 12px;
			color: var(--semantic-color-text-secondary);
			margin-top: 14px;
		}
		form input,
		form textarea,
		form select {
			width: 100%;
			color: var(--semantic-color-text-primary);
			background: var(--semantic-color-background-surface);
			font-size: 13px;
			margin-top: 4px;
		}
		textarea {
			resize: vertical;
		}
		#title {
			font-size: 17px;
			font-weight: 600;
		}
		.actions {
			position: sticky;
			bottom: -20px;
			padding: 14px 0 18px;
			background: var(--semantic-color-background-canvas);
		}
		#history p {
			border-left: 2px solid var(--semantic-color-border-edge);
			padding-left: 10px;
			overflow-wrap: anywhere;
		}
		#msg {
			position: fixed;
			bottom: 15px;
			left: 50%;
			transform: translateX(-50%);
			background: var(--semantic-color-text-primary);
			color: var(--semantic-color-background-canvas);
			border-radius: 10px;
			padding: 10px 18px;
			z-index: 4;
		}
		#msg:empty,
		#error:empty {
			display: none;
		}
		@media (max-width: 850px) {
			.grid {
				grid-template-columns: repeat(2, minmax(0, 1fr));
			}
			.lane {
				min-height: 145px;
			}
			.card {
				padding: 10px;
			}
			.tools {
				gap: 5px;
			}
		}
		@media (max-width: 560px) {
			.tools nav {
				width: 100%;
				margin-bottom: 5px;
			}
			nav button {
				flex: 1;
				padding: 6px 3px;
			}
			#q {
				flex: 1;
				width: 90px;
			}
			.tools > .grow {
				display: none;
			}
			.row {
				gap: 6px;
				padding: 10px 6px;
			}
			.row .owner,
			header small {
				display: none;
			}
			.grid {
				gap: 7px;
			}
			.lane {
				padding: 6px;
			}
			.card p {
				display: none;
			}
			.card b {
				font-size: 13px;
			}
			progress {
				width: 70px;
			}
			.event {
				gap: 6px;
				padding: 12px 0;
			}
			.card .flex {
				flex-wrap: wrap;
				gap: 4px;
			}
			.card .meta {
				font-size: 10px;
			}
		}
		@media (max-width: 350px) {
			.grid {
				grid-template-columns: 1fr;
			}
			.lane {
				min-height: 90px;
			}
		}
		#checks label {
			margin: 6px 0;
			overflow-wrap: anywhere;
		}
		#checks input {
			width: auto;
			accent-color: var(--semantic-color-text-positive);
		}
		#preview {
			overflow-wrap: anywhere;
		}
		.tag {
			min-width: 0;
			overflow-wrap: anywhere;
		}
		.steps {
			padding: 16px 22px 20px;
			background: var(--semantic-color-background-surface);
			border: 1px solid var(--semantic-color-border-secondary);
			border-radius: 16px;
			color: var(--semantic-color-text-primary);
		}
		.treehead {
			display: flex;
			align-items: center;
			gap: 8px;
			margin-bottom: 6px;
		}
		.treehead b {
			font-size: 14px;
		}
		.treehead button,
		.fold {
			font-size: 12px;
			border: 0;
			padding: 4px;
			color: var(--semantic-color-text-secondary);
		}
		.treehead button:hover,
		.fold:hover {
			color: var(--semantic-color-text-link);
		}
		.bar {
			height: 7px;
			display: flex;
			overflow: hidden;
			border-radius: 6px;
			background: var(--semantic-color-background-fill-secondary);
			margin-bottom: 14px;
		}
		.bar i {
			background: var(--c);
		}
		.bar .todo {
			background: var(--semantic-color-background-fill-secondary);
		}
		.bar .doing {
			background: var(--semantic-color-background-fill-primary);
		}
		.branch {
			position: relative;
		}
		.branch:not(:last-child):before {
			content: "";
			position: absolute;
			left: 7px;
			top: 17px;
			width: 2px;
			height: 100%;
			background: var(--semantic-color-border-secondary);
		}
		.branch .step:before {
			display: none;
		}
		.branch .step {
			display: flex;
			align-items: start;
			gap: 6px;
			font-size: 15px;
		}
		.ratio {
			font-size: 12px;
			color: var(--semantic-color-text-secondary);
			font-variant-numeric: tabular-nums;
		}
		.fold {
			position: absolute;
			top: 2px;
			right: 0;
			width: 28px;
			height: 30px;
			font-size: 16px;
		}
		.nested .step {
			padding-right: 32px;
		}
		.leaf {
			display: flex;
			align-items: baseline;
			text-align: left;
			width: calc(100% - 30px);
			margin-left: 30px;
			gap: 9px;
			color: var(--semantic-color-text-secondary);
			border: 0;
			border-radius: 0;
			padding: 4px 0 4px 11px;
			border-left: 1px solid var(--semantic-color-border-secondary);
			overflow-wrap: anywhere;
		}
		.leaf:hover {
			color: var(--semantic-color-text-link);
		}
		.leaf:last-child {
			margin-bottom: 6px;
		}
		.leaf span {
			font-weight: bold;
		}
		@media (max-width: 480px) {
			.steps {
				padding: 10px 12px;
			}
			.branch .step {
				font-size: 14px;
				padding-left: 23px;
			}
		}
		.step {
			display: block;
			position: relative;
			width: 100%;
			text-align: left;
			line-height: 24px;
			font-size: 16px;
			padding: 5px 0 5px 29px;
			border: 0;
			overflow-wrap: anywhere;
		}
		.step:hover {
			color: var(--semantic-color-text-link);
		}
		.step:not(:last-child):before {
			content: "";
			position: absolute;
			left: 7px;
			top: 17px;
			width: 2px;
			height: 100%;
			background: var(--semantic-color-border-secondary);
		}
		.step:after {
			content: "";
			position: absolute;
			top: 10px;
			left: 1px;
			box-sizing: border-box;
			width: 14px;
			height: 14px;
			border-radius: 50%;
			background: var(--semantic-color-background-surface);
			border: 2px solid var(--semantic-color-border-primary);
		}
		.step.done:after {
			background: var(--semantic-color-text-positive);
			border: none;
		}
		.step.doing:after {
			background: var(--semantic-color-background-fill-primary);
			border: none;
		}
		.step.wait:after {
			background: var(--c);
			border: none;
		}
		body:has(.steps) #progress progress {
			display: none;
		}
		#alerts:not(:empty),
		#thread {
			border: 1px solid var(--semantic-color-border-edge);
			border-radius: 10px;
			padding: 10px;
			margin: 10px 0;
			background: var(--semantic-color-background-surface);
		}
		#alerts button {
			font-size: 12px;
			text-align: left;
			overflow-wrap: anywhere;
			border: none;
			color: var(--c);
		}
		#thread p {
			white-space: pre-wrap;
			overflow-wrap: anywhere;
		}
		#thread .flex,
		footer {
			flex-wrap: wrap;
		}
		#thread textarea {
			background: var(--semantic-color-background-canvas);
		}
		#thread button,
		footer select {
			font-size: 12px;
			padding: 5px 8px;
		}
		#pause {
			color: var(--semantic-color-text-link);
		}
		#thread[hidden],
		#pause[hidden] {
			display: none;
		}
		.hold {
			color: var(--semantic-color-text-on-secondary-fill-warning);
			font-size: 12px;
		}
		.branch .step.paused:after,
		.bar .paused {
			background: var(--semantic-color-text-secondary);
		}
		.step .grow {
			overflow-wrap: anywhere;
		}
		#comments {
			max-height: 165px;
			overflow: auto;
		}
		.bar .blocked {
			background: var(--semantic-color-text-negative);
		}
		.bar .doing {
			background: var(--semantic-color-background-fill-primary);
		}
	</style>
	<header>
		<span class="logo"><i></i><i></i><i></i></span>
		<h1>Tasks</h1>
		<small> / 本次会话</small>
		<div class="grow"></div>
		<button class="primary" id="add">＋ 新任务</button>
	</header>
	<div id="progress"></div>
	<div class="tools">
		<nav>
			<button data-view="board">▥ Kanban</button><button data-view="list">☰ List</button
			><button data-view="timeline">◷ Timeline</button>
		</nav>
		<div class="grow"></div>
		<input type="search" id="q" placeholder="搜索任务…" aria-label="搜索任务" /><select
			id="filter"
			aria-label="筛选"
		></select>
	</div>
	<div id="alerts" role="status"></div>
	<main id="main"></main>
	<footer>
		<span id="summary"></span
		><select id="interval" aria-label="进行中任务未更新提醒" title="看板打开时检查进行中的任务 · 设置在本次会话共享">
			<option value="0">不提醒</option>
			<option value="15">15 分钟未更新提醒</option>
			<option value="30">30 分钟未更新提醒</option>
			<option value="60">1 小时未更新提醒</option>
		</select>
		<div class="grow"></div>
		<span id="sync">连接中…</span>
	</footer>
	<aside hidden id="panel">
		<form id="edit" role="dialog" aria-modal="true" aria-label="任务详情">
			<div class="flex">
				<b class="grow" id="number"></b><button type="button" id="close" aria-label="关闭">✕</button>
			</div>
			<label>任务名称<input id="title" required maxlength="120" /></label>
			<div class="flex">
				<label class="grow">状态<select id="status"></select></label
				><label class="grow">执行者<input id="owner" maxlength="40" placeholder="未分配" /></label>
			</div>
			<div class="flex">
				<label class="grow"
					>任务权重 · 1–100<input id="weight" type="number" min="1" max="100" step="1" required /></label
				><button type="button" id="pause"></button>
			</div>
			<small id="pausehint"></small>
			<label
				>优先级<select id="priority">
					<option value="normal">普通</option>
					<option value="high">高优先</option>
					<option value="low">低优先</option>
				</select></label
			>
			<label>阻塞原因 · 清空后解除<input id="block" maxlength="180" placeholder="例如：等待用户确认" /></label>
			<label>说明<textarea rows="3" id="note" maxlength="1500"></textarea></label>
			<label
				>子任务 · 每行一项，已完成的以 [x] 开头<textarea
					id="subs"
					rows="3"
					maxlength="2000"
					placeholder="[x] 已完成的步骤&#10;下一步"
				></textarea>
			</label>
			<div id="checks"></div>
			<label
				>交付证据 · 每行一项，手动记录<textarea
					id="proof"
					rows="3"
					maxlength="3000"
					placeholder="文件路径 +42 -7，或可核对的结果"
				></textarea>
			</label>
			<div id="preview" class="chips"></div>
			<section id="thread" hidden>
				<b>任务讨论</b>
				<div id="comments"></div>
				<textarea id="comment" maxlength="1500" rows="2" aria-label="讨论内容" placeholder="反馈或问题…"></textarea>
				<div class="flex">
					<button type="button" id="post">仅留言</button
					><button type="button" id="send">留言并发送给 Agent</button>
				</div>
				<small id="delivery" role="status"></small>
			</section>
			<div id="history"></div>
			<div class="actions">
				<div id="error" role="alert"></div>
				<div class="flex">
					<button type="button" id="archive">归档</button>
					<div class="grow"></div>
					<button type="button" id="cancel">取消</button><button class="primary" id="save">保存</button>
				</div>
			</div>
		</form>
	</aside>
	<div id="msg" role="status"></div>
	<script>
		const $ = (s) => document.querySelector(s),
			esc = (s) =>
				String(s ?? "")
					.replaceAll("&", "&amp;")
					.replaceAll("<", "&lt;")
					.replaceAll(">", "&gt;")
					.replaceAll('"', "&quot;");
		const labels = { todo: "待办", doing: "进行中", wait: "等你", done: "已完成" },
			dots = { todo: "○", doing: "◉", wait: "◇", done: "✓" };
		const cols = Object.keys(labels),
			kinds = {
				import: "导入",
				create: "创建",
				move: "状态",
				edit: "编辑",
				order: "排序",
				archive: "归档",
				restore: "恢复",
				comment: "讨论",
				pause: "暂停",
				resume: "继续",
			};
		const options = (obj) =>
			Object.entries(obj)
				.map(([k, v]) => '<option value="' + k + '">' + v + "</option>")
				.join("");
		const input = (id) => $("#" + id),
			panel = $("#panel"),
			main = $("#main"),
			filter = $("#filter"),
			q = $("#q");
		let view = "board",
			state = {},
			editing = null,
			original,
			drag,
			timer;
		const cards = () => state.cards || {},
			events = () => Object.values(state.events || {}).sort((a, b) => b.time - a.time);
		const tasks = () => Object.values(cards()).sort((a, b) => a.order - b.order || a.num - b.num);
		const num = (t) => "#" + String(t.num).padStart(2, "0");
		const date = (t) => new Date(t).toLocaleDateString("zh-CN", { month: "short", day: "numeric", year: "numeric" });
		const time = (t) =>
			new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
		const uid = () => Array.from(crypto.getRandomValues(new Uint32Array(3))).join("-");
		function toast(s) {
			$("#msg").textContent = s;
			clearTimeout(timer);
			timer = setTimeout(() => ($("#msg").textContent = ""), 3000);
		}
		function duration(t) {
			const s = Math.floor(((t.elapsed || 0) + (t.start ? Math.max(0, Date.now() - t.start) : 0)) / 1000);
			return t.start || s ? "◷ " + Math.floor(s / 60) + "m " + (s % 60) + "s" : "";
		}
		function chips(lines) {
			return lines
				.map((l) => {
					const m = /^(.+)\s+\+(\d+)\s+[-−](\d+)$/.exec(l);
					return m
						? '<span class="tag">' +
								esc(m[1]) +
								' <b class="green">+' +
								m[2] +
								'</b> <b class="red">−' +
								m[3] +
								"</b></span>"
						: '<span class="tag green">✓ ' + esc(l) + "</span>";
				})
				.join("");
		}
		const lines = (v) =>
			v
				.split("\n")
				.map((x) => x.trim())
				.filter(Boolean);
		const completed = (s) => /^\[x\]/i.test(s);
		function item(t, compact) {
			const count = t.subs.length
				? '<span class="tag">☑ ' + t.subs.filter(completed).length + "/" + t.subs.length + "</span>"
				: "";
			const owner = '<small class="owner">' + esc(t.owner || "未分配") + "</small>",
				code = '<span class="meta">' + num(t) + "</span>";
			const clock = '<span class="meta" data-clock="' + esc(t.id) + '">' + duration(t) + "</span>";
			const title = '<b class="grow">' + badge(t) + esc(t.title) + "</b>";
			const attr = ' data-id="' + esc(t.id) + '" class="' + t.col + " ";
			if (compact)
				return (
					"<button" +
					attr +
					'row"><span class="dot">' +
					dots[t.col] +
					"</span>" +
					code +
					title +
					count +
					owner +
					clock +
					"</button>"
				);
			return (
				'<button draggable="true"' +
				attr +
				'card"><div class="flex">' +
				code +
				'<span class="grow"></span>' +
				clock +
				"</div>" +
				title +
				'<p class="mut">' +
				esc(t.note) +
				'</p><div class="chips">' +
				count +
				chips(t.evidence.slice(0, 1)) +
				(t.evidence.length > 1 ? " +" + (t.evidence.length - 1) : "") +
				"</div>" +
				owner +
				"</button>"
			);
		}
		const folded = new Set();
		const weight = (t) => t.weight ?? 1;
		function badge(t) {
			return (
				(t.block ? '<span class="red">阻塞 </span>' : "") +
				(t.priority === "high"
					? '<span class="hold">高优先 </span>'
					: t.priority === "low"
						? "<small>低优先 </small>"
						: "") +
				(t.paused ? '<span class="hold">Ⅱ 暂停 </span>' : "") +
				(weight(t) !== 1 ? "<small>×" + esc(weight(t)) + " </small>" : "")
			);
		}
		function alerts() {
			const minutes = state.interval ?? 30;
			$("#interval").value = String(minutes);
			$("#alerts").innerHTML = minutes
				? tasks()
						.filter(
							(t) =>
								t.col === "doing" &&
								!t.block &&
								!t.paused &&
								!t.archived &&
								Date.now() - t.updatedAt >= minutes * 60000,
						)
						.map(
							(t) =>
								'<button class="wait" data-alert="' +
								esc(t.id) +
								'">◷ ' +
								num(t) +
								" " +
								esc(t.title) +
								" · 已有 " +
								Math.floor((Date.now() - t.updatedAt) / 60000) +
								" 分钟未更新，查看任务 →</button>",
						)
						.join("")
				: "";
		}
		$("#alerts").onclick = (e) => {
			if (e.target.dataset.alert) openTask(e.target.dataset.alert);
		};
		$("#interval").onchange = async () => {
			const m = Number($("#interval").value);
			try {
				await pi.state.change((d) => {
					d.interval = m;
				});
			} catch {
				alerts();
				toast("提醒设置未保存");
			}
		};
		setInterval(alerts, 30000);
		const drafts = new Map();
		function comments() {
			if (!editing) return;
			const list = events()
				.filter((e) => e.kind === "comment" && e.id === editing)
				.reverse();
			$("#comments").innerHTML =
				list
					.map(
						(e) =>
							"<p><small>" +
							esc(e.actor) +
							" · " +
							date(e.time) +
							" " +
							time(e.time) +
							"</small><br>" +
							esc(e.text) +
							"</p>",
					)
					.join("") || "<small>还没有留言</small>";
			$("#comments").scrollTop = $("#comments").scrollHeight;
		}
		$("#comment").oninput = () => drafts.set(editing, $("#comment").value);
		async function post(send) {
			const id = editing,
				t = cards()[id],
				text = $("#comment").value.trim();
			if (!t || !text) {
				$("#delivery").textContent = "请先填写讨论内容。";
				return;
			}
			const entry = {
				id,
				time: Date.now(),
				actor: pi.presence?.me?.name || "用户",
				kind: "comment",
				text,
				col: t.col,
				title: t.title,
			};
			$("#post").disabled = $("#send").disabled = true;
			let saved = false;
			try {
				await pi.state.change((d) => {
					d.events[uid()] = entry;
				});
				saved = true;
				if (drafts.get(id)?.trim() === text) drafts.delete(id);
				if (editing === id && $("#comment").value.trim() === text) $("#comment").value = "";
				if (send) await pi.send({ taskId: id, task: num(t), title: t.title, feedback: text });
				toast(send ? "留言已发送给 Agent" : "已保存到任务讨论");
				if (editing === id) $("#delivery").textContent = send ? "已发送给 Agent" : "仅保存在看板中";
			} catch {
				toast(saved ? "已保存留言，但未能发送给 Agent" : "留言未保存");
			} finally {
				$("#post").disabled = $("#send").disabled = false;
			}
		}
		$("#post").onclick = () => post(false);
		$("#send").onclick = () => post(true);
		$("#pause").onclick = () => {
			if (stale() || !original) return;
			if (
				input("priority").value !== (original.priority || "normal") ||
				input("block").value !== (original.block || "") ||
				input("title").value !== original.title ||
				input("note").value !== original.note ||
				input("owner").value !== original.owner ||
				Number(input("weight").value) !== weight(original) ||
				input("status").value !== original.col ||
				input("proof").value !== original.evidence.join("\n") ||
				input("subs").value !== original.subs.join("\n")
			) {
				$("#error").textContent = "请先保存编辑，再切换计时状态。";
				return;
			}
			const paused = !original.paused;
			commit({ ...original, paused }, paused ? "pause" : "resume", paused ? "暂停任务计时" : "继续任务计时");
		};
		function tree(steps, all) {
			const parts = { done: 0, doing: 0, wait: 0, todo: 0 };
			function fraction(t) {
				return t.col === "done"
					? 1
					: t.subs.length
						? Math.min(0.999, t.subs.filter(completed).length / t.subs.length)
						: 0;
			}
			const pct = (x) => (x === 1 ? 100 : Math.min(99.9, Math.round(x * 1000) / 10));
			const total = all.reduce((s, t) => s + weight(t), 0);
			parts.paused = 0;
			parts.blocked = 0;
			for (const t of all) {
				const p = fraction(t),
					w = weight(t);
				parts.done += w * p;
				parts[t.block ? "blocked" : t.paused ? "paused" : t.col] += w * (1 - p);
			}
			const percent = pct(parts.done / total);
			const bar = Object.entries(parts)
				.map(
					([c, x]) =>
						'<i class="' +
						c +
						'" style="width:' +
						(100 * x) / total +
						'%" title="' +
						(c === "blocked" ? "阻塞" : labels[c] || "已暂停") +
						" " +
						pct(x / total) +
						'%"></i>',
				)
				.join("");
			const parents = steps.filter((t) => t.subs.length),
				open = parents.some((t) => !folded.has(t.id));
			const rows = steps
				.map((t) => {
					const nested = t.subs.length > 0,
						expanded = !folded.has(t.id),
						id = esc(t.id);
					const fold = nested
						? '<button class="fold" data-fold="' +
							id +
							'" aria-expanded="' +
							expanded +
							'" aria-label="切换子任务：' +
							esc(t.title) +
							'">' +
							(expanded ? "⌄" : "›") +
							"</button>"
						: "";
					const children = expanded
						? t.subs
								.map(
									(s) =>
										'<button class="leaf" data-id="' +
										id +
										'"><span class="' +
										(completed(s) ? "green" : "") +
										'">' +
										(completed(s) ? "✓" : "○") +
										"</span>" +
										esc(s.replace(/^\[x\]\s*/i, "")) +
										"</button>",
								)
								.join("")
						: "";
					return (
						'<div class="branch ' +
						(nested ? "nested" : "") +
						'"><button class="step ' +
						t.col +
						(t.paused ? " paused" : "") +
						'" data-id="' +
						id +
						'" title="' +
						labels[t.col] +
						'" aria-label="' +
						labels[t.col] +
						"：" +
						esc(t.title) +
						'"><span class="grow">' +
						badge(t) +
						esc(t.title) +
						'</span><span class="ratio">' +
						pct(fraction(t)) +
						"%</span></button>" +
						fold +
						children +
						"</div>"
					);
				})
				.join("");
			return (
				'<div class="steps"><div class="treehead"><b>任务树</b><output id="overall" class="grow" title="顶层任务按权重分配，子任务均分父项权重">' +
				percent +
				"%</output>" +
				(parents.length
					? '<button data-bulk="' +
						(open ? "fold" : "expand") +
						'">' +
						(open ? "全部折叠" : "全部展开") +
						"</button>"
					: "") +
				'</div><div class="bar" role="progressbar" aria-label="整体进度" aria-valuenow="' +
				percent +
				'">' +
				bar +
				"</div>" +
				rows +
				"</div>"
			);
		}
		main.addEventListener("click", (e) => {
			const b = e.target.closest("[data-fold],[data-bulk]");
			if (!b) return;
			if (b.dataset.bulk) {
				for (const el of main.querySelectorAll("[data-fold]"))
					b.dataset.bulk === "fold" ? folded.add(el.dataset.fold) : folded.delete(el.dataset.fold);
			} else {
				const id = b.dataset.fold;
				folded.has(id) ? folded.delete(id) : folded.add(id);
			}
			render();
		});
		function switchView(v) {
			view = v;
			document.querySelectorAll("nav button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.view === v));
			filter.innerHTML = options(
				v === "timeline"
					? { steps: "任务树", all: "全部事件", ...kinds }
					: { all: "全部任务", open: "未完成", ...labels, archived: "已归档" },
			);
			render();
		}
		function render() {
			alerts();
			comments();
			const all = tasks().filter((t) => !t.archived),
				done = all.filter((t) => t.col === "done").length;
			$("#progress").innerHTML =
				'<progress value="' +
				done +
				'" max="' +
				(all.length || 1) +
				'"></progress><small>' +
				done +
				" / " +
				all.length +
				' 已完成</small><span class="grow"></span><span class="wait" style="color:var(--c)">◇ ' +
				all.filter((t) => t.col === "wait").length +
				" 等你</span>";
			const f = filter.value,
				search = q.value.toLowerCase().trim(),
				matches = (t) => [t.title, t.note, t.owner, num(t), ...t.subs].join(" ").toLowerCase().includes(search);
			const show = tasks().filter(
				(t) =>
					matches(t) &&
					(f === "archived"
						? t.archived
						: !t.archived && (f === "all" || t.col === f || (f === "open" && t.col !== "done"))),
			);
			let html = "",
				n = 0;
			if (view === "timeline" && f === "steps") {
				const steps = all.filter(matches).sort((a, b) => a.num - b.num);
				n = steps.length;
				if (n) html = tree(steps, all);
			} else if (view === "timeline") {
				let day = "";
				for (const e of events()) {
					const t = cards()[e.id];
					if (
						!t ||
						(f !== "all" && f !== e.kind) ||
						(!matches(t) && !(e.title + " " + e.text).toLowerCase().includes(search))
					)
						continue;
					if (day !== date(e.time)) {
						day = date(e.time);
						html += '<div class="group">' + day + "</div>";
					}
					html +=
						'<button class="event ' +
						e.col +
						'" data-id="' +
						esc(e.id) +
						'"><time class="meta">' +
						time(e.time) +
						'</time><span class="dot">' +
						dots[e.col] +
						'</span><div class="grow"><b>' +
						esc(e.title) +
						"</b><small>" +
						esc(e.text) +
						" · " +
						esc(e.actor) +
						'</small></div><span class="meta">' +
						num(t) +
						"</span></button>";
					n++;
				}
			} else {
				for (const c of cols) {
					const group = show.filter((t) => t.col === c);
					if (
						!group.length &&
						(view === "list" || (cols.includes(f) && c !== f) || (f === "open" && c === "done"))
					)
						continue;
					const head =
						'<span class="dot">' + dots[c] + "</span> " + labels[c] + " <span>" + group.length + "</span>";
					const rows = group.map((t) => item(t, view === "list")).join("");
					html +=
						view === "list"
							? '<div class="group ' + c + '">' + head + "</div>" + rows
							: '<section class="lane ' +
								c +
								'" data-lane="' +
								c +
								'"><h3 class="flex">' +
								head +
								"</h3>" +
								(rows || '<div class="empty">拖到这里</div>') +
								"</section>";
				}
			}
			main.className = view === "board" ? "grid" : "";
			main.innerHTML = html || '<div class="empty">没有匹配的记录</div>';
			$("#summary").textContent =
				view === "timeline" && f === "steps"
					? "完成 · 进行中 · 等你 · 空心：待办"
					: view === "timeline"
						? n + " 条事件 · 从导入时开始记录"
						: show.length +
							" 项任务 · " +
							all.filter((t) => t.col === "doing" && !t.block && !t.paused).length +
							" 进行中";
		}
		function openTask(id, target) {
			const t = cards()[id] || { title: "", owner: "", note: "", col: "todo", subs: [], evidence: [] };
			editing = id;
			original = cards()[id];
			$("#weight").value = weight(t);
			$("#priority").value = t.priority || "normal";
			$("#block").value = t.block || "";
			$("#pause").hidden = !id || t.col !== "doing" || !!t.archived || !!t.block;
			$("#pause").textContent = t.paused ? "继续任务" : "暂停任务";
			$("#pausehint").textContent = $("#pause").hidden
				? "子任务均分父任务权重。"
				: "仅切换看板状态与计时，不控制 Agent 进程。";
			$("#thread").hidden = !id;
			$("#comment").value = drafts.get(id) || "";
			$("#delivery").textContent = "";
			comments();
			$("#number").textContent = id ? num(t) + "  /  任务详情" : "新任务";
			for (const k of ["title", "owner", "note"]) input(k).value = t[k];
			$("#status").value = target || t.col;
			$("#subs").value = t.subs.join("\n");
			checks();
			$("#proof").value = t.evidence.join("\n");
			preview();
			$("#error").textContent = "";
			$("#archive").hidden = !id;
			$("#archive").textContent = t.archived ? "恢复" : "归档";
			$("#save").disabled = !!t.archived;
			$("#history").innerHTML = id
				? "<b>活动记录</b>" +
					events()
						.filter((e) => e.id === id && e.kind !== "comment")
						.map(
							(e) =>
								"<p><small>" +
								date(e.time) +
								" " +
								time(e.time) +
								" · " +
								esc(e.actor) +
								"</small><br>" +
								esc(e.text) +
								"</p>",
						)
						.join("")
				: "";
			panel.hidden = false;
			$("#title").focus();
		}
		function checks() {
			$("#checks").innerHTML = lines($("#subs").value)
				.map(
					(x) =>
						'<label class="flex"><input type="checkbox" ' +
						(completed(x) ? "checked" : "") +
						">" +
						esc(x.replace(/^\[x\]\s*/i, "")) +
						"</label>",
				)
				.join("");
		}
		$("#subs").oninput = checks;
		$("#checks").onchange = () => {
			$("#subs").value = [...document.querySelectorAll("#checks input")]
				.map((el) => (el.checked ? "[x] " : "") + el.parentElement.textContent)
				.join("\n");
		};
		function preview() {
			$("#preview").innerHTML = chips(lines($("#proof").value));
		}
		$("#proof").oninput = preview;
		function closePanel() {
			panel.hidden = true;
			editing = null;
		}
		$("#cancel").onclick = $("#close").onclick = closePanel;
		document.onkeydown = (e) => {
			if (e.key === "Escape") closePanel();
		};
		$("#status").innerHTML = options(labels);
		$("#add").onclick = () => openTask(null);
		main.onclick = (e) => {
			const row = e.target.closest("[data-id]");
			if (row) openTask(row.dataset.id);
		};
		q.oninput = filter.onchange = render;
		document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => switchView(b.dataset.view)));
		function nextOrder(col) {
			return (
				Math.max(
					0,
					...tasks()
						.filter((t) => t.col === col)
						.map((t) => t.order),
				) + 10
			);
		}
		async function commit(t, kind, text) {
			const now = Date.now(),
				prev = cards()[t.id];
			if (t.col === "done" && !t.archived && (t.block || t.subs.some((s) => !completed(s)))) {
				if (panel.hidden) openTask(t.id, "done");
				$("#error").textContent = "请先解除阻塞并完成全部子任务。";
				return;
			}
			if (t.col === "done" && !t.archived && !t.evidence.length) {
				if (panel.hidden) openTask(t.id, "done");
				$("#error").textContent = "完成前请填写交付证据。";
				$("#proof").focus();
				return;
			}
			if (prev?.start) t.elapsed = (prev.elapsed || 0) + Math.max(0, now - prev.start);
			if (t.col !== "doing" || t.archived || t.block) delete t.paused;
			t.start = t.col === "doing" && !t.archived && !t.block && !t.paused ? now : null;
			t.updatedAt = now;
			const ev = {
				id: t.id,
				time: now,
				actor: globalThis.pi.presence?.me?.name || "用户",
				kind,
				text,
				col: t.col,
				title: t.title,
			};
			try {
				await pi.state.change((d) => {
					d.cards[t.id] = t;
					d.events[uid()] = ev;
				});
				closePanel();
				if (kind === "create") {
					q.value = "";
					filter.value = "all";
					render();
				}
				toast(text);
			} catch {
				toast("保存失败，请检查连接后重试");
			}
		}
		function stale() {
			if (editing && JSON.stringify(cards()[editing]) !== JSON.stringify(original)) {
				$("#error").textContent = "任务已在别处更新，请重新打开。";
				return true;
			}
		}
		$("#edit").onsubmit = (e) => {
			e.preventDefault();
			if (stale()) return;
			const col = $("#status").value,
				old = original;
			const t = {
				...old,
				priority: $("#priority").value,
				block: $("#block").value.trim(),
				weight: Number($("#weight").value),
				id: editing || uid(),
				num: old?.num ?? Math.max(0, ...tasks().map((x) => x.num)) + 1,
				col,
				order: old?.col === col ? old.order : nextOrder(col),
				evidence: lines($("#proof").value),
				subs: lines($("#subs").value),
			};
			for (const k of ["title", "owner", "note"]) t[k] = input(k).value.trim();
			if (!t.title) {
				$("#error").textContent = "请填写标题";
				return;
			}
			const moved = old && old.col !== col;
			const fields = {
				priority: "优先级",
				block: "阻塞原因",
				weight: "权重",
				title: "标题",
				owner: "执行者",
				note: "说明",
				evidence: "证据",
				subs: "子任务",
			};
			const changed = Object.keys(fields)
				.filter(
					(k) =>
						JSON.stringify(t[k]) !==
						JSON.stringify(
							k === "weight"
								? (old?.weight ?? 1)
								: k === "priority"
									? (old?.priority ?? "normal")
									: k === "block"
										? (old?.block ?? "")
										: old?.[k],
						),
				)
				.map((k) => fields[k]);
			if (old && !moved && !changed.length) {
				closePanel();
				return;
			}
			commit(
				t,
				!old ? "create" : moved ? "move" : "edit",
				!old
					? "创建任务 · " + labels[col]
					: [moved ? labels[old.col] + " → " + labels[col] : "", changed.length ? "更新" + changed.join("、") : ""]
							.filter(Boolean)
							.join(" · "),
			);
		};
		$("#archive").onclick = () => {
			if (!stale())
				commit(
					{ ...original, archived: !original.archived },
					original.archived ? "restore" : "archive",
					original.archived ? "恢复任务" : "归档任务",
				);
		};
		main.ondragstart = (e) => {
			drag = e.target.closest(".card")?.dataset.id;
			if (drag) e.dataTransfer.setData("text/plain", drag);
		};
		function clear() {
			document.querySelectorAll(".over").forEach((x) => x.classList.remove("over"));
		}
		main.ondragover = (e) => {
			const lane = e.target.closest(".lane");
			if (drag && lane) {
				e.preventDefault();
				clear();
				lane.classList.add("over");
			}
		};
		main.ondragend = () => {
			drag = null;
			clear();
		};
		main.ondrop = (e) => {
			e.preventDefault();
			clear();
			const lane = e.target.closest(".lane"),
				t = cards()[drag];
			drag = null;
			if (!lane || !t || t.archived) return;
			const col = lane.dataset.lane;
			const others = [...lane.querySelectorAll(".card")].filter((x) => x.dataset.id !== t.id);
			const idx = others.findIndex((x) => {
				const r = x.getBoundingClientRect();
				return e.clientY < r.top + r.height / 2;
			});
			const at = idx < 0 ? others.length : idx;
			const a = cards()[others[at - 1]?.dataset.id]?.order,
				b = cards()[others[at]?.dataset.id]?.order;
			const order = a == null ? (b ?? 20) - 10 : b == null ? a + 10 : (a + b) / 2;
			if (t.col === col && order === t.order) return;
			commit(
				{ ...t, col, order },
				t.col === col ? "order" : "move",
				t.col === col ? "调整顺序" : labels[t.col] + " → " + labels[col],
			);
		};
		$("#add").disabled = true;
		switchView("timeline");
		pi.state.watch((s, info) => {
			state = s;
			render();
			$("#sync").textContent = info.pending ? "同步中…" : "✓ 已同步";
			$("#add").disabled = !s.cards || !s.events;
		});
		setInterval(
			() =>
				document.querySelectorAll("[data-clock]").forEach((el) => {
					const t = cards()[el.dataset.clock];
					if (t) el.textContent = duration(t);
				}),
			1000,
		);
	</script>
</html>
```

# Implementation Plan

**Goal:** Quote only the selected text from one assistant answer in its own composer.

**Inputs:** Julian's two screenshots: keep the whole-answer Quote action and add a floating action below the selection.

**Assumptions:** Support completed answers in writable conversations. Exclude selections across answers, user messages, tools, and editors. Do not send a message.

**Architecture:** Use a page plugin. Match the browser range to one answer and one mounted composer in the same pane. Use the native text quote if accessible. Otherwise insert equivalent Markdown with the public composer part and restore focus.

**Tech Stack:** Pi Roam, React, TypeScript, Selection and Range, Bun, mise, Chromium.

## File Map

- Create `roam/quote-selection/plugin.json` and `roam/quote-selection/plugin.ts` for `myroam.quote-selection`. The root `package.json` already includes `roam/*`.
- Create `roam/quote-selection/web.tsx` for page registration, range ownership, UI, and insertion. Use `roam/quote-selection/messages.ts` for labels. Add `roam/quote-selection/quote.module.css` only for layout the kit cannot supply.
- Create `roam/quote-selection/README.md` for use and limits.
- Test the page in `test/pages/quote-selection.test.tsx`. Follow `test/pages/ext-status-footer.test.tsx` and `test/pages/server-minimal.ts`. Put any separate logic tests in `roam/quote-selection/test/`.

## Seams

- **Composer:** `ComposerButtonProps.insert` and `focus` affect only the owning draft. `ComposerHandle.quote({ kind: "text", markdown })` is preferable if the host exposes the handle.
- **Answer:** `AnswerFoot` supplies `BuiltIn` and a zero-argument whole-answer action, not an arbitrary text callback. Preserve the built-in controls.
- **Selection:** Browser selection and button activation determine visibility and quoted content.

## Tasks

Use the TDD skill. For each case below, run `mise run test:roam:page` before and after the minimal change. Confirm the named assertion fails first and passes next. A loader failure does not count. Use real page components and browser ranges.

### 1. Prove pane ownership first

**Seam:** Composer. **Files:** plugin manifest, plugin entry, page, messages, and page test above.

- [ ] Check `node_modules/@earendil-works/pi-roam/docs/ui-extension-points.md` and `plugins/transcript/contract.web.ts` under that package. A replacement for `Transcript` does not automatically receive the original view. Do not assume it can wrap that view.
- [ ] Red: show two panes with distinct drafts. Focus B, select a phrase in A, then activate the expected button. Initially the action is absent. Assert only A receives one quoted phrase at its caret, retains its draft, and gains focus.
- [ ] Green: register a composer part as in `roam/ext-status/web.tsx`. Scope the range and composer to the same mounted pane. If needed use an `AnswerFoot` marker beside `<BuiltIn {...props} />` to identify the matching answer. Verify against real host markup. Never route by last focus, global first match, or generated CSS names. If ownership cannot be proved, stop and report the missing hook before expanding scope.

### 2. Restrict and position the action

**Seam:** Answer and selection. **Files:** page, messages, optional CSS module, page test.

- [ ] Red: verify invalid selections never expose the action. Test whitespace, cross-answer ranges, an input, and a read-only pane separately. Verify the original Quote still quotes the full answer.
- [ ] Green: enforce the scope above. Place one localized button (Chinese: 引用文本) below the range, above if necessary. Keep it on screen. Follow `roam/AGENTS.md` for kit controls and tokens.
- [ ] Red then green: verify dismissal on collapse, Escape, and pane change. On scroll or resize, reposition or hide. Remove listeners on unmount. Revalidate the range before insertion and avoid losing it on pointer down.

### 3. Preserve selected content

**Seam:** Selection and composer. **Files:** page and page test.

- [ ] Red then green, one case at a time: reverse selection, two paragraphs with an empty line, inline code, and part of a code block. Check exact text, no neighboring content, and no duplicate quote prefix. Preserve code fences where reliable. Fall back to visible text rather than adding unselected code.
- [ ] For the insert path, match the installed transcript's blockquote formatting, including a fresh paragraph after the quote. For native text quotes pass unquoted Markdown. Clear the selection after successful activation.

## Final Validation

- Run `mise run test:roam`, `mise run test:roam:page`, and `mise run check`. Expect all checks to pass. Separate unrelated failures from regressions.
- Check desktop and phone widths in light and dark themes. Check two real panes and the original Quote. Report any unverified case.

## Failure Behavior and Privacy

Hide the action for stale, detached, or ambiguous selections. Never fall back to the whole answer. Keep selected text local and transient. Do not log it, use the clipboard, or render selected HTML.

## Rollout and Risks

Document any dependency on host DOM structure in the README. Check the page test after host updates. Commit only relevant files locally. Do not patch the host, install globally, restart, or push. Return the commit, checks, and limitations to the requesting session.

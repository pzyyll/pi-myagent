# Quote Selection

`myroam.quote-selection` adds a small floating **Quote text** action under a selected passage of a finished assistant answer.
In Chinese the action reads **引用文本**. One press quotes only that selection into the composer of the same mounted
pane, leaves the existing draft text in place, and returns focus to the composer. The original whole-answer Quote action
under each answer stays unchanged.

## What it does

- Replaces the transcript's `AnswerFoot` token only to render the built-in foot with a hidden answer marker beside it.
  Its props and built-in Copy/Quote controls are passed through unchanged.
- Contributes a `footer` composer part. It renders only a hidden marker in a session composer and hosts the floating
  action while the composer is in a writable conversation.
- Watches the browser selection. It shows the action only when both ends of the selection are inside the Markdown of
  one finished assistant answer (`data-transcript-answer="final"`) and that answer and the composer marker belong to
  the same mounted pane. It hides the action for whitespace-only selections, cross-answer selections, editable fields,
  answers without a mounted AnswerFoot, ambiguous panes, and panes without a composer (read-only readers).
- Hides the action during a drag. On release, it centers a button styled like the Quote tooltip below the moving
  end of the selection. It moves the button above that point if there is no room below and keeps it
  inside the viewport. Resize and scroll reposition or hide it; collapsing the selection, Escape, a pointer press
  elsewhere, or unmount clears or dismisses it. Listeners are removed on unmount.
- Revalidates the saved range before insertion. It keeps the selection on pointer down, clears it after the insert and
  focuses the owning composer. It never sends a message.
- Reconstructs selected Markdown from the rendered answer: paragraphs get blank lines, inline code gets backticks, and a
  fully selected code block gets a fence (with its language recovered from the answer's Markdown when available). A
  partial code block inserts only the selected visible code, without adding unselected code or fences. Other rich
  Markdown formatting is flattened to the selected visible text.
- Inserts the same blockquote format as the transcript's own Quote (`> ` lines, blank quoted lines as `>`, then a fresh
  paragraph). Composer parts have no public handle for the host's native text quote, so this uses the public composer
  part `insert` and `focus` callbacks. When the owning composer already has draft text, a leading line break starts the
  blockquote on a new line.
- Adds localized labels through `Translations` (English and Chinese).

## Use and limits

- Works on finished answers in writable conversations. Streaming answers, user messages, tool cards and editors are
  out of scope.
- A selection must stay within one assistant answer and one pane. Selections across two answers or across panes never
  show the action. A read-only pane has no composer marker, so it never shows the action or falls back to another
  pane's composer.
- Selected text stays local and transient in the page. Nothing is logged, copied to the clipboard, rendered as HTML,
  stored, or sent. The page keeps each mounted answer's Markdown in memory only to recover a code block's language.
- The action depends on host DOM structure: `data-transcript-answer="final"`, `data-transcript-markdown`,
  `data-transcript-answer-foot`, `data-transcript-quote`, `data-composer`, `data-message`, and pane containers
  `data-pane-body`, `data-transcript-session` or `data-coding-session`. A minimal host without those pane attributes is
  accepted only when one ancestor clearly holds one transcript and one composer. Recheck the page test after host
  updates.
- Full code fences preserve the code's language only when the answer source has a matching fenced block; a partial
  code block is quoted as visible text without fences.

## Development

Run the focused page test from the repository root:

```sh
mise run test:roam:page
```

The test uses real transcript and composer components, real session workers and scripted test model answers, two panes
with distinct drafts, real browser ranges, and both English and Chinese labels.

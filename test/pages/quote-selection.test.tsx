// roam-test: server test/pages/quote-selection.node.ts
// Selecting part of one finished assistant answer shows the localized Quote text action below it in the same pane;
// activation quotes only that selection into that pane's composer, focuses it, and leaves the other pane alone.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { PHONE } from "@earendil-works/pi-roam/v1/testing";
import { waitFor } from "@testing-library/dom";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useRef } from "react";
import {
	SessionComposer,
	type SessionComposerHandle,
	Transcript,
	TranscriptDock,
} from "@earendil-works/pi-roam/v1/web/transcript";
import quoteWeb from "../../roam/quote-selection/web.tsx";
import { makeQuoteSession } from "./quote-selection.node.ts";

function Pane(props: { readonly name: string; readonly session: SessionId; readonly conversation: ConversationKey }) {
	const composer = useRef<SessionComposerHandle>(null);
	return (
		<div
			data-pane={props.name}
			data-pane-body=""
			data-test-pane={props.name}
			style={{ display: "flex", flexDirection: "column", width: "50%", height: "90vh", minWidth: 0 }}
		>
			<div style={{ flex: "1 1 auto", minHeight: 0, overflow: "auto" }}>
				<Transcript
					conversation={props.conversation}
					onQuote={(quote) => composer.current?.quote(quote)}
					session={props.session}
				/>
			</div>
			<TranscriptDock>
				<SessionComposer conversation={props.conversation} ref={composer} session={props.session} />
			</TranscriptDock>
		</div>
	);
}

function textNodeIn(root: Node, needle: string): Text {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		const text = node as Text;
		if (text.data.includes(needle)) return text;
	}
	throw new Error(`text not found: ${needle}`);
}

function selectPart(root: Node, text: string, startInText = 0, endInText = text.length): Range {
	const node = textNodeIn(root, text);
	const at = node.data.indexOf(text);
	const range = document.createRange();
	range.setStart(node, at + startInText);
	range.setEnd(node, at + endInText);
	const selection = window.getSelection();
	assert.ok(selection !== null);
	selection.removeAllRanges();
	selection.addRange(range);
	document.dispatchEvent(new Event("selectionchange"));
	return range;
}

/** Locates the range of `needle` in the visible text nodes under `root`, even across inline/code spans. */
function locateText(
	root: Node,
	needle: string,
	occurrence = 0,
): { start: Text; startOffset: number; end: Text; endOffset: number } {
	const nodes: { readonly node: Text; readonly from: number; readonly to: number }[] = [];
	let all = "";
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		const text = node as Text;
		if (text.parentElement?.closest("button, svg, style, script, [aria-hidden='true']") !== null) continue;
		nodes.push({ node: text, from: all.length, to: all.length + text.data.length });
		all += text.data;
	}
	let at = -1;
	for (let seen = 0; seen <= occurrence; seen++) at = all.indexOf(needle, at + 1);
	if (at < 0) throw new Error(`visible text not found: ${needle}`);
	const end = at + needle.length;
	const first = nodes.find((row) => at >= row.from && at < row.to);
	const last = [...nodes].reverse().find((row) => end > row.from && end <= row.to);
	if (first === undefined || last === undefined) throw new Error(`range bounds not found: ${needle}`);
	return { start: first.node, startOffset: at - first.from, end: last.node, endOffset: end - last.from };
}

function selectRange(range: Range, backward = false): void {
	const selection = window.getSelection();
	assert.ok(selection !== null);
	selection.removeAllRanges();
	if (backward)
		selection.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
	else selection.addRange(range);
	document.dispatchEvent(new Event("selectionchange"));
}

function selectVisible(root: Node, needle: string, backward = false): Range {
	const found = locateText(root, needle);
	const range = document.createRange();
	range.setStart(found.start, found.startOffset);
	range.setEnd(found.end, found.endOffset);
	selectRange(range, backward);
	return range;
}

async function waitNoAction(): Promise<void> {
	await waitFor(() => assert.equal(document.querySelector("[data-quote-selection-action]"), null));
}

async function waitAction(): Promise<HTMLButtonElement> {
	return await waitFor(() => {
		const found = document.querySelector<HTMLButtonElement>("[data-quote-selection-action]");
		assert.ok(found !== null, "the quote action appears");
		return found;
	});
}

async function waitAnswerFoot(pane: HTMLElement): Promise<void> {
	await waitFor(() => {
		const answers = [...pane.querySelectorAll('[data-transcript-answer="final"]')];
		const last = answers.at(-1);
		assert.ok(last !== undefined, "a completed answer exists");
		assert.ok(last.querySelector("[data-transcript-answer-foot]") !== null, "the answer foot is shown");
	});
}

async function clearComposer(page: Awaited<ReturnType<typeof componentPage>>, prompt: HTMLElement): Promise<void> {
	await page.user.click(prompt);
	await page.user.keyboard("{Control>}a{/Control}{Backspace}");
}

const QUOTE_CHIP = '[data-chip-kind="quote"]';

async function checkQuote(page: Awaited<ReturnType<typeof componentPage>>, prompt: HTMLElement, expected: string) {
	await waitFor(() => assert.equal(prompt.querySelectorAll(QUOTE_CHIP).length, 1));
	await page.user.keyboard("{Control>}a{/Control}");
	const clipboardData = new DataTransfer();
	prompt.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
	assert.equal(clipboardData.getData("text/plain").trimEnd(), expected.trimEnd());
}

it("quotes only a selected phrase into the same pane's composer and keeps its draft and focus", async () => {
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "quote-selection", facet: quoteWeb }],
	});
	const a = await makeQuoteSession(page.team, page.person, page.name, "Pane A", [
		"First answer with an Alpha phrase and more words.",
		"Received.",
	]);
	const b = await makeQuoteSession(
		page.team,
		page.person,
		page.name,
		"Pane B",
		"Second answer with a Beta phrase and more words.",
	);
	page.render(
		<div style={{ display: "flex" }}>
			<Pane conversation={a.conversation} name="a" session={a.session} />
			<Pane conversation={b.conversation} name="b" session={b.session} />
		</div>,
	);
	await page.loaded();
	const paneA = document.querySelector<HTMLElement>('[data-test-pane="a"]');
	const paneB = document.querySelector<HTMLElement>('[data-test-pane="b"]');
	assert.ok(paneA !== null && paneB !== null);
	const promptA = paneA.querySelector<HTMLElement>("[data-message]");
	const promptB = paneB.querySelector<HTMLElement>("[data-message]");
	assert.ok(promptA !== null && promptB !== null, "composers mounted");
	for (const [prompt, question] of [
		[promptA, "Question A"],
		[promptB, "Question B"],
	] as const) {
		await page.user.click(prompt);
		await page.user.type(prompt, question);
		await page.user.keyboard("{Enter}");
	}
	await waitFor(() => assert.match(paneA.textContent ?? "", /Alpha phrase/), { timeout: 30_000 });
	await waitFor(() => assert.match(paneB.textContent ?? "", /Beta phrase/), { timeout: 30_000 });
	// Give A a draft, focus B, then select in A: ownership must follow the pane, not the last focused composer.
	await page.user.click(promptA);
	await page.user.type(promptA, "Draft in A");
	await page.user.click(promptB);
	await page.user.type(promptB, "Draft in B");
	const answerA = paneA.querySelector('[data-transcript-answer="final"]');
	assert.ok(answerA !== null, "A has a completed answer");
	answerA.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, buttons: 1 }));
	selectPart(answerA, "Alpha phrase");
	await new Promise(requestAnimationFrame);
	await new Promise(requestAnimationFrame);
	assert.equal(document.querySelector("[data-quote-selection-action]"), null, "hidden while dragging");
	answerA.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
	const action = await waitFor(() => {
		const found = document.querySelector<HTMLButtonElement>("[data-quote-selection-action]");
		assert.ok(found !== null, "the quote action appears");
		return found;
	});
	assert.equal(action.textContent, "Quote text");
	const answerRect = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
	const actionRect = action.getBoundingClientRect();
	assert.ok(actionRect.top >= answerRect.bottom - 1, "the action sits below the selected range");
	assert.ok(Math.abs(actionRect.left + actionRect.width / 2 - answerRect.right) < 2, "centered on release");
	const style = getComputedStyle(action);
	assert.notEqual(style.backgroundColor, "rgba(0, 0, 0, 0)", "opaque tooltip surface");
	assert.notEqual(style.boxShadow, "none", "tooltip shadow");
	await page.user.click(action);
	await waitFor(() => assert.match(promptA.textContent ?? "", /Alpha phrase/));
	assert.match(promptA.textContent ?? "", /Draft in A/);
	assert.match(promptA.querySelector(QUOTE_CHIP)?.textContent ?? "", /Quoted response/);
	assert.doesNotMatch(promptA.textContent ?? "", /more words/);
	assert.doesNotMatch(promptB.textContent ?? "", /Alpha phrase/);
	assert.match(promptB.textContent ?? "", /Draft in B/);
	assert.equal(
		document.activeElement?.closest("[data-composer]"),
		paneA.querySelector("[data-composer]"),
		"A's composer has focus",
	);
	assert.equal(document.querySelector("[data-quote-selection-action]"), null, "the action closes after insertion");
	assert.equal(window.getSelection()?.isCollapsed, true, "the selection cleared after insertion");
	await page.user.keyboard("{Backspace}{Backspace}{Backspace}");
	await waitFor(() => assert.equal(promptA.querySelectorAll(QUOTE_CHIP).length, 0));
	assert.match(promptA.textContent ?? "", /Draft in A/);
	selectPart(answerA, "Alpha phrase");
	await page.user.click(await waitAction());
	await page.user.keyboard("{Enter}");
	await waitFor(() =>
		assert.equal(
			paneA.querySelector("[data-transcript-user] [data-transcript-quoted]")?.textContent?.trim(),
			"Alpha phrase",
		),
	);
});

it("keeps the built-in whole-answer Quote and localizes the selected-text label", async () => {
	const page = await componentPage({
		as: "owner",
		expectErrors: "built-in plugins have no Chinese catalog; only the quote-selection label is asserted",
		facets: [{ name: "quote-selection", facet: quoteWeb }],
	});
	const made = await makeQuoteSession(
		page.team,
		page.person,
		page.name,
		"Quote session",
		"Whole answer with an Alpha phrase inside.",
	);
	page.render(<Pane conversation={made.conversation} name="a" session={made.session} />);
	await page.loaded();
	const pane = document.querySelector<HTMLElement>('[data-test-pane="a"]')!;
	const prompt = pane.querySelector<HTMLElement>("[data-message]")!;
	await page.user.click(prompt);
	await page.user.type(prompt, "Question");
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.match(pane.textContent ?? "", /Alpha phrase/), { timeout: 30_000 });
	await waitAnswerFoot(pane);
	const answer = pane.querySelector('[data-transcript-answer="final"]')!;
	assert.equal(document.querySelector("[data-quote-selection-action]"), null, "the action starts hidden");
	selectVisible(answer, "Alpha phrase");
	const action = await waitAction();
	assert.equal(action.textContent, "Quote text");
	assert.equal(action.tagName, "BUTTON");

	const quoteButton = answer.querySelector<HTMLButtonElement>("[data-transcript-quote]");
	assert.ok(quoteButton !== null, "the built-in Quote button stays");
	await page.user.click(quoteButton);
	await waitFor(() => assert.match(prompt.textContent ?? "", /> Whole answer with an Alpha phrase inside\./));
	await clearComposer(page, prompt);

	page.setLanguage("zh");
	selectVisible(answer, "Alpha phrase");
	await waitFor(() => assert.equal(document.querySelector("[data-quote-selection-action]")?.textContent, "引用文本"));
});

it("hides the action for invalid selections and dismisses it on Escape, collapse, pointer change and unmount", async () => {
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "quote-selection", facet: quoteWeb }],
	});
	const made = await makeQuoteSession(
		page.team,
		page.person,
		page.name,
		"Dismiss session",
		"Alpha phrase with spaces and more words.",
	);
	page.render(<Pane conversation={made.conversation} name="a" session={made.session} />);
	await page.loaded();
	const pane = document.querySelector<HTMLElement>('[data-test-pane="a"]')!;
	const prompt = pane.querySelector<HTMLElement>("[data-message]")!;
	await page.user.click(prompt);
	await page.user.type(prompt, "Question");
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.match(pane.textContent ?? "", /Alpha phrase/), { timeout: 30_000 });
	await waitAnswerFoot(pane);
	const answer = pane.querySelector('[data-transcript-answer="final"]')!;

	selectVisible(answer, "Alpha phrase");
	await waitAction();
	selectVisible(answer, " ");
	await waitNoAction();

	await page.user.click(prompt);
	await page.user.type(prompt, "Draft in the editable");
	selectVisible(prompt, "Draft");
	await waitNoAction();

	await clearComposer(page, prompt);
	selectVisible(answer, "Alpha phrase");
	await waitAction();
	await page.user.keyboard("{Escape}");
	await waitNoAction();
	assert.equal(window.getSelection()?.isCollapsed, false, "Escape keeps the text selected");

	window.getSelection()!.removeAllRanges();
	document.dispatchEvent(new Event("selectionchange"));
	await waitNoAction();
	selectVisible(answer, "Alpha phrase");
	await waitAction();
	window.getSelection()!.removeAllRanges();
	document.dispatchEvent(new Event("selectionchange"));
	await waitNoAction();

	selectVisible(answer, "Alpha phrase");
	await waitAction();
	await page.user.click(document.body);
	await waitNoAction();

	selectVisible(answer, "Alpha phrase");
	await waitAction();
	page.render(<div data-unmounted="" />);
	await waitNoAction();
	document.dispatchEvent(new Event("selectionchange"));
	window.dispatchEvent(new Event("resize"));
	assert.equal(document.querySelector("[data-quote-selection-action]"), null);
	assert.deepEqual(page.errors, []);
});

it("quotes reverse selections, two paragraphs, inline code and partial or full code blocks exactly", async () => {
	const TICK = String.fromCharCode(96);
	const FENCE = TICK.repeat(3);
	const inlineAnswer = "Second paragraph has " + TICK + "inline code" + TICK + " inside.";
	const visibleInline = "Second paragraph has inline code inside.";
	const answerMarkdown = [
		"First paragraph here.",
		"",
		inlineAnswer,
		"",
		FENCE + "ts",
		"const alpha = 1;",
		"const beta = 2;",
		FENCE,
		"",
		"Tail sentence.",
	].join("\n");
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "quote-selection", facet: quoteWeb }],
	});
	const made = await makeQuoteSession(page.team, page.person, page.name, "Content session", answerMarkdown);
	page.render(<Pane conversation={made.conversation} name="a" session={made.session} />);
	await page.loaded();
	const pane = document.querySelector<HTMLElement>('[data-test-pane="a"]')!;
	const prompt = pane.querySelector<HTMLElement>("[data-message]")!;
	await page.user.click(prompt);
	await page.user.type(prompt, "Question");
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.match(pane.textContent ?? "", /Tail sentence\./), { timeout: 30_000 });
	await waitAnswerFoot(pane);
	const answer = pane.querySelector('[data-transcript-answer="final"]')!;

	const first = locateText(answer, "First paragraph here.");
	const second = locateText(answer, visibleInline);
	const across = document.createRange();
	across.setStart(first.start, first.startOffset);
	across.setEnd(second.end, second.endOffset);
	selectRange(across, true);
	const action = await waitAction();
	const box = action.getBoundingClientRect();
	const firstLine = across.getClientRects()[0]!;
	assert.ok(Math.abs(box.left + box.width / 2 - Math.max(firstLine.left, box.width / 2 + 8)) < 2);
	assert.ok(Math.abs(box.top - firstLine.bottom - 8) < 2, "reverse selection ends on the first line");
	await page.user.click(action);
	const paragraphs = ["> First paragraph here.", ">", "> " + inlineAnswer, "", ""].join("\n");
	await checkQuote(page, prompt, paragraphs);
	await clearComposer(page, prompt);

	selectVisible(answer, visibleInline);
	await page.user.click(await waitAction());
	await checkQuote(page, prompt, "> " + inlineAnswer + "\n\n");
	await clearComposer(page, prompt);

	selectVisible(answer, "const alpha = 1;");
	await page.user.click(await waitAction());
	await checkQuote(page, prompt, "> const alpha = 1;\n\n");
	assert.doesNotMatch(prompt.textContent ?? "", /beta|Tail sentence/);
	assert.equal((prompt.textContent ?? "").includes(FENCE), false);
	await clearComposer(page, prompt);

	const startCode = locateText(answer, "const alpha = 1;");
	const endCode = locateText(answer, "const beta = 2;");
	const fullCode = document.createRange();
	fullCode.setStart(startCode.start, startCode.startOffset);
	fullCode.setEnd(endCode.end, endCode.endOffset);
	selectRange(fullCode);
	await page.user.click(await waitAction());
	const fenced = ["> " + FENCE + "ts", "> const alpha = 1;", "> const beta = 2;", "> " + FENCE, "", ""].join("\n");
	await checkQuote(page, prompt, fenced);
});

it("hides the action across answers and in a read-only pane without a composer", async () => {
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "quote-selection", facet: quoteWeb }],
	});
	const made = await makeQuoteSession(page.team, page.person, page.name, "Two answer session", [
		"First answer with Alpha phrase.",
		"Second answer with Beta phrase.",
	]);
	page.render(
		<div style={{ display: "flex" }}>
			<Pane conversation={made.conversation} name="a" session={made.session} />
			<div data-pane="ro" data-pane-body="" data-test-pane="ro" style={{ width: "50%" }}>
				<Transcript conversation={made.conversation} session={made.session} />
			</div>
		</div>,
	);
	await page.loaded();
	const paneA = document.querySelector<HTMLElement>('[data-test-pane="a"]')!;
	const paneRo = document.querySelector<HTMLElement>('[data-test-pane="ro"]')!;
	const promptA = paneA.querySelector<HTMLElement>("[data-message]")!;
	await page.user.click(promptA);
	await page.user.type(promptA, "Question one");
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.match(paneA.textContent ?? "", /Alpha phrase/), { timeout: 30_000 });
	await waitAnswerFoot(paneA);
	await page.user.click(promptA);
	await page.user.type(promptA, "Question two");
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.match(paneA.textContent ?? "", /Beta phrase/), { timeout: 30_000 });
	await waitAnswerFoot(paneA);
	await waitFor(() => assert.match(paneRo.textContent ?? "", /Beta phrase/), { timeout: 10_000 });
	await waitAnswerFoot(paneRo);
	const answers = [...paneA.querySelectorAll('[data-transcript-answer="final"]')];
	assert.equal(answers.length, 2, "both completed answers are shown");
	const first = locateText(answers[0]!, "Alpha phrase");
	const second = locateText(answers[1]!, "Beta phrase");
	const across = document.createRange();
	across.setStart(first.start, first.startOffset);
	across.setEnd(second.end, second.endOffset);
	selectRange(across);
	await waitNoAction();
	assert.deepEqual(page.errors, []);

	const answerRo = paneRo.querySelector('[data-transcript-answer="final"]')!;
	selectVisible(answerRo, "Alpha phrase");
	await waitNoAction();
	assert.equal(document.querySelector("[data-quote-selection-composer]")?.closest('[data-test-pane="ro"]'), null);
});

it("keeps the action on screen on resize and hides it when scrolling moves the selection away", async () => {
	const paragraphs = [
		"First selectable phrase near the top.",
		...Array.from({ length: 10 }, (_, index) => "Filler paragraph " + (index + 1) + "."),
		"Last paragraph near the bottom.",
	];
	const page = await componentPage({
		as: "owner",
		facets: [{ name: "quote-selection", facet: quoteWeb }],
	});
	const made = await makeQuoteSession(page.team, page.person, page.name, "Scroll session", paragraphs.join("\n\n"));
	page.render(<Pane conversation={made.conversation} name="a" session={made.session} />);
	await page.loaded();
	const pane = document.querySelector<HTMLElement>('[data-test-pane="a"]')!;
	pane.style.height = "340px";
	const prompt = pane.querySelector<HTMLElement>("[data-message]")!;
	await page.user.click(prompt);
	await page.user.type(prompt, "Question");
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.match(pane.textContent ?? "", /Last paragraph near the bottom\./), { timeout: 30_000 });
	await waitAnswerFoot(pane);
	const scroller = pane.firstElementChild as HTMLElement;
	scroller.scrollTop = 0;
	scroller.dispatchEvent(new Event("scroll"));
	await waitFor(() => {
		const answer = pane.querySelector('[data-transcript-answer="final"]');
		assert.ok(answer !== null);
		assert.match(answer.textContent ?? "", /First selectable phrase near the top\./);
	});
	const answer = pane.querySelector('[data-transcript-answer="final"]')!;
	selectVisible(answer, "First selectable phrase");
	const action = await waitAction();
	const inside = (button: HTMLElement) => {
		const box = button.getBoundingClientRect();
		assert.ok(box.left >= 0 && box.top >= 0, "the action stays inside the viewport");
		assert.ok(
			box.right <= window.innerWidth + 1 && box.bottom <= window.innerHeight + 1,
			"the action stays on screen",
		);
	};
	const selectionBox = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
	const firstBox = action.getBoundingClientRect();
	assert.ok(
		firstBox.top >= selectionBox.bottom - 1 || firstBox.bottom <= selectionBox.top + 1,
		"the action is below the range or above when space is short",
	);
	inside(action);

	await page.setViewport(PHONE);
	window.dispatchEvent(new Event("resize"));
	await waitFor(() => {
		const current = document.querySelector<HTMLElement>("[data-quote-selection-action]");
		if (current !== null) inside(current);
	});
	const resized = document.querySelector<HTMLElement>("[data-quote-selection-action]");
	if (resized !== null) assert.ok(resized.dataset.quoteSelectionAction !== undefined);

	scroller.scrollTop = scroller.scrollHeight;
	scroller.dispatchEvent(new Event("scroll"));
	await waitNoAction();
});

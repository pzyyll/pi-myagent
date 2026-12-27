// The Quote Selection page facet. It replaces the answer foot only to mark the finished answer it belongs to, and
// adds a hidden marker to each session composer as a `footer` part. Browser selections inside one finished answer are
// matched to the composer in the same mounted pane; the floating localized action inserts the selected Markdown as a
// blockquote at that composer's caret and restores its focus. Nothing is sent, stored, copied, or logged.

import { Button } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Components, componentOf, createPortal, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	AnswerFoot,
	type AnswerFootProps,
	composerPart,
	type ComposerButtonProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { messages } from "./messages.ts";
import { quoteSelectionPlugin } from "./plugin.ts";
import styles from "./quote.module.css";

export default defineFacet((_host, self) => {
	self.contribute(Components, [componentOf(AnswerFoot, QuoteAnswerFoot, { replaces: true })]);
	composerPart(self, {
		slot: "footer",
		part: quoteSelectionPlugin.id("composer"),
		component: QuoteComposerPart,
	});
	self.contribute(Translations, messages.translations);
});

/** The answer Markdowns this page currently shows, kept locally only to recover a full code block's language. */
const ANSWER_SOURCES = new Map<string, { readonly markdown: string; count: number }>();

/** The built-in answer foot with a marker beside it identifying the finished answer it belongs to. */
export function QuoteAnswerFoot(props: AnswerFootProps) {
	const { BuiltIn, answer } = props;
	useEffect(() => {
		const known = ANSWER_SOURCES.get(answer.key);
		const count = known?.markdown === answer.markdown ? known.count + 1 : 1;
		ANSWER_SOURCES.set(answer.key, { markdown: answer.markdown, count });
		return () => {
			const current = ANSWER_SOURCES.get(answer.key);
			if (current === undefined || current.markdown !== answer.markdown) return;
			if (current.count <= 1) ANSWER_SOURCES.delete(answer.key);
			else ANSWER_SOURCES.set(answer.key, { markdown: current.markdown, count: current.count - 1 });
		};
	}, [answer.key, answer.markdown]);
	return (
		<>
			<BuiltIn {...props} />
			<span aria-hidden="true" data-quote-selection-answer={answer.key} hidden />
		</>
	);
}

type Rect = {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly width: number;
	readonly height: number;
};

type Candidate = {
	readonly key: string;
	readonly range: Range;
	readonly answer: Element;
	readonly boundary: Element;
	readonly rect: Rect;
};

const GAP = 8;
const MARGIN = 8;

/** The nearest real host container that owns one transcript pane and its composer. */
function paneBoundary(element: Element): Element | null {
	const host = element.closest("[data-pane-body], [data-transcript-session], [data-coding-session]");
	if (host !== null) return host;
	// A minimal or embedded host without those attributes: only an ancestor holding one transcript and one composer
	// proves one pane; anything less clear stays hidden.
	for (
		let ancestor = element.parentElement;
		ancestor !== null && ancestor !== document.body;
		ancestor = ancestor.parentElement
	) {
		const composers = ancestor.querySelectorAll("[data-quote-selection-composer]").length;
		if (composers === 0) continue;
		return composers === 1 && ancestor.querySelectorAll("[data-transcript]").length === 1 ? ancestor : null;
	}
	return null;
}

function elementOf(node: Node): Element | null {
	return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function isEditable(node: Node): boolean {
	const element = elementOf(node);
	return (
		element?.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']") !== null &&
		element !== null
	);
}

function isExcluded(element: Element): boolean {
	return element.matches("button, svg, style, script, [aria-hidden='true']");
}

function withinRange(range: Range, node: Node): boolean {
	try {
		return range.intersectsNode(node);
	} catch {
		return false;
	}
}

/** The selected part of a text node, or empty when the range does not touch it. */
function textSlice(node: Text, range: Range): string {
	if (!withinRange(range, node)) return "";
	const start = range.startContainer === node ? range.startOffset : 0;
	const end = range.endContainer === node ? range.endOffset : node.data.length;
	return start < end ? node.data.slice(start, end) : "";
}

/** All selected text inside `element`, preserving its text nodes' order and line breaks. */
function selectedText(element: Element, range: Range): string {
	let out = "";
	const walk = (node: Node): void => {
		if (node.nodeType === Node.TEXT_NODE) {
			out += textSlice(node as Text, range);
			return;
		}
		if (node.nodeType !== Node.ELEMENT_NODE) return;
		const el = node as Element;
		if (isExcluded(el)) return;
		if (el.matches("br")) {
			if (withinRange(range, el)) out += "\n";
			return;
		}
		for (const child of el.childNodes) walk(child);
	};
	walk(element);
	return out;
}

function inlineCode(text: string): string {
	const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	const ticks = "`".repeat(Math.max(1, longest + 1));
	const pad = text.startsWith("`") || text.endsWith("`") || text.startsWith(" ") || text.endsWith(" ") ? " " : "";
	return `${ticks}${pad}${text}${pad}${ticks}`;
}

function fencedCode(code: string, language: string): string {
	const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(Math.max(3, longest + 1));
	return `${fence}${language}\n${code}\n${fence}`;
}

/** The language of a fenced block with exactly `code` in the answer's own Markdown, when one matches. */
function sourceLanguage(answerKey: string, code: string): string {
	const markdown = ANSWER_SOURCES.get(answerKey)?.markdown;
	if (markdown === undefined) return "";
	const lines = markdown.split("\n");
	for (let i = 0; i < lines.length;) {
		const opening = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^\n]*$/.exec(lines[i] ?? "");
		if (opening === null) {
			i += 1;
			continue;
		}
		const marker = opening[1] ?? "";
		const close = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \t]*$`);
		const body: string[] = [];
		i += 1;
		while (i < lines.length && !close.test(lines[i] ?? "")) {
			body.push(lines[i] ?? "");
			i += 1;
		}
		if (i < lines.length) i += 1;
		if (body.join("\n") === code) return opening[2] ?? "";
	}
	return "";
}

/** A code block's selected text; fences only when the whole block is selected. */
function codeSelection(block: Element, range: Range, answerKey: string): string {
	const code = block.matches("pre")
		? (block.querySelector("code") ?? block)
		: (block.querySelector("pre code") ?? block.querySelector("code") ?? block.querySelector("pre"));
	if (code === null) return "";
	if (!withinRange(range, code)) return "";
	const text = selectedText(code, range);
	if (text === "") return "";
	if (text !== (code.textContent ?? "")) return text;
	const language =
		block.getAttribute("data-language") ??
		code.getAttribute("data-language") ??
		block.querySelector<HTMLElement>("[data-code-language]")?.dataset.codeLanguage ??
		sourceLanguage(answerKey, code.textContent ?? "") ??
		"";
	return fencedCode(code.textContent ?? text, language);
}

const BLOCK_TAGS = new Set([
	"P",
	"DIV",
	"LI",
	"UL",
	"OL",
	"H1",
	"H2",
	"H3",
	"H4",
	"H5",
	"H6",
	"BLOCKQUOTE",
	"TABLE",
	"THEAD",
	"TBODY",
	"TR",
	"TD",
	"TH",
	"SECTION",
	"ARTICLE",
]);

/** Selected DOM content as the Markdown inserted for a quote, without the outer blockquote prefix. */
export function selectionMarkdown(range: Range, root: Element, answerKey = ""): string {
	const walk = (node: Node): string => {
		if (node.nodeType === Node.TEXT_NODE) return textSlice(node as Text, range);
		if (node.nodeType !== Node.ELEMENT_NODE) return "";
		const element = node as Element;
		if (isExcluded(element)) return "";
		if (element.matches("[data-code-snippet], pre")) {
			const code = codeSelection(element, range, answerKey);
			return code === "" ? "" : `\n\n${code}`;
		}
		if (element.matches("br")) return withinRange(range, element) ? "\n" : "";
		if (element.matches("code") && element.closest("pre") === null) {
			if (!withinRange(range, element)) return "";
			const selected = selectedText(element, range);
			if (selected === "") return "";
			return selected === (element.textContent ?? "") ? inlineCode(selected) : selected;
		}
		if (!withinRange(range, element)) return "";
		const inner = [...element.childNodes].map(walk).join("");
		if (inner === "") return "";
		if (BLOCK_TAGS.has(element.tagName)) {
			const trimmed = inner.replace(/^\n+|\n+$/g, "");
			return trimmed === "" ? "" : `\n\n${trimmed}`;
		}
		return inner;
	};
	return walk(root).replace(/^\n+|\n+$/g, "");
}

/** The installed transcript's Markdown blockquote, with a fresh paragraph after it. */
export function quotedMarkdown(markdown: string): string {
	const body = markdown
		.trim()
		.split("\n")
		.map((line) => (line === "" ? ">" : `> ${line}`))
		.join("\n");
	return `${body}\n\n`;
}

function nodePath(root: Element, node: Node): number[] {
	const path: number[] = [];
	let current: Node | null = node;
	while (current !== null && current !== root) {
		const parent: Node | null = current.parentNode;
		if (parent === null) break;
		let index = -1;
		for (let i = 0; i < parent.childNodes.length; i++) {
			if (parent.childNodes[i] === current) {
				index = i;
				break;
			}
		}
		path.unshift(index);
		current = parent;
	}
	return path;
}

function candidateAt(marker: HTMLElement): Candidate | undefined {
	if (!marker.isConnected) return undefined;
	const boundary = paneBoundary(marker);
	if (boundary === null) return undefined;
	if (boundary.querySelectorAll("[data-quote-selection-composer]").length !== 1) return undefined;
	const selection = window.getSelection();
	if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return undefined;
	const range = selection.getRangeAt(0);
	if (range.collapsed) return undefined;
	const startElement = elementOf(range.startContainer);
	const endElement = elementOf(range.endContainer);
	if (startElement === null || endElement === null) return undefined;
	if (isEditable(range.startContainer) || isEditable(range.endContainer)) return undefined;
	const answer = startElement.closest("[data-transcript-answer='final']");
	if (answer === null || answer !== endElement.closest("[data-transcript-answer='final']")) return undefined;
	if (!boundary.contains(answer)) return undefined;
	const answerMarker = answer.querySelector("[data-quote-selection-answer]");
	if (answerMarker === null) return undefined;
	const markdownRoot = answer.querySelector("[data-transcript-markdown]");
	if (markdownRoot === null) return undefined;
	if (!markdownRoot.contains(startElement) || !markdownRoot.contains(endElement)) return undefined;
	const answerKey = answerMarker.getAttribute("data-quote-selection-answer") ?? "";
	const markdown = selectionMarkdown(range, markdownRoot, answerKey);
	if (markdown.trim() === "") return undefined;
	const rect = range.getBoundingClientRect();
	if (rect.width === 0 && rect.height === 0) return undefined;
	if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth)
		return undefined;
	const key = `${answerKey}:${nodePath(answer, range.startContainer).join(".")}:${range.startOffset}:${nodePath(answer, range.endContainer).join(".")}:${range.endOffset}`;
	return {
		key,
		range: range.cloneRange(),
		answer,
		boundary,
		rect: {
			left: rect.left,
			top: rect.top,
			right: rect.right,
			bottom: rect.bottom,
			width: rect.width,
			height: rect.height,
		},
	};
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), Math.max(min, max));
}

/** The hidden composer marker and the floating action bound to this composer. */
export function QuoteComposerPart({ where, insert, focus }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const enabled = where.session !== undefined && where.conversation !== undefined;
	const markerRef = useRef<HTMLSpanElement | null>(null);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const insertRef = useRef(insert);
	const focusRef = useRef(focus);
	insertRef.current = insert;
	focusRef.current = focus;
	const [candidate, setCandidate] = useState<Candidate | undefined>(undefined);
	const candidateRef = useRef(candidate);
	candidateRef.current = candidate;
	const dismissedRef = useRef<string | undefined>(undefined);
	const [position, setPosition] = useState<{ readonly left: number; readonly top: number } | undefined>(undefined);

	useEffect(() => {
		if (!enabled) {
			setCandidate(undefined);
			return;
		}
		const refresh = () => {
			const marker = markerRef.current;
			if (marker === null) {
				setCandidate(undefined);
				return;
			}
			const next = candidateAt(marker);
			if (next === undefined) {
				dismissedRef.current = undefined;
				setCandidate(undefined);
				return;
			}
			if (dismissedRef.current === next.key) {
				setCandidate(undefined);
				return;
			}
			setCandidate(next);
		};
		const onSelectionChange = () => {
			const selection = window.getSelection();
			if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) {
				dismissedRef.current = undefined;
				setCandidate(undefined);
				return;
			}
			const marker = markerRef.current;
			const next = marker === null ? undefined : candidateAt(marker);
			if (next === undefined) {
				dismissedRef.current = undefined;
				setCandidate(undefined);
				return;
			}
			if (dismissedRef.current !== undefined && dismissedRef.current !== next.key) dismissedRef.current = undefined;
			if (dismissedRef.current === next.key) {
				setCandidate(undefined);
				return;
			}
			setCandidate(next);
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (target instanceof Element && target.closest("[data-quote-selection-action]") !== null) return;
			if (candidateRef.current !== undefined) setCandidate(undefined);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || candidateRef.current === undefined) return;
			dismissedRef.current = candidateRef.current.key;
			setCandidate(undefined);
		};
		document.addEventListener("selectionchange", onSelectionChange);
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown);
		document.addEventListener("scroll", refresh, true);
		window.addEventListener("resize", refresh);
		refresh();
		return () => {
			document.removeEventListener("selectionchange", onSelectionChange);
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown);
			document.removeEventListener("scroll", refresh, true);
			window.removeEventListener("resize", refresh);
		};
	}, [enabled]);

	useLayoutEffect(() => {
		if (candidate === undefined) {
			setPosition(undefined);
			return;
		}
		const button = buttonRef.current;
		if (button === null) return;
		const box = button.getBoundingClientRect();
		const left = clamp(
			candidate.rect.left + candidate.rect.width / 2 - box.width / 2,
			MARGIN,
			window.innerWidth - box.width - MARGIN,
		);
		let top = candidate.rect.bottom + GAP;
		if (top + box.height > window.innerHeight - MARGIN && candidate.rect.top - GAP - box.height >= MARGIN) {
			top = candidate.rect.top - GAP - box.height;
		}
		top = clamp(top, MARGIN, window.innerHeight - box.height - MARGIN);
		setPosition({ left, top });
	}, [candidate]);

	if (!enabled) return null;

	const activate = () => {
		const current = candidateRef.current;
		const marker = markerRef.current;
		if (current === undefined || marker === null || !marker.isConnected) return;
		const boundary = paneBoundary(marker);
		if (boundary === null || boundary !== current.boundary || !boundary.contains(current.answer)) {
			setCandidate(undefined);
			return;
		}
		if (boundary.querySelectorAll("[data-quote-selection-composer]").length !== 1) {
			setCandidate(undefined);
			return;
		}
		const answerMarker = current.answer.querySelector("[data-quote-selection-answer]");
		const markdownRoot = current.answer.querySelector("[data-transcript-markdown]");
		if (answerMarker === null || markdownRoot === null) {
			setCandidate(undefined);
			return;
		}
		if (!markdownRoot.contains(current.range.startContainer) || !markdownRoot.contains(current.range.endContainer)) {
			setCandidate(undefined);
			return;
		}
		const markdown = selectionMarkdown(
			current.range,
			markdownRoot,
			answerMarker.getAttribute("data-quote-selection-answer") ?? "",
		);
		if (markdown.trim() === "") {
			setCandidate(undefined);
			return;
		}
		const composer = marker.closest("[data-composer]");
		const prompt = composer?.querySelector("[data-message]");
		const hasText = prompt !== null && prompt !== undefined && (prompt.textContent ?? "") !== "";
		const prefix = hasText ? "\n" : "";
		insertRef.current(`${prefix}${quotedMarkdown(markdown)}`);
		window.getSelection()?.removeAllRanges();
		focusRef.current();
		candidateRef.current = undefined;
		setCandidate(undefined);
	};

	const style: CSSProperties | undefined =
		position === undefined ? undefined : { position: "fixed", left: position.left, top: position.top };

	return (
		<>
			<span aria-hidden="true" data-quote-selection-composer="" hidden ref={markerRef} />
			{candidate === undefined
				? null
				: createPortal(
						<Button
							className={styles.action}
							data-quote-selection-action=""
							density="compact"
							hierarchy="secondary"
							onClick={activate}
							onMouseDown={(event) => event.preventDefault()}
							onPointerDown={(event) => event.preventDefault()}
							ref={buttonRef}
							style={style}
							type="button"
						>
							{t("quoteText")}
						</Button>,
						document.body,
					)}
		</>
	);
}

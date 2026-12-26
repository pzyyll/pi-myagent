// The conversation text and assistant text an auto-generated title comes from: the inputs' said text (without
// sender blocks, chat digests or mention expansions) and the assistant messages' text blocks (without thinking or
// tool calls), read from the conversation's entries. Worker-side and test-side only.

import { inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { AssistantEntry, type EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import type { Conversation } from "./naming.ts";

type Part = { readonly type?: unknown; readonly text?: unknown };

/** The text blocks of `parts`, joined by newlines. */
function textBlocks(parts: readonly unknown[] | undefined): string {
	if (parts === undefined) return "";
	const out: string[] = [];
	for (const part of parts) {
		if (part === null || typeof part !== "object") continue;
		const { type, text } = part as Part;
		if (type === "text" && typeof text === "string") out.push(text);
	}
	return out.join("\n");
}

/** An input entry's said text: its message parts after the sender block, digest and mention expansions. */
function saidText(entry: EntryRecord): string {
	const content = entry.model?.[0]?.content;
	if (content === undefined) return "";
	if (typeof content === "string") return content;
	return textBlocks(saidParts(content as readonly unknown[], entry));
}

/** The first said text block of `entry`, as the sessions plugin's naming reads it for the automatic name. */
function firstSaidOf(entry: EntryRecord): string {
	const content = entry.model?.[0]?.content;
	if (content === undefined || typeof content === "string") return "";
	const first = saidParts(content as readonly unknown[], entry)[0] as Part | undefined;
	return first?.type === "text" && typeof first.text === "string" ? first.text : "";
}

/** Collects the input and assistant text of `entries` (the whole conversation, oldest first). */
export function collectConversation(entries: readonly EntryRecord[]): Conversation {
	const userParts: string[] = [];
	const assistantParts: string[] = [];
	let firstSaid: string | undefined;
	for (const entry of entries) {
		if (inputAuthor(entry) !== undefined) {
			firstSaid ??= firstSaidOf(entry);
			const said = saidText(entry).trim();
			if (said !== "") userParts.push(said);
			continue;
		}
		if (entry.kind !== AssistantEntry.kind) continue;
		const message = entry.model?.[0];
		if (message === undefined || message.role !== "assistant") continue;
		const text = textBlocks(message.content).trim();
		if (text !== "") assistantParts.push(text);
	}
	const userText = userParts.join("\n").trim();
	const assistantText = assistantParts.join("\n").trim();
	const combined = [userText && `User:\n${userText}`, assistantText && `Assistant:\n${assistantText}`]
		.filter(Boolean)
		.join("\n\n");
	return { userText, assistantText, combined, firstSaid: firstSaid ?? "" };
}

/** The assistant message's text blocks, joined by newlines and trimmed. */
export function assistantText(content: readonly { readonly type: string; readonly text?: string }[]): string {
	const out: string[] = [];
	for (const part of content) {
		if (part.type === "text" && typeof part.text === "string") out.push(part.text);
	}
	return out.join("\n").trim();
}

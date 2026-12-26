// The auto-naming logic without a worker: conversation text from entries, readiness, prompts, title cleanup, the
// automatic first-message name and the model candidate order.

import assert from "node:assert/strict";
import { it } from "node:test";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import {
	AssistantEntry,
	type ConversationId,
	createModels,
	type EntryId,
	type EntryRecord,
	type FauxContentBlock,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxThinking,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import { collectConversation } from "../conversation.ts";
import { collectModelCandidates, findModel, isOffered } from "../models.ts";
import {
	DEFAULT_PROMPTS,
	defaultSettings,
	isReady,
	MAX_LENGTH_DEFAULT,
	nameFromFirstMessage,
	namingPrompt,
	parseModelRef,
	promptFor,
	sanitizeTitle,
} from "../naming.ts";

let nextId = 1;

function entry(fields: { kind: string; content?: unknown; data?: unknown }): EntryRecord {
	return {
		id: nextId++ as EntryId,
		conversationId: 1 as ConversationId,
		kind: fields.kind,
		...(fields.content === undefined ? {} : { model: [{ role: "user", content: fields.content }] }),
		...(fields.data === undefined ? {} : { data: fields.data }),
	} as unknown as EntryRecord;
}

function personInput(text: string, options: { digest?: string; mentionBlocks?: number } = {}) {
	const content: unknown[] = [{ type: "text", text: "Ann wrote:" }];
	if (options.digest !== undefined) content.push({ type: "text", text: options.digest });
	content.push({ type: "text", text });
	for (let i = 0; i < (options.mentionBlocks ?? 0); i++) content.push({ type: "text", text: "expanded mention" });
	return entry({
		kind: INPUT_ENTRY,
		content,
		data: {
			author: { kind: "person", person: "person-ann", name: "Ann" },
			...(options.digest === undefined ? {} : { chat: { messages: 2 } }),
			...(options.mentionBlocks === undefined
				? {}
				: {
						mentions: [
							{
								type: "pi.files.file",
								subject: null,
								label: "notes.md",
								at: 0,
								end: 8,
								blocks: options.mentionBlocks,
								outcome: "expanded",
							},
						],
					}),
		},
	});
}

function assistant(parts: FauxContentBlock[]): EntryRecord {
	return {
		id: nextId++ as EntryId,
		conversationId: 1 as ConversationId,
		kind: AssistantEntry.kind,
		model: [fauxAssistantMessage(parts)],
	} as unknown as EntryRecord;
}

it("collects only the said input text and the assistant's text blocks", () => {
	const conversation = collectConversation([
		personInput("Please explain how auto naming works.", { digest: "Earlier chat.", mentionBlocks: 2 }),
		assistant([
			fauxText("I will check the plugin."),
			fauxThinking("hidden reasoning"),
			fauxToolCall("read", { path: "README.md" }),
		]),
		entry({ kind: "pi.tool-result", content: [{ type: "text", text: "file text" }] }),
		assistant([fauxThinking("only thinking")]),
		assistant([fauxText("It names the session from the first exchange.")]),
	]);
	assert.equal(conversation.userText, "Please explain how auto naming works.");
	assert.equal(conversation.assistantText, "I will check the plugin.\nIt names the session from the first exchange.");
	assert.equal(
		conversation.combined,
		"User:\nPlease explain how auto naming works.\n\nAssistant:\nI will check the plugin.\nIt names the session from the first exchange.",
	);
	assert.equal(conversation.firstSaid, "Please explain how auto naming works.");
});

it("takes the automatic first-message name from the first input's first said block", () => {
	const conversation = collectConversation([
		personInput("  First   message  ", { digest: "Chat first." }),
		personInput("Second message."),
		assistant([fauxText("Answer.")]),
	]);
	assert.equal(conversation.firstSaid, "  First   message  ");
	assert.equal(conversation.userText, "First   message\nSecond message.");
	assert.equal(nameFromFirstMessage(conversation.firstSaid), "First message");
});

it("is ready only with an input of at least 8 characters and an assistant text", () => {
	const short = collectConversation([personInput("Hi"), assistant([fauxText("Hello.")])]);
	assert.equal(isReady(short), false);
	const unanswered = collectConversation([personInput("A longer question."), assistant([fauxThinking("hmm")])]);
	assert.equal(unanswered.assistantText, "");
	assert.equal(isReady(unanswered), false);
	const ready = collectConversation([personInput("A longer question."), assistant([fauxText("An answer.")])]);
	assert.equal(isReady(ready), true);
});

it("fills the built-in prompt by style and the custom prompt's {max}", () => {
	const settings = defaultSettings();
	assert.equal(promptFor(settings), DEFAULT_PROMPTS.concise.replace("{max}", String(MAX_LENGTH_DEFAULT)));
	const descriptive = promptFor({ ...settings, style: "descriptive", maxLength: 30 });
	assert.equal(descriptive, DEFAULT_PROMPTS.descriptive.replace("{max}", "30"));
	const custom = promptFor({ ...settings, prompt: "Name it in {max} characters." });
	assert.equal(custom, "Name it in 40 characters.");
	const prompt = namingPrompt(settings, { combined: "User:\nHello there\n\nAssistant:\nHi" });
	assert.ok(prompt.endsWith("<conversation>\nUser:\nHello there\n\nAssistant:\nHi\n</conversation>"));
	assert.ok(prompt.startsWith(DEFAULT_PROMPTS.concise.replace("{max}", "40")));
});

it("cleans titles: quotes, first line, trailing punctuation and the length cap", () => {
	assert.equal(sanitizeTitle('  "Auto-name plugin overview."  ', 40), "Auto-name plugin overview");
	assert.equal(sanitizeTitle("「First line」", 40), "First line");
	assert.equal(sanitizeTitle("First line.\nsecond line", 40), "First line");
	assert.equal(sanitizeTitle("  \n  ", 40), "");
	assert.equal(sanitizeTitle("What？", 40), "What");
	assert.equal(sanitizeTitle("1234567890", 5), "1234…");
	assert.equal(sanitizeTitle("标题很长很长", 4), "标题很…");
});

it("computes the sessions plugin's automatic name the same way", () => {
	assert.equal(nameFromFirstMessage("  one\n\ttwo  "), "one two");
	const long = "a".repeat(120);
	assert.equal(nameFromFirstMessage(long), "a".repeat(100));
	// A surrogate pair at the cut is not split: 99 a's then an emoji.
	const pair = `${"a".repeat(99)}😀`;
	assert.equal(nameFromFirstMessage(pair), "a".repeat(99));
});

it("parses model references at the first slash", () => {
	assert.deepEqual(parseModelRef("openai/gpt-5"), { provider: "openai", modelId: "gpt-5" });
	assert.deepEqual(parseModelRef(" openrouter/anthropic/claude "), {
		provider: "openrouter",
		modelId: "anthropic/claude",
	});
	assert.equal(parseModelRef("no-slash"), undefined);
	assert.equal(parseModelRef("/model"), undefined);
	assert.equal(parseModelRef("provider/"), undefined);
});

function modelsUnder(id: string, name: string) {
	const faux = fauxProvider({ provider: "pi-ai-provider", models: [{ id: "model-a" }, { id: "model-b" }] });
	const models = createModels();
	models.setProvider({ ...faux.provider, id, name });
	return { faux, models };
}

it("finds a model by provider id, provider name or the model's own provider id", () => {
	const { models, faux } = modelsUnder("provider-thing", "OpenAI");
	assert.equal(findModel(models, "provider-thing/model-a")?.id, "model-a");
	assert.equal(findModel(models, "OpenAI/model-a")?.id, "model-a");
	assert.equal(findModel(models, "openai/model-a")?.id, "model-a");
	assert.equal(findModel(models, "pi-ai-provider/model-b")?.id, "model-b");
	assert.equal(findModel(models, "OpenAI/missing"), undefined);
	assert.equal(findModel(models, "missing/model-a"), undefined);
	assert.equal(findModel(models, "malformed"), undefined);
	assert.ok(faux.provider !== undefined);
});

function candidateIds(result: ReturnType<typeof collectModelCandidates>) {
	return result.candidates.map((candidate) => `${candidate.model.id}:${candidate.label}`);
}

it("recognizes a configured model in the session's offered rows", () => {
	const rows = [
		{
			provider: "prov-openai",
			name: "Personal OpenAI",
			providerName: "OpenAI",
			models: [
				{
					model: "gpt-5",
					name: "GPT-5",
					reasoning: false,
					contextWindow: 1000,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				},
			],
		},
	] as unknown as Parameters<typeof isOffered>[0];
	assert.equal(isOffered(rows, "prov-openai/gpt-5"), true);
	assert.equal(isOffered(rows, "OpenAI/gpt-5"), true);
	assert.equal(isOffered(rows, "Personal OpenAI/gpt-5"), true);
	assert.equal(isOffered(rows, "prov-openai/missing"), false);
	assert.equal(isOffered(rows, "other/gpt-5"), false);
	assert.equal(isOffered(rows, "bad"), false);
});

it("orders model candidates: configured, then fallbacks, then the active model only as a last resort", () => {
	const { models } = modelsUnder("provider-thing", "OpenAI");
	const active = { provider: "provider-thing", modelId: "model-b" };

	// No configured model: the active one.
	const plain = collectModelCandidates(models, active, { model: "", fallbackModels: [] });
	assert.deepEqual(candidateIds(plain), ["model-b:active"]);
	assert.deepEqual(plain.unresolved, []);

	// Configured model replaces the active one; fallbacks follow; repeats are dropped.
	const configured = collectModelCandidates(models, active, {
		model: "OpenAI/model-a",
		fallbackModels: ["provider-thing/model-b", "provider-thing/model-a", "missing/model-x"],
	});
	assert.deepEqual(candidateIds(configured), ["model-a:OpenAI/model-a", "model-b:provider-thing/model-b"]);
	assert.deepEqual(configured.unresolved, ["missing/model-x"]);

	// A missing configured model still tries resolved fallbacks.
	const withFallback = collectModelCandidates(models, active, {
		model: "missing/model-x",
		fallbackModels: ["OpenAI/model-a"],
	});
	assert.deepEqual(candidateIds(withFallback), ["model-a:OpenAI/model-a"]);
	assert.deepEqual(withFallback.unresolved, ["missing/model-x"]);

	// A missing configured model and nothing resolved: the active model as the last resort.
	const lastResort = collectModelCandidates(models, active, {
		model: "missing/model-x",
		fallbackModels: ["missing/model-y"],
	});
	assert.deepEqual(candidateIds(lastResort), ["model-b:active"]);
	assert.deepEqual(lastResort.unresolved, ["missing/model-x", "missing/model-y"]);

	// No active model and nothing resolved: no candidates.
	const none = collectModelCandidates(models, undefined, { model: "missing/model-x", fallbackModels: [] });
	assert.deepEqual(none.candidates, []);
});

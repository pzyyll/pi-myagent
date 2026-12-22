// The output-speed figure at the end of the session composer's footer: the model's tok/s, and a three-row detail
// popover (model time, average TTFT, output speed). It is a `footer` composer part: the footer row gives it the
// conversation (`where`), and its `order` places it after the built-in location and figures at the row's end.
//
// The data is the conversation's own `AgentConversation` view, the same held reference the transcript's figures read
// (no extra request). The figure shows the newest completed assistant message and updates as each message ends (every
// model request, not waiting for the whole turn). `pi.live`'s partial is read only to observe the message's TTFT while
// it streams, kept in browser storage (`stats.ts`); no timer runs.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	type ConversationView,
	Popover,
	useHeld,
	useMessages,
	usePopup,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef, useState } from "react";
import { durationText, messages } from "./messages.ts";
import { extStatusPlugin } from "./plugin.ts";
import {
	answerKey,
	averageTtft,
	conversationPrefix,
	generationPhase,
	latestAnswer,
	loadTtft,
	saveTtft,
	tokensPerSecond,
	ttftOf,
	withTtft,
	type TtftRecords,
	type TtftStorage,
} from "./stats.ts";
import styles from "./ext-status.module.css";

/** Reads no member by name: the view is watched through the read tick (`useWatch`). */
const NO_READ = [] as const;

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "footer", part: extStatusPlugin.id("figure"), component: TokSpeed });
	self.contribute(Translations, messages.translations);
});

/**
 * The TTFT observations of this window. One record per page (a fresh window in tests starts from its own storage),
 * loaded once from `localStorage` and written back on every new observation.
 */
const ttftByWindow = new WeakMap<object, TtftRecords>();

function windowKey(): object {
	return typeof window === "undefined" ? globalThis : window;
}

function storageOf(key: object): TtftStorage | undefined {
	try {
		return (key as { readonly localStorage?: TtftStorage }).localStorage;
	} catch {
		return undefined;
	}
}

function ttftRecords(): TtftRecords {
	const key = windowKey();
	let records = ttftByWindow.get(key);
	if (records === undefined) {
		records = loadTtft(storageOf(key));
		ttftByWindow.set(key, records);
	}
	return records;
}

/** Keeps `key`'s TTFT (the first observation wins); answers whether it was new. */
function rememberTtft(key: string, ms: number): boolean {
	const records = ttftRecords();
	const next = withTtft(records, key, ms);
	if (next === records) return false;
	const win = windowKey();
	ttftByWindow.set(win, next);
	saveTtft(storageOf(win), next);
	return true;
}

/** The footer part: nothing outside a conversation (a new-session screen's composer has no answer to show). */
export function TokSpeed({ where }: ComposerButtonProps) {
	const { session, conversation } = where;
	if (session === undefined || conversation === undefined) return null;
	return <TokSpeedFigure key={`${session}/${conversation}`} conversation={conversation} session={session} />;
}

function TokSpeedFigure(props: { readonly session: SessionId; readonly conversation: ConversationKey }) {
	const { session, conversation } = props;
	const { t } = useMessages(messages);
	const hold = useHeld(AgentConversation, { session, conversation }, NO_READ);
	const view = useWatch(hold.kind === "ready" ? hold.held.can.read?.view : undefined) as
		| ConversationView
		| null
		| undefined;
	const [, refresh] = useState(0);
	const phase = generationPhase(view);
	// Whether this figure saw the in-flight generation waiting for its first token: only then is its TTFT observed
	// from the request's start (a message joined mid-stream has no reliable TTFT).
	const sawWaiting = useRef(false);
	// Remember when the in-flight message's first content showed: its TTFT.
	useEffect(() => {
		if (phase === undefined) {
			sawWaiting.current = false;
			return;
		}
		if (phase.kind === "waiting") {
			sawWaiting.current = true;
			return;
		}
		if (!sawWaiting.current) return;
		sawWaiting.current = false;
		if (rememberTtft(answerKey(session, conversation, phase.timestamp), Date.now() - phase.timestamp))
			refresh((n) => n + 1);
	});

	const records = ttftRecords();
	const ttftAverage = averageTtft(records, conversationPrefix(session, conversation));
	const answer = latestAnswer(view);
	const answerTtft =
		answer === undefined ? undefined : ttftOf(records, answerKey(session, conversation, answer.timestamp));
	const answerTps =
		answer === undefined ? undefined : tokensPerSecond(answer.outputTokens, answer.durationMs, answerTtft);

	const none = t("none");
	const ttft = ttftAverage === undefined ? none : durationText(t, ttftAverage);
	let figure: string;
	let figureName: string;
	let modelTime = none;
	let tps = none;
	let note: string | undefined;
	if (answerTps !== undefined) {
		figure = t("figureIdle", answerTps);
		figureName = t("figureIdleName", answerTps);
		tps = figure;
		modelTime = durationText(t, answer!.durationMs);
	} else {
		figure = t("figureNone");
		figureName = t("figureEmptyName");
		note = t("emptyNote");
	}
	const state = phase?.kind ?? (answer !== undefined ? "idle" : "empty");

	const popup = usePopup();
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				aria-label={figureName}
				className={styles.figure}
				data-tok-speed=""
				data-tok-speed-state={state}
			>
				<span data-tok-speed-value="">{figure}</span>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="end" side="top" sideOffset={4}>
					<Popover.Popup aria-label={t("dialogLabel")} data-tok-speed-detail="">
						<dl className={styles.rows}>
							<div>
								<dt>{t("rowModelTime")}</dt>
								<dd data-tok-speed-time="">{modelTime}</dd>
							</div>
							<div>
								<dt>{t("rowTtft")}</dt>
								<dd data-tok-speed-ttft="">{ttft}</dd>
							</div>
							<div>
								<dt>{t("rowTps")}</dt>
								<dd data-tok-speed-tps="">{tps}</dd>
							</div>
						</dl>
						{note === undefined ? null : <p className={styles.note}>{note}</p>}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

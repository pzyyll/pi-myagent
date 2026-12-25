import {
	BACKGROUND_CONTEXT,
	defineFacet,
	Translations,
	withAbortSignal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { type ListedProvider, SessionModels, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { type Held, Popover, useHeld, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useState, useRef } from "react";
import { UsageReader, type UsageRead } from "./contract.ts";
import { shownMinor } from "./snapshot.ts";
import { messages } from "./messages.ts";
import { usagePlugin } from "./plugin.ts";
import { usageLevel } from "../../shared/usage-bar/types.ts";
import styles from "./usage.module.css";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "footer", part: usagePlugin.id("usage"), component: UsageBar });
	self.contribute(Translations, messages.translations);
});

// Official OpenCode console. Only the fixed link opens; the page sends no credential.
const OPENCODE_CONSOLE_URL = "https://opencode.ai/console";
const DEEPSEEK_USAGE_URL = "https://platform.deepseek.com/usage";
const DEEPSEEK_TOP_UP_URL = "https://platform.deepseek.com/top_up";

const MODEL = ["model"] as const,
	LIST = ["listed"] as const,
	NONE = [] as const;
export function UsageBar({ where: { session, conversation } }: ComposerButtonProps) {
	const choice = useHeld(ConversationChoice, session && conversation ? { session, conversation } : undefined, MODEL);
	const offers = useHeld(SessionModels, session ? { workspace: session, agents: "own" } : undefined, LIST);
	const reader = useHeld(UsageReader, session ? {} : undefined, NONE);
	if (!session || choice.kind !== "ready" || offers.kind !== "ready" || reader.kind !== "ready") return null;
	const rows = offers.held.data.listed.rows;
	const active = rows.find((row) => row.provider === choice.held.data.model?.provider);
	return active ? (
		<Footer
			key={JSON.stringify([session, active.provider, rows.map((row) => row.provider)])}
			session={session}
			active={active}
			rows={rows}
			reader={reader.held.plain}
		/>
	) : null;
}

type Snapshot = Extract<UsageRead, { kind: "usage" }>;
type Reader = Held<typeof UsageReader>["plain"];
function Footer({
	session,
	active,
	rows,
	reader,
}: {
	session: SessionId;
	active: ListedProvider;
	rows: readonly ListedProvider[];
	reader: Reader;
}) {
	const { t } = useMessages(messages);
	const ref = useRef(reader);
	ref.current = reader;
	const popup = usePopup();
	const [data, setData] = useState<Record<string, UsageRead | undefined>>({});
	const [hover, setHover] = useState<number>();
	const [pending, setPending] = useState(0);
	const [now, setNow] = useState(Date.now);
	const [expanded, setExpanded] = useState(false);
	const [supported, setSupported] = useState<readonly ProviderId[]>();
	const requests = useRef(new Map<ProviderId, AbortController>());
	const load = useCallback(
		async (provider: ProviderId, refresh = false) => {
			const inflight = requests.current;
			if (inflight.has(provider)) return;
			const abort = new AbortController();
			inflight.set(provider, abort);
			setPending(inflight.size);
			let result: UsageRead | undefined;
			try {
				result = await ref.current.readUsage(
					{ session, provider, refresh },
					withAbortSignal(abort.signal, BACKGROUND_CONTEXT),
				);
			} catch {
				// A refusal removes any prior reading without exposing the account.
			} finally {
				if (inflight.get(provider) === abort) {
					inflight.delete(provider);
					setPending(inflight.size);
					setData((old) => ({ ...old, [provider]: result }));
				}
			}
		},
		[session],
	);
	useEffect(() => {
		const inflight = requests.current;
		let mounted = true;
		const poll = () => {
			if (mounted && document.visibilityState !== "hidden") void load(active.provider);
		};
		queueMicrotask(poll);
		const timer = setInterval(poll, 120000);
		document.addEventListener("visibilitychange", poll);
		return () => {
			mounted = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", poll);
			for (const request of inflight.values()) request.abort();
			inflight.clear();
		};
	}, [active.provider, load]);
	useEffect(() => {
		if (!popup.open) {
			setExpanded(false);
			return;
		}
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 30000);
		const abort = new AbortController();
		void ref.current
			.supported(
				{ session, providers: rows.map((row) => row.provider) },
				withAbortSignal(abort.signal, BACKGROUND_CONTEXT),
			)
			.then((ids) => setSupported(ids))
			.catch(() => setSupported([]));
		return () => {
			clearInterval(timer);
			abort.abort();
		};
	}, [popup.open, session, rows]);
	useEffect(() => {
		if (!popup.open || !expanded) return;
		for (const row of rows) if (row.provider !== active.provider) void load(row.provider);
	}, [popup.open, expanded, rows, active.provider, load]);
	const current = data[active.provider];
	if (current === undefined && requests.current.has(active.provider)) {
		return (
			<span className={styles.trigger} role="status" aria-label={t("title")}>
				<SquareSpinner />
			</span>
		);
	}
	if (!current || current.kind === "unsupported") return null;
	const face = current.kind === "usage" && current.wallet !== undefined ? moneyFace(current.wallet) : undefined;
	const labels =
		current.kind === "usage"
			? current.windows.length > 0
				? current.windows.map((w) => `${t(w.id)} · ${t("remaining", percent(100 - w.usedPercent))}`)
				: face === undefined
					? []
					: [`${face.symbol}${face.integer}`]
			: [t(current.kind)];
	const ordered = [active, ...rows.filter((row) => row.provider !== active.provider)];
	const shown = expanded ? ordered : ordered.filter((row) => row.provider === active.provider);
	const more = ordered.some((row) => {
		if (row.provider === active.provider) return false;
		const sample = data[row.provider];
		if (sample !== undefined) return sample.kind !== "unsupported";
		return supported?.includes(row.provider) ?? false;
	});
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				className={
					face !== undefined && current.kind === "usage" && current.windows.length === 0
						? `${styles.trigger} ${styles.money}`
						: styles.trigger
				}
				aria-label={[t("title"), active.name, ...labels].join(", ")}
			>
				{current.kind === "usage" && current.windows.length > 0 ? (
					<Ring data={current} hover={hover} onHover={setHover} />
				) : face !== undefined ? (
					<>
						<span className={styles.symbol} data-symbol="">
							{face.symbol}
						</span>
						<span className={styles.amount} data-amount="">
							{face.integer}
						</span>
					</>
				) : (
					<span className={styles.empty}>◇</span>
				)}
				{!popup.open && hover !== undefined && (
					<span role="tooltip" className={styles.tip}>
						{labels[hover]}
					</span>
				)}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="start" side="top" sideOffset={6}>
					<Popover.Popup aria-label={t("title")} className={styles.panel} initialFocus={false}>
						<div className={styles.line}>
							<strong>{t("title")}</strong>
							<button
								type="button"
								disabled={pending > 0}
								onClick={() => {
									for (const row of shown) void load(row.provider, true);
								}}
							>
								{t("refresh")}
							</button>
						</div>
						{shown.map(({ name, provider }) => {
							const sample = data[provider];
							if (!sample || sample.kind === "unsupported") return null;
							return (
								<section key={provider}>
									<div className={styles.head}>
										<strong>{name}</strong>
										{sample.kind === "usage" && sample.channel === "go" && (
											<a href={OPENCODE_CONSOLE_URL} target="_blank" rel="noopener noreferrer">
												{t("usageLink")}
											</a>
										)}
										{sample.kind === "usage" && sample.channel === "deepseek" && (
											<span className={styles.links}>
												<a href={DEEPSEEK_USAGE_URL} target="_blank" rel="noopener noreferrer">
													{t("usageLink")}
												</a>
												<a href={DEEPSEEK_TOP_UP_URL} target="_blank" rel="noopener noreferrer">
													{t("topUp")}
												</a>
											</span>
										)}
									</div>
									{sample.kind !== "usage" ? (
										<div>{t(sample.kind)}</div>
									) : (
										<>
											{sample.windows.map((w, i) => {
												const left = 100 - w.usedPercent;
												const seconds =
													w.resetsAt === undefined
														? undefined
														: Math.max(0, Math.floor((w.resetsAt - now) / 1000));
												const days = seconds === undefined ? 0 : Math.floor(seconds / 86400);
												const hours = seconds === undefined ? 0 : Math.floor((seconds % 86400) / 3600);
												const minutes = seconds === undefined ? 0 : Math.floor((seconds % 3600) / 60);
												return (
													<div className={styles.window} key={i} data-level={usageLevel(w.usedPercent)}>
														<div className={styles.line}>
															<span>
																{t(w.id)} {w.rateLimited && t("limited")}
															</span>
															<span>{t("used", percent(w.usedPercent))}</span>
														</div>
														<div className={styles.track}>
															<div style={{ width: `${left}%` }} />
														</div>
														<div className={styles.line}>
															<span className={styles.remaining}>{t("remaining", percent(left))}</span>
															{seconds !== undefined && <span>{t("reset", days, hours, minutes)}</span>}
														</div>
													</div>
												);
											})}
											{sample.wallet && (
												<div className={styles.wallets}>
													<div>
														<span>{t("available")}</span>
														<strong>{moneyText(sample.wallet.currency, sample.wallet.toppedUp)}</strong>
													</div>
													<div>
														<span>{t("granted")}</span>
														<strong>{moneyText(sample.wallet.currency, sample.wallet.granted)}</strong>
													</div>
												</div>
											)}
											{sample.balance && (
												<div className={styles.line}>
													{t(sample.balance.kind)}
													<span>
														{sample.balance.kind === "prepaid"
															? `$${(sample.balance.amount / 100).toFixed(2)}`
															: sample.balance.amount}
													</span>
												</div>
											)}
										</>
									)}
								</section>
							);
						})}
						{more && (
							<button type="button" className={styles.expand} onClick={() => setExpanded((open) => !open)}>
								{t(expanded ? "collapse" : "expand")}
							</button>
						)}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
function percent(value: number) {
	return Math.round(value * 10) / 10;
}

type Wallet = NonNullable<Extract<UsageRead, { kind: "usage" }>["wallet"]>;

function moneyFace(wallet: Wallet): { symbol: string; integer: number } {
	return { symbol: wallet.currency === "CNY" ? "¥" : "$", integer: Math.trunc(shownMinor(wallet) / 100) };
}

function moneyText(currency: Wallet["currency"], minor: number): string {
	const symbol = currency === "CNY" ? "¥" : "$";
	return `${symbol}${(minor / 100).toFixed(2)}`;
}

const GAP = 22;
// The two-window Codex ring: a short upper arc and a lower arc that is twice as long.
const TWO_WINDOW_GAP = 30;

/** Each arc's rotation and span in degrees, in window order. */
function arcs(count: number): readonly { readonly start: number; readonly span: number }[] {
	if (count === 1) return [{ start: -90, span: 360 }];
	if (count === 2) {
		const span = (360 - 2 * TWO_WINDOW_GAP) / 3;
		return [
			{ start: -90 - span / 2, span },
			{ start: 90 - span, span: span * 2 },
		];
	}
	const sector = 360 / count;
	const span = sector - GAP;
	return Array.from({ length: count }, (_, i) => ({
		start: -90 + (i - 0.5) * sector + GAP / 2,
		span,
	}));
}
function SquareSpinner() {
	return (
		<svg className={styles.spin} width="20" height="20" viewBox="0 0 28 28" aria-hidden="true">
			<rect
				x="7.91"
				y="7.91"
				width="12.18"
				height="12.18"
				rx="2.79"
				transform="rotate(45 14 14)"
				fill="currentColor"
				fillOpacity={0.22}
			/>
		</svg>
	);
}
function Ring({
	data,
	hover,
	onHover,
}: {
	data: Snapshot;
	hover: number | undefined;
	onHover: (index?: number) => void;
}) {
	const count = data.windows.length;
	const layout = arcs(count);
	return (
		<svg width="20" height="20" viewBox="0 0 28 28" aria-hidden="true" fill="none">
			<rect
				x="9.94"
				y="9.94"
				width="8.12"
				height="8.12"
				rx="1.86"
				transform="rotate(45 14 14)"
				fill="currentColor"
				fillOpacity={0.22}
			/>
			{data.windows.map((w, i) => {
				const remaining = 100 - w.usedPercent;
				const single = count === 1;
				const { start, span } = layout[i]!;
				// Lower arcs end on the left. A single ring opens its used gap at 12 o'clock, so the remainder stays on the left.
				const anchorAtEnd = !single && i > 0;
				const filled = (span * remaining) / 100;
				return (
					<g
						key={w.id}
						transform={`rotate(${start} 14 14)`}
						stroke="currentColor"
						strokeWidth="2.6"
						strokeLinecap="round"
						className={styles.segment}
						data-level={usageLevel(w.usedPercent)}
						data-hover={hover === undefined ? undefined : hover === i}
						onMouseEnter={() => onHover(i)}
						onMouseLeave={() => onHover()}
					>
						<circle
							cx="14"
							cy="14"
							r="11.5"
							pathLength="360"
							strokeDasharray={`${span} 360`}
							stroke="transparent"
							strokeWidth="6"
							strokeLinecap="butt"
						/>
						<circle
							className={styles.arc}
							cx="14"
							cy="14"
							r="11.5"
							pathLength="360"
							strokeDasharray={`${span} 360`}
							strokeOpacity={0.32}
						/>
						{remaining > 0 && (
							<circle
								cx="14"
								cy="14"
								r="11.5"
								pathLength="360"
								className={`${styles.arc} ${styles.fill}`}
								strokeOpacity={0.62}
								strokeDasharray={single ? `${filled} ${span - filled}` : `${filled} 360`}
								strokeDashoffset={single ? filled : anchorAtEnd ? filled - span : 0}
							/>
						)}
					</g>
				);
			})}
		</svg>
	);
}

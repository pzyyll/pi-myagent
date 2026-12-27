// The notifications plugin on the Pi server: the existing local port lookup for workers, and the authorized, transient
// worker-to-page relay for run notifications. A host-wide local hub owns the shared revision, payloads and election;
// each per-principal remote relay object delegates to it after verifying the worker, a local loopback page and the
// signed-in person's SessionAccess read right. A local page whose foreground document already shows the notice's
// session marks the notice seen; it is then handled without a browser or native alert.

import {
	allow,
	constant,
	type Admission,
	type Admit,
	type Ctx,
	defineFacet,
	type FacetHost,
	type Implementation,
	forbidden,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { callerKey, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import {
	NOTICE_CLAIM_DEADLINE_MS,
	NOTICE_SELECTION_WINDOW_MS,
	NotificationAddress,
	RunNotificationHub,
	RunNotificationRelay,
} from "./address.ts";

/** What one offer answers when the server chooses the winner: only the winning local page receives title and body. */
type OfferAnswer =
	| { readonly won: false }
	| {
			readonly won: true;
			readonly notice: string;
			readonly session: SessionId;
			readonly title: string;
			readonly body: string;
	  };

type OpenNotice = {
	readonly notice: string;
	readonly session: SessionId;
	readonly title: string;
	readonly body: string;
};

type OfferRecord = {
	readonly key: string;
	readonly tab: string;
	readonly person: string;
	readonly target: boolean;
	readonly active: number;
	readonly resolve: (answer: OfferAnswer) => void;
	readonly promise: Promise<OfferAnswer>;
};

type NoticeStatus = "open" | "electing" | "claimed" | "done";

type Notice = {
	readonly id: string;
	readonly runKey: string;
	readonly session: SessionId;
	readonly run: string;
	readonly title: string;
	readonly body: string;
	status: NoticeStatus;
	readonly waiters: ((accepted: boolean) => void)[];
	readonly offers: Map<string, OfferRecord>;
	winner?: OfferRecord;
	readonly expiresAt: number;
	expiryTimer?: ReturnType<typeof setTimeout>;
	selectionTimer?: ReturnType<typeof setTimeout>;
};

const ADMITTED: Admission<Record<string, never>> = allow({});
const admit: Admit<typeof RunNotificationRelay, PiRoamPrincipal> = () => constant(ADMITTED);

/**
 * Whether `origin` is a loopback page origin for this server's actual listening port. Chord's HTTP admission gives a
 * loopback origin only to a connection on a loopback socket without forwarded headers; other origins are remote.
 */
export function isLocalNotificationOrigin(origin: string | undefined, port: number | undefined): boolean {
	if (origin === undefined || port === undefined || !Number.isInteger(port) || port <= 0) return false;
	return (
		origin === `http://127.0.0.1:${port}` ||
		origin === `http://localhost:${port}` ||
		origin === `http://[::1]:${port}`
	);
}

/** Total order of tab offers: target showing in Coding first, then latest activity, then stable tab ID (and person). */
export function compareNoticeOffers(
	first: { readonly target: boolean; readonly active: number; readonly tab: string; readonly person: string },
	second: { readonly target: boolean; readonly active: number; readonly tab: string; readonly person: string },
): number {
	if (first.target !== second.target) return first.target ? -1 : 1;
	if (first.active !== second.active) return second.active - first.active;
	if (first.tab !== second.tab) return first.tab < second.tab ? -1 : 1;
	if (first.person !== second.person) return first.person < second.person ? -1 : 1;
	return 0;
}

/** Serves the host-wide hub and the per-principal remote relay on `host`. */
function serveRelay(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(RunNotificationHub, (_params, self): Implementation<typeof RunNotificationHub> => {
		const notices = new Map<string, Notice>();
		const activeByRun = new Map<string, string>();
		const revision = self.writable(0);
		let currentRevision = 0;
		let disposed = false;

		const bump = (): void => {
			if (disposed) return;
			currentRevision += 1;
			revision.set(currentRevision);
		};

		const removeNotice = (notice: Notice): boolean => {
			if (notices.get(notice.id) !== notice) return false;
			notices.delete(notice.id);
			if (activeByRun.get(notice.runKey) === notice.id) activeByRun.delete(notice.runKey);
			if (notice.expiryTimer !== undefined) clearTimeout(notice.expiryTimer);
			if (notice.selectionTimer !== undefined) clearTimeout(notice.selectionTimer);
			notice.expiryTimer = undefined;
			notice.selectionTimer = undefined;
			return true;
		};

		/** End a notice: resolve every waiting worker and pending offer, forget its payload and announce the change. An accepted notice was handled by a page, shown or already in the foreground. */
		const finishNotice = (notice: Notice, accepted: boolean): boolean => {
			if (!removeNotice(notice)) return false;
			notice.status = "done";
			const offers = [...notice.offers.values()];
			notice.offers.clear();
			for (const offer of offers) offer.resolve({ won: false });
			notice.winner = undefined;
			const waiters = notice.waiters.splice(0);
			for (const waiter of waiters) waiter(accepted);
			bump();
			return true;
		};

		const chooseWinner = (notice: Notice): void => {
			notice.selectionTimer = undefined;
			if (notice.status !== "electing") return;
			const offers = [...notice.offers.values()];
			offers.sort(compareNoticeOffers);
			const winner = offers[0];
			if (winner === undefined) {
				notice.status = "open";
				return;
			}
			notice.status = "claimed";
			notice.winner = winner;
			notice.offers.clear();
			for (const offer of offers) {
				if (offer === winner) {
					offer.resolve({
						won: true,
						notice: notice.id,
						session: notice.session,
						title: notice.title,
						body: notice.body,
					});
				} else {
					offer.resolve({ won: false });
				}
			}
			bump();
		};

		const dispose = (): void => {
			disposed = true;
			for (const notice of notices.values()) {
				removeNotice(notice);
				notice.status = "done";
				const offers = [...notice.offers.values()];
				notice.offers.clear();
				for (const offer of offers) offer.resolve({ won: false });
				notice.winner = undefined;
				const waiters = notice.waiters.splice(0);
				for (const waiter of waiters) waiter(false);
			}
			notices.clear();
			activeByRun.clear();
		};
		self.open(
			async () => null,
			() => dispose(),
		);

		return {
			revision: self.derive([revision], ([value]) => value),

			announce: (args: {
				readonly session: SessionId;
				readonly run: string;
				readonly title: string;
				readonly body: string;
			}): Promise<{ readonly accepted: boolean }> => {
				const runKey = `${args.session}\u0000${args.run}`;
				const existingId = activeByRun.get(runKey);
				const existing = existingId === undefined ? undefined : notices.get(existingId);
				if (existing !== undefined) {
					return new Promise((resolve) => existing.waiters.push((accepted) => resolve({ accepted })));
				}
				const notice: Notice = {
					id: uuidv7(),
					runKey,
					session: args.session,
					run: args.run,
					title: args.title,
					body: args.body,
					status: "open",
					waiters: [],
					offers: new Map(),
					expiresAt: Date.now() + NOTICE_CLAIM_DEADLINE_MS,
				};
				notices.set(notice.id, notice);
				activeByRun.set(runKey, notice.id);
				notice.expiryTimer = setTimeout(() => finishNotice(notice, false), NOTICE_CLAIM_DEADLINE_MS);
				bump();
				return new Promise((resolve) => notice.waiters.push((accepted) => resolve({ accepted })));
			},

			open: async (): Promise<OpenNotice[]> => {
				const found: OpenNotice[] = [];
				for (const notice of notices.values()) {
					if (notice.status === "claimed" || notice.status === "done") continue;
					if (Date.now() >= notice.expiresAt) {
						finishNotice(notice, false);
						continue;
					}
					found.push({ notice: notice.id, session: notice.session, title: notice.title, body: notice.body });
				}
				return found;
			},

			sessionOf: async ({ notice: id }: { readonly notice: string }): Promise<SessionId | null> => {
				return notices.get(id)?.session ?? null;
			},

			offer: async (args: {
				readonly notice: string;
				readonly tab: string;
				readonly target: boolean;
				readonly active: number;
				readonly person: string;
			}): Promise<OfferAnswer> => {
				const notice = notices.get(args.notice);
				if (notice === undefined || (notice.status !== "open" && notice.status !== "electing"))
					return { won: false };
				if (Date.now() >= notice.expiresAt) {
					finishNotice(notice, false);
					return { won: false };
				}
				const key = `${args.person}:${args.tab}`;
				const existing = notice.offers.get(key);
				if (existing !== undefined) return existing.promise;
				let release!: (answer: OfferAnswer) => void;
				const promise = new Promise<OfferAnswer>((resolve) => {
					release = resolve;
				});
				const record: OfferRecord = {
					key,
					tab: args.tab,
					person: args.person,
					target: args.target,
					active: Number.isFinite(args.active) ? args.active : 0,
					resolve: release,
					promise,
				};
				notice.offers.set(key, record);
				if (notice.status === "open") {
					notice.status = "electing";
					notice.selectionTimer = setTimeout(() => chooseWinner(notice), NOTICE_SELECTION_WINDOW_MS);
				}
				return promise;
			},

			accepted: async ({
				notice: id,
				tab,
				person,
			}: {
				readonly notice: string;
				readonly tab: string;
				readonly person: string;
			}): Promise<boolean> => {
				const notice = notices.get(id);
				const winner = notice?.winner;
				if (notice === undefined || notice.status !== "claimed" || winner === undefined) return false;
				if (winner.person !== person || winner.tab !== tab) return false;
				if (Date.now() >= notice.expiresAt) {
					finishNotice(notice, false);
					return false;
				}
				return finishNotice(notice, true);
			},

			failed: async ({
				notice: id,
				tab,
				person,
			}: {
				readonly notice: string;
				readonly tab: string;
				readonly person: string;
			}): Promise<boolean> => {
				const notice = notices.get(id);
				const winner = notice?.winner;
				if (notice === undefined || notice.status !== "claimed" || winner === undefined) return false;
				if (winner.person !== person || winner.tab !== tab) return false;
				return finishNotice(notice, false);
			},

			withdraw: async ({
				notice: id,
				tab,
				person,
			}: {
				readonly notice: string;
				readonly tab: string;
				readonly person: string;
			}): Promise<boolean> => {
				const notice = notices.get(id);
				if (notice === undefined) return false;
				const key = `${person}:${tab}`;
				const record = notice.offers.get(key);
				if (record !== undefined) {
					notice.offers.delete(key);
					record.resolve({ won: false });
					if (notice.status === "electing" && notice.offers.size === 0) {
						if (notice.selectionTimer !== undefined) clearTimeout(notice.selectionTimer);
						notice.selectionTimer = undefined;
						notice.status = "open";
						bump();
					}
					return true;
				}
				const winner = notice.winner;
				if (notice.status === "claimed" && winner !== undefined && winner.person === person && winner.tab === tab) {
					return finishNotice(notice, false);
				}
				return false;
			},

			seen: async ({ notice: id }: { readonly notice: string }): Promise<boolean> => {
				const notice = notices.get(id);
				if (notice === undefined) return false;
				return finishNotice(notice, true);
			},
		};
	});

	host.serve(
		RunNotificationRelay,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const hub = self.get(RunNotificationHub, {});

			/** A loopback page origin for this server's actual listening port; admission gives loopback only to local sockets. */
			const isLocalOrigin = (origin: string | undefined): boolean =>
				isLocalNotificationOrigin(origin, runtime.value.listening()?.port);

			/** Whether person `person` currently has the session's read tick, checked by the server's SessionAccess. */
			const mayRead = async (ctx: Ctx<PiRoamPrincipal>, person: PersonId, session: SessionId): Promise<boolean> => {
				try {
					const ref = await ctx.get(SessionAccess, {
						session,
						callerKey: callerKey({ kind: "person", person, name: "" }),
					});
					try {
						const answer = ref.answer.value as { readonly ticks?: readonly string[] } | null | undefined;
						return answer !== null && answer !== undefined && answer.ticks?.includes("read") === true;
					} finally {
						ref.release();
					}
				} catch {
					return false;
				}
			};

			return {
				revision: hub.revision,

				announce: (
					args: {
						readonly session: SessionId;
						readonly run: string;
						readonly title: string;
						readonly body: string;
					},
					ctx: Ctx<PiRoamPrincipal>,
				): Promise<{ readonly accepted: boolean }> => {
					const principal = ctx.principal;
					if (principal?.kind !== "worker" || principal.session !== args.session) {
						throw forbidden("notifications: only the session's worker announces its run");
					}
					return hub.announce(args, ctx);
				},

				pending: async (
					_args: Record<string, never>,
					ctx: Ctx<PiRoamPrincipal>,
				): Promise<{ readonly notice: string; readonly session: SessionId }[]> => {
					const principal = ctx.principal;
					if (principal?.kind !== "person" || !isLocalOrigin(ctx.admittedOrigin)) return [];
					const access = new Map<string, boolean>();
					const found: { readonly notice: string; readonly session: SessionId }[] = [];
					for (const notice of await hub.open({}, ctx)) {
						let allowed = access.get(notice.session);
						if (allowed === undefined) {
							allowed = await mayRead(ctx, principal.person, notice.session);
							access.set(notice.session, allowed);
						}
						if (allowed) found.push({ notice: notice.notice, session: notice.session });
					}
					return found;
				},

				offer: async (
					args: {
						readonly notice: string;
						readonly tab: string;
						readonly target: boolean;
						readonly active: number;
					},
					ctx: Ctx<PiRoamPrincipal>,
				): Promise<OfferAnswer> => {
					const principal = ctx.principal;
					if (principal?.kind !== "person" || !isLocalOrigin(ctx.admittedOrigin)) return { won: false };
					const session = await hub.sessionOf({ notice: args.notice }, ctx);
					if (session === null) return { won: false };
					if (!(await mayRead(ctx, principal.person, session))) return { won: false };
					return hub.offer({ ...args, person: principal.person }, ctx);
				},

				accepted: async (
					args: { readonly notice: string; readonly tab: string },
					ctx: Ctx<PiRoamPrincipal>,
				): Promise<boolean> => {
					const principal = ctx.principal;
					if (principal?.kind !== "person" || !isLocalOrigin(ctx.admittedOrigin)) return false;
					const session = await hub.sessionOf({ notice: args.notice }, ctx);
					if (session === null) return false;
					if (!(await mayRead(ctx, principal.person, session))) {
						await hub.failed({ notice: args.notice, tab: args.tab, person: principal.person }, ctx);
						return false;
					}
					return hub.accepted({ notice: args.notice, tab: args.tab, person: principal.person }, ctx);
				},

				failed: async (
					args: { readonly notice: string; readonly tab: string },
					ctx: Ctx<PiRoamPrincipal>,
				): Promise<boolean> => {
					const principal = ctx.principal;
					if (principal?.kind !== "person" || !isLocalOrigin(ctx.admittedOrigin)) return false;
					return hub.failed({ notice: args.notice, tab: args.tab, person: principal.person }, ctx);
				},

				withdraw: async (
					args: { readonly notice: string; readonly tab: string },
					ctx: Ctx<PiRoamPrincipal>,
				): Promise<boolean> => {
					const principal = ctx.principal;
					if (principal?.kind !== "person" || !isLocalOrigin(ctx.admittedOrigin)) return false;
					return hub.withdraw({ notice: args.notice, tab: args.tab, person: principal.person }, ctx);
				},

				seen: async (args: { readonly notice: string }, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> => {
					const principal = ctx.principal;
					if (principal?.kind !== "person" || !isLocalOrigin(ctx.admittedOrigin)) return false;
					const session = await hub.sessionOf({ notice: args.notice }, ctx);
					if (session === null) return false;
					if (!(await mayRead(ctx, principal.person, session))) return false;
					return hub.seen({ notice: args.notice }, ctx);
				},

				checkAccess: async (args: { readonly session: SessionId }, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> => {
					const principal = ctx.principal;
					if (principal?.kind !== "person" || !isLocalOrigin(ctx.admittedOrigin)) return false;
					return mayRead(ctx, principal.person, args.session);
				},
			};
		},
		{ admit },
	);
}

export default defineFacet((host) => {
	host.serve(NotificationAddress, (_params, principal, self) => {
		if (principal.kind !== "worker") throw forbidden("notifications: only a session worker can read the local port");
		const runtime = self.registry(ServerRuntime);
		return { port: async () => runtime.value.listening()?.port ?? 0 };
	});
	serveRelay(host);
});

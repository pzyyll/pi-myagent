import { arr, bool, lit, method, nul, num, obj, Server, SessionId, str, union } from "@earendil-works/pi-roam/v1";
import { notificationsPlugin } from "./plugin.ts";

export const NotificationAddress = notificationsPlugin.remote("address", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	methods: { port: method(obj({}), num()) },
});

/** How long a run notice waits for a browser page to claim, accept, or mark it seen before native fallback. */
export const NOTICE_CLAIM_DEADLINE_MS = 1_000;

/** How long the server collects offers from local eligible tabs before choosing the single winner. */
export const NOTICE_SELECTION_WINDOW_MS = 120;

const NoticeId = str({ min: 1, max: 128 });
const TabId = str({ min: 1, max: 128 });
const PersonKey = str({ min: 1, max: 128 });
const Title = str({ min: 1, max: 1_000 });
const Body = str({ min: 1, max: 1_000 });
const RunId = str({ min: 1, max: 200 });

/** An open run notice as an eligible local page may see it before claiming: no title or summary yet. */
const OfferedNotice = obj({ notice: NoticeId, session: SessionId });

/** An open notice with its private payload, for the server's trusted relay object only (never a page contract). */
const OpenNotice = obj({ notice: NoticeId, session: SessionId, title: Title, body: Body });

/** The single winner's answer: the private title and summary go only to the winning local page. */
const OfferResult = union([
	obj({ won: lit(false) }),
	obj({ won: lit(true), notice: NoticeId, session: SessionId, title: Title, body: Body }),
]);

/**
 * The server-wide relay state, one local object per server host: it owns the transient notice payloads, timers and
 * single-winner election shared by the per-principal remote relay objects. Local contracts are server code only.
 */
export const RunNotificationHub = notificationsPlugin.local("run-notification-hub", {
	version: 1,
	params: {},
	members: {
		revision: num(),
		announce: method(obj({ session: SessionId, run: RunId, title: Title, body: Body }), obj({ accepted: bool() })),
		open: method(obj({}), arr(OpenNotice)),
		sessionOf: method(obj({ notice: NoticeId }), union([SessionId, nul()])),
		offer: method(
			obj({ notice: NoticeId, tab: TabId, target: bool(), active: num(), person: PersonKey }),
			OfferResult,
		),
		accepted: method(obj({ notice: NoticeId, tab: TabId, person: PersonKey }), bool()),
		failed: method(obj({ notice: NoticeId, tab: TabId, person: PersonKey }), bool()),
		withdraw: method(obj({ notice: NoticeId, tab: TabId, person: PersonKey }), bool()),
		seen: method(obj({ notice: NoticeId }), bool()),
	},
});

/**
 * The transient worker-to-page run-notification relay. The state is only a numeric revision; run title, summary and
 * target stay in server memory behind methods that verify the worker, local loopback pages and SessionAccess.
 */
export const RunNotificationRelay = notificationsPlugin.remote("run-notification-relay", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { revision: num() },
	methods: {
		/** A session worker announces its own run end; resolves accepted true once a page handled it: it displayed the browser notification or reported the session already in the foreground. */
		announce: method(obj({ session: SessionId, run: RunId, title: Title, body: Body }), obj({ accepted: bool() })),
		/** Local signed-in pages with read access receive the open notices' opaque ids and session ids. */
		pending: method(obj({}), arr(OfferedNotice)),
		/** A local eligible page offers to own one notice with its priority; resolves when the server chooses the winner. */
		offer: method(obj({ notice: NoticeId, tab: TabId, target: bool(), active: num() }), OfferResult),
		/** The winning page confirms it constructed the browser Notification; the worker then suppresses native delivery. */
		accepted: method(obj({ notice: NoticeId, tab: TabId }), bool()),
		/** The winning page could not construct the browser Notification; native fallback follows. */
		failed: method(obj({ notice: NoticeId, tab: TabId }), bool()),
		/** A page that unmounted, signed out or closed withdraws an offer or an unaccepted win. */
		withdraw: method(obj({ notice: NoticeId, tab: TabId }), bool()),
		/** A local eligible page reports that the notice's target session is already focused in its foreground document. */
		seen: method(obj({ notice: NoticeId }), bool()),
		/** A click rechecks the signed-in page's current read access to the target session before navigating. */
		checkAccess: method(obj({ session: SessionId }), bool()),
	},
});

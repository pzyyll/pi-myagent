// Where a run notification points: the session's workspace opened in Pi Roam's Coding app. Only trusted session IDs and
// fixed Pi Roam routes are accepted here; no message text or arbitrary launch URL becomes a target.

import type { SessionId, ViewId, WorkspaceId } from "@earendil-works/pi-roam/v1";

/** The Coding app's registered id: the app a clicked run notification selects. */
export const CODING_APP_ID = "pi.coding.app" as ViewId;

/** The page-links target for one session (its workspace). */
export type CodingSessionTarget = { readonly kind: "workspace"; readonly workspace: WorkspaceId };

/** The page-links destination selecting the Coding app. */
export type CodingAppDestination = { readonly kind: "app"; readonly app: ViewId };

/** The target of one session's workspace for Pi Roam's supported page links. */
export function sessionTarget(session: SessionId): CodingSessionTarget {
	return { kind: "workspace", workspace: session as unknown as WorkspaceId };
}

/** The destination explicitly selecting the Coding app. */
export function codingAppDestination(): CodingAppDestination {
	return { kind: "app", app: CODING_APP_ID };
}

/** The local Pi Roam arrival path for a session in Coding; derived only from the session ID and the fixed app ID. */
export function sessionCodingPath(session: SessionId): string {
	return `/at/w/${session}?app=${CODING_APP_ID}`;
}

/** The Windows protocol-toast URL for a session on the local server `port`; undefined when no port is known. */
export function sessionCodingUrl(session: SessionId, port: number): string | undefined {
	return Number.isInteger(port) && port > 0 ? `http://127.0.0.1:${port}${sessionCodingPath(session)}` : undefined;
}

/** The page-view fields needed to tell whether a tab already shows the session in Coding. */
export type ShownForCoding = {
	readonly kind: string;
	readonly app?: { readonly id?: string };
	readonly target?: { readonly kind: string; readonly workspace?: string };
};

/** Whether the page currently shows `session` in the Coding app; such a tab is not navigated or reloaded again. */
export function showsSessionInCoding(shown: ShownForCoding | undefined, session: SessionId): boolean {
	return (
		shown?.kind === "app" &&
		shown.app?.id === CODING_APP_ID &&
		shown.target?.kind === "workspace" &&
		shown.target.workspace === session
	);
}

const CODING_SESSION_URL = /^http:\/\/127\.0\.0\.1:(\d+)\/at\/w\/([A-Za-z0-9_-]+)\?app=pi\.coding\.app$/;

/** Whether `url` is exactly one local Pi Roam Coding-session arrival URL made from trusted ids and a real port. */
export function isCodingSessionUrl(url: string): boolean {
	const match = CODING_SESSION_URL.exec(url);
	if (match === null) return false;
	const port = Number(match[1]);
	return Number.isInteger(port) && port > 0 && port <= 65_535;
}

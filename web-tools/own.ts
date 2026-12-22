// What the web tools plugin's own facets share: the server object the agents' tools call (`WebTools`) and the shapes
// of its answers. Not in a contract: only the plugin's own worker facet holds it.

import {
	arr,
	bool,
	lit,
	method,
	obj,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { MAX_QUERY_CODE_POINTS, MAX_SEARCH_QUERIES, MAX_URL_CODE_POINTS, type SearchSource } from "./deepseek.ts";
import { webToolsPlugin } from "./plugin.ts";

/** One search source, as the tools answer it. */
export const SearchSourceSchema = obj({
	url: str(),
	title: opt(str()),
	snippet: opt(str()),
	summary: opt(str()),
	publishedAt: opt(str()),
});

/** The search tool's value: ranked sources and whether the output limit cut them. */
export const SearchAnswer = obj({ sources: arr(SearchSourceSchema), truncated: bool() });

/** The search tool's value. */
export type SearchAnswer = { sources: SearchSource[]; truncated: boolean };

/** The fetch tool's value: the URL, status 200, clipped title, Markdown content and whether the limit cut it. */
export const FetchAnswer = obj({
	url: str(),
	statusCode: lit(200),
	title: opt(str()),
	body: obj({ kind: lit("text"), content: str() }),
	truncated: bool(),
});

/** The fetch tool's value. */
export type FetchAnswer = {
	url: string;
	statusCode: 200;
	title?: string;
	body: { kind: "text"; content: string };
	truncated: boolean;
};

/** What `WebTools.search` answers: the bounded search output, or a safe error message. */
export const SearchReply = union([
	obj({ kind: lit("ok"), output: SearchAnswer }),
	obj({ kind: lit("error"), message: str() }),
]);

/** What `WebTools.search` answers (see `SearchReply`). */
export type SearchReply = Static<typeof SearchReply>;

/** What `WebTools.fetch` answers: the bounded page, or a safe error message. */
export const FetchReply = union([
	obj({ kind: lit("ok"), output: FetchAnswer }),
	obj({ kind: lit("error"), message: str() }),
]);

/** What `WebTools.fetch` answers (see `FetchReply`). */
export type FetchReply = Static<typeof FetchReply>;

/**
 * The DeepSeek Search and Fetch APIs for a session's agents (held by session workers only, admitted with their
 * session): `search` merges the queries' sources in rank order, `fetch` returns a page's bounded Markdown.
 */
export const WebTools = webToolsPlugin.remote("web-tools", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		search: method(
			obj({
				queries: arr(str({ min: 1, max: MAX_QUERY_CODE_POINTS }), { min: 1, max: MAX_SEARCH_QUERIES }),
			}),
			SearchReply,
		),
		fetch: method(obj({ url: str({ min: 1, max: MAX_URL_CODE_POINTS }) }), FetchReply),
	},
});

// The kind of this plugin: one SuperGrok account, a model provider made by a person who signed in.
// Its rows' shapes and the model catalog's shapes are here too: data only, every facet imports them.

import { arr, bool, editor, num, obj, oneOf, opt, str } from "@earendil-works/pi-roam/v1";
import { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { xaiSuperGrokPlugin } from "./plugin.ts";

/** The pi-ai provider type of its models: this plugin's own, apart from the built-in `xai`. */
export const SUPERGROK_PROVIDER = "xai-supergrok" as const;

/** A model provider for one SuperGrok subscription sign-in. Its auth is per account, not per model. */
export const GrokAccountKind = xaiSuperGrokPlugin.thing("account", {
	implements: ModelProvider,
	version: 1,
	// A person signs in; an agent asks.
	make: { atLeast: editor, for: "people" },
	ticks: {},
	input: obj({ attempt: AttemptId }),
});

/** The wire values of Responses `reasoning.effort`. */
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;

/** One reasoning effort value (see `REASONING_EFFORTS`). */
export const ReasoningEffortWire = oneOf(...REASONING_EFFORTS);

/** One model as the catalog keeps it. */
export const CatalogModelSchema = obj({
	id: str(),
	name: str(),
	reasoning: bool(),
	reasoningEfforts: opt(arr(ReasoningEffortWire)),
	input: arr(oneOf("text", "image")),
	cost: obj({ input: num(), output: num(), cacheRead: num(), cacheWrite: num() }),
	contextWindow: num(),
	maxTokens: num(),
});

/** The models of one catalog snapshot. */
export const CatalogSchema = arr(CatalogModelSchema);

/** A catalog snapshot as a sign-in's metadata and an account's rows keep it. */
export const CatalogSnapshotSchema = obj({
	models: CatalogSchema,
	fetchedAt: num(),
	etag: opt(str()),
});

/** One account's row. */
export const AccountRowSchema = obj({
	provider: str(),
	token: str(),
	failedAt: num(),
	models: CatalogSchema,
	fetchedAt: num(),
	etag: opt(str()),
});

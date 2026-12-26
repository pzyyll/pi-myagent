// The summary model candidates: resolving a `provider/model` reference in the session's models and ordering the
// models to try. Worker-side and test-side only.

import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import type { Model, ModelRef, Models } from "@earendil-works/pi-roam/v1/worker";
import { type AutoNameSettings, parseModelRef } from "./naming.ts";

/**
 * Finds the model `ref` names in the session's models. The provider part may be the model provider's id (its thing's
 * id), its name as people read it ("OpenAI", "Personal Radius"), or pi-ai's provider id the models carry.
 */
export function findModel(models: Models, ref: string): Model<any> | undefined {
	const parsed = parseModelRef(ref);
	if (parsed === undefined) return undefined;
	const { provider: providerRef, modelId } = parsed;
	// 1. pi-ai's provider id on the model itself (e.g. "openai").
	const byProvider = models.getModels().find((model) => model.provider === providerRef && model.id === modelId);
	if (byProvider !== undefined) return byProvider;
	// 2. The model provider's id (its thing's id).
	const direct = models.getModel(providerRef, modelId);
	if (direct !== undefined) return direct;
	// 3. The model provider's name as people read it.
	const wanted = providerRef.toLowerCase();
	for (const provider of models.getProviders()) {
		if (provider.name.toLowerCase() !== wanted) continue;
		const found = models.getModel(provider.id, modelId);
		if (found !== undefined) return found;
	}
	return undefined;
}

/** Whether the models the session's agents are offered (`SessionModels.list`) include the model `ref` names. */
export function isOffered(rows: readonly ProviderRows[], ref: string): boolean {
	const parsed = parseModelRef(ref);
	if (parsed === undefined) return false;
	const wanted = parsed.provider.toLowerCase();
	return rows.some(
		(row) =>
			(row.provider === parsed.provider ||
				row.name.toLowerCase() === wanted ||
				row.providerName.toLowerCase() === wanted) &&
			row.models.some((model) => model.model === parsed.modelId),
	);
}

/** A model to try, and what a failure names it by. */
export type ModelCandidate = {
	readonly label: string;
	readonly model: Model<any>;
};

/**
 * The ordered models to try, as the CLI extension builds them:
 * 1. the configured `model` when resolved, else the main conversation's active model;
 * 2. each resolved `fallbackModels` entry;
 * 3. the active model again as a last resort when a configured `model` resolved nothing.
 */
export function collectModelCandidates(
	models: Models,
	active: ModelRef | undefined,
	settings: Pick<AutoNameSettings, "model" | "fallbackModels">,
): { candidates: ModelCandidate[]; unresolved: string[] } {
	const candidates: ModelCandidate[] = [];
	const unresolved: string[] = [];
	const seen = new Set<string>();
	const push = (label: string, model: Model<any> | undefined) => {
		if (model === undefined) return;
		const key = `${model.provider}/${model.id}`;
		if (seen.has(key)) return;
		seen.add(key);
		candidates.push({ label, model });
	};
	const activeModel = () => (active === undefined ? undefined : models.getModel(active.provider, active.modelId));
	const preferred = settings.model.trim();
	if (preferred !== "") {
		const found = findModel(models, preferred);
		if (found !== undefined) push(preferred, found);
		else unresolved.push(preferred);
	} else {
		push("active", activeModel());
	}
	for (const raw of settings.fallbackModels) {
		const ref = raw.trim();
		if (ref === "") continue;
		const found = findModel(models, ref);
		if (found !== undefined) push(ref, found);
		else unresolved.push(ref);
	}
	if (preferred !== "" && candidates.length === 0) push("active", activeModel());
	return { candidates, unresolved };
}

// Warm start from a Grok Build models cache (~/.grok/models_cache.json), read only.
// Pi Roam keeps its own catalog in the plugin's store; this file only reads what Grok Build left on disk.

import { readFileSync } from "node:fs";
import { catalogFromCacheModelsMap, type CatalogModel, isRecord } from "../../shared/xai-supergrok/catalog.ts";
export { catalogFromCacheModelsMap };
import { grokBuildModelsCachePath } from "./paths.ts";

/** What a warm start answered: the catalog entries, and the file's ETag when it held one. */
export interface WarmCatalog {
	models: CatalogModel[];
	etag?: string;
}

function readJsonFile(path: string): unknown | undefined {
	try {
		const raw = readFileSync(path, "utf8").trim();
		if (!raw) return undefined;
		return JSON.parse(raw) as unknown;
	} catch {
		return undefined;
	}
}

/** Grok Build's own catalog on this machine, if it has a usable one (none: `undefined`). */
export function loadGrokBuildCatalog(path: string = grokBuildModelsCachePath()): WarmCatalog | undefined {
	const value = readJsonFile(path);
	if (!isRecord(value)) return undefined;
	const rawModels = value.models;
	if (!isRecord(rawModels) && !Array.isArray(rawModels)) return undefined;
	const modelsMap: unknown = isRecord(rawModels)
		? rawModels
		: Object.fromEntries(
				(rawModels as unknown[]).map((m, i) => {
					const id =
						(isRecord(m) &&
							(typeof m.id === "string" ? m.id : typeof m.model === "string" ? m.model : undefined)) ||
						`model-${i}`;
					return [id, m];
				}),
			);
	const models = catalogFromCacheModelsMap(modelsMap);
	if (models.length === 0) return undefined;
	return { models, ...(typeof value.etag === "string" ? { etag: value.etag } : {}) };
}

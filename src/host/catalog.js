/**
 * Model catalog enumeration for the settings editor: reads the harness's
 * `llm` service (one group per provider route, each with its configured
 * models) behind a short TTL cache, so rapid tab switching reads the
 * editor's source of truth without re-listing every provider's models each
 * time. Split out of src/index.js (R1-1) — pure move, no behavior change.
 *
 * Injected dependencies: the `llm` service instance, passed per call to
 * {@link catalogOf} (apply tracks it through `ctx.inject(["llm"], …)`).
 *
 * @module
 */

/** Short TTL for the enumerated catalog: the model catalog is configuration,
 *  not hot data, so a brief cache lets rapid tab switching read the editor's
 *  source of truth without re-listing every provider's models each time. */
const CATALOG_CACHE_MS = 3000;
let catalogCache = { at: 0, value: null, llm: null };
/** Drop the catalog cache (e.g. after a settings save). */
export function invalidateCatalog() {
  catalogCache = { at: 0, value: null, llm: null };
}

/** Enumerate the harness's current model catalog (the Models settings page)
 *  through the `llm` service: one group per provider route, each with its
 *  configured models. One broken provider is skipped, never fatal; the call
 *  is advisory and touches no network on the bundled adapters. Result is
 *  cached briefly per `llm` reference to keep rapid page-switch reads cheap. */
export async function catalogOf(llm) {
  if (llm === null || typeof llm !== "object") return [];
  if (catalogCache.llm === llm && catalogCache.value !== null
    && Date.now() - catalogCache.at < CATALOG_CACHE_MS) {
    return catalogCache.value;
  }
  if (typeof llm.listProviders !== "function" || typeof llm.listModels !== "function") return [];
  const out = [];
  for (const provider of llm.listProviders()) {
    try {
      const models = await llm.listModels(provider.id);
      out.push({
        provider: provider.id,
        displayName: typeof provider.name === "string" && provider.name.length > 0 ? provider.name : provider.id,
        models: models.map((model) => ({ id: model.id, name: model.name ?? model.id })),
      });
    } catch {
      // An unreadable catalog must not break the settings editor.
    }
  }
  catalogCache = { at: Date.now(), value: out, llm };
  return out;
}

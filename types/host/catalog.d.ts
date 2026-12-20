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
/** Drop the catalog cache (e.g. after a settings save). */
export declare function invalidateCatalog(): void;
/** Enumerate the harness's current model catalog (the Models settings page)
 *  through the `llm` service: one group per provider route, each with its
 *  configured models. One broken provider is skipped, never fatal; the call
 *  is advisory and touches no network on the bundled adapters. Result is
 *  cached briefly per `llm` reference to keep rapid page-switch reads cheap. */
export declare function catalogOf(llm: any): Promise<any>;

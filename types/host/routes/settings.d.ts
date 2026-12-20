/**
 * `GET/POST /pulse/settings` — the settings editor's surface. GET is the
 * editor's source of truth (effective rates, official baseline, model
 * catalog, seam writability, revision); POST replaces the user section
 * through the dual-generation settings seam, with the refold prediction,
 * the optimistic-concurrency 409 mapping and the invalid-body gates.
 * Split out of src/index.js (R1-1) — pure move, no behavior change.
 *
 * Injected dependencies (`deps`): `ctx` (plugin context), `resolveConfig`
 * (authoritative-config thunk), `seamOf` (the settings write seam accessor),
 * `llmServiceOf` (the tracked `llm` service accessor for the catalog),
 * `invalidate` (the payload-cache invalidation epilogue), `predictRefold`
 * (the tier-scope change prediction) and `clientMessageOf` (the client-facing
 * error-text posture).
 *
 * @module
 */
/**
 * @param {{ctx: any, resolveConfig: () => any, seamOf: () => any, llmServiceOf: () => any, invalidate: () => void, predictRefold: (parsed: any) => boolean, clientMessageOf: (error: any) => string}} deps - injected handler dependencies.
 * @param {any} req - node request.
 * @param {any} res - node response.
 */
export declare function serveSettings(deps: {
    ctx: any;
    resolveConfig: () => any;
    seamOf: () => any;
    llmServiceOf: () => any;
    invalidate: () => void;
    predictRefold: (parsed: any) => boolean;
    clientMessageOf: (error: any) => string;
}, req: any, res: any): Promise<void>;

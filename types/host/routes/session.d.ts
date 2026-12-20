/**
 * `GET /pulse/session?id=<sessionId>` — one session's event-level usage
 * timeline (seconds-accurate) for the detail view's cumulative-consumption
 * chart and break marks, behind a short TTL + bounded LRU (the raw event log
 * of one session is immutable; a live session appends, so the cache
 * naturally expires via TTL). Split out of src/index.js (R1-1) — pure move,
 * no behavior change.
 *
 * Injected dependencies (`deps`): `ctx` (plugin context — the route reads
 * the raw event log through `ctx.sessionQuery`) and `clientMessageOf` (the
 * host's client-facing error-text posture). The module-level `sessionCache`
 * Map is exported so the apply closure's card-change epilogue can clear it.
 *
 * @module
 */
export declare const sessionCache: Map<any, any>;
/**
 * @param {{ctx: any, clientMessageOf: (error: any) => string}} deps - injected handler dependencies.
 * @param {any} req - node request.
 * @param {any} res - node response.
 * @param {URL} url - the parsed request URL (`id` query parameter).
 */
export declare function serveSession(deps: {
    ctx: any;
    clientMessageOf: (error: any) => string;
}, req: any, res: any, url: URL): Promise<void>;

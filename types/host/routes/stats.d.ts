/**
 * `GET /pulse/stats` (and `/pulse`) — the aggregate dashboard payload, plus
 * the unknown-path fallthrough ("not found") and Guardrail B's 503 gate.
 * Split out of src/index.js (R1-1) — pure move, no behavior change.
 *
 * Injected dependencies (`deps`): `ctx` (plugin context), `resolveConfig`
 * (the authoritative-config thunk), `snapshotsOf` (the balance service's
 * snapshot accessor feeding `balanceSeries`).
 *
 * @module
 */
/**
 * Serve the stats payload, or the 404/Guardrail-B fallbacks. `pathname` is
 * the router's decoded path (malformed encodings never reach this handler).
 *
 * @param {{ctx: any, resolveConfig: () => any, snapshotsOf?: () => any, clientMessageOf?: (error: any) => string}} deps - injected handler dependencies.
 * @param {any} req - node request.
 * @param {any} res - node response.
 * @param {string} pathname - decoded `/pulse…` path.
 * @param {URL} url - the parsed request URL (query parameters).
 */
export declare function serveStats(deps: {
    ctx: any;
    resolveConfig: () => any;
    snapshotsOf?: () => any;
    clientMessageOf?: (error: any) => string;
}, req: any, res: any, pathname: string, url: URL): Promise<void>;

/**
 * Seam-version startup log and the Guardrail B seam-shape assertion: the one
 * explicit shape check for the persisted-cache seam (0.2.x value facades vs
 * 0.3+ checkpoint rows), so a future host that reshapes the seam fails
 * LOUDLY (one error log + a 503 on the stats route) instead of silently
 * skipping every session until the dashboard looks empty. Split out of
 * src/index.js (R1-1) — pure move, no behavior change.
 *
 * Injected dependencies: the plugin `ctx` (for `ctx.logger` / `ctx.get` and
 * the fiber runtime) is passed per call; the failure flag is module state
 * reset by {@link clearSeamShapeFailure} at apply() time and read by the
 * stats route through {@link seamShapeFailureOf}.
 *
 * @module
 */
/** Version of a seam package as this process actually resolved it. The
 * one-line startup log makes version skew visible in the host log: a stale
 * local tree shadowing the host's own seam copy (what happens when a seam
 * rides `dependencies` instead of `peerDependencies` — the host's
 * linked-root interception only claims peer-listed names) shows up here as
 * a version that is not the host's, instead of being discoverable only by
 * dissecting node_modules.
 *
 * @param {string} specifier - package whose resolved version to report.
 * @returns {string} the resolved package's version, or "unknown".
 */
export declare function seamVersionOf(specifier: string): string;
/** apply() start: re-arm Guardrail B for this fiber (every re-apply
 *  re-checks the seam shape). */
export declare function clearSeamShapeFailure(): void;
/** The current Guardrail B failure text, or null when the seam matches. */
export declare function seamShapeFailureOf(): string;
/**
 * Assert the persisted-cache seam carries one of the two supported shapes:
 * - 0.2.x: `coldSnapshot(session, cut, events)` (arity ≥ 3) and
 *   `cachedSnapshot(meta, keys)` (arity 2) on `sessionProjectionCache`;
 * - 0.3+: `sessionProjections.getProjectionsFromCache(header, keys)` plus a
 *   readable `ctx.sessionData.open(id, { mode: "read" })`.
 *
 * Assemblies without the cache service are not a failure — the fiber simply
 * has nothing to assert.
 *
 * @param {import("./stats-cache.js").HostCtx} ctx - plugin context carrying the injected services.
 */
export declare function assertSeamShape(ctx: import("./stats-cache.js").HostCtx): void;

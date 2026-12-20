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

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
export function seamVersionOf(specifier) {
  try {
    const require = createRequire(import.meta.url);
    const manifestPath = join(dirname(require.resolve(specifier)), "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    return typeof manifest.version === "string" ? manifest.version : "unknown";
  } catch {
    return "unknown";
  }
}

/** Guardrail B: the one explicit seam-shape assertion, replacing the five
 * implicit arity probes this plugin used to carry. A future host that
 * reshapes `sessionProjectionCache` must fail LOUDLY here — one error log
 * and a 503 on the stats route — instead of letting the per-session guard
 * silently skip every session until the dashboard looks empty. Set once at
 * apply() time; reset (re-checked) on every re-apply.
 * @type {string|null}
 */
let seamShapeFailure = null;

/** apply() start: re-arm Guardrail B for this fiber (every re-apply
 *  re-checks the seam shape). */
export function clearSeamShapeFailure() {
  seamShapeFailure = null;
}

/** The current Guardrail B failure text, or null when the seam matches. */
export function seamShapeFailureOf() {
  return seamShapeFailure;
}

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
export function assertSeamShape(ctx) {
  if (typeof ctx.sessionProjections?.getProjectionsFromCache === "function") {
    const sessionData = typeof ctx.get === "function" ? ctx.get("sessionData") : null;
    if (sessionData !== null && sessionData !== undefined && typeof sessionData.open === "function") return;
    seamShapeFailure = "sessionData seam shape mismatch (sessionProjections.getProjectionsFromCache present, sessionData.open absent); "
      + "expected the 0.3+ shapes this build supports — see docs/COMPATIBILITY.md#guardrails";
    ctx.logger?.error?.(`dsh-pulse: ${seamShapeFailure}`);
    return;
  }
  const cache = ctx.sessionProjectionCache;
  if (cache === undefined) return;
  const coldArity = typeof cache.coldSnapshot === "function" ? cache.coldSnapshot.length : -1;
  const fastArity = typeof cache.cachedSnapshot === "function" ? cache.cachedSnapshot.length : -1;
  if (coldArity >= 3 && fastArity === 2) return;
  seamShapeFailure = `sessionProjectionCache seam shape mismatch (coldSnapshot arity ${coldArity}, cachedSnapshot arity ${fastArity}); `
    + "expected the 0.2.x shapes this build supports — see docs/COMPATIBILITY.md#guardrails";
  ctx.logger?.error?.(`dsh-pulse: ${seamShapeFailure}`);
}

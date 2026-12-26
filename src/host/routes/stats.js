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

import { json } from "../../shared/http.js";
import { PULSE_PROGRESS_MEDIA, encodeNdjsonFrame, errorFrame, progressFrame, resultFrame, wantsProgressStream } from "../../progress.js";
import { buildStats } from "../stats-cache.js";
import { seamShapeFailureOf } from "../seam-guard.js";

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
export async function serveStats(deps, req, res, pathname, url) {
  const { ctx, resolveConfig, snapshotsOf } = deps;
  const wantsJson = pathname === "/pulse" || pathname === "/pulse/stats";
  if (!wantsJson || (req.method !== "GET" && req.method !== "HEAD")) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  // Guardrail B's gate: a seam-shape mismatch fails loudly here rather
  // than degrading into a silently empty dashboard.
  if (seamShapeFailureOf() !== null) {
    json.err(res, 503, seamShapeFailureOf());
    return;
  }
  const input = {
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    days: url.searchParams.get("days"),
    // Optional family scope: only this session and its descendants are folded.
    root: url.searchParams.get("root"),
  };
  if (req.method === "GET" && wantsProgressStream(req)) {
    res.writeHead(200, {
      "content-type": `${PULSE_PROGRESS_MEDIA}; charset=utf-8`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-accel-buffering": "no",
    });
    let open = true;
    const close = () => { open = false; };
    if (typeof res.on === "function") res.on("error", close);
    const write = (frame) => {
      if (!open || res.writableEnded === true) return;
      try {
        res.write(encodeNdjsonFrame(frame));
      } catch {
        open = false;
      }
    };
    try {
      const payload = await buildStats(ctx, resolveConfig, input, snapshotsOf, undefined, (progress) => write(progressFrame(progress)));
      write(resultFrame(payload));
    } catch (error) {
      const message = typeof deps.clientMessageOf === "function" ? deps.clientMessageOf(error) : String(error?.message ?? error);
      write(errorFrame(message));
    } finally {
      open = false;
      try { res.end(); } catch { /* socket already gone */ }
    }
    return;
  }
  const payload = await buildStats(ctx, resolveConfig, input, snapshotsOf);
  json.raw(res, req, 200, payload);
}

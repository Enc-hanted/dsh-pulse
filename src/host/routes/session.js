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

import { timelineEvents } from "../../aggregate.js";
import { activeCard } from "../../pricing/facts.js";
import { json } from "../../shared/http.js";
import { PULSE_PROGRESS_MEDIA, encodeNdjsonFrame, errorFrame, progressFrame, resultFrame, wantsProgressStream } from "../../progress.js";
import { auxLedger } from "../aux-ledger.js";

/** Short TTL + bounded LRU for `/pulse/session` event timelines: the raw
 *  event log of one session is immutable (a live session appends, so the
 *  cache naturally expires via TTL), and repeated detail-view reads hit
 *  memory instead of re-reading the persisted log. */
const SESSION_CACHE_MS = 60000;
const SESSION_CACHE_MAX = 20;
export const sessionCache = new Map();

/** Merge the aux ledger's precisely observed synthetic token events (the
 *  `{t, i, o, cr, cw, key}` shape `timelineEvents` emits) into one payload's
 *  `events`, time-ordered. No ledger / no entries → the payload is returned
 *  untouched. */
function withAuxEvents(ledger, value) {
  if (ledger === null || value === null || typeof value !== "object" || !Array.isArray(value.events)) return value;
  const aux = ledger.sessionTimelineEvents(String(value.id ?? ""));
  if (aux.length === 0) return value;
  return { ...value, events: [...value.events, ...aux].sort((a, b) => a.t - b.t) };
}

/**
 * @param {{ctx: any, clientMessageOf: (error: any) => string}} deps - injected handler dependencies.
 * @param {any} req - node request.
 * @param {any} res - node response.
 * @param {URL} url - the parsed request URL (`id` query parameter).
 */
export async function serveSession(deps, req, res, url) {
  const { ctx, clientMessageOf } = deps;
  const id = url.searchParams.get("id") ?? "";
  if (id === "") {
    json(res, 400, { ok: false, error: "missing session id" });
    return;
  }
  if (typeof ctx.sessionQuery?.readSession !== "function") {
    json(res, 503, { ok: false, error: "session log access is unavailable in this environment" });
    return;
  }
  // The aux ledger's startup restore must settle before the cache lookup or
  // any response: a slow storage read must neither serve nor populate
  // sessionCache with an aux-less timeline that its TTL would then pin.
  const ledger = auxLedger();
  if (ledger !== null && ledger.ready !== undefined) {
    try { await ledger.ready; } catch { /* never blocks the route */ }
  }
  // A live session appends: its cached timeline is stale the moment the next
  // event commits, so live ids bypass the cache entirely (read AND write) —
  // every request re-reads. Persisted sessions keep the TTL + LRU behavior.
  const isLive = typeof ctx.sessions?.get === "function" && ctx.sessions.get(id) !== undefined;
  if (!isLive) {
    const hit = sessionCache.get(id);
    if (hit !== undefined && Date.now() - hit.at < SESSION_CACHE_MS) {
      json(res, 200, hit.value);
      return;
    }
  }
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
      // Host readSession is one opaque read+replay call: no honest percentage
      // exists for this phase. The phase label is still real.
      write(progressFrame({ phase: "read" }));
      const loaded = await ctx.sessionQuery.readSession(id);
      write(progressFrame({ phase: "build" }));
      // The fork cut rides in: a seeded session's timeline is its own events,
      // never the parent history its log opens with.
      const value = withAuxEvents(auxLedger(), {
        ...timelineEvents(loaded.events, {
          id, header: loaded.session, inheritedEventCount: loaded.inheritedEventCount,
          onProgress: (progress) => write(progressFrame(progress)),
        }),
        card: activeCard().card, cardOrigin: activeCard().origin,
      });
      if (!isLive) {
        sessionCache.delete(id);
        sessionCache.set(id, { at: Date.now(), value });
        while (sessionCache.size > SESSION_CACHE_MAX) sessionCache.delete(sessionCache.keys().next().value);
      }
      write(resultFrame(value));
    } catch (error) {
      ctx.logger.warn(error);
      write(errorFrame(`session unavailable: ${clientMessageOf(error)}`));
    } finally {
      open = false;
      try { res.end(); } catch { /* socket already gone */ }
    }
    return;
  }
  try {
    const loaded = await ctx.sessionQuery.readSession(id);
    // The fork cut rides in: a seeded session's timeline is its own events,
    // never the parent history its log opens with.
    const value = withAuxEvents(auxLedger(), {
      ...timelineEvents(loaded.events, { id, header: loaded.session, inheritedEventCount: loaded.inheritedEventCount }),
      card: activeCard().card, cardOrigin: activeCard().origin,
    });
    if (!isLive) {
      sessionCache.delete(id);
      sessionCache.set(id, { at: Date.now(), value });
      while (sessionCache.size > SESSION_CACHE_MAX) sessionCache.delete(sessionCache.keys().next().value);
    }
    json(res, 200, value);
  } catch (error) {
    ctx.logger.warn(error);
    json(res, 404, { ok: false, error: `session unavailable: ${clientMessageOf(error)}` });
  }
}

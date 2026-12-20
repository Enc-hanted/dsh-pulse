/**
 * Payload / projection cache infrastructure for the host half: the TTL +
 * single-flight payload cache (`PAYLOAD_TTL_MS`, `inflight`, `lastServed`,
 * `serveEpoch`), the window-independent persisted-projection cache
 * (`projections`, `projectionFlight`) and the `buildStats` / `aggregate`
 * fold orchestration that consumes them. Split out of src/index.js (R1-1) —
 * pure move, no behavior change.
 *
 * Injected dependencies: none at module level — everything arrives through
 * the `ctx` argument (the injected services `sessions`, `sessionProjections`,
 * `sessionProjectionCache`, `sessionQuery`, plus the fiber runtime) and the
 * `resolveConfig` thunk the caller supplies. The one apply()-side write is
 * the boot card-apply promise, handed over via {@link setCardReady}.
 *
 * @module
 */

import {
  balanceSpendSeries, buildPayload, localDay, projectOf,
  resolveWindow, sliceRecord,
} from "../aggregate.js";
import { detectAnomalies } from "../view/anomaly.js";
import { sanitizeModelColors, unwrapVolatile, effectiveAuxShape } from "./config-schema.js";
import { effectivePricing, effectiveUsdToCny } from "./pricing-config.js";

/**
 * The plugin context the host hands `apply` and the services: the injected
 * members (the `inject` list of src/index.js) plus the fiber runtime. Members
 * are optional and loosely typed — assemblies differ (a profile without the
 * web bundle leaves the fiber pending) and every access is guarded at
 * runtime.
 *
 * @typedef {object} HostCtx
 * @property {any} [sessions] - live session store.
 * @property {any} [sessionProjections] - projection registry (the fold driver).
 * @property {any} [sessionProjectionCache] - persisted projection cache.
 * @property {any} [sessionData] - 0.3 read-mode Session data seam (cold reads).
 * @property {any} [sessionQuery] - query corpus (listing + log reads).
 * @property {any} [webServer] - prefix-route registrar.
 * @property {any} [logger] - fiber logger.
 * @property {any} [effect] - fiber-scoped effect ledger.
 * @property {any} [inject] - late service injector.
 * @property {(name: string, optional?: boolean) => any} [get] - service getter.
 */

/**
 * Fold the whole corpus into windowed per-session records.
 *
 * Live sessions read their O(1) watermark-cache snapshot from the projection
 * registry; persisted sessions go through the harness cache's read ladder
 * (below). One unreadable session is skipped, never fatal. Concurrent
 * requests for the same window share one in-flight fold, and a short TTL
 * cache serves recently folded windows again so tab switches and duplicate
 * dashboard mounts stay cheap.
 *
 * @param {HostCtx} ctx - plugin context carrying the injected services.
 * @param {() => object} resolveConfig - thunk returning the authoritative
 *   plugin configuration (composition entry, or the `pulse` settings
 *   namespace resolution once the settings service is present).
 * @param {{from?: string, to?: string, days?: number|string}} input - request window.
 * @param {() => Promise<Array<{t: number, total: number}|null>>} [snapshotsOf] - balance
 *   snapshot accessor; when present the payload carries `balanceSeries`.
 * @param {number} [now] - clock override for tests (window resolution); defaults
 *   to the real clock.
 * @returns {Promise<any>} the `/pulse/stats` payload.
 *
 * @function buildStats
 */
const PAYLOAD_TTL_MS = 15000;
/** base → { promise, channel } — one broadcaster per in-flight window fold.
 *  channel.state is replayed to late subscribers, so a second streaming
 *  request joining the same fold sees the current real count immediately. */
const inflight = new Map();
const lastServed = new Map();

function createProgressChannel() {
  return { state: null, listeners: new Set() };
}
function publishProgress(channel, progress) {
  channel.state = progress;
  for (const listener of [...channel.listeners]) {
    try {
      listener(progress);
    } catch {
      // A disconnected writer must never abort the shared corpus fold.
    }
  }
}
function subscribeProgress(channel, listener) {
  if (channel.state !== null) {
    try { listener(channel.state); } catch { /* caller's socket is gone */ }
  }
  channel.listeners.add(listener);
  return () => channel.listeners.delete(listener);
}
/** Persisted-session projections shared across windows for one TTL. The
 *  expensive half of a fold — every persisted session's stored-row read or
 *  body read + cold fold — is window-independent (only `sliceRecord` and
 *  `buildPayload` look at the dates), so before this cache every range
 *  switch rescanned the whole corpus and the user waited a full fold per
 *  window. Same invalidation contract as the payload cache: host context +
 *  corpus count + serveEpoch + PAYLOAD_TTL_MS. Live sessions are NEVER
 *  cached — the fold reads their in-memory snapshot every time, so 「今日」
 *  stays exactly as fresh as before. A failed or unreadable session is
 *  remembered as null for the TTL (it was skipped on every fold anyway). */
/** @type {{ctx: any|null, corpus: number, epoch: number, at: number, values: Map<string, any>|null}} */
let projections = { ctx: null, corpus: -1, epoch: -1, at: 0, values: null };
/** @type {{ctx: any, corpus: number, epoch: number, promise: Promise<Map<string, any>>|null}|null} */
let projectionFlight = null;
/** Drop the shared projections (settings/card change, projection
 *  re-register, loader restart): rows folded under the old tier split must
 *  never be reused. */
export function resetProjections() {
  projections = { ctx: null, corpus: -1, epoch: -1, at: 0, values: null };
}
/** The window-independent half of a fold: id → pulseUsage for every
 *  persisted session in `sessions`. Concurrent folds of one generation
 *  (rapid range switching) share the same pass instead of racing each
 *  other for the store. */
async function projectedPersisted(ctx, sessions, epoch, onCount = null) {
  const corpus = sessions.length;
  const nonLive = sessions.reduce((n, entry) => n + (entry.live ? 0 : 1), 0);
  if (projections.values !== null && projections.ctx === ctx && projections.corpus === corpus
      && projections.epoch === epoch && Date.now() - projections.at < PAYLOAD_TTL_MS) {
    if (typeof onCount === "function") onCount(nonLive, corpus);
    return projections.values;
  }
  if (projectionFlight !== null && projectionFlight.ctx === ctx && projectionFlight.corpus === corpus
      && projectionFlight.epoch === epoch) {
    const values = await projectionFlight.promise;
    if (typeof onCount === "function") onCount(nonLive, corpus);
    return values;
  }
  /** @type {{ctx: any, corpus: number, epoch: number, promise: Promise<Map<string, any>>|null}} */
  const flight = { ctx, corpus, epoch, promise: null };
  flight.promise = (async () => {
    const values = new Map();
    let done = 0;
    for (const entry of sessions) {
      if (entry.live) continue;
      try {
        const projected = await projectionValuesOf(ctx, entry);
        values.set(entry.header.id, projected === undefined ? null : projected.pulseUsage ?? null);
      } catch {
        values.set(entry.header.id, null);
      }
      done += 1;
      if (typeof onCount === "function") onCount(done, corpus);
    }
    return values;
  })().finally(() => { if (projectionFlight === flight) projectionFlight = null; });
  projectionFlight = flight;
  const values = await flight.promise;
  // A pass that started before a settings change must not land its
  // now-stale tiers in the cache (the payload cache's epoch rule).
  if (epoch === serveEpoch) projections = { ctx, corpus, epoch, at: Date.now(), values };
  return values;
}
/** Boot-time stored-card apply; buildStats awaits it so the first cold
 *  request never prices against the seed by race. Reassigned per apply(). */
let cardReady = Promise.resolve();
/** apply() hands the stored-card store's boot promise over here: the apply
 *  closure owns the card store; this module only awaits it in buildStats. */
export function setCardReady(promise) {
  cardReady = promise;
}

/**
 * One session's `pulseUsage` projection values.
 *
 * The persisted-cache read ladder serves both host generations this build
 * supports:
 * - 0.2.x: `sessionProjectionCache.cachedSnapshot(meta, keys)` is the
 *   zero-I/O stored-row read; everything else goes through
 *   `sessionQuery.readSession` + the synchronous
 *   `coldSnapshot(session, inheritedEventCount, events)`.
 * - 0.3+: the cache exposes identity-checked checkpoint rows only. The
 *   registry's `getProjectionsFromCache(header, keys)` views those rows, and
 *   a session without a usable row is read through `ctx.sessionData.open(id,
 *   { mode: "read" })` + `getProjections(data)` — no log is written, and the
 *   stored record's own inherited cut stays authoritative.
 *
 * A seeded header-only listing cannot know its checkpoint cut, so it skips
 * the zero-I/O path in both generations and uses the authoritative body
 * read. A listed-live id that already left the store falls through to the
 * persisted paths instead of folding to an empty record.
 *
 * @param {HostCtx} ctx - plugin context carrying the injected services.
 * @param {{live: boolean, header: {id?: string, createdAt?: number, cwd?: string, isSeeded?: boolean, origin?: string, parentSession?: string|null, delegationDepth?: number}}} entry - one `sessionQuery.listSessions` record.
 * @returns {Promise<{pulseUsage?: any}|undefined>} the projection values map, or
 *   `undefined` when the session has no readable projection state.
 */
export async function projectionValuesOf(ctx, entry) {
  const header = entry.header;
  if (entry.live) {
    const liveSession = ctx.sessions.get(header.id);
    if (liveSession !== undefined) return ctx.sessionProjections.snapshot(liveSession).values;
  }
  // 0.3 generation: the registry views the persisted checkpoint rows; the
  // cache's old value facades are gone. The fast path only claims a hit when
  // this unit's own key came back — a row stored under an older fold version
  // is filtered out and must refold.
  if (typeof ctx.sessionProjections?.getProjectionsFromCache === "function") {
    if (header.isSeeded === false) {
      const cached = ctx.sessionProjections.getProjectionsFromCache(header, ["pulseUsage"]);
      if (cached !== undefined && cached.values?.pulseUsage !== undefined) return cached.values;
    }
    const sessionData = typeof ctx.get === "function" ? ctx.get("sessionData") : null;
    if (sessionData === null || sessionData === undefined || typeof sessionData.open !== "function") return undefined;
    const data = await sessionData.open(header.id, { mode: "read" });
    try {
      return ctx.sessionProjections.getProjections(data, ["pulseUsage"]).values;
    } finally {
      await data.close?.();
    }
  }
  // 0.2 generation: the persisted cache still carries the value facades.
  const cache = ctx.sessionProjectionCache;
  if (cache === undefined || typeof cache.coldSnapshot !== "function") return undefined;
  if (header.isSeeded === false && typeof cache.cachedSnapshot === "function") {
    const cached = cache.cachedSnapshot(header, ["pulseUsage"]);
    if (cached !== undefined && cached.values?.pulseUsage !== undefined) return cached.values;
  }
  const loaded = await ctx.sessionQuery.readSession(header.id);
  return cache.coldSnapshot(loaded.session, loaded.inheritedEventCount, loaded.events).values;
}
/** Cache generation: bumped on every invalidation so a fold that started
 *  before a settings change can never land its (now stale) payload in the
 *  TTL cache after the clear — the race would otherwise serve old prices for
 *  up to one TTL window. */
let serveEpoch = 0;

/** One folded payload that landed after the corpus moved — see
 *  {@link buildStats}. Empty payloads are also never cached: a window with
 *  no activity is what a freshly opened harness reports before its first
 *  message commits, and pinning that for a TTL would show "no sessions" to a
 *  user who plainly has sessions. */
function isCachable(payload) {
  return Array.isArray(payload?.sessions) && payload.sessions.length > 0;
}

export async function buildStats(ctx, resolveConfig, input, snapshotsOf, now = Date.now(), onProgress = null) {
  await cardReady;
  const config = resolveConfig();
  const { fromDay, toDay } = resolveWindow(input, config.defaultDays, now);
  // The served window is stable under the TTL, but the corpus behind it is
  // not: a session created or written between two reads changes what the same
  // window contains. The corpus count is therefore part of the cache key, so a
  // payload folded before that write can never be served as if it were after.
  // Only the newest count is remembered — the cache is a warm-read shortcut,
  // not a history of windows. ONE listing serves both the key and the fold
  // (they used to be two listings, so the key and the folded corpus could
  // diverge by a write in between).
  const base = `${fromDay}:${toDay}`;
  const sessions = await listCorpus(ctx);
  let corpus = sessions.length;
  const fresh = lastServed.get(base);
  if (fresh !== undefined && fresh.corpus === corpus && Date.now() - fresh.at < PAYLOAD_TTL_MS) return fresh.payload;
  const epochAtStart = serveEpoch;
  // The fold runs to completion regardless of requester sockets: an aborted
  // HTTP wait must never truncate the fold, or the TTL cache would serve a
  // partial window (rapid range switching aborted folds mid-loop). A retry
  // shares this still-running flight instead of restarting it.
  const existing = inflight.get(base);
  let flight = existing;
  if (flight === undefined) {
    const channel = createProgressChannel();
    const created = { channel, promise: null };
    created.promise = aggregate(ctx, config, fromDay, toDay, snapshotsOf, sessions, epochAtStart, (progress) => publishProgress(channel, progress))
      .finally(() => { if (inflight.get(base) === created) inflight.delete(base); });
    inflight.set(base, created);
    flight = created;
  }
  const unsubscribe = typeof onProgress === "function" ? subscribeProgress(flight.channel, onProgress) : () => {};
  let payload;
  try {
    payload = await flight.promise;
  } finally {
    unsubscribe();
  }
  // A fold that started before a settings change must never land its now-stale
  // prices in the cache: the epoch guard is what keeps the clear authoritative.
  if (epochAtStart !== serveEpoch) return payload;
  // An empty payload is never cached: a window with no activity is exactly what
  // a freshly opened harness reports before its first message commits, and
  // pinning that for a TTL would show "no sessions" to a user who plainly has
  // sessions.
  if (isCachable(payload)) {
    if (Number.isFinite(payload.corpusSessions)) corpus = payload.corpusSessions;
    lastServed.set(base, { payload, corpus, at: Date.now() });
  } else if (lastServed.get(base)?.payload === payload) {
    lastServed.delete(base);
  }
  return payload;
}

/** Session count of the corpus, through the query service's listing. One
 *  unreadable listing reports zero rather than failing the whole read: the
 *  payload then re-folds on the next request instead of erroring the
 *  dashboard. */
async function listCorpus(ctx) {
  try {
    const sessions = await ctx.sessionQuery.listSessions();
    return Array.isArray(sessions) ? sessions : [];
  } catch {
    return [];
  }
}

async function aggregate(ctx, config, fromDay, toDay, snapshotsOf, sessions, epoch, onProgress = null) {
  const pricing = effectivePricing(config);
  const total = sessions.length;
  const report = (progress) => {
    if (typeof onProgress === "function") {
      try { onProgress(progress); } catch { /* progress is best-effort */ }
    }
  };
  // Coalesce updates: at most ~25 frames for large corpora, every session for
  // small ones. 100% is never reported for the sessions phase — finishing it
  // switches to the honest finalizing phase below.
  const step = total <= 24 ? 1 : Math.ceil(total / 24);
  let completed = 0;
  let lastSent = -1;
  const sendSessions = (count) => {
    const done = Math.max(0, Math.min(total, count));
    completed = done;
    if (total > 0 && done >= total) return;
    if (done === lastSent) return;
    if (done === 0 || done - lastSent >= step) {
      lastSent = done;
      report({ phase: "sessions", done, total });
    }
  };
  sendSessions(0);
  const note = (count) => {
    if (count > completed) completed = count;
    sendSessions(completed);
  };
  const persisted = await projectedPersisted(ctx, sessions, epoch, note);
  const records = [];
  let finalized = false;
  if (total === 0 || completed >= total) {
    finalized = true;
    report({ phase: "finalizing" });
  }
  for (const entry of sessions) {
    try {
      const header = entry.header;
      // A live session is read at fold time — its in-memory snapshot moves
      // with every commit — and so is any persisted session the shared pass
      // does not know (a corpus that changed shape without changing count).
      let pulse;
      let counted = false;
      if (entry.live) {
        pulse = (await projectionValuesOf(ctx, entry))?.pulseUsage;
        counted = true;
      } else {
        const shared = persisted.get(header.id);
        if (shared !== undefined) {
          pulse = shared ?? undefined;
        } else {
          pulse = (await projectionValuesOf(ctx, entry))?.pulseUsage;
          counted = true;
        }
      }
      const record = sliceRecord({
        id: header.id,
        createdAt: header.createdAt,
        createdDay: localDay(header.createdAt),
        project: projectOf(header.cwd, config.projectDepth),
        subagent: header.origin === "subagent",
        parentSession: header.parentSession ?? null,
        delegationDepth: Number.isFinite(header.delegationDepth) ? header.delegationDepth : 0,
        firstDay: pulse?.firstDay ?? null,
        lastAt: typeof pulse?.lastAt === "number" && Number.isFinite(pulse.lastAt) && pulse.lastAt > 0 ? pulse.lastAt : null,
        title: pulse?.title ?? null,
        label: pulse?.label ?? null,
        timelineTitle: pulse?.timelineTitle ?? null,
        teamNames: pulse?.teamNames ?? null,
        byDay: pulse?.byDay ?? {},
        modelsByDay: pulse?.modelsByDay ?? {},
        hoursByDay: pulse?.hoursByDay ?? {},
        tiersByDay: pulse?.tiersByDay ?? {},
        turnsByDay: pulse?.turnsByDay ?? {},
        toolCallsByDay: pulse?.toolCallsByDay ?? {},
        toolHistogramByDay: pulse?.toolHistogramByDay ?? {},
        auxByDay: pulse?.auxByDay ?? {},
      }, fromDay, toDay);
      if (record !== null) records.push(record);
      if (counted) {
        completed += 1;
        sendSessions(completed);
      }
    } catch {
      // A session that cannot be folded is skipped, never fatal.
      if (entry.live) {
        completed += 1;
        sendSessions(completed);
      }
    }
  }
  if (!finalized) report({ phase: "finalizing" });
  const payload = buildPayload({
    records,
    fromDay,
    toDay,
    pricing,
    topProjects: config.topProjects,
    costEnabled: config.costEnabled !== false,
    displayCurrency: config.displayCurrency,
    fx: { usdToCny: effectiveUsdToCny(config) },
    monthly: Array.isArray(config.monthlyProviders) ? config.monthlyProviders : [],
    corpusSessions: sessions.length,
  });
  // Anomaly detection rides the same sliced records — observational numbers
  // only, computed per request and never persisted (see view/anomaly.js).
  payload.anomalies = detectAnomalies(records);
  // The reconciliation overlay rides along when the storage domain (and
  // therefore snapshot history) is available; otherwise the key stays absent
  // and the client hides the overlay.
  if (typeof snapshotsOf === "function") {
    const snaps = await snapshotsOf();
    if (snaps !== null) payload.balanceSeries = balanceSpendSeries(snaps, fromDay, toDay);
  }
  // Per-model accent overrides ride along like the balance series: display
  // config, not aggregated data, and present on every host (additive field —
  // older clients ignore it, older payloads leave the map empty → all auto).
  payload.modelColors = sanitizeModelColors(unwrapVolatile(config.modelColors) ?? {});
  // The effective aux call shape (manual keys over the built-in seed) — the
  // client's self-calibration starts here and freezes when `manual` is true.
  payload.auxShape = effectiveAuxShape(config);
  return payload;
}

/** Invalidate both served caches and bump the epoch (settings/card change,
 *  and the clean-slate wipe at the start of every apply — the module-level
 *  TTL caches outlive a loader restart, only the fiber is recycled). */
export function invalidatePayload() {
  lastServed.clear();
  resetProjections();
  serveEpoch += 1;
}

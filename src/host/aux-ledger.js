/**
 * aux-ledger — the durable ledger of precisely observed auxiliary LLM usage
 * (the `llm/stream` bystander readings captured by src/host/llm-observer.js).
 *
 * Split of duties: this module is Cordis-light (it touches only the
 * storage-domain seam through `openRollingGlobalDomain`) and holds every
 * pure-ish rule — entry validation, bucketing by (day, hour, session, model),
 * retention/cap pruning, restore, merge into windowed records, and the
 * unattributed summary. The runtime half (waterfall registration, main-loop
 * exclusion, usage capture, debounced persistence) lives in llm-observer.js.
 *
 * Entries carry numbers and identifiers only: end time, provider, model, the
 * four token kinds, an opaque (truncated) purpose, and the session id when
 * the request carried one. No prompt, reply, tool or any other content is
 * ever recorded.
 *
 * @module
 */

import { defineDomain } from "@deepseek-ai/dsh-storage-domain";
import { z as zv } from "zod";
import { openRollingGlobalDomain } from "../shared/storage.js";
import { dayStart, modelKey } from "../pricing/keys.js";
import { localDay, tierAt } from "../aggregate.js";

/** Days of retained aggregates: ≥ the plugin's widest stats window
 *  (aggregate.MAX_WINDOW_DAYS = 1095) plus margin. Older buckets are pruned. */
const RETENTION_DAYS = 1100;
/** Hard bucket cap (oldest days evicted first) so a pathological corpus of
 *  third-party aux calls can never grow the state without bound. */
const MAX_BUCKETS = 20000;
/** The module-level ledger handle the stats/session readers pick up.
 *  apply() installs it; fiber dispose clears it. A module handle (not a
 *  buildStats parameter) keeps the shared aggregation entry's public
 *  signature unchanged for the usage_query companion package. */
let activeLedger = null;

/** Install (or clear) the ledger handle readers use. */
export function setAuxLedger(handle) {
  activeLedger = handle;
}

/** The installed ledger handle, or null (no observer / old host / disposed). */
export function auxLedger() {
  return activeLedger;
}

/** Defensive number coercion for provider-reported usage fields (same rule
 *  as the fold: positive finite numbers only, everything else is 0). */
function num(value) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Cap an opaque identifier to a safe length and strip control characters
 *  (the bucket key is a 0x01-joined string — nothing may inject one). */
function opaqueId(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}

/** Local `HH` hour key for a timestamp (same shape as the fold's hourKey). */
function hourKeyOf(timeMs) {
  return String(new Date(timeMs).getHours()).padStart(2, "0");
}

/** Add one bucket's tokens into a record-style set of day maps (the same
 *  accumulation the projection fold performs: byDay, modelsByDay, hoursByDay
 *  and the tier split under `hoursOf(key)`). Mutates the passed maps. */
function addToMaps(maps, t, day, hh, key, usage, hoursOf) {
  // COPY-ON-WRITE everywhere: the maps merged here come from a `sliceRecord`
  // output whose day objects are SHARED with the persisted-projection cache
  // (slice keeps the value references). In-place += would poison the cache
  // and double-count the same usage on the next fold.
  const daily = maps.byDay[day] === undefined
    ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    : { ...maps.byDay[day] };
  daily.input += usage.input;
  daily.output += usage.output;
  daily.cacheRead += usage.cacheRead;
  daily.cacheWrite += usage.cacheWrite;
  maps.byDay[day] = daily;
  const dayModels = maps.modelsByDay[day] === undefined ? {} : { ...maps.modelsByDay[day] };
  const perModel = dayModels[key] === undefined
    ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    : { ...dayModels[key] };
  perModel.input += usage.input;
  perModel.output += usage.output;
  perModel.cacheRead += usage.cacheRead;
  perModel.cacheWrite += usage.cacheWrite;
  dayModels[key] = perModel;
  maps.modelsByDay[day] = dayModels;
  const dayHours = maps.hoursByDay[day] === undefined ? {} : { ...maps.hoursByDay[day] };
  const hourModels = dayHours[hh] === undefined ? {} : { ...dayHours[hh] };
  const perHourModel = hourModels[key] === undefined
    ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    : { ...hourModels[key] };
  perHourModel.input += usage.input;
  perHourModel.output += usage.output;
  perHourModel.cacheRead += usage.cacheRead;
  perHourModel.cacheWrite += usage.cacheWrite;
  hourModels[key] = perHourModel;
  dayHours[hh] = hourModels;
  maps.hoursByDay[day] = dayHours;
  const dayTiers = maps.tiersByDay[day] === undefined ? {} : { ...maps.tiersByDay[day] };
  const emptyTier = {
    input: { peak: 0, offpeak: 0 }, output: { peak: 0, offpeak: 0 },
    cacheRead: { peak: 0, offpeak: 0 }, cacheWrite: { peak: 0, offpeak: 0 },
  };
  const cloneTier = (tier) => tier === undefined || tier === null ? emptyTier : {
    input: { ...(tier.input ?? emptyTier.input) }, output: { ...(tier.output ?? emptyTier.output) },
    cacheRead: { ...(tier.cacheRead ?? emptyTier.cacheRead) }, cacheWrite: { ...(tier.cacheWrite ?? emptyTier.cacheWrite) },
  };
  const modelTiers = cloneTier(dayTiers[key]);
  const tier = tierAt(t, hoursOf(key));
  modelTiers.input[tier] += usage.input;
  modelTiers.output[tier] += usage.output;
  modelTiers.cacheRead[tier] += usage.cacheRead;
  modelTiers.cacheWrite[tier] += usage.cacheWrite;
  dayTiers[key] = modelTiers;
  maps.tiersByDay[day] = dayTiers;
}

/**
 * Merge ledger entries into one windowed session record (a `sliceRecord`
 * output, or the minimal record the caller synthesized for a session whose
 * own events fall outside the window). Entries outside `[fromDay, toDay]`
 * are skipped; `lastAt` moves forward when an entry is newer; a record
 * without an in-window anchor takes the earliest entry's day. Mutates and
 * returns `record`. Turns/tool-calls/anomalies are never touched.
 *
 * @param {Record<string, any>} record - windowed record (mutated in place).
 * @param {Array<{t:number,key:string,i:number,o:number,cr:number,cw:number}>} entries
 * @param {(key: string) => any} hoursOf - peak-hour spec per composite model key.
 * @param {string} fromDay - inclusive window start.
 * @param {string} toDay - inclusive window end.
 * @returns {Record<string, any>} the same record.
 */
export function applyAuxEntries(record, entries, hoursOf, fromDay, toDay) {
  // The maps AND their day-value objects can be shared with the persisted
  // projection cache (sliceRecord keeps both levels by reference) — clone
  // both levels before merging, never mutate the source.
  const maps = {
    byDay: record.byDay === undefined ? {} : { ...record.byDay },
    modelsByDay: record.modelsByDay === undefined ? {} : { ...record.modelsByDay },
    hoursByDay: record.hoursByDay === undefined ? {} : { ...record.hoursByDay },
    tiersByDay: record.tiersByDay === undefined ? {} : { ...record.tiersByDay },
  };
  let anchor = null;
  for (const entry of Array.isArray(entries) ? entries : []) {
    const t = num(entry?.t);
    if (t <= 0) continue;
    const day = localDay(t);
    if (day < fromDay || day > toDay) continue;
    const usage = {
      input: num(entry?.i), output: num(entry?.o),
      cacheRead: num(entry?.cr), cacheWrite: num(entry?.cw),
    };
    if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite <= 0) continue;
    const hh = hourKeyOf(t);
    addToMaps(maps, t, day, hh, String(entry?.key ?? "unknown"), usage, hoursOf);
    if (anchor === null || day < anchor) anchor = day;
    if (!(record.lastAt > t)) record.lastAt = t;
  }
  record.byDay = maps.byDay;
  record.modelsByDay = maps.modelsByDay;
  record.hoursByDay = maps.hoursByDay;
  record.tiersByDay = maps.tiersByDay;
  if (anchor !== null && (record.day === null || record.day === undefined)) record.day = anchor;
  return record;
}

/**
 * Create the ledger for one fiber.
 *
 * @param {object} [deps]
 * @param {any} [deps.ctx] - plugin context (storage seam via `ctx.get` + `ctx.effect`,
 *   the fiber logger).
 * @param {(entry: {at:number, sessionId?: string, counted:boolean}) => void} [deps.onRecord]
 *   - post-record hook (cache invalidation); failures inside are the caller's
 *   concern — record() never lets them escape.
 * @returns {{record: (input: object) => boolean, sessionEntries: (sessionId: string) => Array,
 *   sessionTimelineEvents: (sessionId: string) => Array, unattributedSummary:
 *   (hoursOf: Function, fromDay: string, toDay: string) => object|null, flush: () => Promise<void>,
 *   dispose: () => Promise<void>, ready: Promise<void>}}
 *   — `ready` resolves once the startup restore settled (never rejects).
 */
export function createAuxLedger({ ctx = null, onRecord = null } = {}) {
  /** bucketKey = `${sid}\u0001${day}\u0001${hh}\u0001${key}\u0001${purposeTag}`
   *  (sid "" = unattributed; purposeTag only kept for unattributed entries —
   *  session-attributed aggregates never need it). */
  const buckets = new Map();
  let flushTimer = null;
  const openDomain = openRollingGlobalDomain(ctx, defineDomain({
    name: "pulse_aux",
    version: 0,
    tables: {},
    global: {
      // zod v4 (this package) vs the storage-domain seam's zod v3 types: the
      // schema is plain data to the seam (it validates at the durable
      // boundary), so the cross-version assignment is asserted away
      // (src/pricing/store.js, same posture).
      schema: /** @type {any} */ (zv.object({
        v: zv.number(),
        buckets: zv.array(zv.tuple([zv.string(), zv.number(), zv.number(), zv.number(), zv.number()])),
      })),
      initial: { v: 1, buckets: [] },
    },
  }), "dsh-pulse: aux ledger domain");

  /** Drop days older than the retention window, then enforce the bucket cap
   *  by evicting the oldest day keys. */
  function prune() {
    if (buckets.size === 0) return;
    const days = [...new Set([...buckets.keys()].map((k) => k.split("\u0001")[1]))].sort();
    if (days.length > RETENTION_DAYS) {
      const cutoff = days[days.length - RETENTION_DAYS];
      for (const k of [...buckets.keys()]) {
        if (k.split("\u0001")[1] < cutoff) buckets.delete(k);
      }
    }
    while (buckets.size > MAX_BUCKETS) {
      const oldest = [...buckets.keys()].map((k) => k.split("\u0001")[1]).sort()[0];
      for (const k of [...buckets.keys()]) {
        if (k.split("\u0001")[1] === oldest) buckets.delete(k);
      }
    }
  }

  function scheduleFlush() {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, 2000);
    // A pending flush must never hold the host process open by itself.
    flushTimer?.unref?.();
  }

  async function flush() {
    try {
      // A flush must never write over an unfinished restore: the persisted
      // aggregates land in memory first, so writing before they arrive would
      // replace the whole ledger with only the newest records.
      await ready;
      const domain = await openDomain();
      if (domain === null) return; // old host: in-memory degradation
      const rows = [];
      for (const [k, v] of buckets) rows.push([k, v.i, v.o, v.cr, v.cw]);
      await domain.global.set({ v: 1, buckets: rows });
    } catch {
      // Write failures are swallowed: the ledger degrades to memory.
    }
  }

  /** Resolves when the startup restore has settled (successfully or not).
   *  Readers (buildStats, serveSession) await it so a slow storage read can
   *  never serve — and cache for its TTL — an empty or partial ledger.
   *  Storage absent → resolves immediately (in-memory degradation). */
  let readyResolve;
  const ready = new Promise((resolve) => { readyResolve = resolve; });
  // Restore once per fiber: persisted aggregates are merged additively into
  // the (at restore time near-empty) in-memory map. `ready` settles in
  // finally, so a failed restore degrades to an empty live ledger without
  // blocking any reader.
  void (async () => {
    try {
      const domain = await openDomain();
      if (domain === null) return;
      const stored = domain.global.get();
      const rows = Array.isArray(stored?.buckets) ? stored.buckets : [];
      for (const row of rows) {
        if (!Array.isArray(row) || typeof row[0] !== "string") continue;
        const cur = buckets.get(row[0]) ?? { i: 0, o: 0, cr: 0, cw: 0 };
        cur.i += num(row[1]);
        cur.o += num(row[2]);
        cur.cr += num(row[3]);
        cur.cw += num(row[4]);
        buckets.set(row[0], cur);
      }
      prune();
    } catch {
      // An unreadable ledger starts empty; nothing observed is invented.
    } finally {
      readyResolve();
    }
  })();

  /**
   * Record one precisely observed auxiliary call. Never throws; returns
   * whether the call was counted (usage must sum to > 0).
   */
  function record(input) {
    try {
      const usage = input?.usage;
      const i = num(usage?.inputTokens);
      const o = num(usage?.outputTokens);
      const cr = num(usage?.cacheReadTokens);
      const cw = num(usage?.cacheWriteTokens);
      if (i + o + cr + cw <= 0) return false;
      const at = num(input?.at) || Date.now();
      const key = modelKey(opaqueId(input?.provider, 60), opaqueId(input?.model, 120));
      const sid = opaqueId(input?.sessionId, 120);
      const purposeTag = sid === "" ? opaqueId(input?.purpose, 24) : "";
      const day = localDay(at);
      const hh = hourKeyOf(at);
      const bucketKey = `${sid}\u0001${day}\u0001${hh}\u0001${key}\u0001${purposeTag}`;
      const cur = buckets.get(bucketKey) ?? { i: 0, o: 0, cr: 0, cw: 0 };
      cur.i += i; cur.o += o; cur.cr += cr; cur.cw += cw;
      buckets.set(bucketKey, cur);
      prune();
      scheduleFlush();
      if (typeof onRecord === "function") {
        try { onRecord({ at, counted: true, sessionId: sid === "" ? undefined : sid }); } catch { /* hooks must not affect recording */ }
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Parse one bucket key into its parts (see the composition in record()). */
  function parseKey(bucketKey) {
    const [sid, day, hh, key, purposeTag] = bucketKey.split("\u0001");
    return { sid, day, hh, key, purposeTag };
  }

  /** Entries of one session (all days): `{day, hh, t, key, i, o, cr, cw}`,
   *  `t` the hour midpoint (enough for tierAt and time ordering). */
  function sessionEntries(sessionId) {
    const sid = opaqueId(sessionId, 120);
    if (sid === "") return [];
    const out = [];
    for (const [bucketKey, v] of buckets) {
      const parsed = parseKey(bucketKey);
      if (parsed.sid !== sid) continue;
      const t = dayStart(parsed.day) + Number(parsed.hh) * 3600000 + 1800000;
      out.push({ day: parsed.day, hh: parsed.hh, t, key: parsed.key, i: v.i, o: v.o, cr: v.cr, cw: v.cw });
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  /** Synthetic event-level timeline entries for `/pulse/session` (the same
   *  `{t, i, o, cr, cw, key}` shape as `timelineEvents`' token events). */
  function sessionTimelineEvents(sessionId) {
    return sessionEntries(sessionId).map((e) => ({ t: e.t, i: e.i, o: e.o, cr: e.cr, cw: e.cw, key: e.key }));
  }

  /** The windowed unattributed (global) summary, or null when nothing lands
   *  in the window. Shape: `{modelsByDay, tiersByDay, totals}` — totals carry
   *  the four token kinds plus their sum, so the client can add the tokens to
   *  the global totals and the models to the per-model/cost splits without
   *  inventing a session row. */
  function unattributedSummary(hoursOf, fromDay, toDay) {
    const maps = { byDay: {}, modelsByDay: {}, hoursByDay: {}, tiersByDay: {} };
    const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
    for (const [bucketKey, v] of buckets) {
      const parsed = parseKey(bucketKey);
      if (parsed.sid !== "") continue;
      if (parsed.day < fromDay || parsed.day > toDay) continue;
      const t = dayStart(parsed.day) + Number(parsed.hh) * 3600000 + 1800000;
      const usage = { input: v.i, output: v.o, cacheRead: v.cr, cacheWrite: v.cw };
      addToMaps(maps, t, parsed.day, parsed.hh, parsed.key, usage, hoursOf);
      totals.input += v.i; totals.output += v.o; totals.cacheRead += v.cr; totals.cacheWrite += v.cw;
    }
    totals.tokens = totals.input + totals.output + totals.cacheRead + totals.cacheWrite;
    if (totals.tokens <= 0) return null;
    return { modelsByDay: maps.modelsByDay, tiersByDay: maps.tiersByDay, totals };
  }

  async function dispose() {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    await flush();
  }

  return { record, sessionEntries, sessionTimelineEvents, unattributedSummary, flush, dispose, ready };
}

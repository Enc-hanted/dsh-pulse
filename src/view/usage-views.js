/**
 * Usage view aggregation — the conversation.view "用量" tab's pure data
 * layer: descendant families, the one summary all charts read, per-turn
 * token blocks and the recursive treemap geometry.
 *
 * @module dsh-pulse/view/usage-views
 */

import { splitModelKey } from "../pricing/keys.js";
import { EMPTY_MODEL_ROW, EMPTY_TOKENS, addTokens } from "../pricing/tokens.js";
import { sessionModelRows, recordTokens } from "./session-views.js";

/**
 * Whether one record (a `sliceRecord` windowed record, or a host entry's
 * `header`) names a REAL subagent. `parentSession` alone is not evidence —
 * it also rides on side chains, rewinds and ordinary forks of history, whose
 * usage must stay in their own session, not their parent's family. A record
 * is a subagent when it says so (`subagent === true`, the windowed-record
 * shape), when its header names the origin (`origin === "subagent"`), or —
 * for older subagents that predate the origin field — when the origin is
 * absent and a positive `delegationDepth` remains (ordinary forks carry 0).
 */
export function isSubagentRecord(record) {
  if (record === null || typeof record !== "object") return false;
  if (record.subagent === true) return true;
  if (record.origin === "subagent") return true;
  if ((record.origin === undefined || record.origin === null) && Number(record.delegationDepth) > 0) return true;
  return false;
}

/**
 * One windowed session record as served by `/pulse/stats` (a `sliceRecord`
 * output of the host fold): per-day maps keyed `YYYY-MM-DD`, model maps
 * keyed by the composite `provider\u0000model`. Map values stay loose —
 * every reader guards shapes at runtime.
 *
 * @typedef {object} WindowedRecord
 * @property {string|null} [id]
 * @property {number|null} [createdAt]
 * @property {string|null} [project]
 * @property {boolean} [subagent]
 * @property {string|null} [parentSession]
 * @property {string|null} [title]
 * @property {number} [delegationDepth]
 * @property {string|null} [firstDay]
 * @property {string|null} [day] - the windowed record's anchor day.
 * @property {number} [lastAt] - the newest event time the fold saw (ms); the
 *   session rows' relative label reads from it, absent on pre-15 rows.
 * @property {Object.<string, any>} [byDay] - day → token totals.
 * @property {Object.<string, Object.<string, any>>} [modelsByDay] - day → model → tokens.
 * @property {Object.<string, Object.<string, Object.<string, any>>>} [hoursByDay] - day → `HH` → model → tokens.
 * @property {Object.<string, Object.<string, any>>} [tiersByDay] - day → model → peak/off-peak split.
 * @property {Object.<string, number>} [turnsByDay]
 * @property {Object.<string, number>} [toolCallsByDay]
 * @property {Object.<string, Object.<string, number>>} [toolHistogramByDay] - day → tool → count.
 * @property {Object.<string, any>} [auxByDay] - day → aux counters.
 * @property {string} [label] - a subagent's own descriptor label.
 * @property {string} [timelineTitle] - the task tree the session last touched.
 * @property {Object.<string, string>} [teamNames] - team member id → name.
 */

/**
 * Every descendant session record of `rootId`, from a `/pulse/stats` record
 * list: direct children first (in list order), nested ones included, cycle
 * safe. The root itself is not included.
 *
 * @param {Array<WindowedRecord>} sessions
 * @param {string|null} rootId
 * @returns {Array<WindowedRecord>}
 */
export function usageFamilyOf(sessions, rootId) {
  const list = Array.isArray(sessions) ? sessions : [];
  const byParent = new Map();
  for (const s of list) {
    if (s === null || typeof s !== "object") continue;
    // Only real subagents fold into a family: a side/rewind/history fork's
    // parentSession names ancestry, not delegation.
    if (!isSubagentRecord(s)) continue;
    const parent = typeof s.parentSession === "string" ? s.parentSession : "";
    if (parent === "") continue;
    const arr = byParent.get(parent);
    if (arr === undefined) byParent.set(parent, [s]);
    else arr.push(s);
  }
  const out = [];
  const seen = new Set([rootId]);
  let frontier = [rootId];
  while (frontier.length > 0) {
    const next = [];
    for (const id of frontier) {
      for (const child of byParent.get(id) ?? []) {
        if (child.id === null || child.id === undefined || seen.has(child.id)) continue;
        seen.add(child.id);
        out.push(child);
        next.push(child.id);
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * Fold one or more windowed records (a session alone, or its family) into
 * the one summary the 用量 view charts read: token buckets, per-model rows
 * (with peak/offpeak), per-day totals, 24 hourly buckets, tool histogram and
 * auxiliary counters. All records are expected to cover the same window.
 *
 * @param {Array<WindowedRecord>} records
 * @returns {{tokens: object, total: number, models: Array, turns: number,
 *   days: Array<{day: string, total: number}>, hours: Array<object>,
 *   tools: Array<{name: string, count: number}>, aux: object,
 *   firstDay: string|null, lastAt: number, createdAt: number}}
 */
export function usageFamilySummary(records) {
  const list = Array.isArray(records) ? records : [];
  const tokens = EMPTY_TOKENS();
  const models = new Map();
  const dayMap = new Map();
  const hours = Array.from({ length: 24 }, () => EMPTY_TOKENS());
  const tools = new Map();
  let turns = 0;
  let auxSearch = 0; let auxTitle = 0; let auxTimeline = 0; let auxReports = 0; let auxFailures = 0;
  let firstDay = null; let lastAt = 0; let createdAt = 0;
  for (const rec of list) {
    if (rec === null || typeof rec !== "object") continue;
    addTokens(tokens, recordTokens(rec));
    for (const m of sessionModelRows(rec)) {
      const row = models.get(m.key) ?? EMPTY_MODEL_ROW();
      addTokens(row, m);
      for (const kind of ["input", "output", "cacheRead", "cacheWrite"]) {
        row.peak[kind] += m.peak?.[kind] || 0;
        row.offpeak[kind] += m.offpeak?.[kind] || 0;
      }
      models.set(m.key, row);
    }
    for (const [day, bucket] of Object.entries(rec.byDay ?? {})) {
      if (bucket === null || typeof bucket !== "object") continue;
      const prev = dayMap.get(day) ?? EMPTY_TOKENS();
      addTokens(prev, bucket);
      dayMap.set(day, prev);
      if (firstDay === null || day < firstDay) firstDay = day;
    }
    for (const dayHours of Object.values(rec.hoursByDay ?? {})) {
      if (dayHours === null || typeof dayHours !== "object") continue;
      for (const [hh, byModel] of Object.entries(dayHours)) {
        const idx = Number(hh);
        if (!(idx >= 0 && idx < 24)) continue;
        for (const bucket of Object.values(byModel ?? {})) addTokens(hours[idx], bucket);
      }
    }
    for (const dayTools of Object.values(rec.toolHistogramByDay ?? {})) {
      for (const [tool, n] of Object.entries(dayTools ?? {})) {
        tools.set(tool, (tools.get(tool) ?? 0) + (Number(n) || 0));
      }
    }
    for (const aux of Object.values(rec.auxByDay ?? {})) {
      auxSearch += (aux?.search?.peak || 0) + (aux?.search?.offpeak || 0);
      auxTitle += (aux?.title?.peak || 0) + (aux?.title?.offpeak || 0);
      auxTimeline += (aux?.timeline?.peak || 0) + (aux?.timeline?.offpeak || 0);
      auxReports += aux?.timelineReports || 0;
      auxFailures += aux?.timelineFailures || 0;
    }
    for (const n of Object.values(rec.turnsByDay ?? {})) turns += Number(n) || 0;
    if (typeof rec.lastAt === "number" && rec.lastAt > lastAt) lastAt = rec.lastAt;
    if (typeof rec.createdAt === "number" && rec.createdAt > 0 && (createdAt === 0 || rec.createdAt < createdAt)) createdAt = rec.createdAt;
  }
  const modelRows = [...models.entries()]
    .map(([key, row]) => ({ key, ...splitModelKey(key), ...row }))
    .sort((a, b) => (b.input + b.output + b.cacheRead + b.cacheWrite) - (a.input + a.output + a.cacheRead + a.cacheWrite));
  const dayRows = [...dayMap.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([day, b]) => ({ day, total: (b.input || 0) + (b.output || 0) + (b.cacheRead || 0) + (b.cacheWrite || 0) }));
  return {
    tokens,
    total: (tokens.input || 0) + (tokens.output || 0) + (tokens.cacheRead || 0) + (tokens.cacheWrite || 0),
    models: modelRows,
    turns,
    days: dayRows,
    hours,
    tools: [...tools.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    aux: { search: auxSearch, title: auxTitle, timeline: auxTimeline, reports: auxReports, failures: auxFailures },
    firstDay,
    lastAt,
    createdAt,
  };
}

/**
 * Per-turn token blocks from a session's timeline: each closed turn owns the
 * events whose `t` falls inside its `[start, end]`, with the top model key.
 * Returned in turn order; zero-token turns stay in the list for callers to
 * filter. Events outside every turn do not enter any block.
 *
 * @param {Array<{t: number, i?: number, o?: number, cr?: number, cw?: number, key?: string}>} events
 * @param {Array<{start: number, end: number, preview?: string|null}>} turns
 * @returns {Array<{index: number, start: number, end: number, preview: string|null, total: number, topKey: string|null,
 *   calls: number, tokens: {input: number, output: number, cacheRead: number, cacheWrite: number},
 *   models: Array<{key: string, total: number}>}>}
 */
export function usageTurnBlocks(events, turns) {
  const list = (Array.isArray(events) ? events : [])
    .filter((e) => e !== null && typeof e === "object" && Number.isFinite(e.t))
    .sort((a, b) => a.t - b.t);
  const spans = Array.isArray(turns) ? turns : [];
  const blocks = spans.map((tr, i) => ({
    index: i + 1, start: tr.start, end: tr.end, preview: tr.preview ?? null,
    total: 0, topKey: null, calls: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    models: [], byKey: new Map(),
  }));
  let p = 0;
  for (const e of list) {
    while (p < spans.length && e.t > spans[p].end) p += 1;
    if (p >= spans.length || e.t < spans[p].start) continue;
    const n = (e.i || 0) + (e.o || 0) + (e.cr || 0) + (e.cw || 0);
    blocks[p].total += n;
    blocks[p].calls += 1;
    blocks[p].tokens.input += e.i || 0;
    blocks[p].tokens.output += e.o || 0;
    blocks[p].tokens.cacheRead += e.cr || 0;
    blocks[p].tokens.cacheWrite += e.cw || 0;
    const modelTokens = blocks[p].byKey.get(e.key) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    modelTokens.input += e.i || 0;
    modelTokens.output += e.o || 0;
    modelTokens.cacheRead += e.cr || 0;
    modelTokens.cacheWrite += e.cw || 0;
    blocks[p].byKey.set(e.key, modelTokens);
  }
  for (const b of blocks) {
    let best = null; let bestN = -1;
    const models = [];
    for (const [key, v] of b.byKey) {
      const total = v.input + v.output + v.cacheRead + v.cacheWrite;
      if (total > bestN) { best = key; bestN = total; }
      models.push({ key, total, ...v });
    }
    b.topKey = best;
    b.models = models.sort((a, b2) => b2.total - a.total);
    delete b.byKey;
  }
  return blocks;
}

/**
 * A simple recursive treemap layout: rectangles in [0,1]² whose areas are
 * proportional to `value` (the larger item takes the larger half). Pure
 * geometry for the 用量 view's per-turn block chart.
 *
 * @param {Array<{value: number}>} items
 * @returns {Array<object>} the input items plus `{x, y, w, h}` fractions
 */
export function usageTreemap(items) {
  const list = (Array.isArray(items) ? items : [])
    .filter((it) => it !== null && typeof it === "object" && Number(it.value) > 0)
    .map((it) => ({ it, value: Number(it.value) }))
    .sort((a, b) => b.value - a.value);
  const out = [];
  const total = list.reduce((sum, it) => sum + it.value, 0);
  if (total <= 0) return out;
  const place = (arr, x, y, w, h) => {
    if (arr.length === 0) return;
    if (arr.length === 1) { out.push({ ...arr[0].it, value: arr[0].value, x, y, w, h }); return; }
    const sum = arr.reduce((s, it) => s + it.value, 0);
    let cut = 0; let acc = 0;
    while (cut < arr.length - 1 && acc + arr[cut].value < sum / 2) { acc += arr[cut].value; cut += 1; }
    if (cut === 0) { cut = 1; acc = arr[0].value; }
    const ratio = acc / sum;
    if (w >= h) {
      place(arr.slice(0, cut), x, y, w * ratio, h);
      place(arr.slice(cut), x + w * ratio, y, w * (1 - ratio), h);
    } else {
      place(arr.slice(0, cut), x, y, w, h * ratio);
      place(arr.slice(cut), x, y + h * ratio, w, h * (1 - ratio));
    }
  };
  place(list, 0, 0, 1, 1);
  return out;
}

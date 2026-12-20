/**
 * Session views — the session panel's data layer: per-model rows, windowed
 * token totals, the project-grouped session list with family ordering, the
 * family/collaboration and timeline projections, and the break-sliced
 * segment analysis of one session's timeline.
 *
 * @module dsh-pulse/view/session-views
 */

import { modelFilterSet, modelKey, splitModelKey } from "../pricing/keys.js";
import { EMPTY_MODEL_ROW, EMPTY_TOKENS, addTokens } from "../pricing/tokens.js";
import { AUX_MODEL_KEY, addDayModel } from "../pricing/aux-calls.js";
import { costOf, ruleFor, ruleMaps } from "../pricing/engine.js";
import { keyMatchesFilter, resolveProviderFor } from "../pricing/model-routes.js";
import { tierAtMs } from "./build-view.js";

/** Fold one record's per-day per-model tokens into the model-row shape the
 *  cost estimator expects (cross-day totals + peak/off-peak tier split). */
export function sessionModelRows(record) {
  const models = new Map();
  for (const [day, dayModels] of Object.entries(record?.modelsByDay ?? {})) {
    if (dayModels === null || typeof dayModels !== "object") continue;
    for (const [modelName, tokens] of Object.entries(dayModels)) {
      const row = models.get(modelName) ?? EMPTY_MODEL_ROW();
      addDayModel(row, tokens, record?.tiersByDay?.[day]?.[modelName]);
      models.set(modelName, row);
    }
  }
  return [...models.entries()]
    .map(([modelName, tokens]) => ({ key: modelName, ...splitModelKey(modelName), ...tokens }))
    .sort((a, b) => (b.input + b.output + b.cacheRead) - (a.input + a.output + a.cacheRead));
}

/** Windowed token totals of one record (its `byDay` is already window-sliced). */
export function recordTokens(record) {
  const out = EMPTY_TOKENS();
  for (const dayTokens of Object.values(record?.byDay ?? {})) {
    if (dayTokens === null || typeof dayTokens !== "object") continue;
    addTokens(out, dayTokens);
  }
  return out;
}

/** Sum one model-row list's token buckets (the selected-model view). */
function foldModelTokens(models) {
  const out = EMPTY_TOKENS();
  for (const row of Array.isArray(models) ? models : []) {
    if (row === null || typeof row !== "object") continue;
    addTokens(out, row);
  }
  return out;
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
 * Session list grouped by project — the session panel's data source. Each
 * session row carries its windowed token totals, tier-aware cost (through
 * the same estimator the dashboard uses), identity fields (`subagent`,
 * `parentSession`, `delegationDepth`) and its dominant model. Each group
 * adds the subagent subtotal (count, tokens, cost) so "project × subagent"
 * reads at a glance.
 *
 * Within a group a subagent row follows the parent it was spawned from,
 * nested ones included, so a family reads as one block; `nestDepth` is the
 * row's depth under its top-most ancestor in the list, and `childCount` /
 * `childTokens` / `childShare` summarize a row's direct children (count,
 * tokens, and their share of parent + children).
 *
 * @param {Array<WindowedRecord>} sessions - payload session records.
 * @param {{pricing?: Array<any>, fx?: {usdToCny?: number}, monthly?: string[], model?: string, models?: Array<any>, catalog?: any}} [options]
 *   - `{pricing, fx, monthly, model, catalog}` for cost estimation and an
 *   optional model filter (composite key or bare id). With `model` set,
 *   each session counts only that model's rows — sessions that never used
 *   the model drop out entirely, so the project-detail panel never
 *   surfaces other models' sessions. `catalog` (the model config) lets
 *   provider-less rows resolve their provider for monthly/cost matching.
 * @returns {Array<SessionGroup>} groups sorted by total tokens descending.
 */
export function sessionGroups(sessions, { pricing = [], fx = {}, monthly = [], model = "", models = [], catalog = null } = {}) {
  const modelSet = modelFilterSet(model, models);
  const matchesModel = (row) => keyMatchesFilter(modelSet, row.key ?? modelKey(row.provider, row.model));
  /** The aux badge rides only when the filter doesn't exclude the pseudo row. */
  const auxVisible = modelSet === null || modelSet.has(AUX_MODEL_KEY);
  const monthlySet = new Set(Array.isArray(monthly) ? monthly : []);
  /** Backfill a provider-less row's provider from the catalog (unique route),
   *  so monthly-paid and cost matching work for bare-key legacy events. */
  const resolveProvider = (row) => (row.provider !== "" ? row.provider : resolveProviderFor(catalog, row.model, monthlySet));
  const allMonthly = (rows) => rows.length > 0 && rows.every((m) => monthlySet.has(resolveProvider(m)));
  const byProject = new Map();
  for (const record of Array.isArray(sessions) ? sessions : []) {
    if (record === null || typeof record !== "object") continue;
    const allModels = sessionModelRows(record);
    const models = modelSet === null ? allModels : allModels.filter(matchesModel);
    if (models.length === 0 && modelSet !== null) continue; // never used a selected model
    // Session-list aux badge: the window's own search calls (the projection
    // folds per session, so this is per-session truth, not a day share).
    let auxSearch = 0;
    let timelineReports = 0;
    let timelineFailures = 0;
    if (auxVisible) {
      for (const aux of Object.values(record.auxByDay ?? {})) {
        auxSearch += (aux?.search?.peak || 0) + (aux?.search?.offpeak || 0);
        timelineReports += aux?.timelineReports || 0;
        timelineFailures += aux?.timelineFailures || 0;
      }
    }
    for (const m of models) if (m.provider === "") m.provider = resolveProvider(m);
    // Unfiltered rows keep their byDay totals (tolerates records without
    // per-model maps); a filtered row sums only the selected model's tokens.
    const tokens = modelSet === null ? recordTokens(record) : foldModelTokens(models);
    const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    // A session with no countable usage (no tokens, no model rows) is a shell
    // — drop it, the detail panel lists actual consumption only.
    if (total <= 0 && models.length === 0) continue;
    // Off-peak share of the row's tokens. Null without a tier split: a
    // tier-less record prices whole days off-peak, which is no reading.
    let peakTokens = 0;
    let offpeakTokens = 0;
    for (const m of models) {
      peakTokens += m.peak.input + m.peak.output + m.peak.cacheRead + m.peak.cacheWrite;
      offpeakTokens += m.offpeak.input + m.offpeak.output + m.offpeak.cacheRead + m.offpeak.cacheWrite;
    }
    const hasTiers = Object.values(record.tiersByDay ?? {}).some((dayTiers) => Object.keys(dayTiers ?? {}).length > 0);
    const offpeakShare = hasTiers && peakTokens + offpeakTokens > 0 ? offpeakTokens / (peakTokens + offpeakTokens) : null;
    const projectLabel = record.project === null || record.project === undefined ? "" : String(record.project);
    let group = byProject.get(projectLabel);
    if (group === undefined) {
      group = {
        project: projectLabel === "" ? null : projectLabel,
        sessions: [], mainSessions: 0, subagentSessions: 0,
        tokens: EMPTY_TOKENS(), subagentTokens: EMPTY_TOKENS(),
        models: [], subagentModels: [],
      };
      byProject.set(projectLabel, group);
    }
    const cost = costOf(models, pricing, fx, monthly);
    const subagent = record.subagent === true;
    // Per-model breakdown of this session: one row per model with its own
    // tokens and cost, so a mixed session's price lands under the right
    // model (a monthly-paid model never hides under the top model's name).
    const modelRows = models.map((m) => ({
      key: m.key,
      provider: m.provider,
      model: m.model,
      tokens: { input: m.input, output: m.output, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite },
      cost: costOf([m], pricing, fx, monthly),
      monthly: monthlySet.has(m.provider),
    }));
    const row = {
      id: record.id ?? null,
      createdAt: record.createdAt ?? null,
      title: record.title ?? null,
      // A subagent's own descriptor label; null for every other session.
      label: typeof record.label === "string" && record.label !== "" ? record.label : null,
      day: record.day ?? null,
      lastAt: typeof record.lastAt === "number" && Number.isFinite(record.lastAt) && record.lastAt > 0 ? record.lastAt : null,
      subagent,
      parentSession: record.parentSession ?? null,
      delegationDepth: record.delegationDepth ?? 0,
      tokens,
      total,
      cost,
      topModel: models[0]?.key ?? null,
      monthly: allMonthly(models),
      modelRows,
      auxSearch,
      offpeakShare,
      timelineTitle: typeof record.timelineTitle === "string" && record.timelineTitle !== "" ? record.timelineTitle : null,
      timelineReports,
      timelineFailures,
      teamNames: record.teamNames ?? null,
    };
    group.sessions.push(row);
    addTokens(group.tokens, tokens);
    group.models.push(...models);
    if (subagent) {
      group.subagentSessions += 1;
      addTokens(group.subagentTokens, tokens);
      group.subagentModels.push(...models);
    } else {
      group.mainSessions += 1;
    }
  }
  const groups = [...byProject.values()].map((g) => ({
    project: g.project,
    sessions: orderFamily(g.sessions),
    mainSessions: g.mainSessions,
    subagentSessions: g.subagentSessions,
    tokens: g.tokens,
    subagentTokens: g.subagentTokens,
    cost: costOf(g.models, pricing, fx, monthly),
    subagentCost: g.subagentSessions > 0 ? costOf(g.subagentModels, pricing, fx, monthly) : null,
    subagentMonthly: g.subagentSessions > 0 ? allMonthly(g.subagentModels) : false,
    total: g.tokens.input + g.tokens.output + g.tokens.cacheRead + g.tokens.cacheWrite,
  }));
  return groups.sort((a, b) => b.total - a.total);
}

/**
 * One session row of a {@link SessionGroup}: identity (`id`, `title`, a
 * subagent's descriptor `label`), family placement (`parentSession`,
 * `nestDepth`, the direct-children summary `childCount` / `childTokens` /
 * `childShare`), windowed `tokens` and their sum `total`, `offpeakShare`
 * (null without a tier split), the timeline attribution (`timelineTitle`,
 * `timelineReports`, `timelineFailures`) and the team member names a
 * parent's log recorded (`teamNames`, null without any).
 *
 * @typedef {object} SessionRow
 * @property {string|null} id
 * @property {number|null} createdAt
 * @property {string|null} title
 * @property {string|null} label
 * @property {string|null} day
 * @property {boolean} subagent
 * @property {string|null} parentSession
 * @property {number} delegationDepth
 * @property {{input: number, output: number, cacheRead: number, cacheWrite: number}} tokens
 * @property {number} total
 * @property {any} cost
 * @property {string|null} topModel
 * @property {boolean} monthly
 * @property {Array<object>} modelRows
 * @property {number} auxSearch
 * @property {number|null} offpeakShare
 * @property {string|null} timelineTitle
 * @property {number} timelineReports
 * @property {number} timelineFailures
 * @property {Object.<string, string>|null} teamNames
 * @property {number} nestDepth
 * @property {number} childCount
 * @property {number} childTokens
 * @property {number} childShare
 */

/**
 * One project's session rows in family order, with the project's subagent
 * subtotal.
 *
 * @typedef {object} SessionGroup
 * @property {string|null} project
 * @property {SessionRow[]} sessions
 * @property {number} mainSessions
 * @property {number} subagentSessions
 * @property {{input: number, output: number, cacheRead: number, cacheWrite: number}} tokens
 * @property {{input: number, output: number, cacheRead: number, cacheWrite: number}} subagentTokens
 * @property {any} cost
 * @property {any} subagentCost - the subagent subtotal's cost, null without subagents.
 * @property {number} total
 */

/**
 * Family adjacency for one project's session rows: every subagent follows
 * the parent it was spawned from (nested ones included, depth under the
 * top-most ancestor in the list as `nestDepth`), a family with several
 * children keeps them in the order they arrived. Each row also learns its
 * direct children: `childCount`, `childTokens`, and `childShare` — their
 * share of parent + children, 0 without children. Rows whose parent is
 * absent (out of the window) stay in place.
 *
 * @param {SessionRow[]} rows
 * @returns {SessionRow[]}
 */
function orderFamily(rows) {
  const byId = new Map();
  for (const row of rows) if (row.id !== null && row.id !== undefined) byId.set(row.id, row);
  const kidsOf = new Map();
  const roots = [];
  for (const row of rows) {
    const parent = row.parentSession !== null && row.parentSession !== row.id ? byId.get(row.parentSession) : undefined;
    if (parent === undefined) roots.push(row);
    else kidsOf.set(parent, [...(kidsOf.get(parent) ?? []), row]);
  }
  const ordered = [];
  const placed = new Set();
  const place = (row, depth) => {
    if (placed.has(row)) return;
    placed.add(row);
    const children = kidsOf.get(row) ?? [];
    row.nestDepth = depth;
    row.childCount = children.length;
    row.childTokens = children.reduce((sum, child) => sum + child.total, 0);
    row.childShare = row.total + row.childTokens > 0 ? row.childTokens / (row.total + row.childTokens) : 0;
    ordered.push(row);
    for (const child of children) place(child, depth + 1);
  };
  for (const root of roots) place(root, 0);
  for (const row of rows) place(row, 0); // a parent cycle strands nothing
  return ordered;
}

/**
 * Families of a session list — the family view's data layer (the session
 *  rows a workspace detail shows, grouped by the parent that spawned them):
 *  every session present in the window
 * that spawned subagents, with all of them as members (nested ones
 * included, `nest` = depth under the family root) and each member's share
 * of the family's subagent tokens. A subagent whose own parent is out of
 * the window is a member of an "absent parent" family keyed by that parent
 * id (`absentParent`), so no subagent spend falls off the panel. The head
 * carries its own `tokens`, the members' sum as `memberTokens`, and the
 * team member names the head's log recorded. Families sort by member
 * tokens; members arrive in list order.
 *
 * @param {Array<SessionGroup>} groups - `sessionGroups` output.
 * @returns {Array<object>} families, busiest first.
 */
export function collaborationOf(groups) {
  const rows = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    for (const row of group?.sessions ?? []) {
      if (row === null || typeof row !== "object" || row.id === null || row.id === undefined) continue;
      rows.push({ ...row, project: group.project ?? null });
    }
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  const kidsOf = new Map();
  const roots = [];
  for (const row of rows) {
    const parent = row.parentSession !== null && row.parentSession !== row.id ? byId.get(row.parentSession) : undefined;
    if (parent === undefined) roots.push(row);
    else kidsOf.set(parent.id, [...(kidsOf.get(parent.id) ?? []), row]);
  }
  const families = new Map();
  const seen = new Set();
  /** Every descendant of `row`, `nest` = depth under the family root. */
  const descendants = (row, depth, into) => {
    for (const kid of kidsOf.get(row.id) ?? []) {
      if (seen.has(kid.id)) continue;
      seen.add(kid.id);
      into.push({ ...kid, nest: depth });
      descendants(kid, depth + 1, into);
    }
  };
  /** Fold one family head into its family: a present parent adds its own
   *  tokens, an orphan subagent (its parent is out of the window) becomes
   *  the first member of that parent's family. */
  const absorb = (root) => {
    if (seen.has(root.id)) return;
    seen.add(root.id);
    const orphan = root.subagent === true && root.parentSession !== null;
    const key = orphan ? `absent\u0000${root.parentSession}` : root.id;
    let family = families.get(key);
    if (family === undefined) {
      family = {
        id: orphan ? null : root.id,
        absentParent: orphan ? root.parentSession : null,
        project: root.project,
        title: orphan ? null : root.title,
        label: orphan ? null : root.label,
        teamNames: orphan ? {} : (root.teamNames ?? {}),
        tokens: 0,
        members: [],
      };
      families.set(key, family);
    }
    if (orphan) family.members.push({ ...root, nest: 1 });
    else family.tokens += root.total;
    // The orphan is itself a first-level member, so its own children nest one deeper.
    descendants(root, orphan ? 2 : 1, family.members);
  };
  for (const root of roots) absorb(root);
  // A parent cycle strands no row: whatever is still unseen heads a family.
  for (const row of rows) absorb(row);
  const out = [...families.values()].filter((family) => family.members.length > 0).map((family) => {
    const memberTokens = family.members.reduce((sum, member) => sum + member.total, 0);
    const members = family.members.map((member) => ({ ...member, share: memberTokens > 0 ? member.total / memberTokens : 0 }));
    return { ...family, memberTokens, familyTokens: family.tokens + memberTokens, members };
  });
  const byKey = (family) => String(family.id ?? `\u0000${family.absentParent ?? ""}`);
  return out.sort((a, b) => b.memberTokens - a.memberTokens || byKey(a).localeCompare(byKey(b)));
}

/**
 * Timeline work per session for the family view: the task tree the
 * session last touched (its title, falling back to the session's own
 * name) with the window's report and failure counts. Only sessions with a
 * tree or an outcome list.
 *
 * @param {Array<SessionGroup>} groups - `sessionGroups` output.
 * @returns {Array<{id: string|null, project: string|null, sessionTitle: string|null, title: string|null, reports: number, failures: number}>}
 *   most reports first.
 */
export function timelineOfWork(groups) {
  const out = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    for (const row of group?.sessions ?? []) {
      if (row === null || typeof row !== "object") continue;
      const reports = row.timelineReports || 0;
      const failures = row.timelineFailures || 0;
      if (reports === 0 && failures === 0 && row.timelineTitle === null) continue;
      out.push({
        id: row.id ?? null,
        project: group.project ?? null,
        sessionTitle: row.title ?? null,
        title: row.timelineTitle ?? row.title ?? null,
        reports,
        failures,
      });
    }
  }
  return out.sort((a, b) => b.reports - a.reports || b.failures - a.failures);
}

/** Hard ceiling of user break timestamps on one session timeline. */
export const MAX_SESSION_BREAKS = 10;

/**
 * Slice one session's event timeline at up to MAX_SESSION_BREAKS break timestamps into
 * segments, each with its token totals, tier-aware cost and per-model split.
 * Break points clamp into the timeline's span; segments are `[fromT, toT]`
 * inclusive. Each event prices at its own second-accurate tier (its rule's
 * peak hours), so a segment straddling a peak boundary costs correctly.
 *
 * @param {Array<{t: number, i: number, o: number, cr: number, cw: number, key: string}>} events
 *   - the session timeline (ascending `t`, from `timelineEvents`).
 * @param {Array<number>} breaks - ascending break timestamps (max MAX_SESSION_BREAKS).
 * @param {{pricing?: Array<any>, fx?: {usdToCny?: number}, monthly?: string[], model?: string, models?: Array<any>, catalog?: any}} [options]
 *   - `{pricing, fx, monthly, model}` for cost estimation; `model`
 *   (composite key or bare id) restricts every segment to that model's
 *   events, so a model-filtered break analysis never shows other models'
 *   consumption. `catalog` (the model config) lets provider-less events
 *   resolve their provider for monthly/cost matching.
 * @returns {Array<{from: number, to: number, tokens: object, cost: object, models: Array}>}
 */
export function breaksSegments(events, breaks, { pricing = [], fx = {}, monthly = [], model = "", models = [], catalog = null } = {}) {
  const modelSet = modelFilterSet(model, models);
  const list = (Array.isArray(events) ? events : [])
    .filter((e) => e !== null && typeof e === "object" && Number.isFinite(e.t)
      && keyMatchesFilter(modelSet, e.key));
  if (list.length === 0) return [];
  list.sort((a, b) => a.t - b.t);
  const minT = list[0].t;
  const maxT = list[list.length - 1].t;
  const marks = (Array.isArray(breaks) ? breaks : [])
    .filter((t) => Number.isFinite(t) && t > minT && t < maxT)
    .sort((a, b) => a - b)
    .slice(0, MAX_SESSION_BREAKS);
  const bounds = [minT, ...marks, maxT];
  const maps = ruleMaps(pricing);
  const monthlySet = new Set(Array.isArray(monthly) ? monthly : []);
  const segments = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    const from = bounds[i];
    const to = bounds[i + 1];
    const last = i === bounds.length - 2;
    const models = new Map();
    const tokens = EMPTY_TOKENS();
    for (const e of list) {
      if (e.t < from) continue;
      if (i > 0 && e.t === from) continue; // the break instant belongs to the earlier segment
      if (e.t > to) break;
      // Timeline events carry the compact `i/o/cr/cw` fields — normalize to
      // the full token bucket once so every accumulator reads the same shape.
      const bucket = { input: e.i || 0, output: e.o || 0, cacheRead: e.cr || 0, cacheWrite: e.cw || 0 };
      addTokens(tokens, bucket);
      const row = models.get(e.key) ?? EMPTY_MODEL_ROW();
      addTokens(row, bucket);
      const rule = ruleFor(maps, e.key);
      addTokens(row[tierAtMs(e.t, rule?.peakHours)], bucket);
      models.set(e.key, row);
    }
    const modelsArr = [...models.entries()]
      .map(([modelName, tokens]) => {
        const row = { key: modelName, ...splitModelKey(modelName), ...tokens };
        // Provider-less (bare-key) events resolve their provider from the
        // catalog (unique route, or the single monthly-paid route when the
        // same model id is served by several providers) so monthly-paid
        // segments price correctly.
        if (row.provider === "") row.provider = resolveProviderFor(catalog, row.model, monthlySet);
        return row;
      })
      .sort((a, b) => (b.input + b.output + b.cacheRead) - (a.input + a.output + a.cacheRead));
    // All-monthly segments bill no marginal cost: the UI shows the badge
    // instead of a bogus 0.00 price (mirrors the session rows).
    const allMonthly = modelsArr.length > 0 && modelsArr.every((m) => monthlySet.has(m.provider));
    segments.push({ from, to, tokens, cost: costOf(modelsArr, pricing, fx, monthly), models: modelsArr, monthly: allMonthly });
  }
  return segments;
}

import { strict as assert } from "node:assert";
import {
  balanceSpendSeries, BEIJING_OFFSET_MS, buildPayload, clampDays, dayStart, estimateTokens, foldEvents, localDay,
  MAX_WINDOW_DAYS, normalizePeakHours, PEAK_HOURS, projectOf, pulseProjectionDefinition, pulseUsageSchema, PULSE_STATE_VERSION,
  resolveWindow, sliceRecord, tierAt, timelineEvents, validDay,
} from "../src/aggregate.js";
import { modelKey } from "../src/view.js";
import { applyAuxEntries, createAuxLedger } from "../src/host/aux-ledger.js";

const DAY = 86400000;
const noon = (offsetDays) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  return d.getTime() + offsetDays * DAY;
};
const midnightToday = () => dayStart(localDay(Date.now()));
const today = () => localDay(Date.now());
const daysAgo = (n) => localDay(midnightToday() - (n - 1) * DAY);

// --- pure helpers -----------------------------------------------------------
assert.equal(localDay(noon(0)), today());
assert.equal(projectOf("D:\\DSH\\demo"), "demo");
assert.equal(projectOf("/home/x/repo"), "repo");
assert.equal(projectOf("D:\\DSH\\demo", 2), "DSH/demo", "projectDepth 2 keeps two segments");
assert.equal(projectOf("/home/x/repo", 3), "home/x/repo");
assert.equal(projectOf("D:\\DSH\\demo", 99), "D:/DSH/demo", "depth clamps to 3 segments at most");
assert.equal(projectOf("/repo", 99), "repo", "shorter paths keep what exists");
assert.equal(projectOf(null), null);
assert.equal(projectOf(""), null);
assert.equal(clampDays(undefined), 30);
assert.equal(clampDays(0), 1);
assert.equal(clampDays(99999), MAX_WINDOW_DAYS);
assert.equal(clampDays("90"), 90);
assert.equal(validDay(today()), true);
assert.equal(validDay("2026-02-30"), false, "impossible calendar date");
assert.equal(validDay("2026-13-01"), false);
assert.equal(validDay("nonsense"), false);

// --- resolveWindow ----------------------------------------------------------
const w1 = resolveWindow({ from: daysAgo(10), to: today() });
assert.equal(w1.fromDay, daysAgo(10));
assert.equal(w1.toDay, today());
const w2 = resolveWindow({ from: today(), to: daysAgo(10) }, 30);
assert.equal(w2.fromDay, daysAgo(10), "reversed pair swapped");
const w3 = resolveWindow({}, 30);
assert.equal(w3.fromDay, daysAgo(30));
assert.equal(w3.toDay, today());
const w4 = resolveWindow({ days: "abc" }, 30);
assert.equal(w4.fromDay, daysAgo(30), "invalid days falls back to default");
const w5 = resolveWindow({ from: "2020-01-01", to: today() }, 30);
assert.equal(w5.toDay, today());
assert.equal(localDay(dayStart(w5.fromDay) + (MAX_WINDOW_DAYS - 1) * DAY), today(), "over-long span trimmed to the cap");
assert.equal(resolveWindow({ from: "garbage", to: today() }, 30).fromDay, daysAgo(30), "invalid bound falls back");

// --- DST: window keys stay exact calendar days (US 2026 spring-forward/fall-back)
{
  const dstWindow = resolveWindow({ from: "2026-03-08", to: "2026-03-10" });
  assert.deepEqual([dstWindow.fromDay, dstWindow.toDay], ["2026-03-08", "2026-03-10"]);
  const dstKeys = balanceSpendSeries([{ t: Date.UTC(2026, 2, 9, 12), total: 10 }], "2026-03-06", "2026-03-12")
    .map((d) => d.key);
  assert.deepEqual(dstKeys, ["2026-03-06", "2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12"],
    "spring-forward week yields 7 distinct consecutive calendar days");
  const fbKeys = balanceSpendSeries([{ t: Date.UTC(2026, 10, 2, 12), total: 10 }], "2026-10-30", "2026-11-03")
    .map((d) => d.key);
  assert.deepEqual(fbKeys, ["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"],
    "fall-back week yields 5 distinct calendar days, no duplicate keys");
}

// --- pricing tiers: Beijing-time peak/off-peak classification ----------------
// Default hours are the official windows: 09:00–12:00 and 14:00–18:00
// Beijing time, as an hour set (hour granularity, membership test).
// Date.UTC stamps keep the assertions independent of the host timezone.
assert.equal(BEIJING_OFFSET_MS, 8 * 3600000);
assert.deepEqual(PEAK_HOURS, [9, 10, 11, 14, 15, 16, 17]);
assert.deepEqual(normalizePeakHours([14, 9, 10, 11, 15, 9, 16, 17]), PEAK_HOURS, "normalize sorts and dedupes");
assert.deepEqual(normalizePeakHours(undefined), PEAK_HOURS, "no hours → official default");
assert.deepEqual(normalizePeakHours([]), [], "an explicit empty set is meaningful: flat pricing");
assert.deepEqual(normalizePeakHours([9, 9.5, 99, -1]), [9], "invalid hours drop out");
assert.deepEqual(normalizePeakHours(["x", null]), PEAK_HOURS, "all-invalid non-empty input falls back to official");
const bj = (hh) => Date.UTC(2026, 7, 14, hh - 8, 0, 0); // hh (Beijing) → UTC
assert.equal(tierAt(bj(8)), "offpeak", "08:59 Beijing is off-peak");
assert.equal(tierAt(bj(9)), "peak", "09:00 Beijing enters the peak window");
assert.equal(tierAt(bj(11)), "peak", "11:59 Beijing is peak");
assert.equal(tierAt(bj(12)), "offpeak", "12:00–14:00 lunch break is off-peak");
assert.equal(tierAt(bj(13)), "offpeak");
assert.equal(tierAt(bj(14)), "peak", "14:00 Beijing re-enters the peak window");
assert.equal(tierAt(bj(17)), "peak", "17:59 Beijing is peak");
assert.equal(tierAt(bj(18)), "offpeak", "18:00 Beijing exits the peak window");
assert.equal(tierAt(bj(0)), "offpeak", "midnight is off-peak");
// custom hour sets override per call (midnight-wrapping sets included)
assert.equal(tierAt(bj(9), [23, 0, 1, 2]), "offpeak", "custom set: official peak hour becomes off-peak");
assert.equal(tierAt(bj(0), [23, 0, 1, 2]), "peak", "custom set: midnight can be peak");
assert.equal(tierAt(bj(12), [12]), "peak", "single-hour custom set");

// --- projection fold: usage, model attribution, turns, malformed tolerance ---
const t1 = noon(-1);
const events = [
  { type: "turn/start", time: t1, data: { turn: 1 } }, // not counted (no closed step)
  { type: "step/end", time: t1, data: { turn: 1, step: 1 } },
  { type: "tool/call", time: t1, data: { callId: "c1", name: "bash", arguments: "{}" } },
  {
    type: "assistant/message", time: t1, data: {
      turn: 1, step: 1,
      message: { content: [], source: { provider: "deepseek-official", model: "deepseek-v4-flash" } },
      usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 3000, cacheWriteTokens: 200 },
    },
  },
  { type: "assistant/message", time: t1, data: { turn: 1, step: 1, message: { content: [] } } }, // no usage
  { type: "assistant/message", time: t1, data: null }, // malformed data
  { type: "mystery/event", time: t1, data: { whatever: 1 } }, // unknown type
  { type: "step/end", time: noon(-1), data: { turn: 1, step: 2 } }, // same turn → not counted again
];
const folded = foldEvents(events);
const day = localDay(t1);
assert.equal(folded.turnsByDay[day], 1, "one distinct turn with a closed step");
assert.equal(folded.toolCallsByDay[day], 1);
assert.deepEqual(folded.toolHistogramByDay[day], { bash: 1 }, "the tool-name histogram counts the call under its name");
assert.deepEqual(folded.byDay[day], { input: 1000, output: 500, cacheRead: 3000, cacheWrite: 200 });
assert.equal(folded.modelsByDay[day][modelKey("deepseek-official", "deepseek-v4-flash")].cacheRead, 3000);
assert.equal(folded.firstDay, day);
// tier split mirrors the event's Beijing-time tier
const t1Split = {
  input: { peak: 0, offpeak: 0 }, output: { peak: 0, offpeak: 0 },
  cacheRead: { peak: 0, offpeak: 0 }, cacheWrite: { peak: 0, offpeak: 0 },
};
t1Split.input[tierAt(t1)] = 1000;
t1Split.output[tierAt(t1)] = 500;
t1Split.cacheRead[tierAt(t1)] = 3000;
t1Split.cacheWrite[tierAt(t1)] = 200;
assert.deepEqual(folded.tiersByDay[day][modelKey("deepseek-official", "deepseek-v4-flash")], t1Split, "usage lands in the correct Beijing-time tier");
// same-named models of different providers fold into distinct rows
const sameName = foldEvents([
  { type: "assistant/message", time: t1, data: { turn: 9, step: 1, message: { source: { provider: "a", model: "shared" } }, usage: { inputTokens: 100 } } },
  { type: "assistant/message", time: t1, data: { turn: 10, step: 1, message: { source: { provider: "b", model: "shared" } }, usage: { inputTokens: 7 } } },
  { type: "assistant/message", time: t1, data: { turn: 11, step: 1, message: { source: { model: "shared" } }, usage: { inputTokens: 3 } } },
]);
assert.equal(sameName.modelsByDay[day][modelKey("a", "shared")].input, 100, "provider a's row stays separate");
assert.equal(sameName.modelsByDay[day][modelKey("b", "shared")].input, 7, "provider b's row stays separate");
assert.equal(sameName.modelsByDay[day].shared.input, 3, "a provider-less event folds under the bare id");
assert.equal(Object.keys(sameName.modelsByDay[day]).length, 3, "no same-name merging");
// a guaranteed peak-hour event (10:00 Beijing) folds into the peak side
const peakFolded = foldEvents([{
  type: "assistant/message", time: bj(10),
  data: { turn: 3, step: 1, message: { source: { model: "m2" } }, usage: { inputTokens: 42, outputTokens: 7, cacheReadTokens: 1, cacheWriteTokens: 0 } },
}]);
assert.deepEqual(peakFolded.tiersByDay[localDay(bj(10))].m2, {
  input: { peak: 42, offpeak: 0 }, output: { peak: 7, offpeak: 0 },
  cacheRead: { peak: 1, offpeak: 0 }, cacheWrite: { peak: 0, offpeak: 0 },
}, "peak-hour event folds into the peak side");
// an off-peak-hour event (08:00 Beijing) folds into the off-peak side
const flatFolded = foldEvents([{
  type: "assistant/message", time: bj(8),
  data: { turn: 4, step: 1, message: { source: { model: "m2" } }, usage: { inputTokens: 9 } },
}]);
assert.equal(flatFolded.tiersByDay[localDay(bj(8))].m2.input.peak, 0);
assert.equal(flatFolded.tiersByDay[localDay(bj(8))].m2.input.offpeak, 9);
// per-model peak hours flow through the parameterized fold: m-night bills
// 00:00–03:00 Beijing as peak while m2 stays on the official windows
const customFolded = foldEvents([
  { type: "assistant/message", time: bj(1), data: { turn: 5, step: 1, message: { source: { model: "m-night" } }, usage: { inputTokens: 11 } } },
  { type: "assistant/message", time: bj(1), data: { turn: 6, step: 1, message: { source: { model: "m2" } }, usage: { inputTokens: 22 } } },
], { peakHoursFor: (model) => (model === "m-night" ? [0, 1, 2, 3] : undefined) });
assert.equal(customFolded.tiersByDay[localDay(bj(1))]["m-night"].input.peak, 11, "custom peak hours price the event as peak");
assert.equal(customFolded.tiersByDay[localDay(bj(1))].m2.input.offpeak, 22, "unset models keep the official windows");
// an explicitly empty hour set is flat: even peak-rate models never see a
// peak tier (the "deselect every hour" editor state survives the fold)
const flatHoursFolded = foldEvents([
  { type: "assistant/message", time: bj(10), data: { turn: 7, step: 1, message: { source: { model: "m-flat" } }, usage: { inputTokens: 5 } } },
], { peakHoursFor: (model) => (model === "m-flat" ? [] : undefined) });
assert.equal(flatHoursFolded.tiersByDay[localDay(bj(10))]["m-flat"].input.peak, 0, "empty hour set: 10:00 Beijing is off-peak");
assert.equal(flatHoursFolded.tiersByDay[localDay(bj(10))]["m-flat"].input.offpeak, 5);
// the definition carries its stateVersion (host bumps it on peak-hour changes);
// 15 stamps every fold with the newest event time (lastAt), so persisted
// pre-15 rows re-fold once and the session label reads from a real instant
assert.equal(PULSE_STATE_VERSION, 15);
assert.equal(pulseProjectionDefinition().stateVersion, 15);
assert.equal(pulseProjectionDefinition({ stateVersion: 99 }).stateVersion, 99);
// The official peak windows run Monday–Friday: the same 10:00 Beijing hour is
// off-peak on a weekend. 2026-08-15 is a Saturday, 2026-08-14 a Friday. A bare
// hour set keeps the historical all-days reading; the projection and the host
// pass the official `{hours, weekdaysOnly: true}` scope.
const saturday = (hh) => Date.UTC(2026, 7, 15, hh - 8, 0, 0);
assert.equal(tierAt(saturday(10), { hours: PEAK_HOURS, weekdaysOnly: true }), "offpeak", "weekend peak hour is off-peak under the official windows");
assert.equal(tierAt(bj(10), { hours: PEAK_HOURS, weekdaysOnly: true }), "peak", "the same hour on a weekday stays peak");
assert.equal(tierAt(saturday(10), { hours: PEAK_HOURS, weekdaysOnly: false }), "peak", "weekdaysOnly false bills every day");
assert.equal(tierAt(saturday(10)), "peak", "a bare hour set keeps the all-days reading");
// The projection's DEFAULT (no peakHoursFor) is the official weekdays-only scope.
const weekendFolded = foldEvents([{
  type: "assistant/message", time: saturday(10),
  data: { turn: 4, step: 1, message: { source: { model: "m-weekend" } }, usage: { inputTokens: 9 } },
}]);
assert.equal(weekendFolded.tiersByDay[localDay(saturday(10))]["m-weekend"].input.offpeak, 9, "a Saturday peak hour folds off-peak by default");
const weekdayOnlyOverride = foldEvents([{
  type: "assistant/message", time: saturday(10),
  data: { turn: 4, step: 1, message: { source: { model: "m-weekend" } }, usage: { inputTokens: 9 } },
}], { peakHoursFor: () => ({ hours: PEAK_HOURS, weekdaysOnly: false }) });
assert.equal(weekdayOnlyOverride.tiersByDay[localDay(saturday(10))]["m-weekend"].input.peak, 9, "an all-days spec keeps the weekend peak");
// --- registration contract (harness 0.1.1-rc renamed the projection boundary) --
// The 0.1.1-rc registry reads `stateSchema` + `wire.{viewSchema,view}`; a unit
// without `wire` is treated as host-internal and never surfaces in snapshot
// values (the "everything is zero" failure). Legacy hosts read the top-level
// `schema`/`view` pair. The definition must carry BOTH shapes.
const contract = pulseProjectionDefinition();
assert.equal(contract.key, "pulseUsage");
assert.ok(contract.stateSchema, "0.1.1-rc contract: stateSchema present");
assert.ok(contract.wire, "0.1.1-rc contract: wire present");
assert.equal(typeof contract.wire.view, "function", "0.1.1-rc contract: wire.view is a function");
assert.ok(contract.wire.viewSchema, "0.1.1-rc contract: wire.viewSchema present");
assert.ok(contract.schema, "legacy contract: top-level schema kept");
assert.equal(typeof contract.view, "function", "legacy contract: top-level view kept");
// the state schema must cover the FULL fold state, not just the view shape:
// checkpoint rows carry lastTurn, and restore validates them against it
const contractState = contract.init();
contractState.byDay[day] = { input: 1000, output: 500, cacheRead: 3000, cacheWrite: 200 };
contractState.turnsByDay[day] = 1;
contractState.firstDay = day;
contractState.lastTurn = 7;
assert.deepEqual(contract.stateSchema.parse(contractState), contractState, "full state (with lastTurn) validates against stateSchema");
assert.equal(contract.stateSchema.parse(contractState).lastTurn, 7, "lastTurn survives the state boundary");
// the wire view is a strict subset of the state (no lastTurn on the wire)
const wireState = contract.wire.view(contractState);
assert.equal(wireState.lastTurn, undefined, "wire view hides fold internals");
assert.ok(contract.wire.viewSchema.parse(wireState), "wire view validates against wire.viewSchema");
// ...and the fork cut: init(header, cut) keeps it in the state, the wire view never shows it
const cutState = contract.init({ id: "fork" }, 4);
assert.equal(cutState.inheritedEventCount, 4, "the registry's cut lands in the state");
assert.deepEqual(contract.stateSchema.parse(cutState), cutState, "full state (with the cut) validates against stateSchema");
assert.equal(contract.wire.view(cutState).inheritedEventCount, undefined, "wire view hides the cut");
assert.equal(contract.stateSchema.safeParse({ ...cutState, inheritedEventCount: -1 }).success, false, "a negative cut is not a state");
assert.equal(contract.stateSchema.safeParse({ ...cutState, inheritedEventCount: undefined }).success, false,
  "a row without the cut is not a state — only the pre-12 rows lack it, and they replay");
// both views agree on the client-visible shape
assert.deepEqual(contract.wire.view(contractState), contract.view(contractState), "legacy and wire views agree");
// per-hour, per-model detail for the intraday chart
const hour = String(new Date(t1).getHours()).padStart(2, "0");
assert.deepEqual(folded.hoursByDay[day][hour][modelKey("deepseek-official", "deepseek-v4-flash")], { input: 1000, output: 500, cacheRead: 3000, cacheWrite: 200 });

// hour detail prunes beyond the retention window (HOURS_RETENTION_DAYS)
const spanning = foldEvents([
  { type: "assistant/message", time: noon(-3), data: { turn: 1, step: 1, message: { source: { model: "m" } }, usage: { inputTokens: 5 } } },
  { type: "assistant/message", time: noon(0), data: { turn: 2, step: 1, message: { source: { model: "m" } }, usage: { inputTokens: 7 } } },
]);
assert.equal(Object.keys(spanning.hoursByDay).length, 1, "only the recent day keeps hour detail");
assert.equal(Object.keys(spanning.hoursByDay)[0], localDay(noon(0)));

// a rejected turn (turn/start without step/end) contributes nothing
const emptyTurn = foldEvents([{ type: "turn/start", time: noon(-2), data: { turn: 1 } }]);
assert.deepEqual(emptyTurn.turnsByDay, {});

// multiple turns across days
const twoDays = foldEvents([
  { type: "step/end", time: noon(-3), data: { turn: 1, step: 1 } },
  { type: "step/end", time: noon(-1), data: { turn: 2, step: 1 } },
]);
assert.equal(twoDays.turnsByDay[localDay(noon(-3))], 1);
assert.equal(twoDays.turnsByDay[localDay(noon(-1))], 1);

// untimestamped events are not day-attributed
const noTime = foldEvents([
  { type: "assistant/message", time: 0, data: { turn: 1, step: 1, message: { source: { model: "m" } }, usage: { inputTokens: 5 } } },
]);
assert.deepEqual(noTime.byDay, {});

// hopeless input folds to an empty state, never throws
const emptyState = { byDay: {}, modelsByDay: {}, hoursByDay: {}, tiersByDay: {}, turnsByDay: {}, toolCallsByDay: {}, toolHistogramByDay: {}, auxByDay: {}, firstDay: null, title: null };
assert.deepEqual(foldEvents(null), emptyState);
assert.deepEqual(foldEvents([{}, null, 42]), emptyState);

// --- fork-inherited prefix ---------------------------------------------------
// A seeded session (a fork, a subagent spawned from the parent's history)
// opens with a copy of its parent's events, and the registry drives `apply`
// over every copied event too. That usage is the parent's: a copy counted
// again re-bills the inherited history once per fork.
const seqd = (seq, event) => ({ seq, ...event });
const src = { provider: "p", model: "m" };
const own = { input: 10, output: 5, cacheRead: 90, cacheWrite: 0 };
const forkLog = [
  seqd(0, { type: "session/title", time: t1, data: { title: "父会话标题" } }),
  seqd(1, { type: "assistant/message", time: t1, data: { turn: 1, step: 1, message: { source: src }, usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 9000 } } }),
  seqd(2, { type: "step/end", time: t1, data: { turn: 1, step: 1 } }),
  seqd(3, { type: "tool/call", time: t1, data: { callId: "c0", name: "bash", arguments: "{}" } }),
  seqd(4, { type: "session/end-seed", time: t1, data: { inherited: true } }),
  seqd(5, { type: "assistant/message", time: t1, data: { turn: 2, step: 1, message: { source: src }, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 90 } } }),
  seqd(6, { type: "step/end", time: t1, data: { turn: 2, step: 1 } }),
];
const forked = foldEvents(forkLog, {}, { inheritedEventCount: 4 });
assert.deepEqual(forked.byDay, { [day]: own }, "only the fork's own usage counts");
assert.deepEqual(forked.modelsByDay[day][modelKey("p", "m")], own, "per-model maps follow");
assert.equal(forked.turnsByDay[day], 1, "the parent's closed turns are not the fork's");
assert.equal(forked.toolCallsByDay[day], undefined, "the parent's tool calls are not the fork's");
assert.equal(forked.title, "父会话标题", "the fork stays named after the conversation it forked from");
const forkInput = forked.tiersByDay[day][modelKey("p", "m")].input;
assert.deepEqual([forkInput.peak, forkInput.offpeak], tierAt(t1) === "peak" ? [10, 0] : [0, 10], "the tier split sees own usage only");
// no cut (an unseeded session) counts the whole log, as before
assert.deepEqual(foldEvents(forkLog).byDay[day], { input: 1010, output: 105, cacheRead: 9090, cacheWrite: 0 });
// a later fork of the same parent inherits more of it and still counts only its own tail
const laterFork = foldEvents([
  ...forkLog,
  seqd(7, { type: "assistant/message", time: t1, data: { turn: 3, step: 1, message: { source: src }, usage: { inputTokens: 1 } } }),
], {}, { inheritedEventCount: 7 });
assert.deepEqual(laterFork.byDay[day], { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 });
// the registry path — init(header, cut), then apply over the whole log —
// folds the same, and the cut survives the checkpoint boundary
const forkUnit = pulseProjectionDefinition();
let forkState = forkUnit.init({ id: "fork" }, 4);
for (const event of forkLog) forkState = forkUnit.apply(forkState, event);
assert.deepEqual(forkUnit.view(forkState).byDay, { [day]: own });
assert.deepEqual(forkUnit.stateSchema.parse(forkState), forkState, "the cut survives the state boundary");
// events without a seq are never skipped: a cut alone must not zero a log
assert.deepEqual(foldEvents([{ type: "assistant/message", time: t1, data: { message: { source: src }, usage: { inputTokens: 5 } } }], {}, { inheritedEventCount: 3 }).byDay[day],
  { input: 5, output: 0, cacheRead: 0, cacheWrite: 0 });
// garbage cuts read as unseeded
for (const bad of [undefined, null, 0, -1, 1.5, "4", NaN]) {
  assert.equal(forkUnit.init({}, bad).inheritedEventCount, 0, `cut ${String(bad)} normalizes to 0`);
}

// --- auxiliary calls (search / title LLM) ----------------------------------
// 一次搜索 = 一条 log-only 请求事件；08:59（闲）与 09:01（峰）跨峰谷边界，
// 标题请求同路径计数，各自按事件时刻归入峰/闲。标题事件带确切 prompt 文本
// 与输出上限：折算层按文本估输入 token、按钳制后的上限估输出 token。
// Anchored to the fixed Friday fixture (like `bj` above), NOT "today": the
// official schedule bills weekends entirely off-peak, so a "today"-anchored
// 09:01 event flips tier every Saturday/Sunday and the test time-bombs.
const auxDay = localDay(bj(12));
const nineAm = bj(9);
const auxView = foldEvents([
  { type: "web/deepseek-search-llm-request", time: nineAm - 60_000, data: {} },
  { type: "web/deepseek-search-llm-request", time: nineAm + 60_000, data: {} },
  { type: "session/title-llm-request", time: nineAm + 120_000, data: {} },
]);
assert.deepEqual(auxView.auxByDay[auxDay], {
  search: { peak: 1, offpeak: 1 },
  title: { peak: 1, offpeak: 0 },
  titleOut: { peak: 32, offpeak: 0 },
}, "aux requests count per kind and tier; the title output clamps to 32 without a cap");
assert.deepEqual(auxView.byDay, {}, "aux events never touch the token totals");

// a title event with the exact route/text/cap prices from REAL input and the
// clamped cap, tiered by the event's own instant and the route's tier spec
const titleView = foldEvents([
  {
    type: "session/title-llm-request", time: nineAm + 60_000,
    data: {
      route: { provider: "", model: "deepseek-v4-pro" },
      system: "请为这段对话写标题。", // 10 CJK chars → 6 tokens (ceil)
      messages: [{ role: "user", content: [{ type: "text", text: "hello world" }] }], // 11 latin → 3.3 → 4
      maxTokens: 8,
    },
  },
]);
assert.deepEqual(titleView.auxByDay[auxDay], {
  title: { peak: 1, offpeak: 0 },
  titleIn: { peak: 10, offpeak: 0 },
  titleOut: { peak: 8, offpeak: 0 },
  titleKey: "deepseek-v4-pro",
}, "title text → token estimate (10×0.6 + 11×0.3 → 6+4), cap clamped, route recorded");

// --- compaction usage (the harness's own compaction run bills real tokens) ---
// 真实日志里 compaction/summary 27/27 带 usage + provider + model：官方账单
// 上有、折叠里曾缺失的最大一块。两种字段形状都要计入且不重复计数：
// totalTokens / reasoningTokens 是派生读数，绝不进四桶之和。
const compView = foldEvents([
  {
    type: "compaction/summary", time: nineAm - 60_000, seq: 8,
    data: {
      compactionId: "c1", provider: "zai-coding-cn", model: "glm-5.3-flash",
      usage: { inputTokens: 410_634, outputTokens: 3549, totalTokens: 414_183 },
    },
  },
  {
    type: "compaction/summary", time: nineAm + 60_000, seq: 9,
    data: {
      compactionId: "c2", provider: "deepseek-official", model: "deepseek-v4-flash",
      usage: { inputTokens: 331_529, outputTokens: 2489, cacheReadTokens: 0, reasoningTokens: 29 },
    },
  },
]);
assert.deepEqual(compView.byDay[auxDay], { input: 742_163, output: 6038, cacheRead: 0, cacheWrite: 0 },
  "compaction usage folds into the day totals; totalTokens/reasoning never double-count");
assert.deepEqual(compView.modelsByDay[auxDay]["zai-coding-cn\u0000glm-5.3-flash"],
  { input: 410_634, output: 3549, cacheRead: 0, cacheWrite: 0 }, "compaction attributes under its own provider/model key");
assert.deepEqual(compView.modelsByDay[auxDay]["deepseek-official\u0000deepseek-v4-flash"],
  { input: 331_529, output: 2489, cacheRead: 0, cacheWrite: 0 });
assert.deepEqual(compView.tiersByDay[auxDay]["zai-coding-cn\u0000glm-5.3-flash"].input,
  { peak: 0, offpeak: 410_634 }, "the 08:59 compaction sits off-peak");
assert.deepEqual(compView.tiersByDay[auxDay]["deepseek-official\u0000deepseek-v4-flash"].input,
  { peak: 331_529, offpeak: 0 }, "the 09:01 compaction sits in the peak hour");
assert.equal(Object.keys(compView.hoursByDay[auxDay]).length, 2, "compaction lands in the hourly maps too");
// no usage / no model: the event is skipped whole — nothing is counted, and
// only the lastAt stamp moves (any timed event names the session's latest
// activity, which is exactly the label fix 15 carries)
const compUnit = pulseProjectionDefinition();
const compEmpty = compUnit.init({}, 0);
const compStamped = compUnit.apply(compEmpty, { type: "compaction/summary", time: bj(12), seq: 1, data: { compactionId: "c3", provider: "p", model: "m" } });
assert.deepEqual({ ...compStamped, lastAt: compEmpty.lastAt }, compEmpty, "a compaction without usage counts nothing");
assert.equal(compStamped.lastAt, bj(12), "but the stamp names its instant");
assert.equal(compUnit.apply(compEmpty, { type: "compaction/summary", time: bj(12), seq: 1, data: { usage: { inputTokens: 5 } } }).lastAt, bj(12),
  "a compaction without a model attributes nowhere but still stamps");
// an inherited compaction belongs to the parent, like any inherited event
const compFork = foldEvents([
  { type: "compaction/summary", time: bj(12), seq: 1, data: { provider: "p", model: "m", usage: { inputTokens: 9 } } },
], {}, { inheritedEventCount: 2 });
assert.deepEqual(compFork.byDay, {}, "an inherited compaction stays out of the fork");
// timeline consistency: the same log folded as a projection and read as a
// timeline must tell the same story — the compaction bill rides both, keyed
// under the model its event names; no-model compactions stay uncounted in
// both (nothing invented).
const bothLogs = [
  { type: "assistant/message", time: nineAm - 120_000, seq: 7,
    data: { message: { source: { provider: "zai-coding-cn", model: "glm-5.3-flash" } },
      usage: { inputTokens: 1000, outputTokens: 100 } } },
  { type: "compaction/summary", time: nineAm - 60_000, seq: 8,
    data: { compactionId: "c1", provider: "zai-coding-cn", model: "glm-5.3-flash",
      usage: { inputTokens: 410_634, outputTokens: 3549, totalTokens: 414_183 } } },
  { type: "compaction/summary", time: nineAm + 60_000, seq: 9,
    data: { compactionId: "c2", provider: "deepseek-official", model: "deepseek-v4-flash",
      usage: { inputTokens: 331_529, outputTokens: 2489 } } },
  { type: "compaction/summary", time: nineAm + 90_000, seq: 10,
    data: { compactionId: "c3", usage: { inputTokens: 50_000 } } },
];
const projTotal = Object.values(foldEvents(bothLogs).byDay)
  .reduce((s, b) => s + b.input + b.output + b.cacheRead + b.cacheWrite, 0);
const tlEvents = timelineEvents(bothLogs).events;
const tlTotal = tlEvents.reduce((s, e) => s + e.i + e.o + e.cr + e.cw, 0);
assert.equal(tlTotal, 742_163 + 6_038 + 1_100, "the timeline counts the compaction bill too");
assert.equal(tlTotal, projTotal, "projection fold and timeline tell the same total");
assert.equal(tlEvents.length, 3, "the model-less compaction is not a timeline usage entry");
const tlKeys = new Set(tlEvents.map((e) => e.key));
assert.ok(tlKeys.has("zai-coding-cn\u0000glm-5.3-flash") && tlKeys.has("deepseek-official\u0000deepseek-v4-flash"),
  "compaction enters the per-model distribution under its own keys");

// --- timeline report requests (call counts; no usage event exists) ----------
const tlFoldView = foldEvents([
  { type: "plugin:timeline/request", time: nineAm - 60_000, data: { request: { provider: "zai-coding-cn", model: "glm-5.3-flash", purpose: "timeline-report" } } },
  { type: "plugin:timeline/request", time: nineAm + 60_000, data: { request: { provider: "zai-coding-cn", model: "glm-5.3-flash" } } },
  { type: "plugin:timeline/request", time: nineAm + 120_000, data: {} },
]);
assert.deepEqual(tlFoldView.auxByDay[auxDay], { timeline: { peak: 2, offpeak: 1 } },
  "timeline requests count per tier under their own model's spec (fallback: the aux billing model)");
assert.deepEqual(tlFoldView.byDay, {}, "timeline counts never touch the token totals");
// the count survives the persisted-state boundary (the .strict() schema)
const tlUnit = pulseProjectionDefinition();
let tlState = tlUnit.init({}, 0);
tlState = tlUnit.apply(tlState, { type: "plugin:timeline/request", time: bj(12), seq: 3, data: { request: { provider: "", model: "glm-5.4" } } });
assert.deepEqual(tlUnit.stateSchema.parse(tlState), tlState, "the timeline count survives the state boundary");

// --- timeline report outcomes ------------------------------------------------
// A summary that landed and one that failed count per day as plain numbers
// (no tier side); the request behind either is counted under `timeline`
// already. Nothing here is a token.
const outcomeTier = tierAt(bj(12));
const outcomeView = foldEvents([
  { type: "plugin:timeline/request", time: bj(12), data: { request: { provider: "zai-coding-cn", model: "glm-5.3-flash" } } },
  { type: "plugin:timeline/report", time: bj(12) + 60_000, data: { version: 1, sessionId: "s", report: { id: "report-1", level: "turn" } } },
  { type: "plugin:timeline/failure", time: bj(12) + 120_000, data: { version: 1, sessionId: "s", id: "report-2", message: "Timeline summary failed with RATE_LIMIT: 429" } },
  { type: "plugin:timeline/failure", time: bj(12) + 180_000, data: { version: 1, sessionId: "s", id: "report-3", message: "Timeline summary did not finish normally" } },
  { type: "plugin:timeline/report", time: 0, data: { report: { id: "report-4" } } },
]);
assert.deepEqual(tlOutcomeAux(outcomeView), {
  timeline: { peak: outcomeTier === "peak" ? 1 : 0, offpeak: outcomeTier === "peak" ? 0 : 1 },
  timelineReports: 1,
  timelineFailures: 2,
}, "landed and failed summaries count per day; an untimestamped one counts nowhere");
assert.deepEqual(outcomeView.byDay, {}, "report outcomes never touch the token totals");
function tlOutcomeAux(view) { return view.auxByDay[auxDay]; }
let outcomeState = tlUnit.init({}, 0);
outcomeState = tlUnit.apply(outcomeState, { type: "plugin:timeline/failure", time: bj(12), seq: 4, data: { id: "report-9" } });
assert.deepEqual(tlUnit.stateSchema.parse(outcomeState), outcomeState, "the outcome count survives the state boundary");
// an inherited outcome belongs to the parent, like every inherited event
const outcomeFork = foldEvents([
  { type: "plugin:timeline/report", time: bj(12), seq: 1, data: { report: { id: "r" } } },
], {}, { inheritedEventCount: 2 });
assert.deepEqual(outcomeFork.auxByDay, {}, "an inherited report outcome stays out of the fork");

// --- collaboration attribution: label, tree title, team names ----------------
// A subagent's own log opens with its descriptor one event above the fork
// cut. Its label names the job the spawning call asked for; the parent
// title inherited below the cut still rides (a fork stays named after its
// conversation), and the session list shows the label ahead of it.
const subLog = [
  seqd(0, { type: "session/title", time: t1, data: { title: "父会话标题" } }),
  seqd(1, { type: "assistant/message", time: t1, data: { turn: 1, step: 1, message: { source: src }, usage: { inputTokens: 1000 } } }),
  seqd(2, { type: "session/end-seed", time: t1, data: { inherited: true } }),
  seqd(3, { type: "subagent/descriptor", time: t1, data: { version: 3, mode: "continuable", provider: "spawn", label: " 深挖 minimax-code 功能机制 ", agentProvider: "zai-coding-cn", agentModel: "glm-5.3-flash", agentReasoningEffort: "high" } }),
  seqd(4, { type: "assistant/message", time: t1, data: { turn: 2, step: 1, message: { source: src }, usage: { inputTokens: 10 } } }),
];
const subView = foldEvents(subLog, {}, { inheritedEventCount: 3 });
assert.equal(subView.label, "深挖 minimax-code 功能机制", "the descriptor label, trimmed");
assert.equal(subView.title, "父会话标题", "the inherited parent title still rides beside it");
assert.deepEqual(subView.byDay, { [day]: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0 } }, "own usage only, as before");
assert.deepEqual(pulseUsageSchema.parse(subView), subView, "a labelled view passes the wire boundary");
// an inherited descriptor never names the fork: a fork of a subagent opens
// with that subagent's descriptor below the cut
const forkOfSubagent = foldEvents([
  seqd(0, { type: "subagent/descriptor", time: t1, data: { label: "父代理" } }),
  seqd(1, { type: "session/end-seed", time: t1, data: { inherited: true } }),
], {}, { inheritedEventCount: 2 });
assert.equal("label" in forkOfSubagent, false, "an inherited descriptor stays out of the fork");
assert.equal(forkOfSubagent.label, undefined);
// last descriptor wins; a blank one changes nothing; the state reference
// holds when an event carries no new label
const subUnit = pulseProjectionDefinition();
let subState = subUnit.init({}, 0);
for (const event of subLog) subState = subUnit.apply(subState, event);
assert.equal(subUnit.apply(subState, seqd(5, { type: "subagent/descriptor", time: t1, data: { label: "  " } })), subState, "a blank label leaves the state untouched");
assert.equal(subUnit.apply(subState, seqd(5, { type: "subagent/descriptor", time: t1, data: { version: 3 } })), subState, "a descriptor without a label leaves the state untouched");
const relabelled = subUnit.apply(subState, seqd(5, { type: "subagent/descriptor", time: t1, data: { label: "Final workspace entry check" } }));
assert.equal(subUnit.view(relabelled).label, "Final workspace entry check", "the newest descriptor names the session");
assert.deepEqual(subUnit.stateSchema.parse(relabelled), relabelled, "the label survives the state boundary");
// without the events the view keeps its exact pre-attribution shape
for (const quiet of [foldEvents([]), foldEvents([seqd(0, { type: "assistant/message", time: t1, data: { message: { source: src }, usage: { inputTokens: 5 } } })])]) {
  assert.equal("label" in quiet, false);
  assert.equal("timelineTitle" in quiet, false);
  assert.equal("teamNames" in quiet, false);
}
// the task tree the session last touched names its timeline work
const treeView = foldEvents([
  { type: "plugin:timeline/tree", time: t1, data: { version: 1, sessionId: "s", callId: "c1", tree: { id: "tree-1", title: "移植功能分析", tasks: [] } } },
  { type: "plugin:timeline/tree", time: t1, data: { version: 1, sessionId: "s", callId: "c2", tree: { id: "tree-2", title: "" }, receipt: { total: 3 } } },
]);
assert.equal(treeView.timelineTitle, "移植功能分析", "a blank title changes nothing");
assert.equal(foldEvents([
  { type: "plugin:timeline/tree", time: t1, data: { tree: { id: "tree-1", title: " 移植功能分析 " } } },
  { type: "plugin:timeline/tree", time: t1, data: { tree: { id: "tree-1", title: "补齐回执" } } },
]).timelineTitle, "补齐回执", "the newest tree event wins");
assert.equal("timelineTitle" in foldEvents([{ type: "plugin:timeline/tree", time: t1, data: { callId: "c" } }]), false, "a tree event without a title adds nothing");
// Agent Teams membership: the member IS a child session, so the parent
// keeps the board's name under the child id; other team events count nothing
const teamView = foldEvents([
  { type: "team/mode", time: t1, data: { enabled: true } },
  { type: "team/member", time: t1, data: { version: 2, teamId: "session-p", member: { id: "c1", name: " release-auditor ", description: "Read-only audit", phase: "provisioning" } } },
  { type: "team/member", time: t1, data: { version: 2, teamId: "session-p", member: { id: "c1", name: "release-auditor", description: "Read-only audit", phase: "active" } } },
  { type: "team/member", time: t1, data: { version: 2, teamId: "session-p", member: { id: "c2", name: "zh-translator", phase: "active" } } },
  { type: "team/member", time: t1, data: { version: 2, teamId: "session-p", member: { id: "", name: "nameless" } } },
  { type: "team/member", time: t1, data: { version: 2, teamId: "session-p", member: { id: "c3" } } },
  { type: "team/task", time: t1, data: { version: 2, teamId: "session-p", task: { id: "task-1", revision: 1 } } },
]);
assert.deepEqual(teamView.teamNames, { c1: "release-auditor", c2: "zh-translator" }, "member names trimmed, id-less or name-less members skipped");
const teamUnit = pulseProjectionDefinition();
const teamState = foldEventsState(teamUnit, [
  { type: "team/member", time: t1, data: { member: { id: "c1", name: "release-auditor" } } },
]);
assert.equal(teamUnit.apply(teamState, { type: "team/member", time: t1, data: { member: { id: "c1", name: "release-auditor", phase: "done" } } }), teamState,
  "the same member under the same name leaves the state untouched");
assert.deepEqual(teamUnit.stateSchema.parse(teamState), teamState, "team names survive the state boundary");
// --- lastAt: the fold stamps the newest event time it has seen ---------------
// The session list's relative label used to anchor on the FIRST activity
// day's noon, which made every same-day session share one label and read
// hours off the real activity. The fold now carries the real instant.
const stampUnit = pulseProjectionDefinition();
let stampState = stampUnit.init({}, 0);
assert.equal(stampState.lastAt, null, "an untouched fold carries no stamp");
const tEarly = t1 - 60_000;
stampState = stampUnit.apply(stampState, seqd(0, { type: "session/title", time: tEarly, data: { title: "首" } }));
assert.equal(stampState.lastAt, tEarly, "the first stamped event sets lastAt");
stampState = stampUnit.apply(stampState, seqd(1, { type: "assistant/message", time: t1, data: { message: { source: src }, usage: { inputTokens: 5 } } }));
assert.equal(stampState.lastAt, t1, "a newer event moves the stamp forward");
stampState = stampUnit.apply(stampState, seqd(2, { type: "step/end", time: tEarly, data: { turn: 1, step: 1 } }));
assert.equal(stampState.lastAt, t1, "an older event never rewinds the stamp");
assert.equal(stampUnit.apply(stampState, { type: "step/end", data: { turn: 1, step: 2 } }), stampState,
  "an event without a usable time leaves the state untouched");
assert.deepEqual(stampUnit.stateSchema.parse(stampState), stampState, "the stamp survives the state boundary");
/** The fold STATE behind `foldEvents`' view (the view cuts the internals). */
function foldEventsState(unit, events) {
  let state = unit.init({}, 0);
  for (const event of events) state = unit.apply(state, event);
  return state;
}

// --- sliceRecord ------------------------------------------------------------
const base = {
  id: "s1", createdAt: noon(-1), createdDay: localDay(noon(-1)), project: "demo", subagent: false,
  firstDay: localDay(noon(-3)),
  byDay: { [localDay(noon(-3))]: { input: 5, output: 1, cacheRead: 0, cacheWrite: 0 } },
  modelsByDay: { [localDay(noon(-3))]: { m: { input: 5, output: 1, cacheRead: 0, cacheWrite: 0 } } },
  tiersByDay: { [localDay(noon(-3))]: { m: {
    input: { peak: 0, offpeak: 5 }, output: { peak: 0, offpeak: 1 },
    cacheRead: { peak: 0, offpeak: 0 }, cacheWrite: { peak: 0, offpeak: 0 },
  } } },
  turnsByDay: { [localDay(noon(-3))]: 1 },
  toolCallsByDay: {},
};
const sliced = sliceRecord(base, daysAgo(7), today());
assert.equal(sliced.day, localDay(noon(-3)), "first in-window activity anchors the record");
assert.equal("lastAt" in sliced, false, "no stamp leaves no key behind — the record stays byte-identical");
const stampedSlice = sliceRecord({ ...base, lastAt: noon(-3) + 3_600_000 }, daysAgo(7), today());
assert.equal(stampedSlice.lastAt, noon(-3) + 3_600_000, "a real last-activity stamp passes through");
assert.equal(sliceRecord({ ...base, lastAt: -5 }, daysAgo(7), today()).lastAt, undefined, "a junk stamp drops");
assert.equal(sliced.byDay[localDay(noon(-3))].input, 5);
assert.equal(sliced.turnsByDay[localDay(noon(-3))], 1);
assert.deepEqual(sliced.hoursByDay, {}, "hour maps pass through sliced, empty when absent");
assert.deepEqual(sliced.tiersByDay, base.tiersByDay, "tier splits ride the window slice");

// tier maps ride the window slice too
const slicedNarrow = sliceRecord(base, daysAgo(2), today());
assert.deepEqual(slicedNarrow.tiersByDay, {}, "out-of-window tier splits dropped");

// hour maps ride the window slice
const withHours = sliceRecord({
  ...base,
  hoursByDay: {
    [localDay(noon(-3))]: { "12": { m: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0 } } },
    [localDay(noon(-30))]: { "12": { m: { input: 9, output: 0, cacheRead: 0, cacheWrite: 0 } } },
  },
}, daysAgo(7), today());
assert.deepEqual(Object.keys(withHours.hoursByDay), [localDay(noon(-3))], "out-of-window hour detail dropped");

const outOfWindow = sliceRecord(base, localDay(noon(0)), today());
assert.equal(outOfWindow, null, "nothing in window folds to null");

// created in window without activity keeps the record (zero-usage session)
const blank = sliceRecord({
  id: "s2", createdAt: noon(0), createdDay: localDay(noon(0)), project: null, subagent: true,
  firstDay: null, byDay: {}, modelsByDay: {}, turnsByDay: {}, toolCallsByDay: {},
}, localDay(noon(-1)), today());
assert.notEqual(blank, null);
assert.equal(blank.day, localDay(noon(0)));
assert.equal(blank.subagent, true);
assert.deepEqual(blank.byDay, {});

// identity fields (subagent provenance) ride the window slice
const parented = sliceRecord({
  ...base, subagent: true, parentSession: "s0", delegationDepth: 2,
}, daysAgo(7), today());
assert.equal(parented.subagent, true);
assert.equal(parented.parentSession, "s0");
assert.equal(parented.delegationDepth, 2, "delegation depth passes through");
assert.equal(sliceRecord({ ...base, parentSession: undefined, delegationDepth: "x" }, daysAgo(7), today()).delegationDepth, 0, "invalid depth normalizes to 0");
assert.equal(sliceRecord({ ...base }, daysAgo(7), today()).parentSession, null, "absent parent is null");
// collaboration attribution rides the window slice, and only when present
const named = sliceRecord({ ...base, label: "深挖 minimax-code 功能机制", timelineTitle: "移植功能分析", teamNames: { c1: "release-auditor" } }, daysAgo(7), today());
assert.deepEqual([named.label, named.timelineTitle, named.teamNames], ["深挖 minimax-code 功能机制", "移植功能分析", { c1: "release-auditor" }], "label, tree title and team names pass through");
const unnamed = sliceRecord({ ...base, label: null, timelineTitle: undefined, teamNames: {} }, daysAgo(7), today());
assert.deepEqual(["label", "timelineTitle", "teamNames"].filter((key) => key in unnamed), [], "an empty attribution leaves no key behind — the record stays byte-identical");
const outcomeRecord = sliceRecord({
  ...base, auxByDay: { [localDay(noon(-3))]: { timeline: { peak: 2, offpeak: 0 }, timelineReports: 2, timelineFailures: 1 } },
}, daysAgo(7), today());
assert.deepEqual(outcomeRecord.auxByDay[localDay(noon(-3))], { timeline: { peak: 2, offpeak: 0 }, timelineReports: 2, timelineFailures: 1 }, "report outcomes ride the aux slice whole");

// --- timelineEvents: event-level usage timeline + turn boundaries -------------
const tl = timelineEvents([
  { type: "assistant/message", time: noon(-2) + 1000, data: { usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0 }, message: { source: { provider: "deepseek-official", model: "deepseek-v4-flash" } } } },
  { type: "turn/start", time: noon(-2) },
  { type: "turn/end", time: noon(-2) + 5000 },
  { type: "assistant/message", time: noon(-2) + 2000, data: { usage: { inputTokens: 0, outputTokens: 0 } } },
  { type: "assistant/message", time: noon(-2) + 3000, data: { usage: { inputTokens: 7, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, message: { source: { provider: "", model: "legacy" } } } },
  { type: "assistant/message", time: null, data: { usage: { inputTokens: 99 } } },
], { id: "s9", header: { id: "s9", createdAt: noon(-2), cwd: "/x", origin: "subagent", parentSession: "s0", delegationDepth: 2 } });
assert.deepEqual(tl.events, [
  { t: noon(-2) + 1000, i: 10, o: 5, cr: 2, cw: 0, key: modelKey("deepseek-official", "deepseek-v4-flash") },
  { t: noon(-2) + 3000, i: 7, o: 0, cr: 0, cw: 0, key: "legacy" },
], "zero-usage and untimestamped events dropped");
assert.deepEqual(tl.turns, [{ start: noon(-2), end: noon(-2) + 5000, preview: null }], "closed turn boundary captured");
assert.equal(tl.id, "s9");
assert.equal(tl.header.origin, "subagent");
assert.equal(tl.header.parentSession, "s0");
assert.equal(tl.header.delegationDepth, 2);
assert.equal(tl.header.cwd, "/x");
// unordered events are sorted by time; main-origin header echoes
const unsorted = timelineEvents([
  { type: "assistant/message", time: 2000, data: { usage: { inputTokens: 1 } } },
  { type: "assistant/message", time: 1000, data: { usage: { inputTokens: 2 } } },
], { header: { id: "s8", createdAt: 0, cwd: "/y", origin: undefined } });
assert.deepEqual(unsorted.events.map((e) => e.t), [1000, 2000]);
assert.equal(unsorted.header.origin, "main", "absent subagent origin labels main");
assert.deepEqual(timelineEvents(null).events, []);
assert.deepEqual(timelineEvents(null).turns, []);
// a fork's timeline is its own events: the inherited prefix stays out of
// the detail chart, the turn marks and the auxiliary bill alike
const forkTurns = [
  seqd(0, { type: "turn/start", time: 100 }),
  seqd(1, { type: "assistant/message", time: 150, data: { usage: { inputTokens: 1000 } } }),
  seqd(2, { type: "turn/end", time: 200 }),
  seqd(3, { type: "session/title-llm-request", time: 210, data: { system: "s", messages: [] } }),
  seqd(4, { type: "turn/start", time: 300 }),
  seqd(5, { type: "assistant/message", time: 350, data: { usage: { inputTokens: 7 } } }),
  seqd(6, { type: "turn/end", time: 400 }),
];
const forkTl = timelineEvents(forkTurns, { inheritedEventCount: 4 });
assert.deepEqual(forkTl.events.map((e) => e.i), [7], "only the fork's own usage events");
assert.deepEqual(forkTl.turns, [{ start: 300, end: 400, preview: null }], "the parent's turn boundaries stay out");
assert.deepEqual(forkTl.aux, [], "the parent's auxiliary requests stay out");
assert.equal(timelineEvents(forkTurns).events.length, 2, "no cut: the whole log, as before");
assert.equal(timelineEvents(forkTurns).aux.length, 1);

// turn previews: the opening user message rides the turn record (F1 chips/hover)
const pv = timelineEvents([
  // a queued opener can land in the log before its turn opens
  { type: "user/message", time: 100, data: { content: [{ type: "image", url: "x" }, { type: "text", text: "帮我修复\n断点图的 三个bug，越详细越好，谢谢！" }] } },
  { type: "turn/start", time: 200, data: { turn: 1 } },
  { type: "user/message", time: 250, data: { content: [{ type: "text", text: "第二条消息不应该出现在预览里" }] } },
  { type: "assistant/message", time: 300, data: { usage: { inputTokens: 1, outputTokens: 1 }, message: { source: { provider: "p", model: "m" } } } },
  { type: "turn/end", time: 400, data: { turn: 1 } },
  // a turn with no user text at all
  { type: "turn/start", time: 500, data: { turn: 2 } },
  { type: "assistant/message", time: 550, data: { usage: { inputTokens: 1, outputTokens: 1 }, message: { source: { provider: "p", model: "m" } } } },
  { type: "turn/end", time: 600, data: { turn: 2 } },
]);
assert.equal(pv.turns[0].preview, "帮我修复 断点图的 三个bug，越详细越好，谢谢！",
  "queued opener captured (standby), non-text blocks skipped, whitespace flattened, first message wins");
assert.equal(pv.turns[1].preview, null, "turn without user text carries null preview");
const capped = timelineEvents([
  { type: "turn/start", time: 10 },
  { type: "user/message", time: 20, data: { content: "字".repeat(50) } },
  { type: "turn/end", time: 30 },
]);
assert.equal(capped.turns[0].preview, "字".repeat(40), "string content capped to 40 code points");

// per-turn deep-dive ledger: step frames, usage, assistant text, tool call pairing
const deep = timelineEvents([
  { type: "turn/start", time: 100, data: { turn: 1 } },
  { type: "user/message", time: 110, data: { content: [{ type: "text", text: "请修\n这个 bug" }] } },
  { type: "step/start", time: 120, data: { turn: 1, step: 1 } },
  { type: "assistant/message", time: 130, data: { turn: 1, step: 1, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1 }, message: { source: { provider: "p", model: "m" }, content: [{ type: "text", text: "我来看看" }] } } },
  { type: "tool/call", time: 140, data: { turn: 1, step: 1, callId: "c1", name: "read", arguments: '{"file":"a"}' } },
  { type: "tool/result", time: 160, data: { turn: 1, step: 1, message: { toolCallId: "c1", isError: false, content: [{ type: "text", text: "abc" }] } } },
  { type: "step/end", time: 170, data: { turn: 1, step: 1 } },
  { type: "step/start", time: 180, data: { turn: 1, step: 2 } },
  { type: "assistant/message", time: 190, data: { turn: 1, step: 2, usage: { inputTokens: 3, outputTokens: 4 }, message: { source: { provider: "p", model: "m" }, content: [{ type: "text", text: "完成" }] } } },
  { type: "step/end", time: 200, data: { turn: 1, step: 2 } },
  { type: "turn/end", time: 300, data: { turn: 1 } },
]);
const dd = deep.turnDetails[0];
assert.equal(dd.index, 1);
assert.equal(dd.prompt, "请修\n这个 bug", "the full opening prompt survives; preview stays capped separately");
assert.equal(dd.steps.length, 2, "one step record per model request");
assert.deepEqual(dd.steps[0].tokens, { input: 10, output: 5, cacheRead: 2, cacheWrite: 1 }, "step token split");
assert.equal(dd.steps[0].durationMs, 50, "step duration from its frame");
assert.equal(dd.steps[0].text, "我来看看", "assistant text excerpt");
assert.equal(dd.steps[0].model, "m");
assert.equal(dd.steps[1].tokens.input, 3);
assert.equal(dd.toolCalls.length, 1);
assert.equal(dd.toolCalls[0].name, "read");
assert.equal(dd.toolCalls[0].step, 1);
assert.equal(dd.toolCalls[0].durationMs, 20, "tool call duration from call↔result pair");
assert.equal(dd.toolCalls[0].isError, false);
assert.equal(dd.toolCalls[0].resultChars, 3);
assert.equal(timelineEvents([
  { seq: 0, type: "turn/start", time: 1 }, { seq: 1, type: "step/start", time: 2, data: { turn: 1, step: 1 } }, { seq: 2, type: "turn/end", time: 3 },
], { inheritedEventCount: 2 }).turnDetails.length, 0, "inherited turn details stay out");

// F2: the fold carries the session title (last session/title wins, blank ignored)
const titled = foldEvents([
  { type: "session/title", time: noon(-1), data: { title: "  旧标题  " } },
  { type: "step/end", time: noon(-1) + 1, data: { turn: 1, step: 1 } },
  { type: "session/title", time: noon(-1) + 2, data: { title: "新标题" } },
  { type: "session/title", time: noon(-1) + 3, data: { title: "   " } },
]);
assert.equal(titled.title, "新标题", "last non-blank title wins");
assert.equal(foldEvents([{ type: "step/end", time: noon(-1), data: { turn: 1, step: 1 } }]).title, null,
  "sessions without a title event carry null");

// --- buildPayload: schema 4, window echo, pricing/topProjects -----------------
const pricing = [{ model: "deepseek-v4-flash", input: 1, cacheRead: 0.02, output: 2, currency: "CNY" }];
const payload = buildPayload({
  records: [sliced, blank, null, { noDay: true }],
  fromDay: daysAgo(7),
  toDay: today(),
  pricing,
  topProjects: 12,
  now: Date.now(),
});
assert.equal(payload.schema, 4);
assert.equal(payload.fromDay, daysAgo(7));
assert.equal(payload.toDay, today());
assert.equal(payload.today, today());
assert.equal(payload.topProjects, 12);
assert.equal(payload.costEnabled, true, "cost enabled by default");
assert.deepEqual(payload.pricing, pricing);
assert.deepEqual(payload.monthly, [], "no monthly providers by default");
// corpusSessions separates "never recorded" from "nothing in this window";
// it defaults to the windowed count when the host does not supply one.
assert.equal(buildPayload({ records: [sliced], corpusSessions: 27 }).corpusSessions, 27, "corpus count echoed");
assert.equal(buildPayload({ records: [sliced], corpusSessions: 0 }).corpusSessions, 0, "an empty corpus is representable");
assert.equal(buildPayload({ records: [sliced] }).corpusSessions, 1, "missing corpus count falls back to the window count");
assert.equal(buildPayload({ records: [], corpusSessions: -3 }).corpusSessions, 0, "negative counts clamp to zero");
assert.deepEqual(buildPayload({ records: [], monthly: ["pi-ai"] }).monthly, ["pi-ai"], "monthly provider list echoed");
assert.equal(payload.sessions.length, 2, "null / day-less records dropped");
assert.ok(payload.sessions.every((s) => s.day >= payload.fromDay && s.day <= payload.toDay));
assert.equal(buildPayload({ records: [], topProjects: 0 }).topProjects, 8, "invalid cap falls back");
assert.equal(buildPayload({ records: [], costEnabled: false }).costEnabled, false, "explicit flag echoed");
assert.equal(buildPayload({ records: [], costEnabled: "no" }).costEnabled, true, "non-false values count as enabled");
// fx rides the payload for the unified CNY display, defaulting when invalid
assert.deepEqual(payload.fx, { usdToCny: 6.8 }, "default fx echoed");
assert.deepEqual(buildPayload({ records: [], fx: { usdToCny: 7.15 } }).fx, { usdToCny: 7.15 });
assert.deepEqual(buildPayload({ records: [], fx: { usdToCny: -1 } }).fx, { usdToCny: 6.8 }, "invalid rate falls back");
assert.deepEqual(buildPayload({ records: [] }).fx, { usdToCny: 6.8 }, "missing fx falls back");

// --- balanceSpendSeries: reconciliation from rolling balance snapshots --------
{
  const dayOf = (offset) => localDay(noon(offset));
  const snaps = [
    { t: noon(-4) + 3600000, total: 100 }, // the evening before the window
    { t: noon(-3) + 3600000, total: 90 },
    { t: noon(-2) + 3600000, total: 95 },  // a top-up masks this day's spend
    { t: noon(-1) + 3600000, total: 80 },
  ];
  assert.deepEqual(balanceSpendSeries(snaps, dayOf(-3), dayOf(-1)), [
    { key: dayOf(-3), spend: 10, sparse: false },
    { key: dayOf(-2), spend: null, sparse: false },
    { key: dayOf(-1), spend: 15, sparse: false },
  ]);
  // no snapshot before the window start: the first observed day is unknown
  assert.deepEqual(balanceSpendSeries(snaps.slice(1), dayOf(-3), dayOf(-1)).map((d) => d.spend), [null, null, 15]);
  // unsorted input tolerated; days past the newest snapshot stay null
  assert.deepEqual(
    balanceSpendSeries([...snaps].reverse(), dayOf(-1), localDay(Date.now())).map((d) => d.spend),
    [15, null],
  );
  // two readings on one day: the day's closing balance is the later one
  const intra = [
    { t: noon(-2), total: 50 },
    { t: noon(-1) - 3600000, total: 40 },
    { t: noon(-1) + 3600000, total: 36 },
  ];
  assert.deepEqual(balanceSpendSeries(intra, dayOf(-1), dayOf(-1)), [{ key: dayOf(-1), spend: 14, sparse: false }]);
  assert.deepEqual(balanceSpendSeries([], dayOf(-3), dayOf(-1)), []);
  assert.deepEqual(balanceSpendSeries(snaps, "banana", dayOf(-1)), [], "invalid window is empty");

  // sparse days: real-world 2026-09 shape — the dashboard stays closed for
  // days, a settlement residual lands on whichever day holds the newer
  // reading, and the attribution window for every day in between is an
  // interval, not a calendar-day measurement
  const gapped = [
    { t: noon(-4) - 3 * 3600000, total: 23.38 },  // 09:00, last reading for two days
    { t: noon(-2) + 11 * 3600000, total: 23.37 }, // 23:00, observed day
    { t: noon(-1) + 11 * 3600000, total: 22.36 }, // 23:00, observed day
  ];
  assert.deepEqual(balanceSpendSeries(gapped, dayOf(-3), dayOf(-1)), [
    { key: dayOf(-3), spend: 0, sparse: true },   // enter reading is 2 days stale
    { key: dayOf(-2), spend: 0.01, sparse: true }, // the residual; attributed across a gap
    { key: dayOf(-1), spend: 1.01, sparse: false }, // fresh enter, observed through the evening
  ]);
  // a day observed only through its morning is sparse too (its tail is
  // unobserved and rolls into the next reading)
  const morningOnly = [
    { t: noon(-2) + 11 * 3600000, total: 30 },
    { t: noon(-1) - 3 * 3600000, total: 29.5 },
    { t: noon(0) + 11 * 3600000, total: 28.5 },
  ];
  assert.deepEqual(balanceSpendSeries(morningOnly, dayOf(-1), dayOf(-1)), [
    { key: dayOf(-1), spend: 0.5, sparse: true },
  ]);
}

// --- text-derived token estimation (title LLM) -------------------------------
assert.equal(estimateTokens(""), 0);
assert.equal(estimateTokens("你好世界。"), 3, "5 CJK/fullwidth chars × 0.6 = 3.0");
assert.equal(estimateTokens("hello world!"), 4, "12 latin chars × 0.3 → ceil(3.6)");
assert.equal(estimateTokens("你好 hello"), 3, "2×0.6 + 6×0.3 = 3.0");

// the session timeline exposes the aux request events for the detail bill
const auxTimeline = timelineEvents([
  { type: "assistant/message", time: 1000, data: { message: { source: { model: "m" } }, usage: { inputTokens: 5 } } },
  { type: "web/deepseek-search-llm-request", time: 1500, data: {} },
  { type: "session/title-llm-request", time: 500, data: { route: { provider: "", model: "deepseek-v4-pro" }, system: "标题", messages: [{ role: "user", content: [{ type: "text", text: "abc" }] }], maxTokens: 128 } },
  { type: "web/deepseek-search-llm-request", time: 900, data: {} },
], { id: "t1" });
assert.deepEqual(auxTimeline.aux, [
  { t: 500, kind: "title", key: "deepseek-v4-pro", in: 3, out: 32 },
  { t: 900, kind: "search" },
  { t: 1500, kind: "search" },
], "aux events ride the timeline sorted by time, title with its estimates");
assert.equal(auxTimeline.events.length, 1);

// timeline report requests ride the aux array with their billed model
assert.deepEqual(timelineEvents([
  { type: "plugin:timeline/request", time: 700, data: { request: { provider: "zai-coding-cn", model: "glm-5.3-flash" } } },
  { type: "plugin:timeline/request", time: 800, data: {} },
]).aux, [
  { t: 700, kind: "timeline", key: "zai-coding-cn\u0000glm-5.3-flash" },
  { t: 800, kind: "timeline", key: null },
], "timeline requests ride the aux array with their billed model");

// report outcomes ride beside them as bare counts (the detail line's
// failure number), never with a price shape, and respect the fork cut
assert.deepEqual(timelineEvents([
  { type: "plugin:timeline/report", time: 700, data: { version: 1, report: { id: "r1" } } },
  { type: "plugin:timeline/failure", time: 800, data: { version: 1, id: "r2", message: "RATE_LIMIT" } },
  { type: "plugin:timeline/report", time: 0, data: { report: { id: "r3" } } },
]).aux, [
  { t: 700, kind: "timeline-report" },
  { t: 800, kind: "timeline-failure" },
], "landed and failed summaries ride the aux array; an untimestamped one stays out");
assert.deepEqual(timelineEvents([
  { seq: 0, type: "plugin:timeline/failure", time: 700, data: { id: "r0" } },
  { seq: 1, type: "plugin:timeline/report", time: 800, data: { report: { id: "r1" } } },
], { inheritedEventCount: 1 }).aux, [{ t: 800, kind: "timeline-report" }], "an inherited outcome stays out");

// --- aux ledger (createAuxLedger): in-memory buckets, purpose split, guards ---
{
  const ledger = createAuxLedger({ ctx: {} }); // storage facility absent → memory-only
  await ledger.ready; // resolves immediately when storage is absent
  const t1 = noon(-1); // yesterday noon → one (day, hour) bucket
  const day1 = localDay(t1);
  // same (session/day/hour/model) accumulates into one bucket
  assert.equal(ledger.record({ at: t1, provider: "deepseek-official", model: "deepseek-v4-flash", usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: 2 }, sessionId: "s1" }), true);
  assert.equal(ledger.record({ at: t1 + 60000, provider: "deepseek-official", model: "deepseek-v4-flash", usage: { inputTokens: 1 }, sessionId: "s1" }), true);
  const entries = ledger.sessionEntries("s1");
  assert.equal(entries.length, 1, "one (day/hour/model) bucket for the same hour");
  assert.deepEqual([entries[0].i, entries[0].o, entries[0].cr, entries[0].cw], [11, 5, 3, 2], "the bucket accumulates all four token kinds");
  assert.equal(entries[0].key, "deepseek-official\u0000deepseek-v4-flash", "the composite model key survives");
  // entry `t` is the hour midpoint, `sessionTimelineEvents` keeps the token shape
  const hh1 = String(new Date(t1).getHours()).padStart(2, "0");
  assert.equal(entries[0].t, dayStart(day1) + Number(hh1) * 3600000 + 1800000, "t is the hour midpoint");
  assert.deepEqual(ledger.sessionTimelineEvents("s1"), [{ t: entries[0].t, i: 11, o: 5, cr: 3, cw: 2, key: entries[0].key }]);
  // control characters can never inject a 0x01 bucket-key boundary
  assert.equal(ledger.record({ at: t1, provider: "a", model: "m", usage: { inputTokens: 2 }, sessionId: "s2\u0001extra" }), true);
  assert.equal(ledger.sessionEntries("s2extra").length, 1, "a 0x01-bearing session id folds into its stripped form");
  assert.equal(ledger.sessionEntries("s2").length, 0, "the stripped prefix alone matches nothing");
  // unattributed entries split by purpose (the purpose itself is never kept)
  assert.equal(ledger.record({ at: t1, provider: "a", model: "m", usage: { inputTokens: 4 }, purpose: "p" }), true);
  assert.equal(ledger.record({ at: t1, provider: "a", model: "m", usage: { inputTokens: 6 }, purpose: "p" }), true);
  assert.equal(ledger.record({ at: t1, provider: "a", model: "m", usage: { inputTokens: 100 }, purpose: "q" }), true);
  assert.equal(ledger.record({ at: t1, provider: "a", model: "m", usage: { inputTokens: 9 }, purpose: "x\u0000yz" }), true, "control chars in the purpose are stripped, the record still counts");
  const sum = ledger.unattributedSummary(() => [], day1, day1);
  assert.notEqual(sum, null, "in-window unattributed usage yields a summary");
  assert.deepEqual(sum.totals, { input: 119, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 119 }, "purpose buckets merge into the window totals without drift");
  assert.deepEqual(sum.modelsByDay[day1]["a\u0000m"].input, 119);
  // out-of-window → null, not an empty object
  assert.equal(ledger.unattributedSummary(() => [], "2099-01-01", "2099-12-31"), null, "an empty window is null");
  // invalid / all-zero usage is refused, never invents a bucket
  assert.equal(ledger.record({ at: t1, provider: "a", model: "m", usage: { inputTokens: 0 } }), false);
  assert.equal(ledger.record({ at: t1, provider: "a", model: "m", usage: null }), false);
  assert.equal(ledger.record({ at: t1 }), false, "no usage at all is refused");
  assert.equal(ledger.record(null), false, "null input is refused");
  assert.equal(ledger.unattributedSummary(() => [], day1, day1).totals.input, 119, "refused records left no trace");
  // session entries of an unknown id are an empty array
  assert.deepEqual(ledger.sessionEntries("nobody"), []);
  await ledger.dispose();
}

// --- applyAuxEntries: copy-on-write merge into a windowed record --------------
{
  const hoursOf = () => [10, 11]; // constant peak spec: Beijing 10:30 peak, 20:30 offpeak
  const tPeak = Date.UTC(2026, 7, 14, 2, 30, 0); // Beijing 10:30 → peak
  const tOff = Date.UTC(2026, 7, 14, 12, 30, 0); // Beijing 20:30 → offpeak
  const dayP = localDay(tPeak);
  const hhP = String(new Date(tPeak).getHours()).padStart(2, "0");
  const record = {
    id: "r1", day: dayP, project: "p", lastAt: tPeak - 1000,
    byDay: { [dayP]: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } },
    modelsByDay: { [dayP]: { m0: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } } },
    hoursByDay: { [dayP]: { [hhP]: { m0: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } } } },
    tiersByDay: { [dayP]: { m0: {
      input: { peak: 1, offpeak: 0 }, output: { peak: 1, offpeak: 0 },
      cacheRead: { peak: 1, offpeak: 0 }, cacheWrite: { peak: 1, offpeak: 0 },
    } } },
    turnsByDay: { [dayP]: 5 }, toolCallsByDay: { [dayP]: 7 }, toolHistogramByDay: {}, auxByDay: {},
  };
  const byDayRef = record.byDay;
  const dayRef = record.byDay[dayP];
  const modelDayRef = record.modelsByDay[dayP];
  const hourDayRef = record.hoursByDay[dayP];
  const tierDayRef = record.tiersByDay[dayP];
  const daySnapshot = JSON.parse(JSON.stringify(record.byDay[dayP]));
  const entries = [
    { t: tPeak, key: "k1", i: 10, o: 4, cr: 2, cw: 1 },
    { t: tPeak - 45 * DAY, key: "k1", i: 999, o: 0, cr: 0, cw: 0 }, // before the window
    { t: tPeak + 45 * DAY, key: "k1", i: 888, o: 0, cr: 0, cw: 0 }, // after the window
    { t: tPeak, key: "k2", i: 0, o: 0, cr: 0, cw: 0 }, // all-zero → skipped
    { t: 0, key: "k1", i: 5, o: 0, cr: 0, cw: 0 }, // invalid t → skipped
  ];
  const out = applyAuxEntries(record, entries, hoursOf, dayP, dayP);
  assert.equal(out, record, "the same record is returned");
  // COW: every shared day object is left untouched, the record's maps are fresh
  assert.notEqual(record.byDay, byDayRef, "byDay is replaced, not mutated in place");
  assert.notEqual(record.byDay[dayP], dayRef);
  assert.notEqual(record.modelsByDay[dayP], modelDayRef);
  assert.notEqual(record.hoursByDay[dayP], hourDayRef);
  assert.notEqual(record.tiersByDay[dayP], tierDayRef);
  assert.deepEqual(dayRef, daySnapshot, "the original (cache-shared) day object keeps its exact values");
  assert.deepEqual(record.modelsByDay[dayP].m0, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }, "pre-existing per-model values survive the merge");
  // merged values: only the single in-window nonzero entry landed
  assert.deepEqual(record.byDay[dayP], { input: 11, output: 5, cacheRead: 3, cacheWrite: 2 });
  assert.deepEqual(record.modelsByDay[dayP].k1, { input: 10, output: 4, cacheRead: 2, cacheWrite: 1 });
  assert.deepEqual(record.hoursByDay[dayP][hhP].k1, { input: 10, output: 4, cacheRead: 2, cacheWrite: 1 });
  // tiers ride the CALLER's hoursOf: Beijing 10:30 under [10,11] is peak
  assert.equal(tierAt(tPeak, hoursOf("k1")), "peak");
  assert.deepEqual(record.tiersByDay[dayP].k1.input, { peak: 10, offpeak: 0 });
  assert.deepEqual(record.tiersByDay[dayP].k1.output, { peak: 4, offpeak: 0 });
  assert.equal(record.tiersByDay[dayP].k2, undefined, "a skipped entry invents no tier row at all");
  // turns / tool-calls / histograms / aux estimates are never touched
  assert.deepEqual(record.turnsByDay, { [dayP]: 5 });
  assert.deepEqual(record.toolCallsByDay, { [dayP]: 7 });
  assert.deepEqual(record.toolHistogramByDay, {});
  assert.deepEqual(record.auxByDay, {});
  // lastAt moves forward to the newest in-window entry, never backward
  assert.equal(record.lastAt, tPeak);
  record.lastAt = tPeak + 5000;
  applyAuxEntries(record, entries, hoursOf, dayP, dayP);
  assert.equal(record.lastAt, tPeak + 5000, "a newer lastAt is never pulled back");
  // offpeak placement, isolated record
  const bare = { byDay: {}, modelsByDay: {}, hoursByDay: {}, tiersByDay: {}, day: null, lastAt: null };
  const dayO = localDay(tOff);
  applyAuxEntries(bare, [{ t: tOff, key: "k", i: 3, o: 0, cr: 0, cw: 0 }], hoursOf,
    dayO < dayP ? dayO : dayP, dayO > dayP ? dayO : dayP);
  assert.equal(tierAt(tOff, hoursOf("k")), "offpeak");
  assert.equal(bare.tiersByDay[dayO].k.input.offpeak, 3, "the offpeak entry lands in the offpeak side");
  assert.equal(bare.tiersByDay[dayO].k.input.peak, 0);
  // a record with no in-window day takes the entry's day (synthetic records)
  assert.equal(bare.day, dayO, "the anchor day fills from the entry");
  assert.equal(bare.lastAt, tOff);
  // nothing at all merges: maps stay empty, no anchor invented
  const empty = { byDay: {}, modelsByDay: {}, hoursByDay: {}, tiersByDay: {}, day: null, lastAt: null };
  applyAuxEntries(empty, [{ t: tPeak, key: "k", i: 0, o: 0, cr: 0, cw: 0 }], hoursOf, dayP, dayP);
  assert.deepEqual(empty, { byDay: {}, modelsByDay: {}, hoursByDay: {}, tiersByDay: {}, day: null, lastAt: null }, "an all-zero entry list changes nothing");
}

// --- aux ledger flush/restore race: a late restore is never overwritten -------
{
  const t = noon(-2);
  const day = localDay(t);
  const hh = String(new Date(t).getHours()).padStart(2, "0");
  const bucketKey = ["old", day, hh, "p\u0000m", ""].join("\u0001");
  let written = null;
  const domain = {
    global: {
      get: () => ({ v: 1, buckets: [[bucketKey, 11, 7, 5, 2]] }),
      set: async (value) => { written = value; },
    },
    close: async () => {},
  };
  let releaseOpen;
  const gate = new Promise((resolve) => { releaseOpen = resolve; });
  const ctx = {
    get: (name) => (name === "storageDomain" ? { open: () => gate.then(() => domain) } : null),
    effect: (fn) => fn(),
  };
  const ledger = createAuxLedger({ ctx });
  // recorded BEFORE the restore resolves: lands in memory now, must survive it
  assert.equal(ledger.record({ at: t, provider: "p", model: "m", usage: { inputTokens: 4, outputTokens: 1 }, sessionId: "old" }), true);
  releaseOpen();
  await ledger.ready;
  const entries = ledger.sessionEntries("old");
  assert.deepEqual([entries[0].i, entries[0].o, entries[0].cr, entries[0].cw], [15, 8, 5, 2], "restored 11+7 / 4+1 add up in one bucket");
  await ledger.flush(); // a flush awaits ready — it must carry BOTH halves
  assert.notEqual(written, null, "flush writes once the restore settled");
  const row = written.buckets.find((r) => r[0] === bucketKey);
  assert.deepEqual([row[1], row[2], row[3], row[4]], [15, 8, 5, 2], "the restored bucket is not lost by the post-restore flush");
  await ledger.dispose();
  // storage absent: flush is a no-op and ready still resolves
  const memory = createAuxLedger({ ctx: {} });
  await memory.ready;
  await memory.flush();
  await memory.dispose();
}

console.log("aggregate-test: all assertions passed");

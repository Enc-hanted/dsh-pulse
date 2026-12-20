/**
 * golden-test.mjs — the TUI/web consistency lock (防线).
 *
 * The ¥0 incident proved how expensive it is when the two faces' render
 * paths drift apart silently. This suite pushes the SAME fixture fold
 * through BOTH of them — the TUI's `viewSlice` and the web face's
 * `buildView` — and pins:
 *
 * 1. Same rule layers in → same tokens and same money out (per day and
 *    per window), tier-aware pricing included.
 * 2. The ONE deliberate divergence — the TUI's GA-gap estimate layer —
 *    is asserted explicitly, so it can only ever change on purpose.
 */

import assert from "node:assert/strict";

import { viewSlice } from "../src/tui.js";
import {
	buildView, strictRulesWith, fullRulesWith,
	DEFAULT_USD_TO_CNY, MODEL_SEP,
} from "../src/view.js";

const RULE = { model: "deepseek-v4-pro", input: 4, cacheRead: 0.8, output: 16, peak: { input: 8 } };
const FX = { usdToCny: DEFAULT_USD_TO_CNY };
const base = { fx: FX, monthly: [], monthlySet: new Set(), costEnabled: true, modelColors: {} };
/** The strict layer exactly as both faces build it: official schedule + user overlay. */
const strictFor = (day) => strictRulesWith(day, [RULE]);
/** The TUI's full layer: the GA-gap estimate vintage underlays the schedule. */
const fullFor = (day) => fullRulesWith(day, [RULE]);
const strictPricing = { ...base, strictFor, fullFor: strictFor };
const estimatePricing = { ...base, strictFor, fullFor };

/** Fixture: one merged fold — a tier-split weekday (all-peak input) and a
 *  flat day (no tier split, exercising the whole-row fallback), same shape
 *  `mergeRecord` produces and `buildView` consumes. */
const PRO = `${MODEL_SEP}deepseek-v4-pro`;
const merged = {
	byDay: {
		"2026-08-20": { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 },
		"2026-08-21": { input: 2_000_000, output: 250_000, cacheRead: 0, cacheWrite: 0 },
	},
	modelsByDay: {
		"2026-08-20": { [PRO]: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } },
		"2026-08-21": { [PRO]: { input: 2_000_000, output: 250_000, cacheRead: 0, cacheWrite: 0 } },
	},
	tiersByDay: {
		"2026-08-20": { [PRO]: {
			input: { peak: 1_000_000, offpeak: 0 },
			output: { peak: 0, offpeak: 0 },
			cacheRead: { peak: 0, offpeak: 0 },
			cacheWrite: { peak: 0, offpeak: 0 },
		} },
	},
	hoursByDay: {}, turnsByDay: {}, toolCallsByDay: {}, firstDay: null,
};

const DAYS = ["2026-08-20", "2026-08-21"];
const approx = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} != ${b}`);

let failed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("same layers → same window tokens (TUI viewSlice == web buildView)", () => {
	const slice = viewSlice(merged, DAYS, strictPricing);
	const view = buildView([merged], { granularity: "day", from: DAYS[0], to: DAYS[1], pricing: [RULE], fx: FX, monthly: [] });
	const webTokens = view.totals.input + view.totals.output + view.totals.cacheRead + view.totals.cacheWrite;
	assert.equal(slice.tokens, webTokens, "window tokens must agree");
});

test("same layers → same window money, tier-aware on both sides", () => {
	const slice = viewSlice(merged, DAYS, strictPricing);
	const view = buildView([merged], { granularity: "day", from: DAYS[0], to: DAYS[1], pricing: [RULE], fx: FX, monthly: [] });
	assert.equal(view.cost.configured, true);
	// Day 1: 1M all-peak input @ ¥8/M = ¥8. Day 2 (no tiers): 2M @ ¥4 + 0.25M output @ ¥16 = ¥12.
	approx(slice.costTotal, 20, "TUI window total");
	approx(view.cost.total, 20, "web window total");
	approx(slice.values.get("2026-08-20").cost, 8, "TUI day-1 tier-aware");
	approx(view.bucketCosts[0].peak + view.bucketCosts[0].offpeak, 8, "web day-1 tier-aware");
	approx(slice.values.get("2026-08-21").cost, 12, "TUI day-2 flat fallback");
	approx(view.bucketCosts[1].peak + view.bucketCosts[1].offpeak, 12, "web day-2 flat fallback");
});

/** Per-model window cost on the web side: the cost trend's day buckets are
 *  where buildView accumulates per-model money. */
const webModelCost = (view) => {
	const map = new Map();
	for (const bucket of view.bucketCosts) {
		for (const [key, row] of bucket.byModel) map.set(key, (map.get(key) ?? 0) + row.cost);
	}
	return map;
};
const tuiModelOf = (slice, key) => slice.models.find((m) => m.key === key) ?? null;

/** Four-state fixture on one post-GA weekday: user-ruled PRO (tiered),
 *  officially-scheduled FLASH (flat row), a no-rule GHOST and a monthly-
 *  subscription model — every classification the two faces must agree on. */
const FLASH = `${MODEL_SEP}deepseek-v4-flash`;
const GHOST = "ghost-model";
const MONTHLY_KEY = `mo-prov${MODEL_SEP}sub-model`;
const tok = (input) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0 });
const statesRecord = {
	byDay: { "2026-08-20": tok(2_500_000) },
	modelsByDay: { "2026-08-20": {
		[PRO]: tok(1_000_000),
		[FLASH]: tok(1_000_000),
		[GHOST]: tok(250_000),
		[MONTHLY_KEY]: tok(250_000),
	} },
	tiersByDay: { "2026-08-20": { [PRO]: {
		input: { peak: 1_000_000, offpeak: 0 },
		output: { peak: 0, offpeak: 0 },
		cacheRead: { peak: 0, offpeak: 0 },
		cacheWrite: { peak: 0, offpeak: 0 },
	} } },
	hoursByDay: {}, turnsByDay: {}, toolCallsByDay: {}, firstDay: null,
};
const monthlyStrictPricing = {
	...base, monthly: ["mo-prov"], monthlySet: new Set(["mo-prov"]), strictFor, fullFor: strictFor,
};
const monthlyEstimatePricing = { ...monthlyStrictPricing, fullFor };
const STATE_DAY = ["2026-08-20"];

test("per-model four-state classification and cost agree (strict layer)", () => {
	const slice = viewSlice(statesRecord, STATE_DAY, monthlyStrictPricing);
	const view = buildView([statesRecord], { granularity: "day", from: STATE_DAY[0], to: STATE_DAY[0], pricing: [RULE], fx: FX, monthly: ["mo-prov"] });
	const webCost = webModelCost(view);
	// TUI-side states: 按量 / 未定价 / 包月, each exactly once.
	const stateOf = (key) => tuiModelOf(slice, key)?.state;
	assert.equal(stateOf(PRO), "priced");
	assert.equal(stateOf(FLASH), "priced");
	assert.equal(stateOf(GHOST), "unpriced");
	assert.equal(stateOf(MONTHLY_KEY), "monthly");
	assert.deepEqual([...slice.unpriced], ["ghost-model"]);
	// Per-model money agrees (web has no byModel row for monthly/unpriced → 0).
	for (const key of [PRO, FLASH, GHOST, MONTHLY_KEY]) {
		const entry = tuiModelOf(slice, key);
		approx(entry.cost, webCost.get(key) ?? 0, `per-model cost ${key}`);
	}
	// Absolute anchors: PRO tiers 1M peak @¥8; FLASH flat 1M @¥1.5 (08-17
	// schedule); monthly + unpriced contribute zero. Window total ¥9.5.
	approx(tuiModelOf(slice, PRO).cost, 8, "PRO tiered anchor");
	approx(tuiModelOf(slice, FLASH).cost, 1.5, "FLASH schedule anchor");
	approx(slice.costTotal, 9.5, "TUI window total");
	approx(view.cost.total, 9.5, "web window total");
});

test("per-model cost agrees under the full layer too (post-GA days)", () => {
	const sliceFull = viewSlice(statesRecord, STATE_DAY, monthlyEstimatePricing);
	const sliceStrict = viewSlice(statesRecord, STATE_DAY, monthlyStrictPricing);
	const view = buildView([statesRecord], { granularity: "day", from: STATE_DAY[0], to: STATE_DAY[0], pricing: [RULE], fx: FX, monthly: ["mo-prov"] });
	const webCost = webModelCost(view);
	for (const key of [PRO, FLASH, GHOST, MONTHLY_KEY]) {
		const full = tuiModelOf(sliceFull, key);
		const strict = tuiModelOf(sliceStrict, key);
		approx(full.cost, strict.cost, `full==strict cost ${key}`);
		assert.equal(full.state, strict.state, `full==strict state ${key}`);
		approx(full.cost, webCost.get(key) ?? 0, `full==web cost ${key}`);
	}
});

test("the GA-gap estimate layer is the ONE deliberate TUI/web divergence", () => {
	const flashDay = "2026-08-03"; // Monday, before the v4 schedule's billing-effective date
	const flash = {
		byDay: { [flashDay]: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } },
		modelsByDay: { [flashDay]: { [`${MODEL_SEP}deepseek-v4-flash`]: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } } },
		tiersByDay: {}, hoursByDay: {}, turnsByDay: {}, toolCallsByDay: {}, firstDay: null,
	};
	const sliceFull = viewSlice(flash, [flashDay], estimatePricing);
	const sliceStrict = viewSlice(flash, [flashDay], strictPricing);
	const view = buildView([flash], { granularity: "day", from: flashDay, to: flashDay, pricing: [RULE], fx: FX, monthly: [] });
	assert.ok(sliceFull.costTotal > 0, "TUI full layer must price the GA gap (≈估算)");
	assert.equal(sliceFull.windowCost.estimated, true);
	assert.equal(sliceStrict.costTotal, 0, "strict layer prices it at zero on both faces");
	assert.ok(view.cost.total === null || view.cost.total === 0, "web face (strict) shows no money here");
	// Per-model pin of the same divergence: the TUI's estimate layer labels
	// the flash row 估算 with real money; the web face (strict only) has no
	// money for it at all.
	const flashEntry = sliceFull.models.find((m) => m.model === "deepseek-v4-flash");
	assert.equal(flashEntry?.state, "estimated");
	assert.equal(flashEntry?.estimated, true);
	assert.ok(flashEntry?.cost > 0, "estimate layer contributes the flash row's money");
	assert.ok((webModelCost(view).get(`${MODEL_SEP}deepseek-v4-flash`) ?? 0) === 0, "web side prices no flash money");
});

test("user overlay wins over the official schedule on both faces", () => {
	// RULE prices v4-pro at ¥4/M off-peak while the official table says
	// otherwise — both faces must honor the user's number.
	const slice = viewSlice(merged, ["2026-08-21"], strictPricing);
	const view = buildView([merged], { granularity: "day", from: "2026-08-21", to: "2026-08-21", pricing: [RULE], fx: FX, monthly: [] });
	approx(slice.costTotal, 12, "TUI honors the user rule");
	approx(view.cost.total, 12, "web honors the user rule");
});

for (const [name, fn] of tests) {
	try {
		fn();
		console.log(`  ok  ${name}`);
	} catch (error) {
		failed += 1;
		console.error(`FAIL  ${name}`);
		console.error(error?.message ?? error);
	}
}
if (failed > 0) {
	console.error(`\n${failed}/${tests.length} failed`);
	process.exit(1);
}
console.log(`\nall ${tests.length} golden suites passed`);

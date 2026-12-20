/**
 * dsh-pulse view model - pure, client-side aggregation of the windowed
 * per-session records served by `/pulse/stats` into chartable buckets
 * (day / week / month), filtered totals, per-model splits, cost estimates,
 * and the GitHub-style heatmap cells used by the 90-day / 1-year views.
 *
 * The browser bundle (lib/client.js) is built from src/client/ by
 * `scripts/build-client.mjs` (esbuild), which imports this file directly —
 * there is no mirrored copy to keep in sync; edit here, then rebuild.
 *
 * @module dsh-pulse/view
 * Layout: this module is a PURE BARREL — the entire implementation lives in
 * ./view/ (recon.js official-bill overlay, build-view.js window aggregation
 * + hourly, quota-estimates.js quota ms-window math, accents.js per-model
 * accent palette, money.js money formatting + display currency, format.js
 * clock/token faces, session-views.js session panel + families + breaks,
 * usage-views.js usage-tab aggregation, curve.js curve viewport geometry,
 * bucket-chart.js trend-chart day buckets, foot-display.js footer source
 * pickers, anomaly.js) and the pricing domain (facts, engine, official
 * schedules, and the shared key/route/token/aux helpers) lives in
 * ./pricing/. This file remains the ONLY import surface the plugin's other
 * modules use (exports contract unchanged) — plugin code and tests should
 * import here; view/pricing internals are free to import their siblings
 * directly.
 */
export type WindowedRecord = import("./view/session-views.js").WindowedRecord;
export type SessionRow = import("./view/session-views.js").SessionRow;
export type SessionGroup = import("./view/session-views.js").SessionGroup;
/**
 * Public record/row types, re-declared from their homes so the `./view`
 * type surface keeps every name it had before the barrel split.
 *
 * @typedef {import("./view/session-views.js").WindowedRecord} WindowedRecord
 * @typedef {import("./view/session-views.js").SessionRow} SessionRow
 * @typedef {import("./view/session-views.js").SessionGroup} SessionGroup
 */
export { MODEL_SEP, bucketLabel, bucketOf, clampSpan, daysBetween, dayStart, localDay, modelFilterSet, modelKey, monthKey, rangeKeys, shiftDay, splitModelKey, weekStart, ymd, } from "./pricing/keys.js";
export { ROUTE_FAMILIES, familyRouteOf, isOfficialProvider, keyMatchesFilter, providerLabelOf, rollupKeyOf, } from "./pricing/model-routes.js";
export { AUX_CALL_FEE, AUX_MODEL_KEY, AUX_PRICE_AS, AUX_SHAPE, auxDayUsage, } from "./pricing/aux-calls.js";
export { DEFAULT_USD_TO_CNY, cacheHitRateOf, costOf, costSeries, fxRateOf, monthlySetOf, priceTier, resolveRates, ruleFor, ruleMaps, } from "./pricing/engine.js";
export { RECON_ABS_FLOOR, auxCalibration, reconDrift, reconcileSeries, rollupModelFamilies, } from "./view/recon.js";
export { buildView, heatmapCells, heatmapLevel, hourlyCostSeries, hourlySeries, statsFingerprint, tierAtMs, } from "./view/build-view.js";
export { quotaBurn, quotaCalibrate, quotaCoverage, quotaDayStart, quotaEmpty, quotaFeeShare, quotaMonthlyFee, quotaProjectAttribution, quotaWindowTokens, } from "./view/quota-estimates.js";
export { fullRulesWith, isOffPeakDay, OFFICIAL_PRICE_SCHEDULES, officialEstimateRulesFor, officialRulesFor, strictRulesWith, } from "./pricing/official.js";
export { FOOT_ALERT_PCT, FOOT_LEAD_MARGIN, FOOT_WARN_PCT, footHintShow, footShareOf, footTodaySplitTokens, footTodayTokens, pickFootSource, quotaLeadWindow, } from "./view/foot-display.js";
export { ACCENT_MIN_DISTANCE, accentEntryOf, accentFillOf, accentHash, accentHueGap, accentLabDistance, modelAccentMap, vendorAccentOf, } from "./view/accents.js";
export { niceMax, fmtCost, applyDisplay, displayAmount, activeCurrency, moneyParts, moneyCny, quotaMoney, } from "./view/money.js";
export { clockOf, fmtTokens, fmtClockMs, } from "./view/format.js";
export { dayAuxTokens, bucketDaySum, } from "./view/bucket-chart.js";
export { sessionModelRows, recordTokens, sessionGroups, collaborationOf, timelineOfWork, MAX_SESSION_BREAKS, breaksSegments, } from "./view/session-views.js";
export { usageFamilyOf, usageFamilySummary, usageTurnBlocks, usageTreemap, } from "./view/usage-views.js";
export { CURVE_ZOOM_ENTER, CURVE_ZOOM_EXIT, curveClampWindow, curveAnchorZoom, curveSnapToTurns, curvePointerAction, curveZoomThreshold, CURVE_IDLE_GAP_MS, curveGaps, curveGapMap, CURVE_IDLE_MIN_MS, curveIdleSpans, curveExpandToTurns, } from "./view/curve.js";

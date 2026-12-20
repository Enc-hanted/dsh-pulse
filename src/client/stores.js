/**
 * stores.js — compatibility barrel ONLY. The former 930-line stores module
 * is split by reason-of-change (R4-3 step 1, behavior-preserving move):
 *
 *   stores/stats.js           stats store: payloadCache, loadStats /
 *                             fetchStatsPayload, usePulseStats,
 *                             applyEchoedCard gate, UNPRICED_HINT_TOKENS,
 *                             RANGE_PRESETS
 *   stores/endpoints.js       httpError / payloadError gates,
 *                             usePolledEndpoint, useBalance, useQuota
 *   stores/settings.js        settingsCache, fetchSettings /
 *                             invalidateSettings, postSettings /
 *                             writeSettings
 *   stores/preferences.js     panels / theme / width / overlay / seen /
 *                             footHint / viewSnapshot / trendStack /
 *                             costStack local preference buses
 *   stores/sessions-bridge.js host sessions bridge (source, retain probes,
 *                             ready broadcast, archivedSessionBus)
 *   stores/data-changed.js    the orange-dot dataChangedBus
 *   stores/catalog.js         catalogNames, fetchCatalog, useCatalog
 *   stores/escape.js          useEscape
 *   stores/format.js          fmtTokens / fmtClock re-exports from view.js
 *   i18n.js                   fill
 *
 * Client modules MUST import the concrete files above, never this barrel.
 * This file exists only for test esbuild stdin entries and external
 * bundles. Singleton home map: payloadCache/statsState → stores/stats.js;
 * settingsCache → stores/settings.js; panelsBus/themeBus/widthBus/
 * overlayBus → stores/preferences.js; archivedSessionBus + sessions source
 * → stores/sessions-bridge.js; dataChangedBus → stores/data-changed.js;
 * catalogPromise → stores/catalog.js. (stores/bus.js's makeBus is a
 * stateless factory and is deliberately NOT re-exported here, keeping this
 * barrel's export set identical to the old module's.)
 */
export * from "./stores/stats.js";
export * from "./stores/endpoints.js";
export * from "./stores/settings.js";
export * from "./stores/preferences.js";
export * from "./stores/sessions-bridge.js";
export * from "./stores/data-changed.js";
export * from "./stores/catalog.js";
export * from "./stores/escape.js";
export * from "./stores/format.js";
export { fill } from "./i18n.js";

/**
 * stores/format.js — the formatting re-export layer kept from the old
 * stores.js: fmtTokens / fmtClock ride the view.js primitives (their
 * single home); the clock's null-on-garbage contract replaces the old fake
 * midnight. No state, no singleton.
 */
export { fmtTokens } from "../../view.js";
export { clockOf as fmtClock } from "../../view.js";

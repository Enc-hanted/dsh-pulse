/**
 * Money formatting — the single display-currency exit.
 *
 * DISPLAY CURRENCY — totals are always computed in CNY (recon-grade); the
 * personal displayCurrency setting converts at this single money exit.
 * `applyDisplay` is the one writer of the module-level `moneyDisplay`
 * state; `displayAmount` is the ONE numeric exit (the ÷rate lives here and
 * nowhere else), and `moneyParts` rides it so the printed face can never
 * disagree with an exported number.
 *
 * @module dsh-pulse/view/money
 */

import { DEFAULT_USD_TO_CNY } from "../pricing/facts.js";

/** Axis maximum rounded to a 1/2/5×10^k ceiling so gridlines read clean. */
export function niceMax(value) {
  if (!(value > 0)) return 1;
  const exp = Math.floor(Math.log10(value));
  const base = Math.pow(10, exp);
  for (const m of [1, 2, 5, 10]) {
    if (m * base >= value) return m * base;
  }
  return 10 * base;
}

/**
 * Cost formatting: whole amounts keep two decimals, sub-unit amounts keep
 * three significant digits (so `0.000278` stays readable instead of raw).
 */
export function fmtCost(total) {
  const v = Number(total) || 0;
  if (v >= 1) return v.toFixed(2);
  return String(Number(v.toPrecision(3)));
}

let moneyDisplay = "CNY";
let moneyDisplayRate = DEFAULT_USD_TO_CNY;
export function applyDisplay(currency, rate) {
  moneyDisplay = currency === "USD" ? "USD" : "CNY";
  const r = Number(rate);
  moneyDisplayRate = Number.isFinite(r) && r > 0 ? r : DEFAULT_USD_TO_CNY;
}

/** ONE numeric exit for the display currency: a CNY amount in, the
 *  display-currency number out (unformatted — CSV cells and other numeric
 *  consumers). The ÷rate lives here and nowhere else; moneyParts rides it,
 *  so a second conversion point cannot appear and the printed face can
 *  never disagree with an exported number. */
export function displayAmount(cny) {
  const v = Number(cny) || 0;
  return moneyDisplay === "USD" ? v / moneyDisplayRate : v;
}

/** The active display currency's code — the ONE reader for faces that must
 *  NAME the currency (CSV title/header) rather than print an amount.
 *  applyDisplay stays the single writer. Named activeCurrency (not
 *  displayCurrency) because the payloads already carry a displayCurrency
 *  FIELD — a same-named export would make every `data.displayCurrency`
 *  read as a missing import. */
export function activeCurrency() {
  return moneyDisplay;
}

/** ONE money notation for every face — symbol for CNY, code otherwise,
 *  never both. The hero renders `unit` as its own quiet span; quotaMoney
 *  joins the parts back into one string for table cells. CNY amounts honor
 *  the display currency (converted via displayAmount, nowhere else);
 *  non-CNY sources print as-is. */
export function moneyParts(total, currency) {
  let c = currency;
  let v = Number(total) || 0;
  if ((c === "CNY" || c === null || c === undefined) && moneyDisplay === "USD") {
    v = displayAmount(v);
    c = "USD";
  }
  return c === "CNY" || c === null || c === undefined
    ? { text: `¥${fmtCost(v)}`, unit: "" }
    : { text: fmtCost(v), unit: c };
}

/** The CNY face of moneyParts for call sites that print the symbol inline.
 *  quotaMoney semantics so the unit survives: CNY mode reads `¥6.80`, USD
 *  display mode reads `2.00 USD` — a bare number beside token counts is
 *  exactly the ambiguity the unit contract forbids. */
export function moneyCny(total) {
  return quotaMoney(total, "CNY");
}

/** Money with an explicit unit tail: `¥12.34` for CNY, `12.34 USD` otherwise
 *  — the single face for table cells and in-sentence amounts. */
export function quotaMoney(total, currency) {
  const money = moneyParts(total, currency);
  return money.unit === "" ? money.text : `${money.text} ${money.unit}`;
}

/**
 * window-pricing.js — the shared per-(day, model) pricing + classification
 * core that BOTH faces call (`viewSlice` on the TUI side, `buildView` on
 * the web side). Pure functions: token rows + rules in, money and honesty
 * states out. No window shapes, no records — the callers keep their own
 * window slicing and accumulation.
 *
 * Two deliberate divergences live ON TOP of this core, never inside it:
 * 1. The GA-gap estimate layer is TUI-only: `viewSlice` prices each row
 *    twice (full + strict layers) and classifies 按量/估算 from the pair;
 *    the web face prices once under the strict layer. The core is
 *    layer-agnostic — the caller picks the rules arrays.
 * 2. `flattenOffPeakDay` (option): the web face re-derives the flat-off
 *    day (weekends / Chinese holidays under weekday-only peak rules)
 *    defensively at pricing time and passes `true`; the TUI trusts the
 *    fold's tier split (which already scopes weekends at fold time, but
 *    not holidays) and passes `false`. Preserved legacy divergence — the
 *    two faces' numbers on a tiered holiday differ by design today.
 */

import { DEFAULT_USD_TO_CNY, ruleFor, ruleMaps, resolveRates, priceTier, monthlySetOf } from "../pricing/engine.js";
import { isOffPeakDay } from "../pricing/official.js";
import { splitModelKey } from "../pricing/keys.js";
import { EMPTY_TOKENS } from "../pricing/tokens.js";

/** The one rounding both faces display: ¥ at 1e-6. `costOf` rounds its
 *  total with exactly this; the core keeps per-row values RAW and the
 *  callers round where their old paths rounded (per costOf call). */
export function roundCny(value) {
	return Math.round(value * 1e6) / 1e6;
}

/**
 * Price ONE (day, model-row) under one rule layer. Row shape matches
 * `costOf`'s: `{ key, input, output, cacheRead, cacheWrite, peak?, offpeak? }`
 * — `peak`/`offpeak` carry the fold's tier split; without them the whole
 * row prices at off-peak rates (costOf's `row.offpeak ?? row` fallback).
 * `rules` is a rules ARRAY or an already-built ruleMaps pair (the web
 * face's memoized `epochRulesOn` output).
 *
 * @param {{key?: string, input?: number, output?: number, cacheRead?: number,
 *   cacheWrite?: number, peak?: object, offpeak?: object}} row
 * @param {string} day - `YYYY-MM-DD` the row's usage happened on.
 * @param {Array|{exact: Map, wild: Map}} rules
 * @param {{fx?: {usdToCny?: number}, monthly?: string[], monthlySet?: Set<string>,
 *   flattenOffPeakDay?: boolean, priceAs?: string}} [opts]
 *   - `priceAs` redirects the RATE lookup only (the aux pseudo-model bills
 *     at a real model's rates); the row keeps its own identity.
 * @returns {{key, priceAs, provider, model, priceProvider, state: 'monthly'|'unpriced'|'priced',
 *   configured: boolean, cny: number, converted: number, peakCny: number, offpeakCny: number,
 *   unpriced: null|{key, provider, model, input, output}}}
 *   `cny` is RAW (unrounded) — callers round where their previous path did.
 */
export function priceRow(row, day, rules, opts = {}) {
	const key = row?.key ?? "";
	const priceAs = opts.priceAs ?? key;
	const owned = splitModelKey(key);
	const priceProvider = splitModelKey(priceAs).provider;
	const monthlySet = opts.monthlySet ?? monthlySetOf(opts.monthly);
	const usdToCny = Number(opts.fx?.usdToCny) > 0 ? Number(opts.fx.usdToCny) : DEFAULT_USD_TO_CNY;
	const base = { key, priceAs, provider: owned.provider, model: owned.model, priceProvider };
	// A flat monthly subscription bills no marginal tokens: zero cost, and
	// it is a known price — never unpriced.
	if (monthlySet.has(priceProvider)) {
		return { ...base, state: "monthly", configured: true, cny: 0, converted: 0, peakCny: 0, offpeakCny: 0, unpriced: null };
	}
	const maps = Array.isArray(rules) ? ruleMaps(rules) : rules;
	const rule = ruleFor(maps, priceAs);
	if (rule === undefined) {
		const inputSide = (row.input || 0) + (row.cacheRead || 0) + (row.cacheWrite || 0);
		return {
			...base, state: "unpriced", configured: false, cny: 0, converted: 0, peakCny: 0, offpeakCny: 0,
			// WHICH id has no rate: the billing key is what the user can go
			// and price (`priceAs` may be a real model id for an estimate row).
			unpriced: { key: priceAs, provider: priceProvider, model: splitModelKey(priceAs).model, input: inputSide, output: row.output || 0 },
		};
	}
	const rates = resolveRates(rule);
	const conv = rule.currency === "USD" ? usdToCny : 1;
	// Weekends and Chinese public holidays flatten to off-peak for
	// weekday-only rules — only when the caller asks for the web face's
	// defensive re-derivation (see the header's divergence note).
	const flat = opts.flattenOffPeakDay === true && rule.weekdaysOnly !== false && isOffPeakDay(day);
	const bare = flat || row.offpeak === null || row.offpeak === undefined;
	const offSide = bare ? row : row.offpeak;
	const peakSide = bare ? EMPTY_TOKENS() : (row.peak ?? EMPTY_TOKENS());
	const offPart = priceTier(offSide, rates, "offpeak");
	const peakPart = priceTier(peakSide, rates, "peak");
	const cny = (offPart + peakPart) * conv;
	return {
		...base, state: "priced", configured: true, cny,
		converted: conv !== 1 ? cny : 0,
		peakCny: peakPart * conv, offpeakCny: offPart * conv,
		unpriced: null,
	};
}

/**
 * Price a whole day's rows under one rule layer. `total` mirrors `costOf`:
 * RAW rows summed in order, then rounded once — `costOf(rows,…).total`
 * equals `priceRows(…).total` to the last bit when configured.
 *
 * @returns {{configured: boolean, total: number|null, rows: Array<object>}}
 */
export function priceRows(rows, day, rules, opts = {}) {
	const priced = (Array.isArray(rows) ? rows : []).map((row) => priceRow(row, day, rules, opts));
	const configured = priced.some((res) => res.configured);
	return {
		configured,
		total: configured ? roundCny(priced.reduce((sum, res) => sum + res.cny, 0)) : null,
		rows: priced,
	};
}

/** The day-level ≈ honesty rule: the estimate layer had to contribute
 *  money — the full total is defined and beats strict (compared on the
 *  callers' rounded totals, exactly as both faces did before). */
export function estimatedTotalsOf(fullTotal, strictTotal) {
	return fullTotal !== null && (strictTotal === null || fullTotal - strictTotal > 1e-9);
}

/**
 * The four-state 计价 classification of ONE row from its full/strict layer
 * results: 按量 (priced) / 估算 (estimated) / 包月 (monthly) / 未定价
 * (unpriced). `estimated` rides along as its own flag (a model estimated
 * on one day keeps the flag even when another day prices it strictly).
 * The comparison uses the same per-row rounding the single-row `costOf`
 * call produced, so the tolerance behaves identically.
 */
export function rowStateOf(res, strictRes) {
	if (res.state === "monthly") return { state: "monthly", estimated: false };
	if (res.state === "unpriced") return { state: "unpriced", estimated: false };
	if (strictRes === null || strictRes.state === "unpriced"
		|| roundCny(res.cny) - roundCny(strictRes.cny) > 1e-9) {
		return { state: "estimated", estimated: true };
	}
	return { state: "priced", estimated: false };
}

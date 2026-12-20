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
/** The one rounding both faces display: ¥ at 1e-6. `costOf` rounds its
 *  total with exactly this; the core keeps per-row values RAW and the
 *  callers round where their old paths rounded (per costOf call). */
export declare function roundCny(value: any): number;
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
export declare function priceRow(row: {
    key?: string;
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    peak?: object;
    offpeak?: object;
}, day: string, rules: any[] | {
    exact: Map<any, any>;
    wild: Map<any, any>;
}, opts?: {
    fx?: {
        usdToCny?: number;
    };
    monthly?: string[];
    monthlySet?: Set<string>;
    flattenOffPeakDay?: boolean;
    priceAs?: string;
}): {
    key: any;
    priceAs: any;
    provider: any;
    model: any;
    priceProvider: any;
    state: 'monthly' | 'unpriced' | 'priced';
    configured: boolean;
    cny: number;
    converted: number;
    peakCny: number;
    offpeakCny: number;
    unpriced: null | {
        key: any;
        provider: any;
        model: any;
        input: any;
        output: any;
    };
};
/**
 * Price a whole day's rows under one rule layer. `total` mirrors `costOf`:
 * RAW rows summed in order, then rounded once — `costOf(rows,…).total`
 * equals `priceRows(…).total` to the last bit when configured.
 *
 * @returns {{configured: boolean, total: number|null, rows: Array<object>}}
 */
export declare function priceRows(rows: any, day: any, rules: any, opts?: {}): {
    configured: boolean;
    total: number | null;
    rows: Array<object>;
};
/** The day-level ≈ honesty rule: the estimate layer had to contribute
 *  money — the full total is defined and beats strict (compared on the
 *  callers' rounded totals, exactly as both faces did before). */
export declare function estimatedTotalsOf(fullTotal: any, strictTotal: any): boolean;
/**
 * The four-state 计价 classification of ONE row from its full/strict layer
 * results: 按量 (priced) / 估算 (estimated) / 包月 (monthly) / 未定价
 * (unpriced). `estimated` rides along as its own flag (a model estimated
 * on one day keeps the flag even when another day prices it strictly).
 * The comparison uses the same per-row rounding the single-row `costOf`
 * call produced, so the tolerance behaves identically.
 */
export declare function rowStateOf(res: any, strictRes: any): {
    state: string;
    estimated: boolean;
};

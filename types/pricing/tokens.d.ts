/**
 * Token-bucket primitives (pricing domain): the zero-bucket factories and the
 * shared accumulation every view fold (build-view's window matrix, recon's
 * family rollup, the facade's session views) and the pricing engine's
 * unpriced rows speak. Foundational — no sibling imports.
 */
/** Zero token bucket. */
export declare const EMPTY_TOKENS: () => {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
};
/** Per-model row: window totals plus the peak/off-peak tier split. */
export declare const EMPTY_MODEL_ROW: () => {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    peak: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
    };
    offpeak: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
    };
};
/** Accumulate one token bucket into another. */
export declare function addTokens(bucket: any, tokens: any): void;

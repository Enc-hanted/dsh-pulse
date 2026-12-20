/**
 * Token-bucket primitives (pricing domain): the zero-bucket factories and the
 * shared accumulation every view fold (build-view's window matrix, recon's
 * family rollup, the facade's session views) and the pricing engine's
 * unpriced rows speak. Foundational — no sibling imports.
 */

/** Zero token bucket. */
export const EMPTY_TOKENS = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

/** Per-model row: window totals plus the peak/off-peak tier split. */
export const EMPTY_MODEL_ROW = () => ({ ...EMPTY_TOKENS(), peak: EMPTY_TOKENS(), offpeak: EMPTY_TOKENS() });

/** Accumulate one token bucket into another. */
export function addTokens(bucket, tokens) {
  bucket.input += tokens.input || 0;
  bucket.output += tokens.output || 0;
  bucket.cacheRead += tokens.cacheRead || 0;
  bucket.cacheWrite += tokens.cacheWrite || 0;
}

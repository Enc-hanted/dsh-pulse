/**
 * Trend-chart day buckets — the drawn sum of one trend-chart day, with the
 * aux-estimate handling of the model view.
 *
 * @module dsh-pulse/view/bucket-chart
 */

import { AUX_MODEL_KEY } from "../pricing/aux-calls.js";

/** The aux-estimate tokens of one day's model matrix (its `web-search` row).
 *  Estimates ride the model stack and the legend but never the payload's
 *  real totals, so the trend chart adds them back explicitly in model view —
 *  otherwise an aux-only day renders a zero bar under a legend that names
 *  the estimate. Type view never calls this: estimates have no honest
 *  token-type split. */
export function dayAuxTokens(matrix) {
	const tk = matrix instanceof Map ? matrix.get(AUX_MODEL_KEY) : null;
	return (tk?.input || 0) + (tk?.output || 0) + (tk?.cacheRead || 0) + (tk?.cacheWrite || 0);
}

/** One trend-chart day's drawn sum: the bucket's real tokens, plus the aux
 *  estimates in model view (where they render as their own segment). Type
 *  view stays real-only, so its empty state and scale keep the pure-metering
 *  doctrine. */
export function bucketDaySum(bucket, matrix, { byModel = false } = {}) {
	if (bucket === null || typeof bucket !== "object") return 0;
	const real = (bucket.input || 0) + (bucket.cacheRead || 0) + (bucket.cacheWrite || 0) + (bucket.output || 0);
	return real + (byModel ? dayAuxTokens(matrix) : 0);
}

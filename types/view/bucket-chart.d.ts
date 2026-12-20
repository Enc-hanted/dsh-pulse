/**
 * Trend-chart day buckets — the drawn sum of one trend-chart day, with the
 * aux-estimate handling of the model view.
 *
 * @module dsh-pulse/view/bucket-chart
 */
/** The aux-estimate tokens of one day's model matrix (its `web-search` row).
 *  Estimates ride the model stack and the legend but never the payload's
 *  real totals, so the trend chart adds them back explicitly in model view —
 *  otherwise an aux-only day renders a zero bar under a legend that names
 *  the estimate. Type view never calls this: estimates have no honest
 *  token-type split. */
export declare function dayAuxTokens(matrix: any): any;
/** One trend-chart day's drawn sum: the bucket's real tokens, plus the aux
 *  estimates in model view (where they render as their own segment). Type
 *  view stays real-only, so its empty state and scale keep the pure-metering
 *  doctrine. */
export declare function bucketDaySum(bucket: any, matrix: any, { byModel }?: {
    byModel?: boolean;
}): any;

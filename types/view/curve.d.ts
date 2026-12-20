/**
 * Curve viewport math — the pure geometry behind the usage page's zoomable
 * session curve (animated viewport, pointer-anchored wheel zoom, drag
 * selection, and the 0.98/1.18 drill hysteresis). DOM-free by design so
 * node tests can pin the invariants.
 *
 * @module dsh-pulse/view/curve
 */
/** Zoom-threshold pair (ratios of a turn's span) between the whole-session
 *  view and one turn's focus: entering is stricter than leaving, so rolling
 *  back and forth across the boundary cannot flicker the focus state. */
export declare const CURVE_ZOOM_ENTER = 0.98;
export declare const CURVE_ZOOM_EXIT = 1.18;
/**
 * Clamp a viewport window into the timeline: the span never drops below
 * `minSpan` nor exceeds the full span, and the window stays inside
 * `[minT, maxT]`.
 *
 * @param {number} from - requested window start (ms)
 * @param {number} to - requested window end (ms)
 * @param {number} minT - timeline start
 * @param {number} maxT - timeline end
 * @param {number} minSpan - smallest allowed span (ms)
 * @returns {{from: number, to: number, span: number}}
 */
export declare function curveClampWindow(from: number, to: number, minT: number, maxT: number, minSpan: number): {
    from: number;
    to: number;
    span: number;
};
/**
 * Pointer-anchored zoom: the instant under `ratio` (a 0..1 fraction of the
 * view width) keeps its pixel ratio after the span changes, so the curve
 * does not slide under a still cursor. The result is clamped into the
 * timeline; at the edges the clamp may shift the anchor (standard behaviour).
 *
 * @param {number} from - current window start (ms)
 * @param {number} to - current window end (ms)
 * @param {number} ratio - pointer position as a fraction of the view width
 * @param {number} factor - multiplicative span change (>1 zooms out)
 * @param {number} minT - timeline start
 * @param {number} maxT - timeline end
 * @param {number} minSpan - smallest allowed span (ms)
 * @returns {{from: number, to: number, span: number}}
 */
export declare function curveAnchorZoom(from: number, to: number, ratio: number, factor: number, minT: number, maxT: number, minSpan: number): {
    from: number;
    to: number;
    span: number;
};
/**
 * Weak-snap a pointer instant onto the nearest turn start within `snapPx`
 * screen pixels (the break analyzer's placement rule, mirrored in ms space:
 * `snapPx * span / width`). Pure geometry — the caller measures the width.
 *
 * @param {number} t - pointer instant (ms)
 * @param {Array<{start: number}>} turns - closed turn windows
 * @param {number} spanMs - visible window span (ms)
 * @param {number} widthPx - visible curve width (CSS px)
 * @param {number} [snapPx] - snap radius in CSS px (default 8)
 * @returns {number} the snapped instant (unchanged when nothing is near)
 */
export declare function curveSnapToTurns(t: number, turns: Array<{
    start: number;
}>, spanMs: number, widthPx: number, snapPx?: number): number;
/**
 * Outcome of one completed pointer gesture on the curve. A click that starts
 * on a break line removes it and never enters selection; a drag past both
 * thresholds zooms to the selection band and never places a break; a plain
 * click weakly snaps and places a break; anything too short is a no-op.
 *
 * @param {object} g - the measured gesture
 * @param {number} g.movedPx - pointer travel in CSS px
 * @param {number} g.spanMs - selection span in ms (0 when the pointer never moved)
 * @param {boolean} [g.breakHit] - the gesture started on a break line
 * @param {number} [g.minDragPx] - travel that turns a click into a drag (default 5)
 * @param {number} [g.minSelectPx] - extra travel required for a selection zoom (default 8)
 * @param {number} g.minSpanMs - smallest zoomable selection span
 * @returns {"removeBreak"|"zoomSelection"|"placeBreak"|"none"}
 */
export declare function curvePointerAction({ movedPx, spanMs, breakHit, minDragPx, minSelectPx, minSpanMs }: {
    movedPx: number;
    spanMs: number;
    breakHit?: boolean;
    minDragPx?: number;
    minSelectPx?: number;
    minSpanMs: number;
}): "removeBreak" | "zoomSelection" | "placeBreak" | "none";
/**
 * Zoom-threshold hysteresis, evaluated once per animation settle (never per
 * wheel frame): whether a settled window span crosses into a turn's focus or
 * back out of it, given the current focus state.
 *
 * @param {number} spanMs - settled window span (ms)
 * @param {number} turnSpanMs - focused turn's span (ms)
 * @param {boolean} focused - whether the UI is focused on that turn
 * @returns {"enter"|"exit"|"stay"}
 */
export declare function curveZoomThreshold(spanMs: number, turnSpanMs: number, focused: boolean): "enter" | "exit" | "stay";
/** Idle-gap threshold for the curve's compressed display: adjacent events at
 *  least this far apart form one compressed gap. */
export declare const CURVE_IDLE_GAP_MS: number;
/**
 * Detect idle gaps in an ascending event timeline: every pair of adjacent
 * events at least `gapMs` apart forms one gap. Pure — the compressed display
 * maps time through the returned list.
 *
 * @param {Array<{t: number}>} events - ascending timeline events
 * @param {number} [gapMs] - minimum idle span (default CURVE_IDLE_GAP_MS)
 * @returns {Array<{from: number, to: number, gap: number}>} ascending gaps
 */
export declare function curveGaps(events: Array<{
    t: number;
}>, gapMs?: number): Array<{
    from: number;
    to: number;
    gap: number;
}>;
/**
 * Piecewise-linear display map for the gap-compressed curve: every active
 * stretch stays linear (1ms = 1 unit) and every gap collapses to a fixed
 * `gapWidth` display units, so a long idle night becomes a narrow band
 * without distorting the active story. `toU`/`toT` are exact inverses.
 *
 * @param {number} minT - timeline start
 * @param {number} maxT - timeline end
 * @param {Array<{from: number, to: number}>} gaps - from curveGaps
 * @param {number} gapWidth - display units each gap compresses to; 0 removes it
 * @returns {{pieces: Array<{t0: number, t1: number, u0: number}>, gapPieces: Array<{t0: number, t1: number, u0: number, u1: number}>, totalU: number, toU: (tt: number) => number, toT: (uu: number) => number}}
 */
export declare function curveGapMap(minT: number, maxT: number, gaps: Array<{
    from: number;
    to: number;
}>, gapWidth: number): {
    pieces: Array<{
        t0: number;
        t1: number;
        u0: number;
    }>;
    gapPieces: Array<{
        t0: number;
        t1: number;
        u0: number;
        u1: number;
    }>;
    totalU: number;
    toU: (tt: number) => number;
    toT: (uu: number) => number;
};
/** 未激活时段的最短门槛：短于它的停顿不算未激活（对话间打字可达五分钟）。 */
export declare const CURVE_IDLE_MIN_MS: number;
/**
 * 未激活时间段的保守判定：活动点 = 每个回合的开始（用户提示到达）与每个
 * usage 事件（模型输出落地）。相邻活动点之间 ≥ `minMs` 的空档视为未激活
 * —— turn 开着但在等 shell/tool 的时间没有活动点，会如实画成未激活
 * （宁可漏涂不误涂：模型请求在途的短窗不算、tool/后台 shell 天然不在点里）。
 *
 * @param {Array<{start: number, end?: number}>} turns - closed turn windows
 * @param {Array<{t: number}>} events - ascending usage events
 * @param {number} [minMs] - shortest idle span (default CURVE_IDLE_MIN_MS)
 * @param {number[]} [extraPoints] - additional activity instants (for example
 *   a running subagent's own usage events / step starts)
 * @param {{ includeTurnGaps?: boolean, minT?: number, maxT?: number }} [options]
 *   `includeTurnGaps: true` is the 「不显示闲置」 display mode: EVERY positive
 *   gap outside a turn window becomes a hidden span too (no 5-minute floor),
 *   so the axis has no blank idle stretch left between neighbouring turns.
 *   Overlapping turn windows are merged first (the family curve contains
 *   interleaved root/subagent turns).
 * @returns {Array<{from: number, to: number}>} ascending inactive spans
 */
export declare function curveIdleSpans(turns: Array<{
    start: number;
    end?: number;
}>, events: Array<{
    t: number;
}>, minMs?: number, extraPoints?: number[], options?: {
    includeTurnGaps?: boolean;
    minT?: number;
    maxT?: number;
}): Array<{
    from: number;
    to: number;
}>;
/**
 * Expand a time range so it never cuts a conversational turn: from the start
 * of the first overlapping turn to the end of the last one. Ranges with no
 * overlap pass through unchanged (a swap of a reversed range is normalised).
 *
 * @param {number} from
 * @param {number} to
 * @param {Array<{start: number, end?: number}>} turns
 * @returns {{from: number, to: number}}
 */
export declare function curveExpandToTurns(from: number, to: number, turns: Array<{
    start: number;
    end?: number;
}>): {
    from: number;
    to: number;
};

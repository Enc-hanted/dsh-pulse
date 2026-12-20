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
export const CURVE_ZOOM_ENTER = 0.98;
export const CURVE_ZOOM_EXIT = 1.18;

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
export function curveClampWindow(from, to, minT, maxT, minSpan) {
  const maxSpan = Math.max(minSpan, maxT - minT);
  const span = Math.max(minSpan, Math.min(Number(to) - Number(from), maxSpan));
  const start = Math.max(minT, Math.min(Number(from), maxT - span));
  return { from: start, to: start + span, span };
}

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
export function curveAnchorZoom(from, to, ratio, factor, minT, maxT, minSpan) {
  const span0 = Math.max(1, Number(to) - Number(from));
  const anchor = Number(from) + ratio * span0;
  const r = Math.max(0, Math.min(1, Number(ratio)));
  const span1 = Math.max(minSpan, Math.min(span0 * Number(factor), Math.max(minSpan, maxT - minT)));
  return curveClampWindow(anchor - r * span1, anchor - r * span1 + span1, minT, maxT, minSpan);
}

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
export function curveSnapToTurns(t, turns, spanMs, widthPx, snapPx = 8) {
  const at = Number(t);
  if (!Number.isFinite(at) || !(widthPx > 0) || !(spanMs > 0) || !Array.isArray(turns)) return at;
  let best = at;
  let bestD = (snapPx * spanMs) / widthPx;
  for (const tr of Array.isArray(turns) ? turns : []) {
    if (tr === null || typeof tr !== "object" || !Number.isFinite(tr.start)) continue;
    const d = Math.abs(tr.start - at);
    if (d < bestD) { bestD = d; best = tr.start; }
  }
  return best;
}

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
export function curvePointerAction({ movedPx, spanMs, breakHit = false, minDragPx = 5, minSelectPx = 8, minSpanMs }) {
  const moved = Number.isFinite(movedPx) ? Math.abs(movedPx) : 0;
  if (breakHit === true) {
    if (moved >= minDragPx) {
      // Dragging away from a break line is a selection, never a removal and
      // never a snap-placed break through the line's hot zone.
      return moved >= minSelectPx && Number.isFinite(spanMs) && spanMs >= minSpanMs ? "zoomSelection" : "none";
    }
    return "removeBreak";
  }
  if (moved >= minDragPx) {
    return moved >= minSelectPx && Number.isFinite(spanMs) && spanMs >= minSpanMs ? "zoomSelection" : "none";
  }
  return "placeBreak";
}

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
export function curveZoomThreshold(spanMs, turnSpanMs, focused) {
  const span = Number(spanMs);
  const turnSpan = Number(turnSpanMs);
  if (!(span > 0) || !(turnSpan > 0)) return "stay";
  if (focused === true) return span > turnSpan * CURVE_ZOOM_EXIT ? "exit" : "stay";
  return span <= turnSpan * CURVE_ZOOM_ENTER ? "enter" : "stay";
}

/** Idle-gap threshold for the curve's compressed display: adjacent events at
 *  least this far apart form one compressed gap. */
export const CURVE_IDLE_GAP_MS = 30 * 60 * 1000;

/**
 * Detect idle gaps in an ascending event timeline: every pair of adjacent
 * events at least `gapMs` apart forms one gap. Pure — the compressed display
 * maps time through the returned list.
 *
 * @param {Array<{t: number}>} events - ascending timeline events
 * @param {number} [gapMs] - minimum idle span (default CURVE_IDLE_GAP_MS)
 * @returns {Array<{from: number, to: number, gap: number}>} ascending gaps
 */
export function curveGaps(events, gapMs = CURVE_IDLE_GAP_MS) {
  const ts = (Array.isArray(events) ? events : [])
    .filter((e) => e !== null && typeof e === "object" && Number.isFinite(e.t))
    .map((e) => e.t)
    .sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < ts.length; i += 1) {
    const gap = ts[i] - ts[i - 1];
    if (gap >= gapMs) out.push({ from: ts[i - 1], to: ts[i], gap });
  }
  return out;
}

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
export function curveGapMap(minT, maxT, gaps, gapWidth) {
  const span = Math.max(1, maxT - minT);
  const width = Math.max(0, Number.isFinite(Number(gapWidth)) ? Number(gapWidth) : 0);
  const gs = (Array.isArray(gaps) ? gaps : [])
    .filter((g) => g !== null && typeof g === "object" && g.to > minT && g.from < maxT && g.to > g.from)
    .map((g) => ({ from: Math.max(minT, g.from), to: Math.min(maxT, g.to) }))
    .sort((a, b) => a.from - b.from);
  const pieces = [];
  const gapPieces = [];
  let t = minT;
  let u = 0;
  for (const g of gs) {
    if (g.from > t) { pieces.push({ t0: t, t1: g.from, u0: u }); u += g.from - t; }
    gapPieces.push({ t0: g.from, t1: g.to, u0: u, u1: u + width });
    u += width;
    t = g.to;
  }
  pieces.push({ t0: t, t1: maxT, u0: u });
  const totalU = u + (maxT - t);
  const toU = (tt) => {
    const at = Math.max(minT, Math.min(maxT, Number(tt)));
    for (const p of pieces) {
      if (at >= p.t0 && at <= p.t1) return p.u0 + (at - p.t0);
    }
    for (const g of gapPieces) {
      if (at >= g.t0 && at <= g.t1) return g.u0 + ((at - g.t0) / Math.max(1, g.t1 - g.t0)) * width;
    }
    return totalU;
  };
  const toT = (uu) => {
    const at = Math.max(0, Math.min(totalU, Number(uu)));
    for (const p of pieces) {
      const u1 = p.u0 + (p.t1 - p.t0);
      if (at >= p.u0 && at <= u1) return p.t0 + (at - p.u0);
    }
    for (const g of gapPieces) {
      if (at >= g.u0 && at <= g.u1) return width === 0 ? g.t0 : g.t0 + ((at - g.u0) / width) * (g.t1 - g.t0);
    }
    return maxT;
  };
  return { pieces, gapPieces, totalU, toU, toT };
}

/** 未激活时段的最短门槛：短于它的停顿不算未激活（对话间打字可达五分钟）。 */
export const CURVE_IDLE_MIN_MS = 5 * 60 * 1000;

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
export function curveIdleSpans(turns, events, minMs = CURVE_IDLE_MIN_MS, extraPoints = [], options = {}) {
  const points = [];
  for (const tr of Array.isArray(turns) ? turns : []) {
    if (tr !== null && typeof tr === "object" && Number.isFinite(tr.start)) points.push(tr.start);
  }
  for (const e of Array.isArray(events) ? events : []) {
    if (e !== null && typeof e === "object" && Number.isFinite(e.t)) points.push(e.t);
  }
  for (const t of Array.isArray(extraPoints) ? extraPoints : []) {
    if (Number.isFinite(t)) points.push(t);
  }
  if (points.length === 0) return [];
  points.sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < points.length; i += 1) {
    const idle = points[i] - points[i - 1];
    if (idle >= minMs) out.push({ from: points[i - 1], to: points[i] });
  }
  if (options.includeTurnGaps !== true) return out;
  // 回合窗口之外的空白全部算闲置——不设「≥5 分钟」门槛（用户看到
  // 3–4 分钟的回合间空档也会读成还有闲置）。先把可能重叠的回合合
  // 并成区间，再取补集，最后与活动点算出的未激活段合并去重。
  const ranges = [];
  for (const tr of Array.isArray(turns) ? turns : []) {
    if (tr === null || typeof tr !== "object" || !Number.isFinite(tr.start)) continue;
    const s = tr.start;
    const e = Number.isFinite(tr.end) ? Math.max(tr.end, tr.start) : tr.start;
    if (e > s) ranges.push({ from: s, to: e });
  }
  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  const mergedTurns = [];
  for (const r of ranges) {
    const last = mergedTurns[mergedTurns.length - 1];
    if (last !== undefined && r.from <= last.to) last.to = Math.max(last.to, r.to);
    else mergedTurns.push({ from: r.from, to: r.to });
  }
  const lo = Number.isFinite(options.minT) ? options.minT : Math.min(...points);
  const hi = Number.isFinite(options.maxT) ? options.maxT : Math.max(...points);
  let cursor = lo;
  for (const r of mergedTurns) {
    const s = Math.max(lo, r.from);
    const e = Math.min(hi, r.to);
    if (s > cursor) out.push({ from: cursor, to: s });
    if (e > cursor) cursor = e;
  }
  if (cursor < hi) out.push({ from: cursor, to: hi });
  // 合并排序（区间相接/重叠时合成一个；curveGapMap 需要互不重叠的
  // ascending gaps）。
  out.sort((a, b) => a.from - b.from || a.to - b.to);
  const merged = [];
  for (const g of out) {
    const last = merged[merged.length - 1];
    if (last !== undefined && g.from <= last.to) last.to = Math.max(last.to, g.to);
    else merged.push({ from: g.from, to: g.to });
  }
  return merged;
}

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
export function curveExpandToTurns(from, to, turns) {
  let f = Number(from);
  let t = Number(to);
  if (!Number.isFinite(f) || !Number.isFinite(t)) return { from: f, to: t };
  if (f > t) { const s = f; f = t; t = s; }
  let a = null; let b = null;
  for (const tr of Array.isArray(turns) ? turns : []) {
    if (tr === null || typeof tr !== "object" || !Number.isFinite(tr.start)) continue;
    const end = Number.isFinite(tr.end) ? tr.end : tr.start;
    if (end > f && tr.start < t) { a = a === null ? tr.start : Math.min(a, tr.start); b = b === null ? end : Math.max(b, end); }
  }
  return a === null ? { from: f, to: t } : { from: Math.min(f, a), to: Math.max(t, b) };
}

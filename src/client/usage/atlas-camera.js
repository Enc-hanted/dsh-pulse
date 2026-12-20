/**
 * usage/atlas-camera.js — Usage Atlas 的纯相机数学（无 DOM、无 React）。
 *
 * 坐标是「数据空间」的连续量：时间轴用毫秒，Step 图用步号（步 k 占
 * [k, k+1)）。窗口永远是一个 {from,to}；跨层级不是换 state 类型，而是
 * 同一个窗口连续放大/缩小。这里只放可单测的数学，动画循环在组件里。
 */

/** 把窗口收进边界并保证不短于 minSpan（边界本身更短时让位于边界）。 */
export function atlasClampWindow(win, bounds, minSpan = 0) {
    const lo = Number.isFinite(bounds?.min) ? bounds.min : -Infinity;
    const hi = Number.isFinite(bounds?.max) ? bounds.max : Infinity;
    const floor = Math.max(1e-9, Math.min(minSpan, hi - lo));
    const rawSpan = Math.max(0, Number(win.to) - Number(win.from));
    const span = Math.min(hi - lo, Math.max(floor, rawSpan));
    let from = Number(win.from);
    if (!Number.isFinite(from)) from = lo;
    from = Math.max(lo, Math.min(from, hi - span));
    return { from, to: from + span };
}

/**
 * 指针锚定缩放：ratio 是 0..1 的屏幕位置。不触边界时，缩放前后锚点处
 * 的数据坐标严格不变；触到边界才被 clamp 移动。
 */
export function atlasAnchorZoom(win, ratio, factor, bounds, minSpan = 0) {
    const lo = Number.isFinite(bounds?.min) ? bounds.min : -Infinity;
    const hi = Number.isFinite(bounds?.max) ? bounds.max : Infinity;
    const span0 = Math.max(1e-9, Number(win.to) - Number(win.from));
    const r = Math.min(1, Math.max(0, Number(ratio)));
    const anchor = Number(win.from) + r * span0;
    const k = Math.max(1e-9, Number(factor));
    const floor = Math.max(1e-9, Math.min(minSpan, hi - lo));
    const span1 = Math.min(hi - lo, Math.max(floor, span0 * k));
    const next = atlasClampWindow({ from: anchor - r * span1, to: anchor - r * span1 + span1 }, bounds, minSpan);
    return next;
}

/** 窗口在 [from,to] 数据区间内的归一化进度（跨轴桥与锚点共用）。 */
export function atlasProgress(win, bounds) {
    const span = Math.max(1e-9, bounds.max - bounds.min);
    return ((win.from + win.to) / 2 - bounds.min) / span;
}

/** 给定中心比例 u 与 span，得到居中窗口。 */
export function atlasWindowAt(progress, span, bounds, minSpan = 0) {
    const full = bounds.max - bounds.min;
    const s = Math.min(full, Math.max(Math.max(1e-9, Math.min(minSpan, full)), span));
    const center = bounds.min + Math.min(1, Math.max(0, progress)) * full;
    return atlasClampWindow({ from: center - s / 2, to: center + s / 2 }, bounds, minSpan);
}

/** smoothstep：连续 LOD 权重（edge0<edge1，反向给出 1→0）。 */
export function atlasSmoothstep(edge0, edge1, x) {
    if (edge0 === edge1) return x < edge0 ? 0 : 1;
    const u = Math.min(1, Math.max(0, (Number(x) - edge0) / (edge1 - edge0)));
    return u * u * (3 - 2 * u);
}

/** 升序数值序列里，[from,to] 覆盖的索引半开区间 [a,b)。 */
export function atlasVisibleRange(times, from, to) {
    const n = times?.length ?? 0;
    if (n === 0) return { a: 0, b: 0 };
    let lo = 0;
    let hi = n;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < from) lo = mid + 1; else hi = mid; }
    const a = lo;
    hi = n;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] <= to) lo = mid + 1; else hi = mid; }
    return { a, b: lo };
}

/** 线性插值（LOD / 过渡 rect 用）。 */
export function atlasLerp(a, b, t) {
    return a + (b - a) * t;
}

/** 两个屏幕矩形的插值。 */
export function atlasLerpRect(a, b, t) {
    return {
        left: atlasLerp(a.left, b.left, t),
        top: atlasLerp(a.top, b.top, t),
        width: atlasLerp(a.width, b.width, t),
        height: atlasLerp(a.height, b.height, t),
    };
}

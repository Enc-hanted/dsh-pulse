/**
 * usage/atlas-model.js — Usage Atlas 的预计算模型（纯函数、WeakMap 缓存）。
 *
 * 同一份 payload / detail 对象只归一化一次：后续的 hover、缩放帧、重渲染
 * 只读这些扁平数组，不再对全量 steps / events 反复 map / reduce / filter。
 * WeakMap 的键是组件拿到的那份对象引用；新 payload 新对象自然得到新模型。
 */

const STEP_ATLAS_CACHE = new WeakMap();
const CURVE_ATLAS_CACHE = new WeakMap();

/** Step 图的归一化模型：与旧用法同形（step/dur/input/...），另加桶数组。 */
export function stepAtlasModel(detail) {
    if (detail === null || detail === undefined || typeof detail !== "object") return null;
    const cached = STEP_ATLAS_CACHE.get(detail);
    if (cached !== undefined) return cached;
    const raw = Array.isArray(detail.steps) ? detail.steps : [];
    const steps = [];
    const n = raw.length;
    const durMaxArr = new Float64Array(n);
    const cum = new Float64Array(n);
    let durMaxAll = 0;
    let tokMax = 0;
    let tokTurnTotal = 0;
    for (let i = 0; i < n; i += 1) {
        const st = raw[i] ?? {};
        const dur = Number.isFinite(st.durationMs) ? Math.max(0, st.durationMs) : null;
        const input = st.tokens?.input || 0;
        const output = st.tokens?.output || 0;
        const cacheRead = st.tokens?.cacheRead || 0;
        const cacheWrite = st.tokens?.cacheWrite || 0;
        const total = input + output + cacheRead + cacheWrite;
        steps.push({
            step: Number.isFinite(st.step) ? st.step : 0,
            dur, input, output, cacheRead, cacheWrite,
            rawIndex: i,
        });
        durMaxArr[i] = dur ?? 0;
        if ((dur ?? 0) > durMaxAll) durMaxAll = dur ?? 0;
        tokMax = Math.max(tokMax, total);
        tokTurnTotal += total;
        cum[i] = tokTurnTotal;
    }
    const model = {
        n, steps,
        durMaxAll, tokMax, tokTurnTotal, cum,
        // 4 段 token 的固定绘制顺序（缓存读→缓存写→未缓存输入→输出）。
        tokenKeys: ["cacheRead", "cacheWrite", "input", "output"],
    };
    STEP_ATLAS_CACHE.set(detail, model);
    return model;
}

/** 可见等宽步列的「按步累计 Token」背景序列。值是相对当前可见窗口
 *  基线→顶点的 0..1 比例；基线保留回合内此前已累计的量，所以缩窄到
 *  后段时不会假装从 0 重新起算。全 0 / 无步 / 空窗口返回 null。 */
export function stepCumulativeSeries(model, first, count) {
    if (model === null || model === undefined || !(model.n > 0) || !(count > 0)) return null;
    const lo = Math.max(0, Number.isFinite(first) ? first : 0);
    const hi = Math.min(model.n - 1, lo + count - 1);
    if (hi < lo) return null;
    const baseline = lo > 0 ? model.cum[lo - 1] : 0;
    const top = model.cum[hi];
    const span = top - baseline;
    if (!(span > 0)) return null;
    const values = [];
    for (let i = lo; i <= hi; i += 1) values.push((model.cum[i] - baseline) / span);
    return { baseline, top, span, values };
}

/** 累计曲线模型：升序时间与累计 token 两条 Float64Array（只算一次）。 */
export function curveAtlasModel(events) {
    if (!Array.isArray(events)) return null;
    const cached = CURVE_ATLAS_CACHE.get(events);
    if (cached !== undefined) return cached;
    const sorted = events.filter((e) => e !== null && typeof e === "object" && Number.isFinite(e.t)).slice().sort((a, b) => a.t - b.t);
    const n = sorted.length;
    const times = new Float64Array(n);
    const cum = new Float64Array(n);
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
        const e = sorted[i];
        sum += (e.i || 0) + (e.o || 0) + (e.cr || 0) + (e.cw || 0);
        times[i] = e.t;
        cum[i] = sum;
    }
    const model = { n, times, cum, yMax: sum > 0 ? sum : 1, events: sorted };
    CURVE_ATLAS_CACHE.set(events, model);
    return model;
}

/** 累计数组在任意时刻的取值（二分；精度足够画一条折线）。 */
export function atlasCumAt(times, cum, t) {
    const n = times.length;
    if (n === 0) return 0;
    if (t <= times[0]) return 0;
    if (t >= times[n - 1]) return cum[n - 1];
    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= t) lo = mid; else hi = mid;
    }
    return cum[lo];
}

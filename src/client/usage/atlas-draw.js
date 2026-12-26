/**
 * usage/atlas-draw.js — Usage Atlas 的 Canvas 绘制原语。
 *
 * 这里只放「拿到 ctx 与布局数字后画什么」的纯函数：不读 React、不读
 * 全局，便于用假 ctx 在 Node 里断言。每帧的绘制量与可见列数线性，
 * 但不再创建/核对任何 DOM 节点。
 */

import { atlasLaneBand } from "./atlas-lanes.js";
import { stepCumulativeSeries } from "./atlas-model.js";

let atlasCanvasProbe = null;

/** 浏览器里是否有可用的 2D canvas（惰性判断一次；node 冒烟桩走旧 DOM）。 */
export function atlasCanvasSupported() {
    if (atlasCanvasProbe !== null) return atlasCanvasProbe;
    try {
        if (typeof document === "undefined" || typeof document.createElement !== "function") { atlasCanvasProbe = false; return false; }
        const c = document.createElement("canvas");
        atlasCanvasProbe = typeof c.getContext === "function" && c.getContext("2d") !== null;
    } catch { atlasCanvasProbe = false; }
    return atlasCanvasProbe;
}

const ATLAS_STEP_COLOR_VARS = {
    primary: "var(--dsw-alias-state-business-primary)",
    cacheRead: "var(--dsw-alias-state-business-tertiary)",
    cacheWrite: "var(--dsw-alias-color-warning, #e0a34e)",
    input: "var(--dsw-alias-state-business-primary)",
    output: "var(--dsw-alias-state-success-primary)",
    border: "var(--dsw-alias-border-l2)",
    cumulative: "var(--dsw-alias-label-tertiary, #8b93a1)",
};
const ATLAS_STEP_COLOR_FALLBACK = {
    primary: "#4d6bfe", cacheRead: "#6b9bff", cacheWrite: "#e0a34e",
    input: "#4d6bfe", output: "#2eaf6d", border: "#c8ccd4", cumulative: "#8b93a1",
};

/**
 * 从真实 CSS 变量解析出 Canvas 可用的颜色（探针随挂随拆，每次主题变化
 * 只解析一次）。`root` 是任意在 DOM 里的元素。
 */
export function resolveAtlasStepColors(root) {
    const out = { ...ATLAS_STEP_COLOR_FALLBACK };
    if (root === null || root === undefined || typeof document === "undefined" || typeof getComputedStyle !== "function") return out;
    let probe = null;
    try {
        probe = document.createElement("span");
        probe.style.cssText = "position:absolute;left:-9999px;top:0;width:0;height:0;visibility:hidden;pointer-events:none";
        root.appendChild(probe);
        for (const key of Object.keys(ATLAS_STEP_COLOR_VARS)) {
            probe.style.backgroundColor = "";
            probe.style.backgroundColor = ATLAS_STEP_COLOR_VARS[key];
            const c = getComputedStyle(probe).backgroundColor;
            if (typeof c === "string" && c !== "" && c !== "rgba(0, 0, 0, 0)") out[key] = c;
        }
    } catch { /* keep fallbacks */ }
    try { if (probe !== null && probe.parentNode !== null) probe.parentNode.removeChild(probe); } catch { /* ignore */ }
    return out;
}

/** 取可见步的索引半开区间 [first,last+1)，与旧 DOM 的 slice 完全一致。 */
export function atlasStepRange(win, n) {
    const first = Math.max(0, Math.floor(win.from) - 1);
    const last = Math.min(n - 1, Math.ceil(win.to) - 2);
    return { first, count: Math.max(0, last - first + 1) };
}

/** 画一列单值的竖柱（耗时轨）；没有值时空心虚线（不造假）。 */
function drawAtlasDurColumn(ctx, x, barW, baseY, height, value, max, color, border) {
    if (value === null || value === undefined || value <= 0 || max <= 0) {
        ctx.save();
        ctx.strokeStyle = border;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(x + 0.5, baseY - 1.5);
        ctx.lineTo(x + Math.max(1, barW) - 0.5, baseY - 1.5);
        ctx.stroke();
        ctx.restore();
        return;
    }
    const h = Math.max(2, (value / max) * height);
    ctx.fillStyle = color;
    ctx.fillRect(x, baseY - h, barW, h);
}

/** 画一列按 token 比例堆叠的色段：底→顶 output、input、cacheWrite、cacheRead。 */
function drawAtlasTokenColumn(ctx, x, barW, baseY, height, st, max, colors, border) {
    const total = st.input + st.output + st.cacheRead + st.cacheWrite;
    if (total <= 0 || max <= 0) {
        ctx.save();
        ctx.strokeStyle = border;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(x + 0.5, baseY - 1.5);
        ctx.lineTo(x + Math.max(1, barW) - 0.5, baseY - 1.5);
        ctx.stroke();
        ctx.restore();
        return;
    }
    const h = Math.max(2, (total / max) * height);
    let bottom = baseY;
    for (const key of ["output", "input", "cacheWrite", "cacheRead"]) {
        const v = st[key];
        if (!(v > 0)) continue;
        const segH = (v / total) * h;
        ctx.fillStyle = colors[key];
        ctx.fillRect(x, bottom - segH, barW, segH);
        bottom -= segH;
    }
}

/**
 * 画 Step 分布图的柱区（耗时轨 + Token 轨）。布局数值来自调用方从真实
 * DOM 量到的像素：x0/width 是柱区；durTop/durH 与 tokTop/tokH 是两轨。
 * 底色/高亮也在这里画，保证与旧 DOM 版同序：高亮垫底、柱在上。
 */
export function drawStepAtlas(ctx, layout) {
    const { model, win, lastSpotStep = null, colors, x0, width, durTop, durH, tokTop, tokH } = layout;
    if (model === null || model === undefined) return;
    const n = model.n;
    const { first, count } = atlasStepRange(win, n);
    if (count <= 0 || !(width > 0)) return;
    const colW = width / count;
    const barW = Math.min(44, Math.max(1, colW * 0.62));
    let visDurMax = 0;
    let visTokMax = 0;
    for (let i = first; i < first + count && i < n; i += 1) {
        const st = model.steps[i];
        if (st.dur !== null && st.dur > visDurMax) visDurMax = st.dur;
        const t = st.input + st.output + st.cacheRead + st.cacheWrite;
        if (t > visTokMax) visTokMax = t;
    }
    // 可选的「按步累计 Token」低饱和背景折线：只在 Token 轨内、所有柱
    // 之前画，无刻度无文字无命中。调用方走 opt-in，旧测试/旧调用不变。
    if (layout.showCumulative === true) {
        const series = stepCumulativeSeries(model, first, count);
        if (series !== null) {
            ctx.save();
            ctx.globalAlpha = 0.42;
            ctx.strokeStyle = colors.cumulative ?? colors.border;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x0, tokTop + tokH);
            for (let j = 0; j < series.values.length; j += 1) {
                ctx.lineTo(x0 + (j + 1) * colW, tokTop + tokH - series.values[j] * tokH);
            }
            ctx.stroke();
            ctx.restore();
        }
    }
    for (let i = first; i < first + count && i < n; i += 1) {
        const st = model.steps[i];
        const x = x0 + (i - first) * colW + (colW - barW) / 2;
        // 高亮垫底（旧 .dp_uvMixColOn 的样子：主色 10% 底 + 45% 1px 内描边）。
        if (lastSpotStep !== null && st.step === lastSpotStep) {
            ctx.save();
            ctx.globalAlpha = 0.10;
            ctx.fillStyle = colors.primary;
            ctx.fillRect(x0 + (i - first) * colW + 0.5, durTop, Math.max(1, colW - 1), durH);
            ctx.fillRect(x0 + (i - first) * colW + 0.5, tokTop, Math.max(1, colW - 1), tokH);
            ctx.globalAlpha = 0.45;
            ctx.strokeStyle = colors.primary;
            ctx.lineWidth = 1;
            ctx.strokeRect(x0 + (i - first) * colW + 0.5, durTop + 0.5, Math.max(1, colW - 1), durH - 1);
            ctx.strokeRect(x0 + (i - first) * colW + 0.5, tokTop + 0.5, Math.max(1, colW - 1), tokH - 1);
            ctx.restore();
        }
        drawAtlasDurColumn(ctx, x, barW, durTop + durH, durH, st.dur, visDurMax, colors.primary, colors.border);
        drawAtlasTokenColumn(ctx, x, barW, tokTop + tokH, tokH, st, visTokMax, colors, colors.border);
    }
}

const ATLAS_CURVE_COLOR_VARS = {
    primary: "var(--dsw-alias-state-business-primary)",
    turn: "var(--dsw-alias-bg-layer-2)",
    danger: "var(--dsw-alias-color-danger, #e5484d)",
    laneLine: "var(--dsw-alias-border-l2)",
    laneText: "var(--dsw-alias-label-tertiary)",
};
const ATLAS_CURVE_COLOR_FALLBACK = {
    primary: "#4d6bfe", turn: "#f3f5fa", danger: "#e5484d",
    laneLine: "#c8ccd4", laneText: "#7a8190",
};

/**
 * 曲线绘图区的骨架几何（按 width/height 归一化）。Canvas 骨架与 SVG
 * fallback 骨架共用同一组常量，保证两套渲染的视觉语言一致；它们只描述
 * 「图表结构」，不携带任何真实数值、文字或可交互命中。
 */
export const CURVE_SKELETON_GRID_FRACTIONS = Object.freeze([0.04, 0.28, 0.52, 0.76, 0.96]);
export const CURVE_SKELETON_TURN_BANDS = Object.freeze([
    Object.freeze([0.035, 0.075]),
    Object.freeze([0.145, 0.055]),
    Object.freeze([0.235, 0.095]),
    Object.freeze([0.375, 0.05]),
    Object.freeze([0.465, 0.085]),
    Object.freeze([0.595, 0.06]),
    Object.freeze([0.70, 0.10]),
    Object.freeze([0.845, 0.07]),
]);
export const CURVE_SKELETON_REF_FRACTIONS = Object.freeze([0.12, 0.31, 0.5, 0.69, 0.88]);

/** 主折线与占位直线共用的描边度量（strokeScale / lineWidth / 半线宽内缩）。 */
function atlasCurveStrokeMetrics(width, height) {
    const strokeScale = Math.min(width / 1000, height / 120);
    const lineWidth = Math.max(1, 2 * strokeScale);
    return { strokeScale, lineWidth, inset: lineWidth / 2 };
}

/**
 * 占位对角线（左下 → 右上，两端各内缩半个线宽）在任意 x 处的 y。
 * 与 drawCurvePlaceholder 使用同一内缩公式，供 morph 第 0 帧落在同一条线上。
 */
export function atlasPlaceholderDiagonalY(px, width, height, lineWidth) {
    const inset = lineWidth / 2;
    const x0 = inset;
    const x1 = width - inset;
    const y0 = height - inset;
    const y1 = inset;
    if (!(x1 > x0)) return height / 2;
    return y0 + ((px - x0) / (x1 - x0)) * (y1 - y0);
}

/**
 * 把主折线的目标顶点向 pending 对角线做线性变形（纯函数，不改入参）。
 * progress：0 = 同 x 处落在占位对角线上；1 = 原样返回目标顶点；
 * 中间值 = 同一组 x 坐标上 y 的线性插值。非法/缺省进度按 1 处理。
 */
export function applyAtlasCurveMorph(points, { width, height, lineWidth, progress = 1 }) {
    const p = typeof progress === "number" && Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 1;
    if (p >= 1 || !Array.isArray(points)) return points;
    return points.map((pt) => {
        const diagY = atlasPlaceholderDiagonalY(pt.x, width, height, lineWidth);
        return { x: pt.x, y: diagY + (pt.y - diagY) * p };
    });
}

/**
 * pending 时曲线绘图区的完整背景骨架：回合带占位、横向网格/基线/顶部
 * 参考线、竖向虚线刻度参考线。只画结构，不带文字/数值/tooltip；主题色
 * 来自已解析的 colors（中性 laneLine，低 globalAlpha 保证亮暗都可见）。
 * 先清屏再画，因此调用方随后应以 `clear: false` 调 drawCurvePlaceholder，
 * 让同一帧只清一次、且骨架不会被第二次清屏抹掉。
 */
export function drawCurveSkeleton(ctx, cfg) {
    const { width, height, colors } = cfg ?? {};
    if (!(width > 0) || !(height > 0)) return;
    const neutral = colors?.laneLine ?? ATLAS_CURVE_COLOR_FALLBACK.laneLine;
    const scale = Math.min(width / 1000, height / 120);
    ctx.save();
    ctx.clearRect(0, 0, width, height);
    // 1) 回合带占位：宽度/位置有节奏变化、交替低透明度，不带文字。
    ctx.fillStyle = neutral;
    for (let i = 0; i < CURVE_SKELETON_TURN_BANDS.length; i += 1) {
        const [left, bandWidth] = CURVE_SKELETON_TURN_BANDS[i];
        ctx.globalAlpha = i % 2 === 0 ? 0.10 : 0.065;
        ctx.fillRect(left * width, 0, bandWidth * width, height);
    }
    // 2) 横向网格 + 顶部参考线 + 底部基线（5 条，低对比）。
    ctx.strokeStyle = neutral;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    for (let i = 0; i < CURVE_SKELETON_GRID_FRACTIONS.length; i += 1) {
        const gy = CURVE_SKELETON_GRID_FRACTIONS[i] * height;
        ctx.globalAlpha = i === 0 ? 0.42 : i === CURVE_SKELETON_GRID_FRACTIONS.length - 1 ? 0.52 : 0.24;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
        ctx.stroke();
    }
    // 3) 竖向虚线刻度参考线。
    const dash = Math.max(2, 3 * scale);
    ctx.setLineDash([dash, dash]);
    ctx.globalAlpha = 0.32;
    for (let i = 0; i < CURVE_SKELETON_REF_FRACTIONS.length; i += 1) {
        const gx = CURVE_SKELETON_REF_FRACTIONS[i] * width;
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, height);
        ctx.stroke();
    }
    ctx.restore();
}

/** 曲线的主题色（同样只解析一次，由组件按主题缓存）。 */
export function resolveAtlasCurveColors(root) {
    const out = { ...ATLAS_CURVE_COLOR_FALLBACK };
    if (root === null || root === undefined || typeof document === "undefined" || typeof getComputedStyle !== "function") return out;
    let probe = null;
    try {
        probe = document.createElement("span");
        probe.style.cssText = "position:absolute;left:-9999px;top:0;width:0;height:0;visibility:hidden;pointer-events:none";
        root.appendChild(probe);
        for (const key of Object.keys(ATLAS_CURVE_COLOR_VARS)) {
            probe.style.backgroundColor = "";
            probe.style.backgroundColor = ATLAS_CURVE_COLOR_VARS[key];
            const c = getComputedStyle(probe).backgroundColor;
            if (typeof c === "string" && c !== "" && c !== "rgba(0, 0, 0, 0)") out[key] = c;
        }
    } catch { /* keep fallbacks */ }
    try { if (probe !== null && probe.parentNode !== null) probe.parentNode.removeChild(probe); } catch { /* ignore */ }
    return out;
}

/**
 * 画整张回合曲线（背景回合带、边界虚线、折线、断点、选区带、锚点线）。
 * 输入与旧 SVG 渲染同源：cum 是 {t,y} 的升序数组，view 是当前时间窗，
 * idleMap 是空档压缩映射；x/y 用 CSS 像素直接算，不再生成 SVG 字符串。
 * 可选 curveMorph（0..1，默认 1）只改变累计主线路径：0 落在 pending
 * 占位对角线上，1 精确复用真实目标顶点，中间值在同一组 x 上线性插值。
 */
export function drawCurveAtlas(ctx, cfg) {
    const { width, height, cum, view, fullYMax, minT, maxT, idleMap = null, turns = [], breaks = [], hoverTurn = null, hoverBreak = null, highlightTurn = null, selFrom = null, selTo = null, anchorT = null, colors, lanes = null, laneMix = 0, curveMorph = 1 } = cfg;
    if (!(width > 0) || !(height > 0) || !Array.isArray(cum) || cum.length === 0) return;
    const uOf = (tt) => (idleMap === null ? tt : idleMap.toU(Math.max(minT, Math.min(maxT, tt))));
    const uFrom = uOf(view.from);
    const uTo = uOf(view.to);
    const uSpan = Math.max(1e-9, uTo - uFrom);
    const x = (tt) => ((uOf(tt) - uFrom) / uSpan) * width;
    const lowerBound = (tt) => {
        let lo = 0; let hi = cum.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid].t < tt) lo = mid + 1; else hi = mid; }
        return lo;
    };
    const upperBound = (tt) => {
        let lo = 0; let hi = cum.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid].t <= tt) lo = mid + 1; else hi = mid; }
        return lo;
    };
    const isFull = view.from <= minT + 0.5 && view.to >= maxT - 0.5;
    const before = upperBound(view.from);
    const startY = before > 0 ? cum[before - 1].y : 0;
    const firstVis = lowerBound(view.from);
    const endVis = upperBound(view.to);
    const lastY = endVis > firstVis ? cum[endVis - 1].y : startY;
    let vMinY = startY;
    let vMaxY = startY;
    if (!isFull) {
        vMinY = Math.min(startY, lastY);
        vMaxY = Math.max(startY, lastY);
        for (let i = firstVis; i < endVis; i += 1) {
            const yy = cum[i].y;
            if (yy < vMinY) vMinY = yy;
            if (yy > vMaxY) vMaxY = yy;
        }
    } else vMaxY = fullYMax;
    const vRangeY = Math.max(1, vMaxY - vMinY);
    const y = (v) => height - ((v - vMinY) / vRangeY) * height;
    // 旧 SVG 在 viewBox 1000×120 里被非等比拉伸到 1000×84；描边宽度取
    // 较小轴的比例，Canvas 下才与旧观感接近。
    const strokeScale = Math.min(width / 1000, height / 120);

    ctx.save();
    ctx.clearRect(0, 0, width, height);
    // 1) 可点击的回合带铺 surface 底。
    const laneBandOf = (index) => atlasLaneBand(lanes, index, laneMix, height);
    for (let i = 0; i < turns.length; i += 1) {
        const tr = turns[i];
        if (tr === null || typeof tr !== "object" || !Number.isFinite(tr.start)) continue;
        const x0 = x(tr.start);
        const x1 = x(Number.isFinite(tr.end) ? tr.end : tr.start);
        if (x1 <= 0 || x0 >= width) continue;
        const band = laneBandOf(i);
        ctx.fillStyle = colors.turn;
        ctx.fillRect(Math.max(0, x0), band.top, Math.max(0, Math.min(width, x1) - Math.max(0, x0)), Math.max(0, band.bottom - band.top));
    }
    // 1b) 固定绘图区内部的泳道分隔线与会话标签；只在分道权重里渐显，
    //     不改变画布尺寸或位置。标签字数很短（Main / SubN），直接画在行首。
    if (lanes !== null && lanes !== undefined && lanes.active === true && Array.isArray(lanes.lanes) && lanes.lanes.length > 1 && laneMix > 0.001) {
        const k = lanes.lanes.length;
        const rowH = height / k;
        ctx.save();
        ctx.globalAlpha = Math.min(1, laneMix) * 0.65;
        ctx.strokeStyle = colors.laneLine ?? "rgba(127,127,127,.28)";
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        for (let row = 1; row < k; row += 1) {
            const gy = row * rowH;
            ctx.beginPath();
            ctx.moveTo(0, gy);
            ctx.lineTo(width, gy);
            ctx.stroke();
        }
        ctx.restore();
        const labelAlpha = Math.max(0, Math.min(1, (laneMix - 0.35) / 0.65));
        if (labelAlpha > 0.01 && typeof ctx.fillText === "function") {
            ctx.save();
            ctx.globalAlpha = labelAlpha;
            ctx.fillStyle = colors.laneText ?? colors.primary;
            ctx.font = "500 10px ui-sans-serif, system-ui, sans-serif";
            ctx.textBaseline = "middle";
            for (let row = 0; row < k; row += 1) {
                const label = String(lanes.lanes[row]?.label ?? "");
                if (label !== "") ctx.fillText(label, 6, row * rowH + Math.min(rowH / 2, 12));
            }
            ctx.restore();
        }
    }
    // 2) 高亮回合的细虚线框。
    if (Number.isFinite(highlightTurn)) {
        const tr = turns[highlightTurn - 1];
        if (tr !== undefined && Number.isFinite(tr.start)) {
            const band = laneBandOf(highlightTurn - 1);
            ctx.save();
            ctx.globalAlpha = 0.5;
            ctx.strokeStyle = colors.primary;
            ctx.lineWidth = Math.max(0.5, strokeScale);
            ctx.setLineDash([2 * strokeScale, 3 * strokeScale]);
            ctx.strokeRect(x(tr.start) + 0.5, band.top + 0.5, Math.max(0, x(tr.end ?? tr.start) - x(tr.start)) - 1, Math.max(0.5, band.bottom - band.top - 1));
            ctx.restore();
        }
    }
    // 3) 回合起止边界虚线（右边界与下一回合起点重合时不重复画）。
    ctx.save();
    ctx.strokeStyle = "rgba(127,127,127,.5)";
    ctx.lineWidth = Math.max(0.5, strokeScale);
    ctx.setLineDash([3 * strokeScale, 3 * strokeScale]);
    for (let i = 0; i < turns.length; i += 1) {
        const tr = turns[i];
        if (tr === null || typeof tr !== "object" || !Number.isFinite(tr.start)) continue;
        const band = laneBandOf(i);
        const x0 = x(tr.start);
        if (x0 >= 0 && x0 <= width) {
            ctx.beginPath(); ctx.moveTo(x0, band.top); ctx.lineTo(x0, band.bottom); ctx.stroke();
        }
        if (Number.isFinite(tr.end)) {
            const endX = x(tr.end);
            const nextStartX = turns[i + 1] !== undefined && Number.isFinite(turns[i + 1].start) ? x(turns[i + 1].start) : null;
            const nextSameLane = lanes === null || lanes === undefined || lanes.active !== true || !Array.isArray(lanes.rows) || lanes.rows[i + 1] === lanes.rows[i];
            if (!(nextSameLane && nextStartX !== null && Math.abs(endX - nextStartX) <= 0.5) && endX >= 0 && endX <= width) {
                ctx.beginPath(); ctx.moveTo(endX, band.top); ctx.lineTo(endX, band.bottom); ctx.stroke();
            }
        }
    }
    ctx.restore();
    // 4) 悬停整带的浅色底。
    if (hoverTurn !== null && turns[hoverTurn] !== undefined && Number.isFinite(turns[hoverTurn].start)) {
        const tr = turns[hoverTurn];
        const x0 = x(tr.start);
        const x1 = x(tr.end ?? tr.start);
        const band = laneBandOf(hoverTurn);
        ctx.save();
        ctx.globalAlpha = 0.15;
        ctx.fillStyle = colors.primary;
        ctx.fillRect(Math.max(0, x0), band.top, Math.max(0, Math.min(width, x1) - Math.max(0, x0)), Math.max(0, band.bottom - band.top));
        ctx.restore();
    }
    // 5) 累计折线（只画当前视窗内的点）。可选 curveMorph（0..1，默认 1）：
    //    只改变主折线的路径——0 为与 pending 占位线同一条左下→右上对角线，
    //    (0,1) 在同一组 x 上把每个顶点的 y 从对角线线性插值到真实目标，
    //    1 原样使用真实目标顶点（默认路径与旧实现逐顶点一致）。
    const mainLineWidth = Math.max(1, 2 * strokeScale);
    const morph = typeof curveMorph === "number" && Number.isFinite(curveMorph) ? Math.min(1, Math.max(0, curveMorph)) : 1;
    ctx.save();
    ctx.beginPath();
    if (morph >= 1) {
        // 默认/完成帧：零额外分配，逐点与旧实现完全一致。
        ctx.moveTo(x(view.from), y(startY));
        for (let i = firstVis; i < endVis; i += 1) ctx.lineTo(x(cum[i].t), y(cum[i].y));
        ctx.lineTo(x(view.to), y(lastY));
    } else {
        const targetPoints = [{ x: x(view.from), y: y(startY) }];
        for (let i = firstVis; i < endVis; i += 1) targetPoints.push({ x: x(cum[i].t), y: y(cum[i].y) });
        targetPoints.push({ x: x(view.to), y: y(lastY) });
        const mainPoints = applyAtlasCurveMorph(targetPoints, { width, height, lineWidth: mainLineWidth, progress: morph });
        ctx.moveTo(mainPoints[0].x, mainPoints[0].y);
        for (let i = 1; i < mainPoints.length; i += 1) ctx.lineTo(mainPoints[i].x, mainPoints[i].y);
    }
    ctx.strokeStyle = colors.primary;
    ctx.lineWidth = mainLineWidth;
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();
    // 6) 断点线。
    for (let i = 0; i < breaks.length; i += 1) {
        const by = breaks[i];
        if (!Number.isFinite(by)) continue;
        const bx = x(by);
        if (bx < 0 || bx > width) continue;
        const hot = hoverBreak === by;
        ctx.save();
        ctx.strokeStyle = colors.danger;
        ctx.lineWidth = Math.max(1, (hot ? 3 : 2) * strokeScale);
        ctx.globalAlpha = hot ? 1 : 0.85;
        ctx.beginPath(); ctx.moveTo(bx, 0); ctx.lineTo(bx, height); ctx.stroke();
        ctx.restore();
    }
    // 7) 拖选放大时的选区带。
    if (selFrom !== null && selTo !== null && Number.isFinite(selFrom) && Number.isFinite(selTo)) {
        ctx.save();
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = colors.primary;
        const sx0 = x(selFrom);
        const sx1 = x(selTo);
        ctx.fillRect(sx0, 0, Math.max(1, sx1 - sx0), height);
        ctx.restore();
    }
    // 8) 滚轮锚点线。
    if (anchorT !== null && Number.isFinite(anchorT)) {
        ctx.save();
        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = colors.primary;
        ctx.lineWidth = Math.max(0.5, strokeScale);
        const ax = x(anchorT);
        ctx.beginPath(); ctx.moveTo(ax, 0); ctx.lineTo(ax, height); ctx.stroke();
        ctx.restore();
    }
}

/**
 * 数据尚未到达时的占位曲线：在真实图表 surface 上画一条左下 → 右上的
 * 直线。只画这根线——没有回合带、断点、选区、锚点或任何数据标签；
 * 颜色 / 线宽 / 线连接风格与 drawCurveAtlas 的累计折线一致。调用方在
 * 数据到达后用同一个 ctx（同一张 canvas）调用 drawCurveAtlas 原地重绘，
 * 不需要卸载或替换 surface。默认（clear:true）先清屏再画线；与
 * drawCurveSkeleton 同帧组合时传 clear:false（骨架负责那唯一一次清屏）。
 */
export function drawCurvePlaceholder(ctx, cfg) {
    const { width, height, colors, clear = true } = cfg;
    if (!(width > 0) || !(height > 0)) return;
    // 与 drawCurveAtlas 的描边换算保持一致（旧 SVG 在 1000×120 的
    // viewBox 里被非等比拉伸，描边取较小轴的比例）。
    const { lineWidth, inset } = atlasCurveStrokeMetrics(width, height);
    // 左右与上下端点都内缩半个线宽，保证描边在四角都不被 surface 裁切。
    ctx.save();
    // 单独调用（默认）时先清屏；与 drawCurveSkeleton 同帧组合时传
    // clear:false，由骨架清屏一次，避免把已经画好的骨架抹掉。
    if (clear !== false) ctx.clearRect(0, 0, width, height);
    ctx.beginPath();
    ctx.moveTo(inset, height - inset);
    ctx.lineTo(width - inset, inset);
    ctx.strokeStyle = colors?.primary ?? ATLAS_CURVE_COLOR_FALLBACK.primary;
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    ctx.stroke();
    ctx.restore();
}

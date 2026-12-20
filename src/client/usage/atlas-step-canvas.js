import { useEffect, useRef, useState, jsx } from "../react.js";
import { resolveAtlasStepColors, drawStepAtlas } from "./atlas-draw.js";

/**
 * usage/atlas-step-canvas.js — Step 分布图的 Canvas 绘制层。
 *
 * 画布只负责「密集的柱」：耗时柱、Token 堆叠柱、选中高亮。轨道名、坐标
 * 标签、图例、脚注、toast/说明仍是原 DOM；透明的 .dp_uvMixCol 继续作为
 * 命中/原生 title 的载体，所以鼠标语言与观感不变。
 *
 * 画布绝对定位在 .dp_uvMixZoom 里（z-index:0），轨道 DOM 在上层
 * （z-index:1）；每帧绘制只读模型里的 Float64/归一化数组，按需写
 * canvas backing store（DPR 变化/首次时）。
 */
export function AtlasStepCanvas({ model, win, lastSpotStep = null, showCumulative = false, onAtlasError = null }) {
    const canvasRef = useRef(null);
    const colorsRef = useRef(null);
    const themeRef = useRef(null);
    const [redrawTick, setRedrawTick] = useState(0);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (canvas === null || typeof canvas.getContext !== "function") return;
        const ctx = canvas.getContext("2d");
        if (ctx === null) return;
        try {
        const parent = canvas.parentElement;
        if (parent === null) return;
        const durEl = parent.querySelector(".dp_uvMixBarsDur");
        const tokEl = parent.querySelector(".dp_uvMixBarsTok");
        if (durEl === null || tokEl === null) return;
        const cr = canvas.getBoundingClientRect();
        const dr = durEl.getBoundingClientRect();
        const tr = tokEl.getBoundingClientRect();
        if (!(cr.width > 0) || !(cr.height > 0) || !(dr.width > 0)) return;
        const dpr = Math.min(2, Math.max(1, (typeof devicePixelRatio === "number" && devicePixelRatio) || 1));
        const pw = Math.max(1, Math.round(cr.width * dpr));
        const ph = Math.max(1, Math.round(cr.height * dpr));
        if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cr.width, cr.height);
        const themeEl = typeof canvas.closest === "function" ? canvas.closest("[data-dp-theme]") : null;
        const theme = themeEl === null ? "" : String(themeEl.getAttribute("data-dp-theme") ?? "");
        if (colorsRef.current === null || themeRef.current !== theme) {
            colorsRef.current = resolveAtlasStepColors(parent);
            themeRef.current = theme;
        }
        drawStepAtlas(ctx, {
            model, win, lastSpotStep, colors: colorsRef.current, showCumulative,
            x0: dr.left - cr.left, width: dr.width,
            durTop: dr.top - cr.top, durH: dr.height,
            tokTop: tr.top - cr.top, tokH: tr.height,
        });
        } catch {
            // 任何绘制异常都交回给父层切回旧 DOM 柱（不让空白图表留在页上）。
            if (typeof onAtlasError === "function") onAtlasError();
        }
    });

    useEffect(() => {
        let ro = null;
        const bump = () => setRedrawTick((v) => v + 1);
        try {
            if (typeof ResizeObserver === "function") {
                ro = new ResizeObserver(bump);
                if (canvasRef.current?.parentElement) ro.observe(canvasRef.current.parentElement);
            } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
                window.addEventListener("resize", bump);
            }
        } catch { /* no observable layout */ }
        return () => {
            try { ro?.disconnect(); } catch { /* ignore */ }
            try { if (ro === null && typeof window !== "undefined") window.removeEventListener("resize", bump); } catch { /* ignore */ }
        };
    }, []);

    // redrawTick 不参与绘制参数，只在尺寸变化后强制触发上面的 effect。
    void redrawTick;
    return jsx("canvas", { ref: canvasRef, className: "dp_uvAtlasStepCanvas", "aria-hidden": true });
}

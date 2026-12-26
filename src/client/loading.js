import { useEffect, useRef, useState, jsx, jsxs } from "./react.js";
import { PulseProgress, progressText } from "./pulse-progress.js";

/**
 * 共享加载语言：延迟出现 + 最短停留的门控，以及中性的静态骨架原语。
 * 这里只提供「怎么表现加载」的积木；何时选内容骨架/行内占位/状态文字
 * 由各表面按语义决定。样式在 css.js 的 loadingCss 里，静态无循环动效。
 */

export const LOADING_DELAY_MS = 150;
export const LOADING_MIN_VISIBLE_MS = 250;

/** 非法值（负数、NaN、非数字）按 0；undefined 用默认常量。 */
function loadingMs(value, fallback) {
	if (value === undefined) return fallback;
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 把「逻辑上现在要加载」变成「现在是否把加载表现放上屏幕」。
 *
 * - active 从 false→true：先等 delay（期间撤下则不出现）。
 * - 一旦出现（visible=true）：即使 active 变 false 也至少显示 minVisible
 *   毫秒（从第一次出现算起）；active 在停留期重新变 true 保持连续显示。
 * - 两种调用方式：
 *   1) 还没有数据的内容骨架/行内占位：可见后调用方要按返回的 visible
 *      **继续 hold 住内容替换**，等它变 false 才切真实内容，否则最短停留
 *      没意义（数据在停留期到达时不能提前露出内容）。
 *   2) 已有旧内容的刷新提示：传 `minVisible: 0`；active 变 false 后（延迟
 *      已过）立即撤下，旧内容全程保留，不回骨架。
 *
 * cleanup 清掉 timer；StrictMode 的 effect 重放只会重建同一个 timer。
 */
export function useLoadingFrame(active, options = {}) {
	const opts = options !== null && typeof options === "object" ? options : {};
	const delayMs = loadingMs(opts.delay, LOADING_DELAY_MS);
	const minMs = loadingMs(opts.minVisible, LOADING_MIN_VISIBLE_MS);
	const [visible, setVisible] = useState(false);
	const shownAtRef = useRef(null);
	const timerRef = useRef(null);

	useEffect(() => {
		const clearTimer = () => {
			if (timerRef.current !== null) {
				clearTimeout(timerRef.current);
				timerRef.current = null;
			}
		};
		clearTimer();
		if (active) {
			// 已经在屏幕上：保持连续显示，并取消可能挂着的隐藏 timer。
			if (shownAtRef.current !== null) return undefined;
			timerRef.current = setTimeout(() => {
				timerRef.current = null;
				shownAtRef.current = Date.now();
				setVisible(true);
			}, delayMs);
			return clearTimer;
		}
		if (shownAtRef.current === null) return undefined;
		const remaining = minMs - (Date.now() - shownAtRef.current);
		if (remaining <= 0) {
			shownAtRef.current = null;
			setVisible(false);
			return undefined;
		}
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			shownAtRef.current = null;
			setVisible(false);
		}, remaining);
		return clearTimer;
	}, [active, delayMs, minMs]);

	return visible;
}

/** 静态几何块（卡片/图块/条形占位）。纯装饰，永远对辅助技术隐藏。 */
export function SkeletonBlock({ className = "", ...rest }) {
	return jsx("div", { ...rest, className: `dp_skBlock${className ? ` ${className}` : ""}`, "aria-hidden": "true" });
}

/** 静态文本线（标题/标签行占位）。 */
export function SkeletonLine({ className = "", ...rest }) {
	return jsx("span", { ...rest, className: `dp_skLine${className ? ` ${className}` : ""}`, "aria-hidden": "true" });
}

/** 静态圆形块（头像/圆环/图例点占位）。 */
export function SkeletonCircle({ className = "", ...rest }) {
	return jsx("span", { ...rest, className: `dp_skCircle${className ? ` ${className}` : ""}`, "aria-hidden": "true" });
}

/** 小槽位行内占位；具体宽高由域里的额外 class 决定。 */
export function InlinePending({ className = "", ...rest }) {
	return jsx("span", { ...rest, className: `dp_skInline${className ? ` ${className}` : ""}`, "aria-hidden": "true" });
}

/**
 * 统一加载状态行：一个主状态 label，可选一句真实 detail 与进度条。
 * progress 交给 PulseProgress：只有协议给了总量才算确定进度。label 可以是
 * 字符串或已翻译节点；未传 label 时退回 progress 的真实阶段文案/通用加载
 * 文案。detail 仅在与主状态不同的时候显示，不重复播报同一句话。
 */
export function LoadingStatus({ t = null, label = null, detail = null, progress = null, compact = false, className = "" }) {
	const hasProgress = progress !== null && progress !== undefined;
	const tFn = typeof t === "function" ? t : null;
	const derived = hasProgress ? progressText(progress, tFn, "") : "";
	const fallback = tFn !== null ? tFn("loading") : "";
	const text = label !== null && label !== undefined && label !== "" ? label : (derived !== "" ? derived : fallback);
	const explicitDetail = detail !== null && detail !== undefined && detail !== "" ? detail : null;
	const proposedDetail = explicitDetail !== null ? explicitDetail : derived;
	const extraDetail = proposedDetail !== "" && proposedDetail !== text ? proposedDetail : null;
	const barLabel = typeof text === "string" && text !== "" ? text : null;
	const nodes = [];
	if (text !== "" && text !== null && text !== undefined) {
		nodes.push(jsx("span", { key: "label", className: "dp_loadStatusLabel", children: text }));
	}
	if (hasProgress) {
		nodes.push(jsx(PulseProgress, { progress, t: tFn, compact, label: barLabel }, "progress"));
	}
	if (extraDetail !== null) {
		nodes.push(jsx("span", { key: "detail", className: "dp_loadStatusDetail", children: extraDetail }));
	}
	return jsxs("div", {
		className: `dp_loadStatus${compact ? " dp_loadStatusCompact" : ""}${className ? ` ${className}` : ""}`,
		role: "status",
		children: nodes,
	});
}

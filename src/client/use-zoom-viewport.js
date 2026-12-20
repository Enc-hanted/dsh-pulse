import { useState, useEffect, useRef } from "./react.js";

/**
 * use-zoom-viewport.js — the shared chase-zoom viewport engine behind the
 * session curve (CurveCanvas) and the Step 分布图 (UsageStepMix).
 *
 * 追踪模型：wheel/选区/联动只更新「目标视窗」（同一锚点语义下连续滚动
 * 不重启动画），显示值由一条 rAF 循环向当前目标 ease-out 追——一帧内目
 * 标又变了就续跑，落定才 settle 一次。`prefers-reduced-motion` 或
 * `requestAnimationFrame` 不可用时立即落窗并触发 settle（Step 图的
 * node 测试语义依赖这一点）。回合身份（turnId）切换时视窗立即落回
 * fullWin、待执行的 rAF 被取消。常量（180ms ease / 滚轮 0.002 增益 /
 * 600 delta 上限 / 5px 拖选阈值）与 easeOutCubic 只在这里出现一次。
 *
 * 命中 / 渲染差异（曲线的 gap 压缩与锚点标签、Step 图的步号坐标与缩略
 * 条）留在各自组件里：组件以 `clamp` / `anchorZoom` 纯闭包注入自己的
 * 窗口数学，引擎只做「目标累计 + 追 + settle」。
 */

export const ZOOM_EASE_MS = 180;
export const WHEEL_LOG = 0.002;
export const WHEEL_DELTA_CAP = 600;
export const DRAG_START_PX = 5;
const easeOutCubic = (u) => 1 - (1 - u) ** 3;

const sameWin = (a, b) => a.from === b.from && a.to === b.to;

/** 一个 wheel 事件的公共读数：指针像素比 + 指数缩放因子。deltaMode 1/2
 *  （行/页）折算成像素；delta 为 0 或非有限数时返回 null（不缩放）。 */
export function readWheel(e, rect) {
	const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? rect.height : 1;
	const delta = Math.max(-WHEEL_DELTA_CAP, Math.min(WHEEL_DELTA_CAP, e.deltaY * unit));
	if (delta === 0 || !Number.isFinite(delta)) return null;
	const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
	return { ratio, factor: Math.exp(delta * WHEEL_LOG) };
}

/**
 * @param {{
 *   fullWin: {from: number, to: number},
 *   initialWin?: {from: number, to: number},
 *   clamp?: (from: number, to: number) => {from: number, to: number},
 *   anchorZoom?: null | ((from: number, to: number, ratio: number, factor: number) => {from: number, to: number}),
 *   onSettle?: null | ((win: {from: number, to: number}, meta: {cause: "user"|"sync"}) => void),
 *   turnId?: any,
 * }} opts
 * @returns {{
 *   view: {from: number, to: number},
 *   viewRef: {current: {from: number, to: number}},
 *   targetRef: {current: {from: number, to: number}},
 *   animateTo: (win: {from: number, to: number}, cause?: "user"|"sync") => void,
 *   applyNow: (win: {from: number, to: number}) => void,
 *   zoomAt: (ratio: number, factor: number, cause?: "user"|"sync") => void,
 *   wheelAt: (e: any, rect: {left: number, top: number, width: number, height: number}) => void,
 *   bindWheel: (el: {addEventListener: Function, removeEventListener: Function, getBoundingClientRect: Function}) => () => void,
 *   cancel: () => void,
 * }}
 */
export function useZoomViewport({ fullWin, initialWin = fullWin, clamp = (from, to) => ({ from, to }), anchorZoom = null, onSettle = null, turnId = null }) {
	// 窗口带回合身份：回合切换（含步数相同的两个回合）在 render 里立即
	// 落到 fullWin——不闪上一段视窗，effect 只做收尾（取消动画 + 提交）。
	const [state, setState] = useState(() => ({ id: turnId, win: clamp(initialWin.from, initialWin.to) }));
	const view = state.id === turnId ? state.win : clamp(fullWin.from, fullWin.to);
	// Refs mirror the display view so a burst of wheel events always reads
	// the CURRENT rendered frame; handlers bound once read callbacks through
	// the latest-ref below (no stale closures, no listener rebinding).
	const viewRef = useRef(view);
	viewRef.current = view;
	const targetRef = useRef(view);
	// Latest-ref mirror: bindWheel/zoomAt/animateTo may be captured by an
	// effect bound many renders ago — they must call THIS render's math.
	const liveRef = useRef({});
	liveRef.current = { clamp, anchorZoom, onSettle, turnId };
	const rafRef = useRef(null);
	/** Why the current chase exists: a wheel/selection gesture ("user") or
	 *  a parent-controlled zoom prop ("sync"). CurveCanvas uses this to keep
	 *  a programmatic full-cover focus from being mistaken for zooming out. */
	const causeRef = useRef("user");

	function stopAnim() {
		if (rafRef.current !== null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
	}
	/** Direct set without animation (thumbnail drag, anchor-label repaint):
	 *  view and target move together, no settle. */
	function applyNow(win) {
		viewRef.current = win;
		targetRef.current = win;
		setState({ id: liveRef.current.turnId, win });
	}
	/** Frame write: the display view moves, the target stays untouched —
	 *  the chase must keep chasing the ACCUMULATED target. */
	function applyView(win) {
		viewRef.current = win;
		setState({ id: liveRef.current.turnId, win });
	}
	function settle(win) {
		const notify = liveRef.current.onSettle;
		if (typeof notify === "function") notify(win, { cause: causeRef.current });
	}
	/** 单一追踪循环：显示值向 targetRef 的当前目标 ease-out 追。wheel 连续
	 *  事件只改目标、不重启时钟；一帧内目标又变了就续跑，落定才 settle。 */
	function chase() {
		if (rafRef.current !== null) return;
		let reduce = false;
		try { reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { reduce = false; }
		if (reduce || typeof requestAnimationFrame !== "function") {
			const target = targetRef.current;
			rafRef.current = null;
			applyView(target);
			settle(target);
			return;
		}
		let t0 = performance.now();
		let from0 = viewRef.current;
		const tick = (now) => {
			const target = targetRef.current;
			const u = Math.min(1, (now - t0) / ZOOM_EASE_MS);
			const k = easeOutCubic(u);
			applyView({
				from: from0.from + (target.from - from0.from) * k,
				to: from0.to + (target.to - from0.to) * k,
			});
			const latest = targetRef.current;
			if (u < 1 || !sameWin(latest, target)) {
				if (u >= 1) { t0 = performance.now(); from0 = viewRef.current; }
				rafRef.current = requestAnimationFrame(tick);
			} else {
				rafRef.current = null;
				applyView(target);
				settle(target);
			}
		};
		rafRef.current = requestAnimationFrame(tick);
	}
	function animateTo(target, cause = "user") {
		const nextWin = liveRef.current.clamp(target.from, target.to);
		targetRef.current = nextWin;
		causeRef.current = cause;
		chase();
	}
	/** Pointer-anchored wheel zoom: the anchor math (gap compression, step
	 *  coordinates) lives in the component's `anchorZoom`; the base is the
	 *  CURRENT TARGET so consecutive wheel events accumulate. */
	function zoomAt(ratio, factor, cause = "user") {
		const zoomFn = liveRef.current.anchorZoom;
		if (typeof zoomFn !== "function") return;
		const curWin = targetRef.current;
		animateTo(zoomFn(curWin.from, curWin.to, ratio, factor), cause);
	}
	/** The shared wheel binding: preventDefault + rect + delta normalization,
	 *  then zoomAt. Returns the detach function. */
	function wheelAt(e, rect) {
		e.preventDefault();
		if (!rect || !(rect.width > 0)) return;
		const wheelHit = readWheel(e, rect);
		if (wheelHit === null) return;
		zoomAt(wheelHit.ratio, wheelHit.factor);
	}
	function bindWheel(el) {
		const onWheel = (e) => wheelAt(e, el.getBoundingClientRect());
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}
	// 回合切换的提交（render 已经先显示 fullWin，这里取消在途动画并收尾）。
	useEffect(() => {
		if (state.id !== turnId) {
			stopAnim();
			const win = liveRef.current.clamp(fullWin.from, fullWin.to);
			targetRef.current = win;
			setState({ id: turnId, win });
		}
	}, [turnId, fullWin, state]);
	// Unmount: the rAF loop must not fire into a torn-down component.
	useEffect(() => () => stopAnim(), []);

	return { view, viewRef, targetRef, animateTo, applyNow, zoomAt, wheelAt, bindWheel, cancel: stopAnim };
}

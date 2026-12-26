import { useState, useEffect, useMemo, useRef, jsx, jsxs } from "./react.js";
import { resolveRates, priceTier, ruleMaps, ruleFor, tierAtMs } from "../view.js";
import { applyEchoedCard } from "./stores/stats.js";
import { fill } from "./i18n.js";
import { fmtTokens } from "./stores/format.js";
import { httpError } from "./stores/endpoints.js";
import { loadPanels, loadSessionDetailSnapshot, loadViewSnapshot, saveSessionDetailSnapshot, saveViewSnapshot } from "./stores/preferences.js";
import { useArchivedSessionIds } from "./stores/sessions-bridge.js";
import { quotaDur } from "./quota.js";
import { Btn, PillBtn, Tag, relativeTimePrim } from "./adapter.js";
import { useZoomViewport, DRAG_START_PX, WHEEL_LOG } from "./use-zoom-viewport.js";
import { PulseProgress } from "./pulse-progress.js";
import { SkeletonLine } from "./loading.js";
import { atlasCanvasSupported, resolveAtlasCurveColors, drawCurveAtlas, drawCurvePlaceholder, drawCurveSkeleton, CURVE_SKELETON_GRID_FRACTIONS, CURVE_SKELETON_TURN_BANDS, CURVE_SKELETON_REF_FRACTIONS } from "./usage/atlas-draw.js";
import { atlasLanePlan, atlasLaneBand, atlasLaneHit, ATLAS_LANE_EMPTY } from "./usage/atlas-lanes.js";
import { BREAK_DUP_PX, breakBoundariesOfTurns, snapBreakTime, isDuplicateBreakTime } from "./usage/break-snap.js";
import { AUX_CALL_FEE, AUX_PRICE_AS, AUX_SHAPE, CURVE_IDLE_MIN_MS, MAX_SESSION_BREAKS, breaksSegments, curveClampWindow, curveGapMap, curveIdleSpans, curvePointerAction, fmtClockMs, fxRateOf, isOfficialProvider, keyMatchesFilter, modelFilterSet, modelKey, moneyCny, monthlySetOf, splitModelKey, usageFamilyOf } from "./../view.js";
import { applyDisplay } from "../view.js";
		//#region session detail — SessionDetail / SessionsPanel / focusProjectLabel

		function costCell(cost, monthly, costEnabled, t) {
			if (monthly === true) return t("sessionMonthly");
			if (costEnabled === true && cost?.configured === true && cost.total > 0) return moneyCny(cost.total);
			return "—";
		}

		/** 辅助调用账单（估算）：会话的 web_search / 标题 LLM / 时间线报告请求。
		 *  抽成纯函数，曲线舞台和下方分析区都能用同一口径。 */
		function auxBillSummary(data, auxShape, pricing, monthly, fx, costEnabled) {
			const auxEvents = (Array.isArray(data?.aux) ? data.aux : [])
				.filter((e) => e !== null && typeof e === "object" && Number.isFinite(e.t));
			const billShape = auxShape !== null && typeof auxShape === "object" ? auxShape : AUX_SHAPE;
			const auxSearchN = auxEvents.filter((e) => e.kind === "search").length;
			const auxTitleN = auxEvents.filter((e) => e.kind === "title").length;
			const auxTimelineN = auxEvents.filter((e) => e.kind === "timeline").length;
			const auxTimelineFailN = auxEvents.filter((e) => e.kind === "timeline-failure").length;
			let auxCost = 0;
			if (auxEvents.length > 0 && costEnabled) {
				const maps = ruleMaps(pricing);
				const monthlySet = monthlySetOf(monthly);
				const usd = fxRateOf(fx);
				for (const e of auxEvents) {
					if (e.kind !== "search" && e.kind !== "title") continue;
					const priceAs = e.kind === "title" && typeof e.key === "string" && e.key !== "" ? e.key : modelKey("", AUX_PRICE_AS);
					if (e.kind === "title" && !isOfficialProvider(splitModelKey(priceAs).provider)) continue;
					if (monthlySet.has(splitModelKey(priceAs).provider)) continue;
					const rule = ruleFor(maps, priceAs);
					if (rule === undefined) continue;
					const rates = resolveRates(rule);
					const conv = rule.currency === "USD" ? usd : 1;
					const tier = tierAtMs(e.t, rule.peakHours);
					if (e.kind === "search") {
						auxCost += priceTier({ input: billShape.miss, cacheRead: billShape.hit, output: billShape.out, cacheWrite: 0 }, rates, tier) * conv;
						if (e.t >= AUX_CALL_FEE.fromMs && e.t < AUX_CALL_FEE.untilMs) auxCost += AUX_CALL_FEE.cnyPerCall;
					} else {
						auxCost += priceTier({ input: e.in || 0, cacheRead: 0, output: e.out || 0, cacheWrite: 0 }, rates, tier) * conv;
					}
				}
			}
			return { count: auxEvents.length, searchN: auxSearchN, titleN: auxTitleN, timelineN: auxTimelineN, timelineFailN: auxTimelineFailN, cost: auxCost };
		}

		// Curve viewport constants: the zoom floor, the ease-out duration, the
		// wheel gain (exp(gain·Δ) keeps touchpad micro-scrolls smooth while a
		// mouse notch still lands near the old 1.25× step), the anchor label's
		// hold time, and the pointer-gesture thresholds (CSS px unless stated).
		const MIN_ZOOM_MS = 1000;
		const ANCHOR_HOLD_MS = 900;
		const SELECT_MIN_PX = 8;
		const BREAK_HIT_HALF_PX = 6;
		const SNAP_PX = 8;
		// pending→ready 时同一张 Canvas 上主折线的连续变形：约半秒、easeOutCubic。
		const CURVE_MORPH_MS = 480;
		const CURVE_MORPH_GUARD_MS = 760;
		/** 变形动画偏好/能力检测（safe try；Node 测试环境返回 false）。 */
		function curveMorphMotionAllowed() {
			try {
				if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
			} catch { /* ignore */ }
			return typeof requestAnimationFrame === "function";
		}
		/** Controlled-window equality at commit granularity (rounded ms). */
		const sameWindow = (a, b) => {
			const aNull = a === null || a === undefined;
			const bNull = b === null || b === undefined;
			if (aNull || bNull) return aNull && bNull;
			return Math.round(a.from) === Math.round(b.from) && Math.round(a.to) === Math.round(b.to);
		};

		/**
		 * The animated viewport of the session curve, isolated from every
		 * expensive sibling: wheel and pointer gestures only move THIS
		 * component's display window (rAF ease-out from the current view to a
		 * target view, so a burst of wheel events never queues nor skips), and
		 * the parent hears about it once per settle — never per frame.
		 *
		 * The viewport is the single source of truth for rendering; `zoom` is
		 * the committed window (whole session when null). A commit that agrees
		 * with the last one is swallowed, an external `zoom` change (a turn
		 * click, a reset) animates the view to it.
		 */
		function CurveCanvas({ events, turns, breaks, idleSpans = [], zoom, onZoomCommit = null, onBreakAdd = null, onBreakRemove = null, onTurnDrill = null, breakArmed = false, onBreakArmToggle = null, highlightTurn = null, hideIdle = true, minT, maxT, fullSpan, t, laneMode = false, breakDragBridge = null, wheelBridge = null, pending = false, sessionId = null }) {
			const svgRef = useRef(null);
			// 数据未到（家族子代理明细 pending）时在同一 surface 上画完整的
			// 图表骨架（网格/回合带占位/刻度）加一条占位对角线。true 时
			// 不使用任何真实数据派生层（回合带/断点/悬停/选区/锚点），也不
			// 接受滚轮、拖选、下钻、落断点等交互；surface 节点保持不变。
			const surfacePending = pending === true;
			const [breakDragPreview, setBreakDragPreview] = useState(null);
			const dragTargetRef = useRef(null);
			// Canvas 密图层：失败时立即可回退旧 SVG（curveCanvasBroken），不让
			// 一张空白曲线成为不可恢复的状态。
			const [curveCanvasBroken, setCurveCanvasBroken] = useState(false);
			const [curveRedrawTick, setCurveRedrawTick] = useState(0);
			const curveColorsRef = useRef(null);
			const curveThemeRef = useRef(null);
			const canCanvas = atlasCanvasSupported() && curveCanvasBroken === false;
			// 主折线 morph 进度（0..1）：ref 让首帧在 render 阶段就能落到 0，
			// 不依赖 effect commit 后才归零，避免「先闪一帧满折线再跳回对角线」。
			const curveMorphRef = useRef(1);
			const curveMorphActiveRef = useRef(false);
			const curveMorphRequestRef = useRef(null);
			const curveMorphTokenRef = useRef(0);
			const curveMorphRafRef = useRef(0);
			const curveMorphTimerRef = useRef(null);
			const prevSurfacePendingRef = useRef(surfacePending);
			const prevCanCanvasRef = useRef(canCanvas);
			const prevMorphSessionRef = useRef(sessionId);
			const stopCurveMorphPlayback = () => {
				const rafId = curveMorphRafRef.current;
				curveMorphRafRef.current = 0;
				if (rafId !== 0 && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(rafId); } catch { /* stub */ } }
				const timer = curveMorphTimerRef.current;
				curveMorphTimerRef.current = null;
				if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer);
				curveMorphActiveRef.current = false;
			};
			const resetCurveMorph = () => {
				stopCurveMorphPlayback();
				curveMorphTokenRef.current += 1;
				curveMorphRequestRef.current = null;
				curveMorphRef.current = 1;
			};
			// Render 阶段侦测状态切换（StrictMode 重复调用也幂等）：重新进入
			// pending / 换会话 / Canvas 回退 SVG 时立刻取消并回骨架；只有
			// pending→ready 且真实 Canvas 可动画时才在真实数据首帧从 0 开始。
			const prevSurfacePending = prevSurfacePendingRef.current;
			const prevCanCanvas = prevCanCanvasRef.current;
			const prevMorphSession = prevMorphSessionRef.current;
			if (prevMorphSession !== sessionId || (prevCanCanvas && !canCanvas)) {
				resetCurveMorph();
			} else if (surfacePending) {
				if (!prevSurfacePending || curveMorphRef.current !== 1 || curveMorphActiveRef.current || curveMorphRequestRef.current !== null) resetCurveMorph();
			} else if (prevSurfacePending) {
				resetCurveMorph();
				if (canCanvas && curveMorphMotionAllowed()) {
					curveMorphTokenRef.current += 1;
					curveMorphRequestRef.current = curveMorphTokenRef.current;
					curveMorphRef.current = 0;
					curveMorphActiveRef.current = true;
				}
			}
			prevSurfacePendingRef.current = surfacePending;
			prevCanCanvasRef.current = canCanvas;
			prevMorphSessionRef.current = sessionId;
			const anchorRef = useRef(null);
			const anchorTimerRef = useRef(null);
			const lastCommitRef = useRef(zoom === undefined ? null : zoom);
			const [gesture, setGesture] = useState(null);
			const gestureRef = useRef(null);
			// Hover = the turn BAND the pointer is inside (start ≤ t < end),
			// not the old 14px proximity to the turn-start line. 指针位置记忆
			// 给「视窗变了重新命中」用（缩放动画后 hover 不亮旧块）。
			const [hoverTurn, setHoverTurn] = useState(null);
			const [hoverBreak, setHoverBreak] = useState(null);
			const lastPointerRef = useRef(null);
			// 悬停带停留 ~300ms 的浮动摘要卡：记下指针下叠放的全部回合
			// （单回合是长度 1 的数组，叠放时枚举可下钻的每一项）。
			const [dwellHits, setDwellHits] = useState([]);
			const dwellTimerRef = useRef(null);
			const dwellIdxRef = useRef(null);
			// 断点落点的短提示（重复/上限）：约 1.8s 自动消失，下一次有效
			// 落点/拖入也重置。role=status 可读，不占额外布局行。
			const [breakNotice, setBreakNotice] = useState(null);
			const breakNoticeTimerRef = useRef(null);
			const showBreakNotice = (key) => {
				setBreakNotice(key);
				if (breakNoticeTimerRef.current !== null) clearTimeout(breakNoticeTimerRef.current);
				breakNoticeTimerRef.current = setTimeout(() => { breakNoticeTimerRef.current = null; setBreakNotice(null); }, 1800);
			};
			const clearBreakNotice = () => {
				if (breakNoticeTimerRef.current !== null) { clearTimeout(breakNoticeTimerRef.current); breakNoticeTimerRef.current = null; }
				setBreakNotice((prev) => (prev === null ? prev : null));
			};
			// 「不显示闲置」开关由 SessionDetail 的头部控件区持有；这里只读值。
			// 隐藏时把「未激活」时段映射为 0 宽（不是旧的空档压缩带）。
			const idleMap = useMemo(() => (!surfacePending && hideIdle && idleSpans.length > 0 ? curveGapMap(minT, maxT, idleSpans, 0) : null), [surfacePending, hideIdle, idleSpans, minT, maxT]);
			const idleMapRef = useRef(idleMap);
			idleMapRef.current = idleMap;
			// Latest-ref mirror: handlers bound once must call THIS render's
			// callbacks (the parent's onZoomChange closes over its drill state)
			// and this render's turns.
			const cbRef = useRef({});
			cbRef.current = { onZoomCommit, onBreakAdd, onBreakRemove, onTurnDrill, turns, breaks, breakArmed, breakArmToggle: onBreakArmToggle };
			const { cum, fullYMax } = useMemo(() => {
				let sum = 0;
				const pts = (Array.isArray(events) ? events : []).map((e) => {
					sum += (e.i || 0) + (e.o || 0) + (e.cr || 0) + (e.cw || 0);
					return { t: e.t, y: sum };
				});
				return { cum: pts, fullYMax: pts.length > 0 ? pts[pts.length - 1].y : 1 };
			}, [events]);

			/** Settle = one commit at the animation's landing point: the parent
			 *  (and through it the drill threshold) hears exactly once per
			 *  gesture, not once per wheel event. */
			function settleZoom(_committedWin, meta = null) {
				if (surfacePending || curveMorphActiveRef.current) return;
				// A zoom that came from the parent's controlled prop is a focus/sync
				// animation, not a user gesture. Do not normalize its full-cover
				// landing to `null` and do not commit: the parent keeps the raw
				// focused turn window, so the reset chip, curve↔step link and L3
				// stay alive even when that turn IS the whole session timeline.
				if (meta?.cause === "sync") return;
				const win = viewRef.current;
				const coversFull = win.from <= minT + 0.5 && win.to >= maxT - 0.5;
				const next = coversFull ? null : { from: Math.round(win.from), to: Math.round(win.to) };
				if (sameWindow(next, lastCommitRef.current)) return;
				lastCommitRef.current = next;
				if (typeof cbRef.current.onZoomCommit === "function") cbRef.current.onZoomCommit(next, {
					cause: "user",
					win: { from: Math.round(win.from), to: Math.round(win.to) },
				});
			}
			/** 指针锚点缩放（gap 压缩坐标里的纯数学）：锚点（指针下的显示位
			 *  置）不动，先在 U 空间收/放，再映射回真实时间窗。缩放起点的
			 *  锚线顺带点亮。给共享引擎的 zoomAt / bindWheel 用。 */
			function curveAnchorZoom(from, to, ratio, factor) {
				const map = idleMapRef.current;
				const uOfT = (tt) => (map === null ? tt : map.toU(Math.max(minT, Math.min(maxT, tt))));
				const tOfU = (uu) => (map === null ? uu : map.toT(uu));
				const uFrom = uOfT(from);
				const uTo = uOfT(to);
				const uSpan0 = Math.max(1, uTo - uFrom);
				const uAnchor = uFrom + ratio * uSpan0;
				const minUSpan = map === null ? MIN_ZOOM_MS : Math.max(1, map.toU(minT + MIN_ZOOM_MS) - map.toU(minT));
				const uSpan1 = Math.max(minUSpan, Math.min(uSpan0 * factor, uOfT(maxT) - uOfT(minT)));
				const nf = tOfU(uAnchor - ratio * uSpan1);
				const nt = tOfU(uAnchor - ratio * uSpan1 + uSpan1);
				markAnchor(tOfU(uAnchor));
				return curveClampWindow(Math.min(nf, nt), Math.max(nf, nt), minT, maxT, MIN_ZOOM_MS);
			}
			/** 悬停带停留 ~300ms 才出摘要卡；移开/拖拽/缩放立即收。 */
			const scheduleDwell = (hits) => {
				const key = hits.length === 0 ? null : hits.join(",");
				if (dwellIdxRef.current === key) return;
				dwellIdxRef.current = key;
				if (dwellTimerRef.current !== null) clearTimeout(dwellTimerRef.current);
				if (key === null) { setDwellHits([]); return; }
				dwellTimerRef.current = setTimeout(() => {
					dwellTimerRef.current = null;
					setDwellHits(hits);
				}, 300);
			};
			const hideDwell = () => {
				if (dwellTimerRef.current !== null) clearTimeout(dwellTimerRef.current);
				dwellTimerRef.current = null;
				dwellIdxRef.current = null;
				// Called from the [view] effect on EVERY animated zoom frame.
				// Always passing a fresh [] re-rendered the whole curve once per
				// frame even when no tooltip was showing; bail with the previous
				// identity when the list is already empty.
				setDwellHits((prev) => (prev.length === 0 ? prev : []));
			};
			// 进入 pending：清掉上一份数据留下的悬停/停留卡/手势瞬态，避免
			// 就绪动画首帧把旧 hover/dwell 带回来；pending 期间派生层仍为空。
			useEffect(() => {
				if (!surfacePending) return;
				lastPointerRef.current = null;
				gestureRef.current = null;
				setGesture(null);
				setHoverTurn(null);
				setHoverBreak(null);
				setBreakDragPreview(null);
				clearBreakNotice();
				hideDwell();
			}, [surfacePending]);
			// 解除 armed：清掉 armed 悬停的落点预览引导线（拖动预览有自己的
			// 生命周期，armed=false 时它也不应残留）。
			useEffect(() => {
				if (breakArmed) return;
				setBreakDragPreview((prev) => (prev === null ? prev : null));
			}, [breakArmed]);
			/** A faint vertical line at the wheel anchor proves where the zoom
			 *  originates; it fades shortly after the last wheel event. */
			function markAnchor(t) {
				anchorRef.current = { t, until: performance.now() + ANCHOR_HOLD_MS };
				if (anchorTimerRef.current !== null) clearTimeout(anchorTimerRef.current);
				anchorTimerRef.current = setTimeout(() => {
					anchorTimerRef.current = null;
					anchorRef.current = null;
					zoomApi.applyNow({ ...zoomApi.viewRef.current });
				}, ANCHOR_HOLD_MS + 60);
			}
			// 追踪模型（共享引擎）：wheel/选区只更新「目标视窗」（同一锚点语
			// 义下连续滚动不重启动画），显示值由一条 rAF 循环追目标——滚轮不
			// 涩；settle 只在落定点提交一次。
			// 占位期 minT/maxT 是虚拟域 [0,1]：此时不套用真实 zoom（空数据下
			// 真实时间窗没有意义）。turnId 随占位状态切换，数据到达时
			// useZoomViewport 在 render 阶段就落到真实视窗（有受控 zoom 时
			// 直接落到该窗口），第一帧不会按虚拟域错画或先闪空。
			const zoomWin = surfacePending || zoom === null || zoom === undefined
				? null
				: curveClampWindow(zoom.from, zoom.to, minT, maxT, MIN_ZOOM_MS);
			const viewportFullWin = zoomWin ?? { from: minT, to: maxT };
			const zoomApi = useZoomViewport({
				fullWin: viewportFullWin,
				initialWin: viewportFullWin,
				clamp: (f, t2) => curveClampWindow(f, t2, minT, maxT, MIN_ZOOM_MS),
				anchorZoom: curveAnchorZoom,
				onSettle: settleZoom,
				turnId: surfacePending ? "pending" : "ready",
			});
			const { view, viewRef, targetRef, animateTo } = zoomApi;
			// 固定绘图区内的多泳道 LOD：只让重叠的回合带在 0→1 的权重里
			// 从满高分到各自行，不改变画布尺寸、外层卡片或任何文档流布局。
			// 无 Canvas（含 Node 冒烟）时直接画最终分道结果，保留 SVG 回退。
			const lanePlan = laneMode === true && !surfacePending ? atlasLanePlan(turns, view, { idleMap, minT, maxT }) : ATLAS_LANE_EMPTY;
			const laneTarget = lanePlan.active === true ? 1 : 0;
			const lastLanePlanRef = useRef(ATLAS_LANE_EMPTY);
			if (lanePlan.active === true) lastLanePlanRef.current = lanePlan;
			const [laneMix, setLaneMix] = useState(0);
			const laneMixRef = useRef(0);
			useEffect(() => {
				if (!canCanvas) return undefined;
				const target = laneTarget;
				const from = laneMixRef.current;
				if (from === target) return undefined;
				let reduce = false;
				try { reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { reduce = false; }
				const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : null;
				if (reduce || raf === null) {
					laneMixRef.current = target;
					setLaneMix(target);
					return undefined;
				}
				let alive = true;
				let frame = 0;
				let started = null;
				const duration = target > from ? 200 : 140;
				const step = (now) => {
					if (!alive) return;
					if (started === null) started = now;
					const u = Math.min(1, Math.max(0, (now - started) / duration));
					const eased = 1 - (1 - u) ** 3;
					const next = from + (target - from) * eased;
					laneMixRef.current = u >= 1 ? target : next;
					setLaneMix(laneMixRef.current);
					if (u < 1) frame = raf(step);
				};
				frame = raf(step);
				return () => {
					alive = false;
					try { if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame); } catch { /* stub */ }
				};
			}, [laneTarget, canCanvas]);
			const stickyLanePlan = laneMode === true && !surfacePending ? (lanePlan.active === true ? lanePlan : lastLanePlanRef.current) : ATLAS_LANE_EMPTY;
			const laneMixShown = canCanvas ? laneMix : laneTarget;
			// External viewport change (turn click, reset, session swap): chase
			// it with the same easing. Own commits round-trip through here and
			// are swallowed by the equality check.
			useEffect(() => {
				const incoming = zoom === undefined ? null : zoom;
				if (sameWindow(incoming, lastCommitRef.current)) return;
				lastCommitRef.current = incoming;
				animateTo(incoming === null ? { from: minT, to: maxT } : curveClampWindow(incoming.from, incoming.to, minT, maxT, MIN_ZOOM_MS), "sync");
			}, [zoom, minT, maxT]);
			// Unmount: the rAF loop and the anchor timer must not fire into a
			// torn-down component.
			useEffect(() => () => {
				if (anchorTimerRef.current !== null) clearTimeout(anchorTimerRef.current);
				if (dwellTimerRef.current !== null) clearTimeout(dwellTimerRef.current);
				if (breakNoticeTimerRef.current !== null) clearTimeout(breakNoticeTimerRef.current);
			}, []);
			// 视窗一变：悬停带按记录的指针位置重新命中（不亮旧块），摘要卡
			// 立即收起（缩放中不挂卡）。
			useEffect(() => {
				hideDwell();
				if (lastPointerRef.current === null) return;
				const hits = turnHitsAt(lastPointerRef.current.x, lastPointerRef.current.y);
				setHoverTurn(hits.length > 0 ? hits[0] : null);
				setHoverBreak(breakAt(lastPointerRef.current.x));
			}, [view, laneMixShown, laneTarget, laneMode]);
			const wheelRevision = wheelBridge !== null && wheelBridge !== undefined ? wheelBridge.revision : null;
			useEffect(() => {
				const reg = wheelBridge?.register;
				if (typeof reg === "function") {
					return reg.call(wheelBridge, "overview", (e) => {
						if (surfacePending || curveMorphActiveRef.current) return;
						const rect = svgRef.current?.getBoundingClientRect?.();
						if (rect) zoomApi.wheelAt(e, rect);
					});
				}
				if (surfacePending) return undefined;
				const el = svgRef.current;
				if (!el) return undefined;
				// 目标视窗为锚定基准：连续滚动只改目标（锚点在鼠标下不动），
				// 显示值由 chase 循环追，绝不每事件重启。delta 归一与增益在
				// 引擎的 bindWheel 里，gap 压缩锚点数学在本组件的
				// curveAnchorZoom 里（经引擎 latest-ref 读取）。
				// morph 动画期间同样锁住滚轮（不能只依赖 wheelBridge.register
				// 那条路径）；结束后 active ref 归 false，同一监听原位恢复。
				const onWheel = (e) => {
					if (surfacePending || curveMorphActiveRef.current) return;
					zoomApi.wheelAt(e, el.getBoundingClientRect());
				};
				el.addEventListener("wheel", onWheel, { passive: false });
				return () => el.removeEventListener("wheel", onWheel);
			}, [minT, maxT, fullSpan, wheelBridge, wheelRevision, surfacePending]);
			// Esc aborts an armed selection, and disarms the break arm.
			useEffect(() => {
				const onKey = (e) => {
					if (e.key !== "Escape") return;
					if (gestureRef.current !== null) { gestureRef.current = null; setGesture(null); return; }
					if (breakArmed && typeof onBreakArmToggle === "function") onBreakArmToggle(false);
				};
				document.addEventListener("keydown", onKey);
				return () => document.removeEventListener("keydown", onKey);
			}, [breakArmed]);

			const pointerProbe = (clientX) => {
				const rect = svgRef.current?.getBoundingClientRect();
				if (!rect || !(rect.width > 0)) return null;
				return { rect, ratio: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) };
			};
			// 压缩坐标下的视窗换算：渲染处的 x()/pctAt() 与事件反算 tAt()
			// 全部走同一条 piecewise 映射（idleMap），彼此不会错位。
			const uOf = (tt) => (idleMap === null ? tt : idleMap.toU(Math.max(minT, Math.min(maxT, tt))));
			const tOfU = (uu) => (idleMap === null ? uu : idleMap.toT(uu));
			const uFrom = uOf(view.from);
			const uTo = uOf(view.to);
			const uSpan = Math.max(1, uTo - uFrom);
			const x = (tt) => ((uOf(tt) - uFrom) / uSpan) * W;
			const tAt = (clientX) => {
				const probe = pointerProbe(clientX);
				if (probe === null) return minT;
				return tOfU(uFrom + probe.ratio * uSpan);
			};
			// Drag-from-button placement AND armed hover/click placement share
			// one target computation: the same screen mapping as the drawing
			// (x()/idleMap), visible turn boundaries only, 8px snap, same-lane
			// restriction when lanes are separated and the pointer is inside a
			// row. Returns {time, snapped} or null off-surface.
			const laneRowAt = (clientY) => {
				if (stickyLanePlan.active !== true || !(laneMixShown > 0)) return null;
				const rect = svgRef.current?.getBoundingClientRect?.();
				if (!rect || !(rect.height > 0) || !Number.isFinite(clientY)) return null;
				const yN = (clientY - rect.top) / rect.height;
				if (yN < 0 || yN >= 1) return null;
				return Math.min(stickyLanePlan.lanes.length - 1, Math.floor(yN * stickyLanePlan.lanes.length));
			};
			const breakTargetAt = (clientX, clientY) => {
				if (surfacePending || curveMorphActiveRef.current) return null;
				const rect = svgRef.current?.getBoundingClientRect?.();
				if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
				if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
				const win = viewRef.current;
				const projectX = (tt) => rect.left + (x(tt) / W) * rect.width;
				return snapBreakTime({
					pointerT: tAt(clientX),
					boundaries: breakBoundariesOfTurns(turns, win.from, win.to),
					projectX, pointerX: clientX, snapPx: SNAP_PX,
					rowOf: (i) => (Array.isArray(stickyLanePlan.rows) ? stickyLanePlan.rows[i] : -1),
					pointerRow: laneRowAt(clientY),
				});
			};
			/** Screen-space projection shared by the duplicate check (same
			 *  mapping as the drawn break lines). */
			const screenXOf = (tt) => {
				const rect = svgRef.current?.getBoundingClientRect?.();
				if (!rect || !(rect.width > 0)) return null;
				return rect.left + (x(tt) / W) * rect.width;
			};
			/** One commit path for drag-drop and armed click: near-duplicate
			 *  and ceiling are rejected with a visible short notice, never
			 *  silently; success disarms. Never removes an existing break. */
			const commitBreakTarget = (target) => {
				if (target === null || target === undefined) return false;
				const list = Array.isArray(cbRef.current.breaks) ? cbRef.current.breaks : [];
				if (list.length >= MAX_SESSION_BREAKS) { showBreakNotice("sessionBreakLimit"); return false; }
				if (isDuplicateBreakTime(target.time, list, screenXOf, BREAK_DUP_PX)) { showBreakNotice("sessionBreakDup"); return false; }
				if (typeof cbRef.current.onBreakAdd === "function") cbRef.current.onBreakAdd(target.time);
				if (typeof cbRef.current.breakArmToggle === "function") cbRef.current.breakArmToggle(false);
				return true;
			};
			dragTargetRef.current = {
				previewAt(clientX, clientY) {
					const target = breakTargetAt(clientX, clientY);
					setBreakDragPreview(target);
					return target;
				},
				dropAt(clientX, clientY) {
					const target = breakTargetAt(clientX, clientY);
					setBreakDragPreview(null);
					return commitBreakTarget(target);
				},
				cancelPreview() { setBreakDragPreview(null); },
			};
			useEffect(() => {
				const reg = breakDragBridge?.registerTarget;
				if (typeof reg !== "function") return undefined;
				const target = {
					previewAt: (x, y) => dragTargetRef.current?.previewAt(x, y),
					dropAt: (x, y) => dragTargetRef.current?.dropAt(x, y) === true,
					cancelPreview: () => dragTargetRef.current?.cancelPreview(),
				};
				const off = reg.call(breakDragBridge, target);
				return () => { if (typeof off === "function") off(); };
			}, [breakDragBridge]);
			/** The widened invisible hot zone around each break line (click to
			 *  remove) — screen-space distance to the mapped line position. */
			const breakAt = (clientX) => {
				if (surfacePending || curveMorphActiveRef.current) return null;
				const probe = pointerProbe(clientX);
				if (probe === null) return null;
				for (const b of breaks) {
					const px = probe.rect.left + (x(b) / W) * probe.rect.width;
					if (Math.abs(clientX - px) <= BREAK_HIT_HALF_PX) return b;
				}
				return null;
			};
			/** Hover = every turn BAND containing the pointer instant. In the
			 *  family curve root and subagent turns overlap: before lanes return
			 *  ALL hits so a stacked hover can list them; once lanes have
			 *  separated, the pointer's lane row narrows this to its own turn. */
			const turnHitsAt = (clientX, clientY) => {
				if (surfacePending || curveMorphActiveRef.current) return [];
				const at = tAt(clientX);
				const list = cbRef.current.turns ?? [];
				let yUnit = null;
				if (Number.isFinite(clientY)) {
					const rect = svgRef.current?.getBoundingClientRect?.();
					if (rect && rect.height > 0) yUnit = ((clientY - rect.top) / rect.height) * H;
				}
				const hits = [];
				for (let i = 0; i < list.length; i += 1) {
					if (list[i].start <= at && at < (list[i].end ?? list[i].start)) {
						if (yUnit !== null && !atlasLaneHit(stickyLanePlan, i, laneMixShown, H, yUnit)) continue;
						hits.push(i);
					}
				}
				return hits;
			};
			const beginGesture = (e) => {
				if (surfacePending || curveMorphActiveRef.current) return;
				if (e.pointerType === "mouse" && e.button !== 0) return;
				const probe = pointerProbe(e.clientX);
				if (probe === null) return;
				e.preventDefault();
				e.currentTarget.setPointerCapture?.(e.pointerId);
				hideDwell();
				gestureRef.current = {
					mode: "pending",
					downX: e.clientX,
					t1: tAt(e.clientX),
					t2: null,
					breakHit: breakAt(e.clientX),
					pointerId: e.pointerId,
				};
				setGesture(gestureRef.current);
			};
			const moveGesture = (e) => {
				if (surfacePending || curveMorphActiveRef.current) return;
				const g = gestureRef.current;
				if (g === null) return;
				const rect = svgRef.current?.getBoundingClientRect();
				const width = rect && rect.width > 0 ? rect.width : 0;
				if (!(width > 0)) return;
				if (g.mode === "pending" && Math.abs(e.clientX - g.downX) > DRAG_START_PX) g.mode = "select";
				if (g.mode === "select") {
					const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
					g.t2 = tOfU(uFrom + ratio * uSpan);
					setGesture({ ...g });
				}
			};
			const bandRectFor = (i, winFor, planFor, mixFor) => {
				const rect = svgRef.current?.getBoundingClientRect();
				const tr = (cbRef.current.turns ?? [])[i];
				if (rect === null || rect === undefined || tr === undefined) return null;
				const uA = uOf(winFor.from);
				const uB = uOf(winFor.to);
				const span = Math.max(1, uB - uA);
				const xOf = (tt) => ((uOf(tt) - uA) / span) * W;
				const x0 = Math.max(0, xOf(tr.start));
				const x1 = Math.min(W, xOf(tr.end ?? tr.start));
				const band = atlasLaneBand(planFor, i, mixFor, H);
				return {
					left: rect.left + (x0 / W) * rect.width,
					top: rect.top + (band.top / H) * rect.height,
					width: Math.max(2, ((x1 - x0) / W) * rect.width),
					height: Math.max(2, ((band.bottom - band.top) / H) * rect.height),
				};
			};
			const bandRect = (i) => bandRectFor(i, view, stickyLanePlan, laneMixShown);
			/** 多命中点击的「先分泳道」聚焦：不另造交叠窗公式——从当前 zoom
			 *  目标出发，反复走滚轮同一套指针锚定缩放（同一 curveAnchorZoom
			 *  / 同一压缩坐标 / 同一 min zoom，每步一档滚轮因子），每步用与
			 *  绘制/命中相同的 atlasLanePlan 检查「泳道已分开且每个命中回
			 *  合各占不同的行」，在第一个满足的候选窗停下并 animateTo("user")，让
			 *  正常 settle 经 onZoomCommit 通知父级。到最小缩放仍不满足则
			 *  返回 false，调用方退回候选卡。绝不触发 onTurnDrill。 */
			const LANE_FOCUS_MAX_STEPS = 48;
			function focusLanesForHits(hits, clientX) {
				const rect = svgRef.current?.getBoundingClientRect?.();
				if (!rect || !(rect.width > 0)) return false;
				const turnsNow = cbRef.current.turns ?? [];
				const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
				const factor = Math.exp(-WHEEL_LOG * 100);
				// 「分开」的判定：每个命中各自占据不同且有效的泳道行——同一条
				// 泳道内的多重命中（如同一会话内部异常重叠）不算分开。
				const distinctRows = (win) => {
					const plan = atlasLanePlan(turnsNow, win, { idleMap, minT, maxT });
					if (plan.active !== true || !Array.isArray(plan.rows)) return false;
					const rows = hits.map((h) => plan.rows[h]);
					if (rows.some((r) => !(r >= 0))) return false;
					return new Set(rows).size === rows.length;
				};
				let cur = { ...zoomApi.targetRef.current };
				// 当前窗已经各占一行：没有可聚焦的目标，绝不静默吞掉这次多命中
				// 点击——返回 false 让调用方弹候选卡逐项选择。
				if (distinctRows(cur)) return false;
				for (let step = 1; step <= LANE_FOCUS_MAX_STEPS; step += 1) {
					const next = curveAnchorZoom(cur.from, cur.to, ratio, factor);
					if (next.from === cur.from && next.to === cur.to) return false; // 已到最小缩放
					cur = next;
					if (distinctRows(cur)) {
						hideDwell();
						zoomApi.animateTo(cur, "user");
						return true;
					}
				}
				return false;
			}
			/** armed 单击/拖入落点：以松开时的指针坐标为准（不是 pointerdown
			 *  的 t1），与悬停预览同一套吸附计算；重复/上限在 commitBreakTarget
			 *  里给短提示且不删已有断点。 */
			const placeArmedBreak = (e) => {
				const target = breakTargetAt(e.clientX, e.clientY);
				setBreakDragPreview(null);
				commitBreakTarget(target);
			};
			/** 多命中且无法分道时的候选卡：复用悬停摘要卡的叠放列表 UI，但
			 *  跳过 300ms dwell——直接落卡。同步 dwellIdxRef（与 scheduleDwell
			 *  的 key 规则一致）避免下一次 pointermove 立即重置；记录指针
			 *  位置让多列卡按命中时刻定位。 */
			const openMultiHitCandidates = (hits, clientX, clientY) => {
				if (dwellTimerRef.current !== null) { clearTimeout(dwellTimerRef.current); dwellTimerRef.current = null; }
				lastPointerRef.current = { x: clientX, y: clientY };
				dwellIdxRef.current = hits.join(",");
				setDwellHits(hits);
			};
			const endGesture = (e) => {
				if (surfacePending || curveMorphActiveRef.current) { gestureRef.current = null; setGesture(null); return; }
				const g = gestureRef.current;
				if (g === null) return;
				gestureRef.current = null;
				const rect = svgRef.current?.getBoundingClientRect();
				const width = rect && rect.width > 0 ? rect.width : 0;
				const movedPx = width > 0 ? Math.abs(e.clientX - g.downX) : 0;
				const spanMs = g.t2 === null || g.t2 === undefined ? 0 : Math.abs(g.t2 - g.t1);
				const action = curvePointerAction({
					movedPx, spanMs, breakHit: g.breakHit !== null && g.breakHit !== undefined,
					minDragPx: DRAG_START_PX, minSelectPx: SELECT_MIN_PX, minSpanMs: MIN_ZOOM_MS,
				});
				if (action === "removeBreak") {
					// 未 armed：断点红线/热区单击删除，优先级最高。armed 时热区
					// 单击不再误删——走同一次落点流程，重复会得到提示。
					if (cbRef.current.breakArmed === true) {
						placeArmedBreak(e);
					} else if (typeof cbRef.current.onBreakRemove === "function") cbRef.current.onBreakRemove(g.breakHit);
				} else if (action === "zoomSelection") {
					// The band zooms by its exact times — no turn snapping here.
					animateTo(curveClampWindow(Math.min(g.t1, g.t2), Math.max(g.t1, g.t2), minT, maxT, MIN_ZOOM_MS));
				} else if (action === "placeBreak") {
					if (cbRef.current.breakArmed === true) {
						// armed 的点击只落点（含重复/上限提示），绝不触发泳道
						// 聚焦或候选卡；落点以松开时坐标为准。
						placeArmedBreak(e);
					} else {
						// 回合带内单击 → 下钻该回合（带原格矩形做 FLIP）；带外
						// 空白单击什么都不做。多命中不再另算交叠窗：与滚轮同一
						// 套指针锚定缩放逐步向内聚焦，到「泳道分开且每个命中都
						// 有行」的第一个窗停下；分不出则弹已有的悬停候选卡逐项
						// 选择。要进某回合的 Step 只能再点具体那条泳道带。
						const hits = turnHitsAt(e.clientX, e.clientY);
						if (hits.length > 1) {
							const focused = laneMode === true && focusLanesForHits(hits, e.clientX);
							if (focused !== true) openMultiHitCandidates(hits, e.clientX, e.clientY);
						} else {
							const band = hits.length > 0 ? hits[0] : null;
							if (band !== null && typeof cbRef.current.onTurnDrill === "function") {
								cbRef.current.onTurnDrill(band, bandRect(band));
							}
						}
					}
				}
				setGesture(null);
			};
			const cancelGesture = () => {
				if (gestureRef.current === null) return;
				gestureRef.current = null;
				setGesture(null);
			};

			const W = 1000;
			const H = 120;
			const vSpan = Math.max(1, view.to - view.from);
			const isFull = view.from <= minT + 0.5 && view.to >= maxT - 0.5;
			const pctAt = (tt) => `${((uOf(tt) - uFrom) / uSpan) * 100}%`;
			// The full view keeps the session-wide y-range; a narrowed view
			// re-scales to its own window so a quiet stretch becomes a
			// readable curve instead of a flat line.
			let startY = 0;
			for (const p of cum) { if (p.t <= view.from) startY = p.y; else break; }
			const visible = cum.filter((p) => p.t >= view.from && p.t <= view.to);
			const lastY = visible.length > 0 ? visible[visible.length - 1].y : startY;
			const ys = [startY, ...visible.map((p) => p.y)];
			const vMinY = isFull ? 0 : Math.min(...ys);
			const vMaxY = isFull ? fullYMax : Math.max(...ys);
			const vRangeY = Math.max(1, vMaxY - vMinY);
			const y = (v) => H - ((v - vMinY) / vRangeY) * H;
			// 占位期：同一条 polyline 先画左下→右上的直线（1px 内缩避免描边
			// 裁切），其下是同一 <svg> 内的图表骨架组；数据到达后骨架组移除、
			// 同一 key 的节点直接换成真实 points。SVG 回退不做 rAF 变形（立即
			// 到真实折线，Node 测试环境不会卡在占位）；真实 Canvas 的连续变形
			// 由 drawCurveAtlas 的 curveMorph 参数逐帧完成。
			const points = surfacePending
				? `0,${H - 1} ${W},${1}`
				: (canCanvas ? "" : [{ t: view.from, y: startY }, ...visible, { t: view.to, y: lastY }]
					.map((p) => `${x(p.t).toFixed(2)},${y(p.y).toFixed(2)}`)
					.join(" "));
			const turnTokenTotal = (tr) => (Array.isArray(events) ? events : []).reduce(
				(sum, e) => (e.t >= tr.start && e.t < tr.end ? sum + (e.i || 0) + (e.o || 0) + (e.cr || 0) + (e.cw || 0) : sum),
				0,
			);
			const turnDisplayName = (i) => {
				const tr = turns[i] ?? {};
				if (tr.__role) return fill(t("usageFamilyTurnTitle"), { role: tr.__role, n: Number.isFinite(tr.__blockIndex) ? tr.__blockIndex : i + 1 });
				return fill(t("usageTurnN"), { n: i + 1 });
			};
			const turnInfoOf = (i) => {
				if (i === null || turns[i] === undefined) return null;
				const tr = turns[i];
				return {
					name: turnDisplayName(i),
					flow: typeof tr.__flow === "string" ? tr.__flow : null,
					preview: tr.preview ?? null,
					when: fmtClockMs(tr.start),
					duration: quotaDur(Math.max(0, tr.end - tr.start), t),
					tokens: fmtTokens(Number.isFinite(tr.total) ? tr.total : turnTokenTotal(tr)),
					left: pctAt((Math.max(view.from, tr.start) + Math.min(view.to, tr.end ?? tr.start)) / 2),
				};
			};
			// 悬停带 dwell ~300ms 的自绘摘要卡（整带命中 + 停留即出）；含
			// 子代理叠放时列出指针下全部回合，每项可点直接下钻对应那一回合。
			// 占位期隐藏所有真实数据派生层；Canvas/SVG 只保留骨架 + 占位线。
			const shownHoverTurn = surfacePending ? null : hoverTurn;
			const shownHoverBreak = surfacePending ? null : hoverBreak;
			const shownGesture = surfacePending ? null : gesture;
			const shownTurns = surfacePending ? [] : turns;
			const shownBreaks = surfacePending ? [] : breaks;
			const dwellEntries = surfacePending ? [] : dwellHits.map((i) => ({ i, entryInfo: turnInfoOf(i) })).filter((entry) => entry.entryInfo !== null);
			const dwellInfo = dwellEntries.length > 0 ? dwellEntries[0].entryInfo : null;
			const dwellLeft = dwellInfo === null ? "50%"
				: (dwellEntries.length > 1 && lastPointerRef.current !== null ? pctAt(tAt(lastPointerRef.current.x)) : dwellInfo.left);
			const drillDwell = (i) => {
				if (typeof cbRef.current.onTurnDrill !== "function") return;
				cbRef.current.onTurnDrill(i, bandRect(i));
				hideDwell();
			};
			const selFrom = shownGesture !== null && shownGesture.mode === "select" ? Math.min(shownGesture.t1, shownGesture.t2 ?? shownGesture.t1) : null;
			const selTo = shownGesture !== null && shownGesture.mode === "select" ? Math.max(shownGesture.t1, shownGesture.t2 ?? shownGesture.t1) : null;
			const anchor = surfacePending ? null : anchorRef.current;
			const laneBandAt = (index) => atlasLaneBand(stickyLanePlan, index, canCanvas ? laneMixShown : laneTarget, H);
			const hoverBandRect = shownHoverTurn !== null && shownTurns[shownHoverTurn] !== undefined ? {
				x: x(shownTurns[shownHoverTurn].start),
				width: Math.max(0, x(shownTurns[shownHoverTurn].end ?? shownTurns[shownHoverTurn].start) - x(shownTurns[shownHoverTurn].start)),
				top: laneBandAt(shownHoverTurn).top,
				bottom: laneBandAt(shownHoverTurn).bottom,
			} : null;
			const surfaceClassName = `dp_turnSvg${shownHoverBreak !== null && shownGesture === null ? " dp_curveBreakHot" : ""}${shownHoverTurn !== null && breakArmed === false && shownGesture === null && typeof cbRef.current.onTurnDrill === "function" ? " dp_curveBandHot" : ""}`;
			const onCurvePointerMove = (e) => {
				if (surfacePending || curveMorphActiveRef.current) return;
				if (gestureRef.current !== null) moveGesture(e);
				else {
					lastPointerRef.current = { x: e.clientX, y: e.clientY };
					const hits = turnHitsAt(e.clientX, e.clientY);
					setHoverTurn(hits.length > 0 ? hits[0] : null);
					setHoverBreak(breakAt(e.clientX));
					scheduleDwell(hits);
					// armed 悬停：与拖入同一套落点计算与同一条引导线（含吸附
					// 态标记），预览即所见即所落。
					if (cbRef.current.breakArmed === true) setBreakDragPreview(breakTargetAt(e.clientX, e.clientY));
					else setBreakDragPreview((prev) => (prev === null ? prev : null));
				}
			};
			// pending→ready 的可见变形只走真实 Canvas：render 阶段已经把进度
			// 归零（见上），这里用 rAF + performance.now() 在约 480ms 内
			// easeOutCubic 到 1，每帧触发同一 Canvas 重绘（不是第二张表面）。
			// 取消：重新 pending / 换会话 / Canvas 回退 / 卸载时 cleanup 取消
			// rAF 与兜底 timer，并失效 token；桩 rAF 不执行时有兜底 timer 直接
			// 落到精确目标帧。SVG fallback 不参与：它只在 ready 时同一帧把
			// 同一 polyline 换成真实 points（Node 测试环境因此不会卡在占位）。
			useEffect(() => {
				const token = curveMorphRequestRef.current;
				if (surfacePending || !canCanvas || token === null || curveMorphRef.current >= 1) return undefined;
				stopCurveMorphPlayback();
				curveMorphActiveRef.current = true;
				let alive = true;
				const nowMs = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
				const finish = () => {
					if (!alive || token !== curveMorphTokenRef.current) return;
					alive = false;
					stopCurveMorphPlayback();
					curveMorphRef.current = 1;
					curveMorphRequestRef.current = null;
					setCurveRedrawTick((v) => v + 1);
				};
				let started = null;
				const step = (frameNow) => {
					if (!alive || token !== curveMorphTokenRef.current) return;
					const ts = typeof frameNow === "number" && Number.isFinite(frameNow) ? frameNow : nowMs();
					if (started === null) started = ts;
					const u = Math.min(1, Math.max(0, (ts - started) / CURVE_MORPH_MS));
					if (u >= 1) { finish(); return; }
					const eased = 1 - (1 - u) ** 3;
					curveMorphRef.current = eased;
					setCurveRedrawTick((v) => v + 1);
					curveMorphRafRef.current = requestAnimationFrame(step);
				};
				curveMorphRafRef.current = requestAnimationFrame(step);
				curveMorphTimerRef.current = setTimeout(finish, CURVE_MORPH_GUARD_MS);
				return () => {
					alive = false;
					if (curveMorphRafRef.current !== 0 && typeof cancelAnimationFrame === "function") {
						try { cancelAnimationFrame(curveMorphRafRef.current); } catch { /* stub */ }
					}
					curveMorphRafRef.current = 0;
					if (curveMorphTimerRef.current !== null) { clearTimeout(curveMorphTimerRef.current); curveMorphTimerRef.current = null; }
					curveMorphActiveRef.current = false;
				};
			}, [surfacePending, canCanvas, sessionId]);
			// 曲线密图层（回合带、折线、断点、选区、锚点线）画到 Canvas：
			// 缩放每帧只重画像素，不重建 ~85 个 turn 的 SVG 节点。悬停/停留
			// 摘要卡、选区 tag 仍是 DOM。任何异常都回退旧 SVG 分支。
			useEffect(() => {
				if (!canCanvas) return;
				const canvas = svgRef.current;
				if (canvas === null || typeof canvas.getContext !== "function") return;
				const ctx = canvas.getContext("2d");
				if (ctx === null) return;
				try {
					const rect = canvas.getBoundingClientRect();
					if (!(rect.width > 0) || !(rect.height > 0)) return;
					const dpr = Math.min(2, Math.max(1, (typeof devicePixelRatio === "number" && devicePixelRatio) || 1));
					const pw = Math.max(1, Math.round(rect.width * dpr));
					const ph = Math.max(1, Math.round(rect.height * dpr));
					if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
					const themeEl = typeof canvas.closest === "function" ? canvas.closest("[data-dp-theme]") : null;
					const theme = themeEl === null ? "" : String(themeEl.getAttribute("data-dp-theme") ?? "");
					if (curveColorsRef.current === null || curveThemeRef.current !== theme) {
						curveColorsRef.current = resolveAtlasCurveColors(canvas.parentElement ?? canvas);
						curveThemeRef.current = theme;
					}
					if (surfacePending) {
						// 完整骨架先清屏并铺底，占位主线随后只描一条线（clear:false，
						// 不再清掉骨架）；同帧只清一次，不留上一帧残影。
						drawCurveSkeleton(ctx, { width: rect.width, height: rect.height, colors: curveColorsRef.current });
						drawCurvePlaceholder(ctx, { width: rect.width, height: rect.height, colors: curveColorsRef.current, clear: false });
					} else {
						drawCurveAtlas(ctx, {
							width: rect.width, height: rect.height,
							cum, view, fullYMax, minT, maxT, idleMap, turns: shownTurns, breaks: shownBreaks,
							hoverTurn: shownHoverTurn, hoverBreak: shownHoverBreak, highlightTurn, selFrom, selTo,
							anchorT: anchor === null ? null : anchor.t,
							colors: curveColorsRef.current,
							lanes: stickyLanePlan, laneMix: laneMixShown,
							curveMorph: curveMorphRef.current,
						});
					}
				} catch {
					setCurveCanvasBroken(true);
				}
			});
			useEffect(() => {
				if (!canCanvas) return undefined;
				let ro = null;
				const bump = () => setCurveRedrawTick((v) => v + 1);
				try {
					if (typeof ResizeObserver === "function" && svgRef.current !== null) {
						ro = new ResizeObserver(bump);
						ro.observe(svgRef.current);
					}
				} catch { /* ignore */ }
				return () => { try { ro?.disconnect(); } catch { /* ignore */ } };
			}, [canCanvas]);
			void curveRedrawTick;
			return jsxs("div", { className: `dp_curveWrap${!surfacePending && breakDragPreview !== null ? " dp_curveDropTarget" : ""}`, onPointerLeave: () => { lastPointerRef.current = null; setHoverTurn(null); setHoverBreak(null); setBreakDragPreview(null); hideDwell(); }, children: [
				!surfacePending && breakNotice !== null && jsx("span", { className: "dp_breakNotice", role: "status", children: t(breakNotice) }),
				!surfacePending && breakDragPreview !== null && jsxs("div", {
					className: `dp_curveDragGuide${breakDragPreview.snapped ? " dp_curveDragGuideSnapped" : ""}`, style: { left: pctAt(breakDragPreview.time) }, "aria-hidden": true,
					children: jsx("span", { className: "dp_curveDragTag", children: `${fmtClockMs(breakDragPreview.time)}${breakDragPreview.snapped ? ` · ${t("sessionBreakSnapTag")}` : ""}` }),
				}),
				canCanvas ? jsx("canvas", {
					ref: svgRef,
					className: surfaceClassName,
					onPointerDown: (e) => beginGesture(e),
					onPointerMove: onCurvePointerMove,
					onPointerUp: (e) => endGesture(e),
					onPointerCancel: () => cancelGesture(),
				}) : jsx("svg", {
					ref: svgRef,
					viewBox: `0 0 ${W} ${H}`,
					preserveAspectRatio: "none",
					className: surfaceClassName,
					onPointerDown: (e) => beginGesture(e),
					onPointerMove: onCurvePointerMove,
					onPointerUp: (e) => endGesture(e),
					onPointerCancel: () => cancelGesture(),
					children: [
						// 可点击的回合带铺一层 surface 底（亮色主题是白，暗色是抬起的
						// surface）；未激活时间不再单独涂灰——它与背景同色，不再需要
						// 图例。band 置于一切之下，不参与命中。
						shownTurns.map((tr, i) => {
							const x0 = x(tr.start);
							const x1 = x(tr.end ?? tr.start);
							if (x1 <= 0 || x0 >= W) return null;
							const band = laneBandAt(i);
							return jsx("rect", {
								key: `band${i}`, x: Math.max(0, x0), y: band.top,
								width: Math.max(0, Math.min(W, x1) - Math.max(0, x0)), height: Math.max(0, band.bottom - band.top),
								fill: "var(--dsw-alias-bg-layer-2)",
							}, `band${i}`);
						}),
						stickyLanePlan.active === true && stickyLanePlan.lanes.length > 1 && jsx("g", {
							"aria-hidden": true, children: stickyLanePlan.lanes.map((lane, li) => {
								const rowH = H / stickyLanePlan.lanes.length;
								return jsxs("g", { children: [
									li > 0 && jsx("line", { x1: 0, y1: li * rowH, x2: W, y2: li * rowH, stroke: "rgba(127,127,127,.25)", strokeWidth: 1 }),
									jsx("text", {
										x: 6, y: li * rowH + Math.min(rowH / 2 + 3, 17), fontSize: 10,
										fill: "var(--dsw-alias-label-tertiary)", children: lane.label,
									}),
								] }, `lane${li}`);
							}),
						}, "lanes"),
						shownTurns.map((tr, i) => {
							const hot = highlightTurn === i + 1;
							const band = laneBandAt(i);
							const bandH = Math.max(0, band.bottom - band.top);
							// 弱提示：zoom candidate 只画细描边（不再整块蓝填充、
							// 不再加粗蓝线——那是抢 hover 的假高亮）。
							const endX = Number.isFinite(tr.end) ? x(tr.end) : null;
							const nextStartX = shownTurns[i + 1] !== undefined ? x(shownTurns[i + 1].start) : null;
							const nextSameLane = stickyLanePlan.active !== true || stickyLanePlan.rows[i + 1] === stickyLanePlan.rows[i];
							const endDuplicated = nextSameLane && nextStartX !== null && Math.abs(endX - nextStartX) <= 0.5;
							return jsxs("g", { children: [
								hot && jsx("rect", {
									x: x(tr.start), y: band.top, width: Math.max(0, x(tr.end ?? tr.start) - x(tr.start)), height: bandH,
									fill: "none", stroke: "var(--dsw-alias-state-business-primary)", strokeDasharray: "2 3", strokeWidth: 1, opacity: 0.5,
								}),
								jsx("line", {
									x1: x(tr.start), y1: band.top, x2: x(tr.start), y2: band.bottom,
									stroke: "rgba(127,127,127,.5)",
									strokeDasharray: "3 3", strokeWidth: 1,
								}),
								endX !== null && endDuplicated !== true && jsx("line", {
									x1: endX, y1: band.top, x2: endX, y2: band.bottom,
									stroke: "rgba(127,127,127,.5)", strokeDasharray: "3 3", strokeWidth: 1,
								}),
							] }, `t${i}`);
						}),
						hoverBandRect !== null && jsx("rect", {
							x: hoverBandRect.x, y: hoverBandRect.top, width: Math.max(0, hoverBandRect.width), height: Math.max(0, hoverBandRect.bottom - hoverBandRect.top),
							fill: "var(--dsw-alias-state-business-primary)", opacity: 0.15,
						}),
						// pending：同一 <svg> 内先铺与 Canvas 同语言的完整图表骨架
						// （浅色回合带占位 rect、横向网格/基线/顶部参考线、竖向虚线
						// 参考线），无文字/数值/tooltip。随后同一个 key="line" 的
						// <polyline> 画左下→右上占位对角线；就绪后该骨架组移除，
						// 同一 polyline 节点原地换成真实数据 points。
						surfacePending && jsx("g", {
							key: "plotSkeleton", className: "dp_plotSkeleton", "aria-hidden": true,
							children: [
								...CURVE_SKELETON_TURN_BANDS.map(([left, bandWidth], i) => jsx("rect", {
									key: `sband${i}`, x: left * W, y: 0, width: bandWidth * W, height: H,
									fill: "var(--dsw-alias-border-l2)", opacity: i % 2 === 0 ? 0.10 : 0.065,
								})),
								...CURVE_SKELETON_GRID_FRACTIONS.map((f, i) => jsx("line", {
									key: `sgrid${i}`, x1: 0, y1: f * H, x2: W, y2: f * H,
									stroke: "var(--dsw-alias-border-l2)", strokeWidth: 1,
									opacity: i === 0 ? 0.42 : i === CURVE_SKELETON_GRID_FRACTIONS.length - 1 ? 0.52 : 0.24,
								})),
								...CURVE_SKELETON_REF_FRACTIONS.map((f, i) => jsx("line", {
									key: `sref${i}`, x1: f * W, y1: 0, x2: f * W, y2: H,
									stroke: "var(--dsw-alias-border-l2)", strokeWidth: 1, strokeDasharray: "3 4", opacity: 0.32,
								})),
							],
						}, "plotSkeleton"),
						jsx("polyline", { key: "line", points, fill: "none", stroke: "var(--dsw-alias-state-business-primary)", strokeWidth: 2 }),
						shownBreaks.map((b, i) => {
							const hot = shownHoverBreak === b;
							return jsx("line", {
								key: `b${i}`, x1: x(b), y1: 0, x2: x(b), y2: H,
								stroke: "var(--dsw-alias-color-danger, #e5484d)", strokeWidth: hot ? 3 : 2, opacity: hot ? 1 : 0.85,
								children: jsx("title", { children: t("sessionBreakClickHint") }),
							}, `b${i}`);
						}),
						selFrom !== null && selTo !== null && jsx("rect", {
							key: "selBand", x: x(selFrom), y: 0,
							width: Math.max(1, x(selTo) - x(selFrom)), height: H,
							fill: "var(--dsw-alias-state-business-primary)", opacity: 0.18,
						}),
						anchor !== null && jsx("line", {
							key: "anchor", x1: x(anchor.t), y1: 0, x2: x(anchor.t), y2: H,
							stroke: "var(--dsw-alias-state-business-primary)", strokeWidth: 1, opacity: 0.35,
						}),
					],
				}),
				// 「＋ 断点」两段式落点：armed 后下一次有效单击才落，Esc/
				// 再点取消；已达上限就禁用。优先级低于断点红线的删除。
				shownGesture !== null && shownGesture.mode === "select" && selFrom !== null && selTo !== null && jsx("span", {
					className: "dp_curveTag", style: { left: pctAt((selFrom + selTo) / 2) },
					children: `${fmtClockMs(selFrom)} → ${fmtClockMs(selTo)} · ${quotaDur(Math.max(1, selTo - selFrom), t)} · ${t("sessionDragZoomHint")}`,
				}),
				anchor !== null && jsx("span", { className: "dp_curveTag", style: { left: pctAt(anchor.t) }, children: fmtClockMs(anchor.t) }),
				// 空档的常驻「… 空档 N 小时」标签已去掉：悬停空档带本身时
				// 由带上的 <title>（起→止 · 空档时长 · 无对话）给出提示。
				// 悬停带停留后的自绘摘要卡（单回合 pointer-events:none 不挡点击；
				// 叠放列表需要可点下钻，切换为 pointer-events:auto）。
				dwellInfo !== null && (dwellEntries.length === 1
					? jsxs("div", { className: "dp_turnDwell", style: { left: dwellLeft }, children: [
						jsx("div", { className: "dp_turnDwellName", children: dwellInfo.name }),
						dwellInfo.flow !== null && jsx("div", { className: "dp_turnDwellFlow", children: dwellInfo.flow }),
						dwellInfo.preview !== null && jsx("div", { className: "dp_turnDwellPreview", children: dwellInfo.preview }),
						jsxs("div", { className: "dp_turnMeta", children: [
							jsx("span", { children: dwellInfo.when }),
							jsx("span", { children: fill(t("turnDuration"), { v: dwellInfo.duration }) }),
							jsx("span", { children: fill(t("turnTokens"), { v: dwellInfo.tokens }) }),
						] }),
					] }, `dwell${dwellEntries[0].i}`)
					: jsxs("div", { className: "dp_turnDwell dp_turnDwellMany", style: { left: dwellLeft }, children: [
						jsx("div", { className: "dp_turnDwellStackTitle", children: fill(t("usageFamilyStackedTurns"), { n: dwellEntries.length }) }),
						dwellEntries.map(({ i, entryInfo }) => jsxs("button", {
							type: "button", className: "dp_turnDwellItem", onClick: () => drillDwell(i),
							children: [
								jsx("div", { className: "dp_turnDwellName", children: entryInfo.name }),
								entryInfo.flow !== null && jsx("div", { className: "dp_turnDwellFlow", children: entryInfo.flow }),
								entryInfo.preview !== null && jsx("div", { className: "dp_turnDwellPreview", children: entryInfo.preview }),
								jsxs("div", { className: "dp_turnMeta", children: [
									jsx("span", { children: entryInfo.when }),
									jsx("span", { children: fill(t("turnDuration"), { v: entryInfo.duration }) }),
									jsx("span", { children: fill(t("turnTokens"), { v: entryInfo.tokens }) }),
								] }),
							],
						}, i)),
					] })),
			] });
		}

		/** One session's cumulative-consumption curve with break marks: fetch
		 *  the event-level timeline (`/pulse/session`), render a clickable
		 *  cumulative curve, and slice it at up to MAX_SESSION_BREAKS breaks into costed
		 *  segments — "stage" consumption analysis (e.g. research / thinking /
		 *  summary) at second accuracy. */
		const EMPTY_DETAIL_MODELS = [];
		const EMPTY_DETAIL_ACTIVITY = [];
		export function SessionDetail({ sessionId, pricing = [], fx = {}, monthly = [], costEnabled = true, models = EMPTY_DETAIL_MODELS, auxShape = null, catalog = null, names, t, zoom: zoomProp = undefined, onZoomChange = null, onZoomReset = null, onTurnDrill = null, zoomHint = null, highlightTurn = null, preloaded = undefined, pending = false, activityExtra = EMPTY_DETAIL_ACTIVITY, subagentView = false, subagentReady = false, subagentCount = 0, onSubagentViewChange = null, laneMode = false, breaks: breaksProp = undefined, breakArmed: breakArmedProp = undefined, onBreakAdd = null, onBreakRemove = null, onBreakArmToggle = null, hideIdle: hideIdleProp = undefined, onHideIdleChange = null, chrome = "full", breakDragBridge = null, wheelBridge = null }) {
			// Hooks first — every render path (loading / error / ready) must
			// call the same hook set in the same order, or React throws #310.
			const [state, setState] = useState(() => (!pending && preloaded !== undefined && preloaded !== null)
				? { status: "ready", data: preloaded, error: null }
				: { status: "loading", data: null, error: null });
			/** 断点随「退出保留」持久化（按会话隔离，换会话绝不串场）：挂载
			 *  与会话切换时从快照播种，落点/删点即写回。 */
			const [breaksState, setBreaks] = useState(() => loadSessionDetailSnapshot(sessionId)?.breaks ?? []);
			const [breakArmedState, setBreakArmed] = useState(false);
			const [hideIdleState, setHideIdleState] = useState(true);
			const breaks = breaksProp === undefined ? breaksState : breaksProp;
			const breakArmed = breakArmedProp === undefined ? breakArmedState : breakArmedProp;
			const hideIdle = hideIdleProp === undefined ? hideIdleState : hideIdleProp;
			const [zoomState, setZoomState] = useState(null);
			// Optional controlled zoom: the 用量 page lifts this state so a
			// semantic-zoom transition (global curve ↔ one turn's step chart)
			// keeps the exact same viewport instead of remounting to null.
			const zoom = zoomProp === undefined ? zoomState : zoomProp;
			const setZoom = typeof onZoomChange === "function" ? onZoomChange : setZoomState;
			// 「复位缩放」是显式用户动作：用量页的受控视窗在 root 侧会借它退出
			// 回合（changeCurveZoom），family L3 则直接 leave() 回 L2。挂载/换
			// payload 时的自动复位不能走这个出口，否则会立刻把刚下钻的回合关掉。
			const resetZoom = typeof onZoomReset === "function" ? onZoomReset : () => setZoom(null);
			useEffect(() => {
				let alive = true;
				if (breaksProp === undefined) setBreaks(loadSessionDetailSnapshot(sessionId)?.breaks ?? []);
				// 受控视窗的复位由父层负责（useTurnDrill 的 resetKey / 显式
				// leave）。这里若无条件 setZoom(null)，family L3 的独立
				// SessionDetail 一挂载就会清掉 famDrill.zoom —— 下钻进去的回合
				// 视窗被抹回整段时间轴，缩放也就无法“退”回它。
				if (zoomProp === undefined) setZoom(null);
				// 明细 pending 是父层控制的占位态：不发起真实 fetch，也不把
				// state 钉成 ready；数据由父层在同一次 render 直接给 preloaded。
				if (pending) return undefined;
				if (preloaded !== undefined && preloaded !== null) {
					setState({ status: "ready", data: preloaded, error: null });
					return () => { alive = false; };
				}
				setState({ status: "loading", data: null, error: null });
				fetch(`/pulse/session?id=${encodeURIComponent(sessionId)}`, {
					credentials: "same-origin",
					headers: { accept: "application/json" },
				})
					.then(async (res) => {
						httpError(res);
						return res.json();
					})
					.then((data) => { applyEchoedCard(data.card, data.cardOrigin); applyDisplay(data.displayCurrency, data.fx?.usdToCny); if (alive) setState({ status: "ready", data, error: null }); })
					.catch((error) => { if (alive) setState({ status: "error", data: null, error: String(error?.message ?? error) }); });
				return () => { alive = false; };
			}, [sessionId, preloaded, pending]);
			// 渲染阶段用最新 props 推导「有效」状态/数据：父层在同一次 render
			// 把 pending 置 false 并交出 preloaded 时，这一帧就必须按真实数据
			// 出图，不能等 effect 同步 state——否则会先落入 events.length===0 的
			// 「无用量」分支，把已经建立的 CurveCanvas 卸载掉再重建。
			// pending 一律占位（即使手里已有上一份数据也不冒充已就绪）；
			// 非 pending 且 preloaded 可用时 preloaded 优先于内部 fetch state。
			const preloadedReady = !pending && preloaded !== undefined && preloaded !== null;
			const effectiveData = pending ? null : (preloadedReady ? preloaded : state.data);
			const effectiveStatus = pending ? "pending" : (preloadedReady ? "ready" : state.status);
			const effectiveError = pending ? null : (preloadedReady ? null : state.error);
			// The event window is computed before the early returns so the
			// wheel effect below binds to stable minT/maxT on every path.
			// Derive ONCE per (payload, model filter): every parent re-render
			// (zoom commit, hover, drill state) must not re-filter and re-sort
			// the whole event list or hand new array identities to children.
			const modelSig = Array.isArray(models) ? models.map(String).join("\u0000") : "";
			const events = useMemo(() => {
				const modelSet = modelFilterSet("", models);
				return (Array.isArray(effectiveData?.events) ? effectiveData.events : [])
					.filter((e) => e !== null && typeof e === "object" && keyMatchesFilter(modelSet, e.key))
					.sort((a, b) => a.t - b.t);
			}, [effectiveData, modelSig]);
			const minT = events.length > 0 ? events[0].t : 0;
			const maxT = events.length > 0 ? events[events.length - 1].t : 1;
			const fullSpan = Math.max(1, maxT - minT);
			// All hooks stay above the early returns: loading / error / ready
			// must call the same hook set in the same order.
			const turns = useMemo(() => (Array.isArray(effectiveData?.turns) ? effectiveData.turns : []), [effectiveData]);
			const stepStarts = useMemo(() => (Array.isArray(effectiveData?.turnDetails) ? effectiveData.turnDetails : [])
				.flatMap((d) => Array.isArray(d?.steps) ? d.steps : [])
				.map((st) => st?.start)
				.filter((x) => Number.isFinite(x)), [effectiveData]);
			const idleSpans = useMemo(() => curveIdleSpans(turns, events, CURVE_IDLE_MIN_MS, [
				...stepStarts,
				...(Array.isArray(activityExtra) ? activityExtra : []),
			], { includeTurnGaps: true, minT, maxT }), [turns, events, stepStarts, activityExtra, minT, maxT]);
			const segments = useMemo(() => (effectiveStatus === "ready" ? breaksSegments(events, breaks, { pricing, fx, monthly, models, catalog }) : []),
				[effectiveStatus, events, breaks, pricing, fx, monthly, modelSig, catalog]);
			const idleGapCount = idleSpans.length;
			/** The committed window for the reset chip's label (null = whole
			 *  session). The animated viewport lives inside CurveCanvas; the
			 *  chip speaks only in settled terms. */
			const chipWin = zoom === null || zoom === undefined ? null : curveClampWindow(zoom.from, zoom.to, minT, maxT, MIN_ZOOM_MS);
			if (effectiveStatus === "loading") {
				return jsxs("div", { className: "dp_sessDetail", children: [jsx("div", { className: "dp_progressInline", role: "status", children: [
					jsx(PulseProgress, { t, compact: true }),
					jsx("span", { className: "dp_setMsg", children: t("loading") }),
				] })] });
			}
			if (effectiveStatus === "error") {
				return jsxs("div", { className: "dp_sessDetail", children: [
					jsx("span", { className: "dp_setMsgErr", children: fill(t("sessionLoadFailed"), { err: effectiveError }) }),
				] });
			}
			// pending 时没有 events 是预期的：继续渲染同一张 CurveCanvas 的
			// 完整图表骨架，绝不走「无用量」早返回。只有非 pending 且确实没有
			// 任何事件时才显示原来的无用量文案。
			if (!pending && events.length === 0) {
				return jsx("div", { className: "dp_sessDetail", children: jsx("span", { className: "dp_setMsg", children: t("sessionNoUsage") }) });
			}
			const commitBreak = (t) => {
				if (typeof onBreakAdd === "function") { onBreakAdd(t); return; }
				setBreaks((prev) => {
				if (prev.length >= MAX_SESSION_BREAKS || prev.includes(t)) return prev;
				const next = [...prev, t].sort((a, b) => a - b);
				saveSessionDetailSnapshot(sessionId, next);
				return next;
				});
			};
			const removeBreak = (bt) => {
				if (typeof onBreakRemove === "function") { onBreakRemove(bt); return; }
				setBreaks((prev) => {
				const next = prev.filter((b) => b !== bt);
				saveSessionDetailSnapshot(sessionId, next);
				return next;
				});
			};
			// 「＋ 断点」的两段式状态在这里持有：按钮在辅助调用行（无 aux
			// 事件时同位置给兜底轻量行），不在图内悬浮。
			const armBreak = (next) => {
				if (typeof onBreakArmToggle === "function") { onBreakArmToggle(next); return; }
				setBreakArmed((v) => (typeof next === "boolean" ? next : !v));
			};
			const curve = jsx(CurveCanvas, { events, turns, breaks, idleSpans, zoom, onZoomCommit: setZoom, onBreakAdd: commitBreak, onBreakRemove: removeBreak, onTurnDrill, breakArmed, onBreakArmToggle: armBreak, highlightTurn, hideIdle, minT, maxT, fullSpan, t, laneMode, breakDragBridge, wheelBridge, pending, sessionId });
			if (chrome === "plot") {
				return jsx("div", { className: "dp_sessDetail dp_sessDetailPlot", children: curve });
			}
			return jsxs("div", { className: "dp_sessDetail", children: [
				jsx(SessionPlotHead, {
					data: effectiveData, events, turns, activityExtra, pending,
					breaks, breakArmed, onBreakArmToggle: armBreak,
					breakDragBridge,
					hideIdle, onToggleHideIdle: () => { if (typeof onHideIdleChange === "function") onHideIdleChange(!hideIdle); else setHideIdleState((v) => !v); },
					t, pricing, fx, monthly, costEnabled, models, auxShape, catalog,
					subagentView, subagentReady, subagentCount, onSubagentViewChange,
				}),
				curve,
				jsx(SessionAnalysisFooter, {
					data: effectiveData, events, turns, breaks, onBreakRemove: removeBreak,
					t, pricing, fx, monthly, costEnabled, models, catalog, names,
					zoom: pending ? null : zoom, onZoomReset: resetZoom,
				}),
			] });
		}

		/** 自绘抓手 inline SVG（16×16 视窗、实心 currentColor）：圆润掌形 +
		 *  四个指节胶囊（靠留白缝隙区分手指，非细描边竖线）+ 左侧扣回的
		 *  拇指胶囊，小尺寸下仍是清晰的闭合抓握手轮廓。 */
		const BREAK_GRAB_ICON = jsxs("svg", {
			className: "dp_breakGrabIcon", width: 16, height: 16, viewBox: "0 0 16 16",
			fill: "currentColor", "aria-hidden": true,
			children: jsx("path", { d: "M3.6 3.8a1 1 0 0 1 2 0V8.8a1 1 0 0 1-2 0ZM6.1 3.2a1 1 0 0 1 2 0V8.8a1 1 0 0 1-2 0ZM8.6 3.5a1 1 0 0 1 2 0V8.8a1 1 0 0 1-2 0ZM11.1 4.4a1 1 0 0 1 2 0V8.8a1 1 0 0 1-2 0ZM5.4 8.6h5.7a2.2 2.2 0 0 1 2.2 2.2v.2a2.3 2.3 0 0 1-2.3 2.3H5.5a2.3 2.3 0 0 1-2.3-2.3v-.2A2.2 2.2 0 0 1 5.4 8.6ZM3.3 8.7h1.2a1.3 1.3 0 0 1 0 2.6H3.3a1.3 1.3 0 0 1 0-2.6Z" }),
		});

		/** Break-arm button (grab icon + short label only; no tooltip / armed
		 *  inline copy); shared by the overview plot header and the compact
		 *  StepMix header row. At the ceiling it stays visible but
		 *  disabled, so chips/segment rows below never disappear — and the drag
		 *  bridge wrapper is not mounted at all, so a full list can never start
		 *  a drag either. */
		function breakArmControlNodes({ breaks, breakArmed, onBreakArmToggle, t, breakDragBridge = null, locked = false }) {
			// locked：数据未到（pending）时按钮留在原位但禁用，不进入 armed
			// 态、不响应拖放落点；数据到达后原位恢复可用。
			const shownArmed = locked ? false : breakArmed;
			const armDisabled = locked || breaks.length >= MAX_SESSION_BREAKS;
			const nodes = [];
			if (typeof onBreakArmToggle === "function") {
				const pill = jsx(PillBtn, {
					active: shownArmed,
					disabled: armDisabled && !shownArmed,
					onClick: onBreakArmToggle,
					// 稳定自定义类：wrapper[data-pressed] 按压反馈只作用于本按钮。
					className: "dp_breakArmBtn",
					// armed 时短文案不变，激活态样式 + aria-label 表达「再点取消」。
					"aria-label": shownArmed ? t("sessionBreakDisarm") : undefined,
					children: jsx("span", { className: "dp_breakBtnContent", children: [
						BREAK_GRAB_ICON,
						jsx("span", { children: t("sessionBreakArm") }),
					] }),
				});
				if (!armDisabled && breakDragBridge !== null && breakDragBridge !== undefined && typeof breakDragBridge.begin === "function") {
					nodes.push(jsx("span", {
						key: "arm",
						className: "dp_breakDragWrap",
						onPointerDown: (e) => breakDragBridge.begin(e),
						onPointerMove: (e) => breakDragBridge.move(e),
						onPointerUp: (e) => breakDragBridge.end(e),
						onPointerCancel: () => breakDragBridge.cancel(),
						// 捕获在松手前被系统收回（窗口失焦等）时也清掉按下态与引导线。
						onLostPointerCapture: () => breakDragBridge.cancel(),
						onClickCapture: (e) => {
							if (breakDragBridge.consumeClickSuppression()) { e.preventDefault?.(); e.stopPropagation?.(); }
						},
						children: pill,
					}));
				} else nodes.push(jsx(PillBtn, { key: "arm", ...pill.props }));
			}
			return nodes;
		}

		/**
		 * The time curve's own header, rendered inside the persistent stage right
		 * above CurveCanvas: auxiliary-call estimates on the left, hide-idle /
		 * subagent-view / break-arm controls on the right. When used in the turn
		 * layer there is no curve, so SessionTurnTools is the compact arm-only
		 * counterpart merged into StepMix's own head row.
		 */
		export function SessionPlotHead({
			data = null, events = EMPTY_DETAIL_ACTIVITY, turns = EMPTY_DETAIL_ACTIVITY,
			activityExtra = EMPTY_DETAIL_ACTIVITY,
			breaks = [], breakArmed = false, onBreakArmToggle = null,
			hideIdle = true, onToggleHideIdle = null,
			t, pricing = [], fx = {}, monthly = [], costEnabled = true, models = EMPTY_DETAIL_MODELS, auxShape = null,
			subagentView = false, subagentReady = false, subagentCount = 0, onSubagentViewChange = null,
			breakDragBridge = null, pending = false,
		}) {
			const modelSig = Array.isArray(models) ? models.map(String).join("\u0000") : "";
			const ev = useMemo(() => {
				const modelSet = modelFilterSet("", models);
				return (Array.isArray(events) ? events : [])
					.filter((e) => e !== null && typeof e === "object" && Number.isFinite(e.t) && keyMatchesFilter(modelSet, e.key))
					.sort((a, b) => a.t - b.t);
			}, [events, modelSig]);
			const turnList = Array.isArray(turns) ? turns : [];
			const minT = ev.length > 0 ? ev[0].t : 0;
			const maxT = ev.length > 0 ? ev[ev.length - 1].t : 1;
			const stepStarts = useMemo(() => (Array.isArray(data?.turnDetails) ? data.turnDetails : [])
				.flatMap((d) => Array.isArray(d?.steps) ? d.steps : [])
				.map((st) => st?.start)
				.filter((x) => Number.isFinite(x)), [data]);
			const idleSpans = useMemo(() => curveIdleSpans(turnList, ev, CURVE_IDLE_MIN_MS, [
				...stepStarts,
				...(Array.isArray(activityExtra) ? activityExtra : []),
			], { includeTurnGaps: true, minT, maxT }), [turnList, ev, stepStarts, activityExtra, minT, maxT]);
			const aux = auxBillSummary(data, auxShape, pricing, monthly, fx, costEnabled);
			const hasSubagentToggle = typeof onSubagentViewChange === "function";
			const pendingNote = pending ? t("usageFamilyDetailLoading") : null;
			const nodes = [];
			if (pending) {
				// 图表骨架加载中的低调状态提示：只占这一行左侧，
				// 不替代主图、不改变舞台高度；单行省略、不换行（完整文案在
				// title 里悬停可看），数据到达后同位置换成真实控件。
				nodes.push(jsx("span", { key: "pending", className: "dp_uvNote dp_uvPlotPendingNote", role: "status", title: pendingNote, children: pendingNote }));
			} else if (aux.count > 0) {
				nodes.push(
					jsx("span", { key: "auxname", className: "dp_auxBillName", children: t("detailAuxTitle") }),
					jsx("span", { key: "auxline", children: fill(t("detailAuxLine"), { s: aux.searchN, t: aux.titleN }) }),
				);
				if (aux.timelineN > 0) nodes.push(jsx("span", { key: "auxtl", children: fill(t("detailAuxTimeline"), { n: aux.timelineN }) }));
				if (aux.timelineFailN > 0) nodes.push(jsx("span", { key: "auxfail", className: "dp_auxFail", children: fill(t("detailAuxFailures"), { n: aux.timelineFailN }) }));
				if (costEnabled && aux.cost > 0) nodes.push(jsx("span", { key: "auxcost", children: `≈${moneyCny(aux.cost)}` }));
			}
			nodes.push(jsxs("span", { key: "controls", className: "dp_curveArmRow", children: [
				// pending 时「不显示闲置」还没有可判定的空档：按钮先以禁用态
				// 占位，避免它随数据到达突然出现把右侧控件挤动。
				(pending || idleSpans.length > 0) && typeof onToggleHideIdle === "function" && jsx(PillBtn, {
					active: hideIdle,
					disabled: pending,
					onClick: onToggleHideIdle,
					title: t("usageHideIdleHint"),
					children: t("usageHideIdle"),
				}),
				hasSubagentToggle && jsx(PillBtn, {
					active: subagentView,
					disabled: pending || !subagentReady,
					onClick: () => { if (!pending && subagentReady) onSubagentViewChange(!subagentView); },
					title: subagentReady ? fill(t("usageSubagentViewHint"), { n: subagentCount }) : t("usageSubagentLoading"),
					children: t("usageSubagentView"),
				}),
				...breakArmControlNodes({ breaks, breakArmed, onBreakArmToggle, t, breakDragBridge, locked: pending }),
			] }));
			return jsx("div", { className: `dp_auxBill dp_uvPlotHead${pending ? " dp_uvPlotPending" : ""}`, children: nodes });
		}

		/** Compact arm-only toolbar for the turn layer; rendered inside
		 *  UsageStepMix's own range/reset row (normal and spotlight). */
		export function SessionTurnTools({ breaks = [], breakArmed = false, onBreakArmToggle = null, t, breakDragBridge = null }) {
			return jsx("span", { className: "dp_curveArmRow", children: breakArmControlNodes({ breaks, breakArmed, onBreakArmToggle, t, breakDragBridge }) });
		}

		/** Below-stage analysis footer: break chips, count, zoom reset and the
		 *  real-time segment table. Never unmounted by overview/turn swaps and
		 *  never needs pointer events from a plot. skeleton 模式是同一组件、
		 *  同一套容器的加载变体：真实 .dp_sessDetailChrome / .dp_breakRow /
		 *  .dp_segTable 网格与行高原样保留，提示行与表头是真实静态文案，
		 *  数据格换静态灰线；唯一可读的加载状态由 `status` 节点传入
		 *  （role=status），其余骨架整体 aria-hidden。不编造断点/分段数据。 */
		export function SessionAnalysisFooter({
			data = null, events = EMPTY_DETAIL_ACTIVITY, turns = EMPTY_DETAIL_ACTIVITY,
			breaks = [], onBreakRemove = null,
			t, pricing = [], fx = {}, monthly = [], costEnabled = true, models = EMPTY_DETAIL_MODELS, catalog = null, names = null,
			zoom = null, onZoomReset = null,
			skeleton = false, status = null,
		}) {
			const modelSig = Array.isArray(models) ? models.map(String).join("\u0000") : "";
			const ev = useMemo(() => {
				const modelSet = modelFilterSet("", models);
				return (Array.isArray(events) ? events : [])
					.filter((e) => e !== null && typeof e === "object" && Number.isFinite(e.t) && keyMatchesFilter(modelSet, e.key))
					.sort((a, b) => a.t - b.t);
			}, [events, modelSig]);
			const turnList = Array.isArray(turns) ? turns : [];
			const minT = ev.length > 0 ? ev[0].t : 0;
			const maxT = ev.length > 0 ? ev[ev.length - 1].t : 1;
			const segments = useMemo(() => breaksSegments(ev, breaks, { pricing, fx, monthly, models, catalog }),
				[ev, breaks, pricing, fx, monthly, modelSig, catalog]);
			const chipWin = zoom === null || zoom === undefined ? null : curveClampWindow(zoom.from, zoom.to, minT, maxT, MIN_ZOOM_MS);
			if (skeleton) {
				return jsxs("div", { className: "dp_sessDetailChrome", children: [
					jsxs("div", { className: "dp_breakRow", children: [
						jsx("span", { className: "dp_breakHint", "aria-hidden": "true", children: t("sessionAddBreak") }),
						jsx("span", { className: "dp_breakCount", "aria-hidden": "true", children: `${t("sessionBreaks")} 0/${MAX_SESSION_BREAKS}` }),
						status !== null && status !== undefined ? status : null,
					] }, "breaks"),
					jsx("div", { className: "dp_segTable", "aria-hidden": "true", children: [
						jsxs("div", { className: "dp_tableRow dp_tableHead", children: [
							jsx("span", { children: t("sessionSegment") }),
							jsx("span", { children: `${t("sessionSegFrom")} → ${t("sessionSegTo")}` }),
							jsx("span", { children: t("sessionTopModel") }),
							jsx("span", { className: "dp_thNum", children: t("colTokens") }),
							jsx("span", { className: "dp_thNum", children: t("chipCost") }),
						] }, "head"),
						jsxs("div", { className: "dp_tableRow dp_uvSkRow", children: [
							jsx("span", { className: "dp_tableRank", children: jsx(SkeletonLine, { className: "dp_uvSkCell" }) }),
							jsx("span", { className: "dp_tableName", children: jsx(SkeletonLine, { className: "dp_uvSkCell" }) }),
							jsx("span", { className: "dp_tableName", children: jsx(SkeletonLine, { className: "dp_uvSkCell" }) }),
							jsx("span", { className: "dp_tableNum", children: jsx(SkeletonLine, { className: "dp_uvSkCell" }) }),
							jsx("span", { className: "dp_tableNum", children: jsx(SkeletonLine, { className: "dp_uvSkCell" }) }),
						] }, "skrow"),
					] }, "segments"),
				] });
			}
			return jsx("div", { className: "dp_sessDetailChrome", children: [
				jsxs("div", { className: "dp_breakRow", children: [
					jsx("span", { className: "dp_breakHint", children: t("sessionAddBreak") }),
					zoom !== null && zoom !== undefined && chipWin !== null && jsx("button", {
						type: "button", className: "dp_breakChip dp_zoomReset",
						onClick: () => { if (typeof onZoomReset === "function") onZoomReset(); },
						title: t("sessionZoomReset"),
						children: `${t("sessionZoomed")} ${fmtClockMs(chipWin.from)} → ${fmtClockMs(chipWin.to)} · ${t("sessionZoomReset")}`,
					}),
					jsx("span", { className: "dp_breakCount", children: `${t("sessionBreaks")} ${breaks.length}/${MAX_SESSION_BREAKS}` }),
					breaks.map((b) => {
						const bt = turnList.find((tr) => tr.start === b);
						return jsx("button", {
							key: b, type: "button", className: "dp_breakChip",
							onClick: () => { if (typeof onBreakRemove === "function") onBreakRemove(b); },
							title: bt?.preview ?? undefined,
							children: `✕ ${fmtClockMs(b)}${bt?.preview ? ` · ${bt.preview}` : ""}`,
						});
					}),
				] }, "breaks"),
				jsxs("div", { className: "dp_segTable", children: [
					jsxs("div", { className: "dp_tableRow dp_tableHead", children: [
						jsx("span", { children: t("sessionSegment") }),
						jsx("span", { children: `${t("sessionSegFrom")} → ${t("sessionSegTo")}` }),
						jsx("span", { children: t("sessionTopModel") }),
						jsx("span", { className: "dp_thNum", children: t("colTokens") }),
						jsx("span", { className: "dp_thNum", children: t("chipCost") }),
					] }),
					segments.map((seg, i) => {
						const inSide = (seg.tokens.input || 0) + (seg.tokens.cacheRead || 0) + (seg.tokens.cacheWrite || 0);
						const range = `${fmtClockMs(seg.from)} → ${fmtClockMs(seg.to)}`;
						const tokenTotal = (seg.tokens.input || 0) + (seg.tokens.output || 0) + (seg.tokens.cacheRead || 0) + (seg.tokens.cacheWrite || 0);
						const isGap = (Array.isArray(seg.models) ? seg.models.length : 0) === 0 && tokenTotal === 0;
						const top = seg.models && seg.models[0];
						const topKey = top ? splitModelKey(top.key) : null;
						const topLabel = top
							? (typeof names?.fullLabelOf === "function" ? names.fullLabelOf(top.provider ?? topKey.provider, topKey.model) : topKey.model)
							: "—";
						const cost = costCell(seg.cost, seg.monthly, costEnabled, t);
						return jsxs("div", { className: "dp_tableRow", children: [
							jsx("span", { className: "dp_tableRank", children: String(i + 1) }),
							jsx("span", { className: "dp_tableName", title: range, children: range }),
							jsx("span", { className: "dp_tableName", title: isGap ? t("sessionGapHint") : topLabel, children: isGap ? t("sessionGap") : topLabel }),
							jsx("span", {
								className: "dp_tableNum",
								title: isGap ? t("sessionGapHint") : `${fill(t("inOf"), { n: fmtTokens(inSide) })} / ${fill(t("outOf"), { n: fmtTokens(seg.tokens.output || 0) })}`,
								children: isGap ? "—" : fmtTokens(tokenTotal),
							}),
							jsx("span", { className: "dp_tableNum", children: isGap ? "—" : cost }),
						] }, i);
					}),
				] }, "segments"),
			] });
		}

		/** Project × session detail panel: per-project session lists with the
		 *  subagent subtotal (count / tokens / cost), and per-session break
		 *  analysis on demand. `focusSessionId` (the `/pulse` menu row's own
		 *  session) pins its row to the top of its group, badges it, and
		 *  auto-expands the group once. */
		/** Relative trailing label for a session row's anchor day ("3 天前"),
		 *  bucketed by the official relativeTime with this plugin's words.
		 *  Prefers the fold's `lastAt` — the newest event time the unit saw,
		 *  so the label reads from a real instant ("1 小时前" for a session
		 *  active an hour ago, even on its creation day); rows folded before
		 *  version 15 carry no stamp and fall back to the anchor day's noon.
		 *  Null when the primitive is absent or neither field is usable. */
		function relLabel(row, t) {
			if (relativeTimePrim === null) return null;
			const lastAt = typeof row?.lastAt === "number" && Number.isFinite(row.lastAt) && row.lastAt > 0 ? row.lastAt : null;
			const day = typeof row?.day === "string" && row.day.length === 10 ? row.day : null;
			const at = lastAt ?? (day !== null ? new Date(`${day}T12:00:00`).getTime() : null);
			if (!Number.isFinite(at)) return null;
			const bucket = relativeTimePrim(at, Date.now());
			const key = bucket.unit === "now" ? "relNow" : `rel${bucket.unit[0].toUpperCase()}${bucket.unit.slice(1)}`;
			return fill(t(key), { n: bucket.n });
		}
		/** The label's hover title: the real last-activity instant when the
		 *  fold carries it, the anchor day otherwise. */
		function relTitle(row) {
			const lastAt = typeof row?.lastAt === "number" && Number.isFinite(row.lastAt) && row.lastAt > 0 ? row.lastAt : null;
			if (lastAt !== null) return new Date(lastAt).toLocaleString();
			return typeof row?.day === "string" ? row.day : undefined;
		}

		export function SessionsPanel({ groups = [], costEnabled = true, pricing = [], fx = {}, monthly = [], models = [], auxShape = null, catalog = null, names, t, focusSessionId = null, onOpenUsage = null }) {
			const linkMode = typeof onOpenUsage === "function";
			const archivedIds = useArchivedSessionIds();
			// 每行的「sub N」家族徽标口径：全部后代子代理会话数（递归、去重），
			// 与用量页 Seg 的「含子代理（N）」一致，不是只数直接子代理。量级
			// 小，O(n²) 的递归查法可接受。
			const familyRows = useMemo(() => {
				const rows = [];
				for (const g of groups) for (const s of g.sessions ?? []) rows.push(s);
				return rows;
			}, [groups]);
			const descendantsOf = (id) => (id === null || id === undefined ? 0 : usageFamilyOf(familyRows, id).length);
			/** 工作区分组展开态随「退出保留」恢复/落盘——重开观测台时分组
			 *  必须还是展开的样子，否则恢复了的明细藏在折叠组里看不见。 */
			const [open, setOpen] = useState(() => {
				if (loadPanels().rememberView === false) return new Set();
				const stored = loadViewSnapshot()?.openGroups;
				return new Set(Array.isArray(stored) ? stored.filter((x) => typeof x === "string") : []);
			});
			useEffect(() => {
				if (loadPanels().rememberView === false) return;
				saveViewSnapshot({ openGroups: [...open] });
			}, [open]);
			/** 打开的会话明细随「退出保留」恢复/落盘（null = 全部收起）。 */
			const [detail, setDetail] = useState(() => loadSessionDetailSnapshot()?.id ?? null);
			const openDetail = (id) => {
				setDetail(id);
				saveSessionDetailSnapshot(typeof id === "string" && id !== "" ? id : null, []);
			};
			/** 恢复的明细若藏在折叠的分组里，自动展开那个分组——「回到原画
			 *  面」的意思是断点分析直接可见，不是要用户手工把路重新点开。 */
			const detailAutoOpened = useRef(false);
			useEffect(() => {
				if (detailAutoOpened.current || detail === null || groups.length === 0) return;
				for (const g of groups) {
					if ((g.sessions ?? []).some((s) => String(s?.id) === String(detail))) {
						detailAutoOpened.current = true;
						const name = g.project === null ? t("noWorkspace") : g.project;
						setOpen((prev) => (prev.has(name) ? prev : new Set(prev).add(name)));
						break;
					}
				}
			});
			const isCurrent = (s) => focusSessionId !== null && focusSessionId !== undefined
				&& s?.id !== null && s?.id !== undefined && String(s.id) === String(focusSessionId);
			const autoOpened = useRef(false);
			useEffect(() => {
				if (autoOpened.current || focusSessionId === null || focusSessionId === undefined) return;
				for (const g of groups) {
					if ((g.sessions ?? []).some(isCurrent)) {
						autoOpened.current = true;
						const name = g.project === null ? t("noWorkspace") : g.project;
						setOpen((prev) => {
							if (prev.has(name)) return prev;
							const next = new Set(prev);
							next.add(name);
							return next;
						});
						break;
					}
				}
			});
			const toggleProject = (label) => setOpen((prev) => {
				const next = new Set(prev);
				if (next.has(label)) next.delete(label); else next.add(label);
				return next;
			});
			if (groups.length === 0) {
				return jsx("div", { className: "dp_setMsg", children: t("sessionNoUsage") });
			}
			return jsxs("div", { className: "dp_sessList", children: groups.map((group) => {
				const name = group.project === null ? t("noWorkspace") : group.project;
				const expanded = open.has(name);
				const subCost = group.subagentSessions === 0 ? "—"
					: costCell(group.subagentCost, group.subagentMonthly, costEnabled, t);
				const sessions = focusSessionId === null ? group.sessions
					: [...group.sessions].sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a)));
				// 会话入口只给主会话开门：子代理不是独立的「会话」入口，
				// 它们的用量归在父会话「用量」页的「含子代理」汇总里。
				const listed = linkMode ? sessions.filter((s) => s.subagent !== true) : sessions;
				return jsxs("div", { className: "dp_sessGroup", children: [
					jsxs("button", { type: "button", className: "dp_sessHead", onClick: () => toggleProject(name), children: [
						jsx("span", { className: "dp_sessName", children: name }),
						jsx("span", { className: "dp_sessMeta", children: [
							fill(t("sessionMainCount"), { n: group.mainSessions }),
							!linkMode && group.subagentSessions > 0 ? ` · ${fill(t("sessionSubCount"), { n: group.subagentSessions })}` : "",
						].join("") }),
						!linkMode && group.subagentSessions > 0 && jsx("span", { className: "dp_sessSubTotal", children: fill(t("sessionSubTotal"), {
							tokens: fmtTokens((group.subagentTokens.input || 0) + (group.subagentTokens.output || 0) + (group.subagentTokens.cacheRead || 0) + (group.subagentTokens.cacheWrite || 0)),
							cost: subCost,
						}) }),
						jsx("span", { className: "dp_sessToggle", children: expanded ? t("sessionCollapse") : t("sessionExpand") }),
					] }),
					expanded && jsxs("div", { className: "dp_sessBody", children: [
						listed.map((s) => {
							const { provider: sp, model: sm } = splitModelKey(s.topModel ?? "");
							const modelLabel = s.topModel !== null && s.topModel !== undefined
								? (typeof names?.labelOf === "function" ? names.labelOf(sp, sm) : sm) : "—";
							// A flat monthly subscription bills no marginal cost:
							// show the badge instead of a bogus 0.00 price.
							const cost = costCell(s.cost, s.monthly, costEnabled, t);
							const detailOpen = !linkMode && detail === s.id;
							const modelRow = (mr) => {
								const rm = mr.model ?? splitModelKey(mr.key).model;
								const rp = mr.provider ?? splitModelKey(mr.key).provider;
								const mrLabel = (typeof names?.fullLabelOf === "function" ? names.fullLabelOf(rp, rm) : rm) || "—";
								const mrCost = costCell(mr.cost, mr.monthly, costEnabled, t);
								return jsxs("div", { className: "dp_sessModelRow", children: [
									jsx("span", { className: "dp_sessModelName", title: mrLabel, children: mrLabel }),
									jsx("span", { className: "dp_sessNum", children: fmtTokens((mr.tokens.input || 0) + (mr.tokens.output || 0) + (mr.tokens.cacheRead || 0) + (mr.tokens.cacheWrite || 0)) }),
									jsx("span", { className: "dp_sessNum", children: mrCost }),
								] }, mr.key);
							};
							const current = isCurrent(s);
							const archived = s.id !== null && s.id !== undefined && archivedIds.has(s.id);
							const nest = Number.isFinite(s.nestDepth) ? s.nestDepth : 0;
							// A subagent goes by its own descriptor label; the LLM title
							// (for a subagent a fragment of its delegation prompt, for a
							// forked one the parent's title) stays on hover.
							const name = s.label ?? s.title ?? (s.id === null || s.id === undefined ? "—" : String(s.id).slice(-8));
							return jsxs("div", {
								className: `dp_sessRow${nest > 0 ? " dp_sessRowChild" : ""}${current ? " dp_sessRowCurrent" : ""}${linkMode && !archived ? " dp_sessRowLink" : ""}`,
								style: nest > 0 ? { "--dp-nest": nest } : undefined,
								onClick: linkMode && !archived ? () => onOpenUsage(s.id) : undefined,
								children: [
							jsx(Tag, { tone: "neutral", fallbackClass: s.subagent ? "dp_sessBadge dp_sessBadgeSub" : "dp_sessBadge", children: s.subagent ? t("sessionSub") : t("sessionMain") }),
							archived && jsx(Tag, { tone: "neutral", fallbackClass: "dp_sessBadge dp_sessBadgeArchived", children: t("sessionArchived") }),
								current && jsx(Tag, { tone: "solid", fallbackClass: "dp_sessBadge dp_sessBadgeCurrent", children: t("sessionCurrent") }),
								// 辅助调用徽标：纯文本「搜索 ×N」，不用 emoji。计数是
								// 该会话在窗口内的实测请求次数，与模型筛选一致。
								s.auxSearch > 0 && jsx(Tag, { tone: "info", fallbackClass: "dp_sessBadge", children: fill(t("auxBadge"), { n: s.auxSearch }) }),
								// 家族徽标：sub + 全部后代子代理会话数（递归去重，与用量
								// 页「含子代理（N）」同一口径），token 与份额不再上徽标。
								descendantsOf(s.id) > 0 && jsx(Tag, { tone: "neutral", fallbackClass: "dp_sessBadge dp_sessFamily", children: fill(t("sessionFamily"), { n: descendantsOf(s.id) }) }),
								jsx("span", { className: "dp_sessTitle", title: s.label !== null && s.label !== undefined ? (s.title ?? undefined) : undefined, children: name }),
								(s.day || s.lastAt) && jsx("span", { className: "dp_sessRel", title: relTitle(s), children: relLabel(s, t) }),
								jsx("span", { className: "dp_sessModel", title: modelLabel, children: modelLabel }),
								jsx("span", { className: "dp_sessNum", children: fmtTokens(s.total ?? ((s.tokens.input || 0) + (s.tokens.output || 0) + (s.tokens.cacheRead || 0) + (s.tokens.cacheWrite || 0))) }),
								jsx("span", { className: "dp_sessNum", children: cost }),
								!linkMode && jsx(Btn, { variant: "ghost", size: "sm", fallbackClass: "dp_miniBtn", onClick: () => openDetail(detailOpen ? null : s.id), children: t("sessionOpenDetail") }),
								/** 归因行只在真正拆分时展开：单路由会话的归因行永远
								 *  与主行同 token 数，摊平层级还挤掉一行视距。 */
								!linkMode && Array.isArray(s.modelRows) && s.modelRows.length > 1 && jsx("div", { className: "dp_sessModels", children: s.modelRows.map(modelRow) }),
								detailOpen && jsx(SessionDetail, { key: s.id, sessionId: s.id, pricing, fx, monthly, costEnabled, models, auxShape, catalog, names, t }),
							] }, s.id ?? i);
							}),
					] }),
				] }, name);
			}) });
		}
		//#endregion

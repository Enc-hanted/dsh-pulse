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
import { useZoomViewport, DRAG_START_PX } from "./use-zoom-viewport.js";
import { PulseProgress } from "./pulse-progress.js";
import { atlasCanvasSupported, resolveAtlasCurveColors, drawCurveAtlas } from "./usage/atlas-draw.js";
import { atlasLanePlan, atlasLaneBand, atlasLaneHit, atlasLaneTurnAt, ATLAS_LANE_EMPTY } from "./usage/atlas-lanes.js";
import { AUX_CALL_FEE, AUX_PRICE_AS, AUX_SHAPE, CURVE_IDLE_MIN_MS, MAX_SESSION_BREAKS, breaksSegments, curveClampWindow, curveGapMap, curveIdleSpans, curvePointerAction, curveSnapToTurns, curveZoomThreshold, fmtClockMs, fxRateOf, isOfficialProvider, keyMatchesFilter, modelFilterSet, modelKey, moneyCny, monthlySetOf, splitModelKey, usageFamilyOf } from "./../view.js";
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
		function CurveCanvas({ events, turns, breaks, idleSpans = [], zoom, onZoomCommit = null, onBreakAdd = null, onBreakRemove = null, onTurnDrill = null, breakArmed = false, onBreakArmToggle = null, highlightTurn = null, hideIdle = true, minT, maxT, fullSpan, t, laneMode = false, breakDragBridge = null, wheelBridge = null }) {
			const svgRef = useRef(null);
			const [breakDragPreview, setBreakDragPreview] = useState(null);
			const dragTargetRef = useRef(null);
			// Canvas 密图层：失败时立即可回退旧 SVG（curveCanvasBroken），不让
			// 一张空白曲线成为不可恢复的状态。
			const [curveCanvasBroken, setCurveCanvasBroken] = useState(false);
			const [curveRedrawTick, setCurveRedrawTick] = useState(0);
			const curveColorsRef = useRef(null);
			const curveThemeRef = useRef(null);
			const canCanvas = atlasCanvasSupported() && curveCanvasBroken === false;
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
			// 「不显示闲置」开关由 SessionDetail 的头部控件区持有；这里只读值。
			// 隐藏时把「未激活」时段映射为 0 宽（不是旧的空档压缩带）。
			const idleMap = useMemo(() => (hideIdle && idleSpans.length > 0 ? curveGapMap(minT, maxT, idleSpans, 0) : null), [hideIdle, idleSpans, minT, maxT]);
			const idleMapRef = useRef(idleMap);
			idleMapRef.current = idleMap;
			// Latest-ref mirror: handlers bound once must call THIS render's
			// callbacks (the parent's onZoomChange closes over its drill state)
			// and this render's turns.
			const cbRef = useRef({});
			cbRef.current = { onZoomCommit, onBreakAdd, onBreakRemove, onTurnDrill, turns, breakArmed, breakArmToggle: onBreakArmToggle };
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
				if (next !== null) maybeFocusHoveredLane(next);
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
			const zoomApi = useZoomViewport({
				fullWin: { from: minT, to: maxT },
				initialWin: zoom === null || zoom === undefined
					? { from: minT, to: maxT }
					: curveClampWindow(zoom.from, zoom.to, minT, maxT, MIN_ZOOM_MS),
				clamp: (f, t2) => curveClampWindow(f, t2, minT, maxT, MIN_ZOOM_MS),
				anchorZoom: curveAnchorZoom,
				onSettle: settleZoom,
			});
			const { view, viewRef, targetRef, animateTo } = zoomApi;
			// 固定绘图区内的多泳道 LOD：只让重叠的回合带在 0→1 的权重里
			// 从满高分到各自行，不改变画布尺寸、外层卡片或任何文档流布局。
			// 无 Canvas（含 Node 冒烟）时直接画最终分道结果，保留 SVG 回退。
			const lanePlan = laneMode === true ? atlasLanePlan(turns, view, { idleMap, minT, maxT }) : ATLAS_LANE_EMPTY;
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
			const stickyLanePlan = laneMode === true ? (lanePlan.active === true ? lanePlan : lastLanePlanRef.current) : ATLAS_LANE_EMPTY;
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
						const rect = svgRef.current?.getBoundingClientRect?.();
						if (rect) zoomApi.wheelAt(e, rect);
					});
				}
				const el = svgRef.current;
				if (!el) return undefined;
				// 目标视窗为锚定基准：连续滚动只改目标（锚点在鼠标下不动），
				// 显示值由 chase 循环追，绝不每事件重启。delta 归一与增益在
				// 引擎的 bindWheel 里，gap 压缩锚点数学在本组件的
				// curveAnchorZoom 里（经引擎 latest-ref 读取）。
				return zoomApi.bindWheel(el);
			}, [minT, maxT, fullSpan, wheelBridge, wheelRevision]);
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
			// Drag-from-button placement: the plot is the drop target; only a
			// valid pointer over the curve surface previews/commits a time.
			const dragProbe = (clientX, clientY) => {
				const rect = svgRef.current?.getBoundingClientRect?.();
				if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
				if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
				const span = Math.max(1, viewRef.current.to - viewRef.current.from);
				return curveSnapToTurns(tAt(clientX), turns, span, rect.width, SNAP_PX);
			};
			dragTargetRef.current = {
				previewAt(clientX, clientY) {
					const time = dragProbe(clientX, clientY);
					setBreakDragPreview(time);
					return time;
				},
				dropAt(clientX, clientY) {
					const time = dragProbe(clientX, clientY);
					setBreakDragPreview(null);
					if (time === null) return false;
					if (typeof cbRef.current.onBreakAdd === "function") cbRef.current.onBreakAdd(time);
					if (typeof cbRef.current.breakArmToggle === "function") cbRef.current.breakArmToggle(false);
					return true;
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
			/** 泳道里的焦点延续：指针已经落在某一条具体回合带内时，继续
			 *  滚轮放大到与点选相同的判定阈值，就在落定这一刻走同一个
			 *  onTurnDrill。只用最终视窗与指针位置重新命中，绝不挑「重叠
			 *  最多」的回合；没有唯一命中（如行间缝）就不触发。 */
			function maybeFocusHoveredLane(next) {
				if (laneMode !== true || typeof cbRef.current.onTurnDrill !== "function") return;
				const ptr = lastPointerRef.current;
				const rect = svgRef.current?.getBoundingClientRect?.();
				if (ptr === null || ptr === undefined || !Number.isFinite(ptr.x) || !Number.isFinite(ptr.y)) return;
				if (rect === null || rect === undefined || !(rect.width > 0) || !(rect.height > 0)) return;
				const turnsNow = cbRef.current.turns ?? [];
				const planNow = atlasLanePlan(turnsNow, next, { idleMap, minT, maxT });
				if (planNow.active !== true) return;
				const candidate = atlasLaneTurnAt(turnsNow, next, planNow, {
					ratio: (ptr.x - rect.left) / rect.width,
					y: (ptr.y - rect.top) / rect.height,
				}, { idleMap, minT, maxT });
				if (candidate === null) return;
				const tr = turnsNow[candidate];
				if (tr === undefined || tr === null || !Number.isFinite(tr.end) || !(tr.end > tr.start)) return;
				if (curveZoomThreshold(Math.max(1, next.to - next.from), Math.max(1, tr.end - tr.start), false) !== "enter") return;
				cbRef.current.onTurnDrill(candidate, bandRectFor(candidate, next, planNow, 1));
			}
			const endGesture = (e) => {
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
					// 断点红线/热区单击永远是最高优先级。
					if (typeof cbRef.current.onBreakRemove === "function") cbRef.current.onBreakRemove(g.breakHit);
				} else if (action === "zoomSelection") {
					// The band zooms by its exact times — no turn snapping here.
					animateTo(curveClampWindow(Math.min(g.t1, g.t2), Math.max(g.t1, g.t2), minT, maxT, MIN_ZOOM_MS));
				} else if (action === "placeBreak") {
					if (cbRef.current.breakArmed === true) {
						// 两段式打断点：armed 后这一次单击才真正落点（弱吸附回合
						// 起点），落完自动解除。没 armed 的单击不再落断点。
						const snapped = curveSnapToTurns(g.t1, cbRef.current.turns ?? [], Math.max(1, viewRef.current.to - viewRef.current.from), width, SNAP_PX);
						if (typeof cbRef.current.onBreakAdd === "function") cbRef.current.onBreakAdd(snapped);
						if (typeof cbRef.current.breakArmToggle === "function") cbRef.current.breakArmToggle(false);
					} else {
						// 新模式：回合带内单击 → 下钻该回合（带原格矩形做 FLIP）；
						// 带外空白单击什么都不做。
						const hits = turnHitsAt(e.clientX, e.clientY);
						const band = hits.length > 0 ? hits[0] : null;
						if (band !== null && typeof cbRef.current.onTurnDrill === "function") {
							cbRef.current.onTurnDrill(band, bandRect(band));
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
			// SVG 回退路径才需要拼 points 字符串；Canvas 路径在绘制函数里
			// 直接按视窗画可见点。
			const points = canCanvas ? "" : [{ t: view.from, y: startY }, ...visible, { t: view.to, y: lastY }]
				.map((p) => `${x(p.t).toFixed(2)},${y(p.y).toFixed(2)}`)
				.join(" ");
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
			const dwellEntries = dwellHits.map((i) => ({ i, entryInfo: turnInfoOf(i) })).filter((entry) => entry.entryInfo !== null);
			const dwellInfo = dwellEntries.length > 0 ? dwellEntries[0].entryInfo : null;
			const dwellLeft = dwellInfo === null ? "50%"
				: (dwellEntries.length > 1 && lastPointerRef.current !== null ? pctAt(tAt(lastPointerRef.current.x)) : dwellInfo.left);
			const drillDwell = (i) => {
				if (typeof cbRef.current.onTurnDrill !== "function") return;
				cbRef.current.onTurnDrill(i, bandRect(i));
				hideDwell();
			};
			const selFrom = gesture !== null && gesture.mode === "select" ? Math.min(gesture.t1, gesture.t2 ?? gesture.t1) : null;
			const selTo = gesture !== null && gesture.mode === "select" ? Math.max(gesture.t1, gesture.t2 ?? gesture.t1) : null;
			const anchor = anchorRef.current;
			const laneBandAt = (index) => atlasLaneBand(stickyLanePlan, index, canCanvas ? laneMixShown : laneTarget, H);
			const hoverBandRect = hoverTurn !== null && turns[hoverTurn] !== undefined ? {
				x: x(turns[hoverTurn].start),
				width: Math.max(0, x(turns[hoverTurn].end ?? turns[hoverTurn].start) - x(turns[hoverTurn].start)),
				top: laneBandAt(hoverTurn).top,
				bottom: laneBandAt(hoverTurn).bottom,
			} : null;
			const surfaceClassName = `dp_turnSvg${hoverBreak !== null && gesture === null ? " dp_curveBreakHot" : ""}${hoverTurn !== null && breakArmed === false && gesture === null && typeof cbRef.current.onTurnDrill === "function" ? " dp_curveBandHot" : ""}`;
			const onCurvePointerMove = (e) => {
				if (gestureRef.current !== null) moveGesture(e);
				else {
					lastPointerRef.current = { x: e.clientX, y: e.clientY };
					const hits = turnHitsAt(e.clientX, e.clientY);
					setHoverTurn(hits.length > 0 ? hits[0] : null);
					setHoverBreak(breakAt(e.clientX));
					scheduleDwell(hits);
				}
			};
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
					drawCurveAtlas(ctx, {
						width: rect.width, height: rect.height,
						cum, view, fullYMax, minT, maxT, idleMap, turns, breaks,
						hoverTurn, hoverBreak, highlightTurn, selFrom, selTo,
						anchorT: anchorRef.current === null ? null : anchorRef.current.t,
						colors: curveColorsRef.current,
						lanes: stickyLanePlan, laneMix: laneMixShown,
					});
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
			return jsxs("div", { className: "dp_curveWrap", onPointerLeave: () => { lastPointerRef.current = null; setHoverTurn(null); setHoverBreak(null); hideDwell(); }, children: [
				breakDragPreview !== null && jsxs("div", {
					className: "dp_curveDragGuide", style: { left: pctAt(breakDragPreview) }, "aria-hidden": true,
					children: jsx("span", { className: "dp_curveDragTag", children: fmtClockMs(breakDragPreview) }),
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
						turns.map((tr, i) => {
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
						turns.map((tr, i) => {
							const hot = highlightTurn === i + 1;
							const band = laneBandAt(i);
							const bandH = Math.max(0, band.bottom - band.top);
							// 弱提示：zoom candidate 只画细描边（不再整块蓝填充、
							// 不再加粗蓝线——那是抢 hover 的假高亮）。
							const endX = Number.isFinite(tr.end) ? x(tr.end) : null;
							const nextStartX = turns[i + 1] !== undefined ? x(turns[i + 1].start) : null;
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
						jsx("polyline", { key: "line", points, fill: "none", stroke: "var(--dsw-alias-state-business-primary)", strokeWidth: 2 }),
						breaks.map((b, i) => {
							const hot = hoverBreak === b;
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
				// 「＋ 打打断点」两段式落点：armed 后下一次有效单击才落，Esc/
				// 再点取消；已达上限就禁用。优先级低于断点红线的删除。
				gesture !== null && gesture.mode === "select" && selFrom !== null && jsx("span", {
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
		export function SessionDetail({ sessionId, pricing = [], fx = {}, monthly = [], costEnabled = true, models = EMPTY_DETAIL_MODELS, auxShape = null, catalog = null, names, t, zoom: zoomProp = undefined, onZoomChange = null, onZoomReset = null, onTurnDrill = null, zoomHint = null, highlightTurn = null, preloaded = undefined, activityExtra = EMPTY_DETAIL_ACTIVITY, subagentView = false, subagentReady = false, subagentCount = 0, onSubagentViewChange = null, laneMode = false, breaks: breaksProp = undefined, breakArmed: breakArmedProp = undefined, onBreakAdd = null, onBreakRemove = null, onBreakArmToggle = null, hideIdle: hideIdleProp = undefined, onHideIdleChange = null, chrome = "full", breakDragBridge = null, wheelBridge = null }) {
			// Hooks first — every render path (loading / error / ready) must
			// call the same hook set in the same order, or React throws #310.
			const [state, setState] = useState(() => preloaded !== undefined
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
				if (preloaded !== undefined) {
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
			}, [sessionId, preloaded]);
			// The event window is computed before the early returns so the
			// wheel effect below binds to stable minT/maxT on every path.
			// Derive ONCE per (payload, model filter): every parent re-render
			// (zoom commit, hover, drill state) must not re-filter and re-sort
			// the whole event list or hand new array identities to children.
			const modelSig = Array.isArray(models) ? models.map(String).join("\u0000") : "";
			const events = useMemo(() => {
				const modelSet = modelFilterSet("", models);
				return (Array.isArray(state.data?.events) ? state.data.events : [])
					.filter((e) => e !== null && typeof e === "object" && keyMatchesFilter(modelSet, e.key))
					.sort((a, b) => a.t - b.t);
			}, [state.data, modelSig]);
			const minT = events.length > 0 ? events[0].t : 0;
			const maxT = events.length > 0 ? events[events.length - 1].t : 1;
			const fullSpan = Math.max(1, maxT - minT);
			// All hooks stay above the early returns: loading / error / ready
			// must call the same hook set in the same order.
			const turns = useMemo(() => (Array.isArray(state.data?.turns) ? state.data.turns : []), [state.data]);
			const stepStarts = useMemo(() => (Array.isArray(state.data?.turnDetails) ? state.data.turnDetails : [])
				.flatMap((d) => Array.isArray(d?.steps) ? d.steps : [])
				.map((st) => st?.start)
				.filter((x) => Number.isFinite(x)), [state.data]);
			const idleSpans = useMemo(() => curveIdleSpans(turns, events, CURVE_IDLE_MIN_MS, [
				...stepStarts,
				...(Array.isArray(activityExtra) ? activityExtra : []),
			], { includeTurnGaps: true, minT, maxT }), [turns, events, stepStarts, activityExtra, minT, maxT]);
			const segments = useMemo(() => (state.status === "ready" ? breaksSegments(events, breaks, { pricing, fx, monthly, models, catalog }) : []),
				[state.status, events, breaks, pricing, fx, monthly, modelSig, catalog]);
			const idleGapCount = idleSpans.length;
			/** The committed window for the reset chip's label (null = whole
			 *  session). The animated viewport lives inside CurveCanvas; the
			 *  chip speaks only in settled terms. */
			const chipWin = zoom === null || zoom === undefined ? null : curveClampWindow(zoom.from, zoom.to, minT, maxT, MIN_ZOOM_MS);
			if (state.status === "loading") {
				return jsxs("div", { className: "dp_sessDetail", children: [jsx("div", { className: "dp_progressInline", role: "status", children: [
					jsx(PulseProgress, { t, compact: true }),
					jsx("span", { className: "dp_setMsg", children: t("loading") }),
				] })] });
			}
			if (state.status === "error") {
				return jsxs("div", { className: "dp_sessDetail", children: [
					jsx("span", { className: "dp_setMsgErr", children: fill(t("sessionLoadFailed"), { err: state.error }) }),
				] });
			}
			if (events.length === 0) {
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
			// 「＋ 打断点」的两段式状态在这里持有：按钮在辅助调用行（无 aux
			// 事件时同位置给兜底轻量行），不在图内悬浮。
			const armBreak = (next) => {
				if (typeof onBreakArmToggle === "function") { onBreakArmToggle(next); return; }
				setBreakArmed((v) => (typeof next === "boolean" ? next : !v));
			};
			const curve = jsx(CurveCanvas, { events, turns, breaks, idleSpans, zoom, onZoomCommit: setZoom, onBreakAdd: commitBreak, onBreakRemove: removeBreak, onTurnDrill, breakArmed, onBreakArmToggle: armBreak, highlightTurn, hideIdle, minT, maxT, fullSpan, t, laneMode, breakDragBridge, wheelBridge });
			if (chrome === "plot") {
				return jsx("div", { className: "dp_sessDetail dp_sessDetailPlot", children: curve });
			}
			return jsxs("div", { className: "dp_sessDetail", children: [
				jsx(SessionPlotHead, {
					data: state.data, events, turns, activityExtra,
					breaks, breakArmed, onBreakArmToggle: armBreak,
					breakDragBridge,
					hideIdle, onToggleHideIdle: () => { if (typeof onHideIdleChange === "function") onHideIdleChange(!hideIdle); else setHideIdleState((v) => !v); },
					t, pricing, fx, monthly, costEnabled, models, auxShape, catalog,
					subagentView, subagentReady, subagentCount, onSubagentViewChange,
				}),
				curve,
				jsx(SessionAnalysisFooter, {
					data: state.data, events, turns, breaks, onBreakRemove: removeBreak,
					t, pricing, fx, monthly, costEnabled, models, catalog, names,
					zoom, onZoomReset: resetZoom,
				}),
			] });
		}

		/** Break-arm button + armed hint; shared by the overview plot header and
		 *  the compact StepMix header row. At the ceiling it stays visible but
		 *  disabled, so chips/segment rows below never disappear. */
		function breakArmControlNodes({ breaks, breakArmed, onBreakArmToggle, t, breakDragBridge = null }) {
			const armDisabled = breaks.length >= MAX_SESSION_BREAKS;
			const nodes = [];
			if (typeof onBreakArmToggle === "function") {
				const pill = jsx(PillBtn, {
					active: breakArmed,
					disabled: armDisabled && !breakArmed,
					onClick: onBreakArmToggle,
					title: breakArmed ? t("sessionBreakArmedHint") : t("sessionBreakDragHint"),
					children: breakArmed ? t("sessionBreakDisarm") : t("sessionBreakArm"),
				});
				if (breakDragBridge !== null && breakDragBridge !== undefined && typeof breakDragBridge.begin === "function") {
					nodes.push(jsx("span", {
						key: "arm",
						className: "dp_breakDragWrap",
						onPointerDown: (e) => breakDragBridge.begin(e),
						onPointerMove: (e) => breakDragBridge.move(e),
						onPointerUp: (e) => breakDragBridge.end(e),
						onPointerCancel: () => breakDragBridge.cancel(),
						onClickCapture: (e) => {
							if (breakDragBridge.consumeClickSuppression()) { e.preventDefault?.(); e.stopPropagation?.(); }
						},
						children: pill,
					}));
				} else nodes.push(jsx(PillBtn, { key: "arm", ...pill.props }));
			}
			if (breakArmed) nodes.push(jsx("span", { key: "armhint", className: "dp_curveArmHint", children: t("sessionBreakArmedHint") }));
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
			breakDragBridge = null,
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
			const nodes = [];
			if (aux.count > 0) {
				nodes.push(
					jsx("span", { key: "auxname", className: "dp_auxBillName", children: t("detailAuxTitle") }),
					jsx("span", { key: "auxline", children: fill(t("detailAuxLine"), { s: aux.searchN, t: aux.titleN }) }),
				);
				if (aux.timelineN > 0) nodes.push(jsx("span", { key: "auxtl", children: fill(t("detailAuxTimeline"), { n: aux.timelineN }) }));
				if (aux.timelineFailN > 0) nodes.push(jsx("span", { key: "auxfail", className: "dp_auxFail", children: fill(t("detailAuxFailures"), { n: aux.timelineFailN }) }));
				if (costEnabled && aux.cost > 0) nodes.push(jsx("span", { key: "auxcost", children: `≈${moneyCny(aux.cost)}` }));
			}
			nodes.push(jsxs("span", { key: "controls", className: "dp_curveArmRow", children: [
				idleSpans.length > 0 && typeof onToggleHideIdle === "function" && jsx(PillBtn, {
					active: hideIdle,
					onClick: onToggleHideIdle,
					title: t("usageHideIdleHint"),
					children: t("usageHideIdle"),
				}),
				hasSubagentToggle && jsx(PillBtn, {
					active: subagentView,
					disabled: !subagentReady,
					onClick: () => { if (subagentReady) onSubagentViewChange(!subagentView); },
					title: subagentReady ? fill(t("usageSubagentViewHint"), { n: subagentCount }) : t("usageSubagentLoading"),
					children: t("usageSubagentView"),
				}),
				...breakArmControlNodes({ breaks, breakArmed, onBreakArmToggle, t, breakDragBridge }),
			] }));
			return jsx("div", { className: "dp_auxBill dp_uvPlotHead", children: nodes });
		}

		/** Compact arm-only toolbar for the turn layer; rendered inside
		 *  UsageStepMix's own range/reset row (normal and spotlight). */
		export function SessionTurnTools({ breaks = [], breakArmed = false, onBreakArmToggle = null, t, breakDragBridge = null }) {
			return jsx("span", { className: "dp_curveArmRow", children: breakArmControlNodes({ breaks, breakArmed, onBreakArmToggle, t, breakDragBridge }) });
		}

		/** Below-stage analysis footer: break chips, count, zoom reset and the
		 *  real-time segment table. Never unmounted by overview/turn swaps and
		 *  never needs pointer events from a plot. */
		export function SessionAnalysisFooter({
			data = null, events = EMPTY_DETAIL_ACTIVITY, turns = EMPTY_DETAIL_ACTIVITY,
			breaks = [], onBreakRemove = null,
			t, pricing = [], fx = {}, monthly = [], costEnabled = true, models = EMPTY_DETAIL_MODELS, catalog = null, names = null,
			zoom = null, onZoomReset = null,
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
			return jsx("div", { className: "dp_sessDetailChrome", children: [
				jsxs("div", { className: "dp_breakRow", children: [
					jsx("span", { className: "dp_breakHint", children: fill(t("sessionAddBreak"), { n: MAX_SESSION_BREAKS }) }),
					jsx("span", { className: "dp_breakTurn", children: t("sessionTurnHint") }),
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

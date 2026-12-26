import { useState, useEffect, useMemo, useRef, jsx, jsxs } from "../react.js";
import { Btn } from "../adapter.js";
import { fill } from "../i18n.js";
import { fmtTokens } from "../stores/format.js";
import { quotaDur } from "../quota.js";
import { fmtClockMs, MAX_SESSION_BREAKS } from "../../view.js";
import { BREAK_DUP_PX, BREAK_SNAP_PX } from "./break-snap.js";
import { clamp01, fmtDurShort } from "./shared.js";
import { useZoomViewport, DRAG_START_PX, readWheel } from "../use-zoom-viewport.js";
import { stepAtlasModel, stepCumulativeSeries } from "./atlas-model.js";
import { atlasCanvasSupported, atlasStepRange } from "./atlas-draw.js";
import { AtlasStepCanvas } from "./atlas-step-canvas.js";

/**
 * usage/step-mix.js — Step 分布图（纯移动）。
 *
 * UsageStepMix：横轴 = 等距步号；上轨每步一根「耗时」竖柱（缺失画空
 * 心），下轨每步一根按 cacheRead / input / output / cacheWrite 分色的
 * 堆叠 Token 柱；滚轮以指针为锚缩放、拖出选区带放大、底部 1..N 缩略条
 * 拖滑块平移。配套的 node 可测纯函数与常量：mixClampWindow /
 * mixAnchorZoom / mixRangePct / timeWindowToSteps / stepsToTimeWindow、
 * MIX_MIN_STEPS。视窗动画（180ms ease-out chase、settle 恰一次、回合
 * 切换立即落全段、无 rAF / reduced-motion 直接落窗）在共享引擎
 * ../use-zoom-viewport.js 里；这里只留步号坐标数学。wheel 监听随 maxIdx
 * 及分布图从 spotlight 重新挂载（selectedStep 回到 null）重绑，turnId /
 * onWindowChange 一律经 latest-ref 读取（过期闭包回归用例钉住）。
 */

		// Step 分布图：视窗常量。窗口坐标是「步号区间」（步 k 占 [k, k+1)），
		// 最小窗口 1 步；滚轮与动画常量在共享引擎里。
		const MIX_MIN_STEPS = 1;
		/** 可见 step 少到这个数以内：把悬停说明改为柱旁常驻注释。 */
		export const MIX_SPARSE_NOTE_MAX = 4;

		/** Step 分布图的窗口收口（纯函数，node 可测）：步 k 占坐标
		 *  [k, k+1)，窗口 ⊆ [1, n+1]，最小窗口 min(最小可见步数, 全段)——
		 *  步数比下限还少时下限让位，绝不越出全段。 */
		export function mixClampWindow(from, to, maxIdx, minSteps = MIX_MIN_STEPS) {
			const cap = Math.max(1, maxIdx);
			const span = Math.max(Math.min(minSteps, cap), Math.min(Math.max(0, to - from), cap));
			// 窗口坐标是 [1, cap+1]：可放下的最右起点是 cap+1-span。
			const f = Math.max(1, Math.min(from, cap + 1 - span));
			return { from: f, to: f + span };
		}

		/** Step 分布图的指针锚点缩放（纯函数）：锚点步号的像素比不变。 */
		export function mixAnchorZoom(from, to, ratio, factor, maxIdx, minSteps = MIX_MIN_STEPS) {
			const span0 = Math.max(1, to - from);
			const anchor = from + ratio * span0;
			const span1 = Math.max(Math.min(minSteps, maxIdx), Math.min(span0 * Number(factor), maxIdx));
			return mixClampWindow(anchor - ratio * span1, anchor - ratio * span1 + span1, maxIdx, minSteps);
		}

		/** 选区带在「当前视窗」内的相对位置（left/width 百分比字符串）——
		 *  放大后 band 仍贴在鼠标下的那几步上，而不是按全轴缩到边上。 */
		export function mixRangePct(from, to, winFrom, winTo) {
			const span = Math.max(1e-9, Number(winTo) - Number(winFrom));
			const lo = Math.max(Number(from), Number(winFrom));
			const hi = Math.min(Number(to), Number(winTo));
			const left = Math.max(0, ((lo - Number(winFrom)) / span) * 100);
			const width = Math.max(0, ((hi - lo) / span) * 100);
			return { left: `${left.toFixed(2)}%`, width: `${width.toFixed(2)}%` };
		}

		/** 回合曲线 ⇆ Step 分布图视窗联动（纯函数）。Step 的窗口坐标是
		 *  1..n+1（步 k 占 [k, k+1)）。 */
		/** 时间窗（毫秒）→ 相交步号窗：与 [from, to] 相交的首尾步（end 缺失
		 *  视为 start 瞬间）。无相交步返回 null（调用方保持原窗）。 */
		export function timeWindowToSteps(win, steps) {
			const list = Array.isArray(steps) ? steps : [];
			if (win === null || win === undefined) return null;
			const from = Number(win.from);
			const to = Number(win.to);
			if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
			let first = -1;
			let last = -1;
			for (let i = 0; i < list.length; i += 1) {
				const st = list[i] ?? {};
				const s = Number(st.start);
				const e = Number.isFinite(st.end) ? st.end : s;
				if (!Number.isFinite(s)) continue;
				if (e > from && s < to) { if (first === -1) first = i; last = i; }
			}
			if (first === -1) return null;
			return { from: first + 1, to: last + 2 };
		}

		/** 步号窗 → 时间窗（毫秒）：窗内可见步的 [首步 start, 末步 end]。
		 *  步号窗为空或越界返回 null。 */
		export function stepsToTimeWindow(win, steps) {
			const list = Array.isArray(steps) ? steps : [];
			if (win === null || win === undefined) return null;
			const first = Math.max(0, Math.floor(Number(win.from)) - 1);
			const last = Math.min(list.length - 1, Math.ceil(Number(win.to)) - 2);
			if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return null;
			const s = Number(list[first].start);
			const eRaw = Number.isFinite(list[last].end) ? list[last].end : Number(list[last].start);
			return { from: s, to: Math.max(s, eRaw) };
		}

		/** 屏宽比例 → 实际渲染的等宽可见列 + 列内局部比例。坐标必须和
		 *  `atlasStepRange`/Canvas 的等分列同源；不要用 floor(win.from+ratio*span)，
		 *  分数窗口下两者会错位。 */
		export function stepColumnAt(ratio, win, n) {
			if (!(n > 0) || win === null || win === undefined || !Number.isFinite(ratio)) return null;
			const { first, count } = atlasStepRange(win, n);
			if (!(count > 0)) return null;
			const pos = clamp01(ratio) * count;
			const offset = Math.min(count - 1, Math.floor(pos));
			return { index: first + offset, local: clamp01(pos - offset) };
		}

		/** 在一步的真实时间区间 [start, end] 内按局部比例取时刻；缺 end 或
		 *  零时长只落到确定的 start，不猜时间。返回 null 表示该步无时间。 */
		export function stepTimeAt(rawStep, local) {
			if (rawStep === null || rawStep === undefined) return null;
			const start = Number(rawStep.start);
			if (!Number.isFinite(start)) return null;
			const end = Number.isFinite(rawStep.end) ? Number(rawStep.end) : start;
			if (!(end > start)) return Math.round(start);
			return Math.round(start + clamp01(local) * (end - start));
		}

		/** 断点真实时间 → 所在原始步号 + 步内比例（反函数）。落在步间空隙
		 *  时贴到下一步的左边界；回合外/缺失 step 返回 null（不在舞台上画线，
		 *  但本次会话的 chips/分段表仍保留这个断点）。 */
		export function timeToStepCoord(time, rawSteps) {
			const list = Array.isArray(rawSteps) ? rawSteps : [];
			const at = Number(time);
			if (!Number.isFinite(at) || list.length === 0) return null;
			for (let i = 0; i < list.length; i += 1) {
				const st = list[i] ?? {};
				const s = Number(st.start);
				if (!Number.isFinite(s)) continue;
				const e = Number.isFinite(st.end) ? Number(st.end) : s;
				if (at < s) return { index: i, local: 0 };
				if (at <= e) {
					if (!(e > s)) return { index: i, local: 0 };
					return { index: i, local: clamp01((at - s) / (e - s)) };
				}
			}
			return null;
		}

		const EMPTY_BREAKS = [];
		const MIX_VIEW_MS = 180;
		function mixViewAnimates() {
			try {
				return typeof window !== "undefined" && typeof window.matchMedia === "function"
					&& !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			} catch { return false; }
		}

		/** 回合舞台上的按步累计 Token 背景折线点（等宽步序坐标，不是真实
		 *  时间轴）。基线是进入当前可见窗口前已累计的量；缩窄到后段时仍
		 *  画「截至此步的回合内累计」而不是窗口内重新起算。 */
		export function stepCumulativePoints(model, first, count) {
			const series = stepCumulativeSeries(model, first, count);
			if (series === null) return null;
			const points = ["0,100"];
			for (let j = 0; j < series.values.length; j += 1) {
				const x = ((j + 1) / count) * 100;
				const y = 100 - series.values[j] * 100;
				points.push(`${x.toFixed(2)},${y.toFixed(2)}`);
			}
			return { series, points: points.join(" ") };
		}

		/** Step 分布图：横轴 = 等距步号（不是时间轴、不是累计轴）。上轨每
		 *  步一根「耗时」竖柱（缺失画空心，不造假），下轨每步一根按
		 *  cacheRead / input / output / cacheWrite 分色的堆叠 Token 柱；悬
		 *  停给单步消耗与「本轮截至此步累计」。滚轮以指针为锚缩放、拖出
		 *  选区带放大、底部 1..N 缩略条拖滑块平移——与曲线共享同一套交互
		 *  语言，但不参与断点。数据只来自 turnDetails，没有就不画。 */
		export function UsageStepMix({ block, detail, t, names = null, linkedWindow = null, onWindowChange = null, turnId: turnIdProp = undefined, breaks = EMPTY_BREAKS, breakArmed = false, onBreakAdd = null, onBreakArmedChange = null, showCumulative = false, headerExtra = null, onZoomOut = null, breakDragBridge = null, wheelBridge = null }) {
			// 归一化模型按 detail 对象缓存：缩放帧/重渲染不再对全部 step 做
			// map/reduce；数组本身是稳定的，交给 Canvas 与既有坐标数学共用。
			const model = stepAtlasModel(detail);
			const steps = model === null ? [] : model.steps;
			const [atlasCanvasBroken, setAtlasCanvasBroken] = useState(false);
			const canCanvas = atlasCanvasSupported() && atlasCanvasBroken === false;
			const n = steps.length;
			const maxIdx = Math.max(1, n); // 窗口坐标空间 [1, n+1)
			const fullWin = useMemo(() => ({ from: 1, to: n + 1 }), [n]);
			const tokMax = model === null ? 0 : model.tokMax;
			const tokTurnTotal = model === null ? 0 : model.tokTurnTotal;
			const cum = model === null ? [] : model.cum;
			// 窗口带回合身份：回合切换（含步数相同的两个回合）在 render 里
			// 立即落到全段——不闪上一回合的第 a–b 步，effect 只做提交。
			// 常驻舞台里 root / family / 不同子会话可能有相同回合号；调用方传
			// 复合身份，旧独立调用保持 block.index 兼容。
			const turnId = turnIdProp === undefined ? block.index : turnIdProp;
			// wheel 监听经 effect 挂在柱区、只随 maxIdx 重绑：步数相同的两个回合
			// 之间切换时监听不重挂，闭包里的 turnId / onWindowChange 会停在上一
			// 回合（缩放被判成异回合而回落全段，settle 还把上一回合的时间窗回写
			// 给父层曲线）。这两样一律经 latest-ref 读取，监听本体保持不重绑。
			const announceRef = useRef(typeof onWindowChange === "function" ? onWindowChange : null);
			announceRef.current = typeof onWindowChange === "function" ? onWindowChange : null;
			const zoomRef = useRef(null);
			const barAreaRef = useRef(null);
			const spotRef = useRef(null);
			const onZoomOutRef = useRef(typeof onZoomOut === "function" ? onZoomOut : null);
			onZoomOutRef.current = typeof onZoomOut === "function" ? onZoomOut : null;
			const bandRef = useRef(null);
			const [band, setBand] = useState(null);
			const [selectedStep, setSelectedStep] = useState(null);
			const [breakDragPreview, setBreakDragPreview] = useState(null);
			const dragTargetRef = useRef(null);
			// 断点落点的短提示（重复/上限）：约 1.8s 自动消失；role=status
			// 可读，绝对定位在覆盖层内不挤占布局。
			const [breakNotice, setBreakNotice] = useState(null);
			const breakNoticeTimerRef = useRef(null);
			const showBreakNotice = (key) => {
				setBreakNotice(key);
				if (breakNoticeTimerRef.current !== null) clearTimeout(breakNoticeTimerRef.current);
				breakNoticeTimerRef.current = setTimeout(() => { breakNoticeTimerRef.current = null; setBreakNotice(null); }, 1800);
			};
			useEffect(() => () => {
				if (breakNoticeTimerRef.current !== null) clearTimeout(breakNoticeTimerRef.current);
			}, []);
			const viewMode = selectedStep === null ? "distribution" : "spotlight";
			const prevViewRef = useRef(viewMode);
			const outgoingViewRef = useRef(null);
			const lastViewNodeRef = useRef(null);
			const wheelRevision = wheelBridge !== null && wheelBridge !== undefined ? wheelBridge.revision : null;
			const [, bumpMixView] = useState(0);
			if (prevViewRef.current !== viewMode) {
				// Distribution ↔ step-ledger crossfade: keep the previous view as
				// an inert outgoing layer for a beat; tests without matchMedia and
				// reduced-motion users switch immediately.
				outgoingViewRef.current = mixViewAnimates() ? lastViewNodeRef.current : null;
				prevViewRef.current = viewMode;
			}
			useEffect(() => {
				if (outgoingViewRef.current === null) return undefined;
				const timer = setTimeout(() => {
					outgoingViewRef.current = null;
					bumpMixView((v) => v + 1);
				}, MIX_VIEW_MS);
				return () => clearTimeout(timer);
			}, [viewMode]);
			// 聚焦态里前后柱切换后，返回分布图也要认这个新位置：记住最近
			// 看过的 step（分布图高亮）并把视窗跟过去。
			const [lastSpotStep, setLastSpotStep] = useState(null);
			const spanMs = Math.max(1, block.end - block.start);

			function announceWin(w) {
				const notify = announceRef.current;
				if (notify !== null) notify(w);
			}
			// 视窗动画走共享引擎：滚轮连续事件只改目标、由 chase 循环追（与
			// 曲线同一套「连续追踪」交互语言，替代旧的每事件重新起步的
			// ease），settle 恰一次；回合切换立即落全段并取消在途动画、卸载
			// 取消 rAF、无 rAF / reduced-motion 直接落窗，这些保证都在引擎
			// 里。窗口的 clamp 与指针锚点数学是本图的步号坐标。
			const zoomApi = useZoomViewport({
				fullWin,
				clamp: (f, t2) => mixClampWindow(f, t2, maxIdx),
				anchorZoom: (f, t2, r, k) => mixAnchorZoom(f, t2, r, k, maxIdx),
				onSettle: announceWin,
				turnId,
			});
			const win = zoomApi.view;
			const winRef = zoomApi.viewRef;
			const { animateTo, applyNow } = zoomApi;
			// 回合曲线 ⇄ Step 图：曲线缩放 settle 后，由父层把时间窗映射成
			// 相交步号窗传进来；本地窗若不同就平滑追过去，避免双向回环。
			const linkedFrom = linkedWindow === null || linkedWindow === undefined ? null : linkedWindow.from;
			const linkedTo = linkedWindow === null || linkedWindow === undefined ? null : linkedWindow.to;
			useEffect(() => {
				if (linkedFrom === null || linkedTo === null) return;
				const cur = winRef.current;
				if (Math.abs(cur.from - linkedFrom) < 1e-6 && Math.abs(cur.to - linkedTo) < 1e-6) return;
				animateTo({ from: linkedFrom, to: linkedTo });
			}, [linkedFrom, linkedTo, turnId]);
			useEffect(() => { setSelectedStep(null); setLastSpotStep(null); }, [turnId]);
			// 请求账本是最深层：进入（点击或滚轮）即撤销打断点待落态，表头
			// 不再提供打断点入口；下方芯片仍可删除已有断点。
			useEffect(() => {
				if (selectedStep !== null) {
					setBreakDragPreview(null);
					if (breakArmed && typeof onBreakArmedChange === "function") onBreakArmedChange(false);
				}
			}, [selectedStep, breakArmed]);
			// 解除 armed：清掉 armed 悬停的落点预览引导线。
			useEffect(() => {
				if (!breakArmed) setBreakDragPreview((prev) => (prev === null ? prev : null));
			}, [breakArmed]);
			useEffect(() => {
				if (selectedStep === null && !(breakArmed && typeof onBreakArmedChange === "function")) return undefined;
				const onKey = (e) => {
					if (e.key !== "Escape") return;
					// 焦点先出 spotlight；不在 spotlight 时才取消 armed 状态。
					if (selectedStep !== null) setSelectedStep(null);
					else if (breakArmed) onBreakArmedChange();
				};
				document.addEventListener("keydown", onKey);
				return () => document.removeEventListener("keydown", onKey);
			}, [selectedStep, breakArmed]);
			// 连续滚轮层级：分布图（整个绘图区都接收滚轮，x 仍以柱区为准）
			// → 1 步窗口后继续向内进本步请求账本；全步窗口继续向外交给
			// 父层退出回合。指针锚定数学仍由共享 zoomApi 提供。
			useEffect(() => {
				if (selectedStep !== null) return undefined;
				const onWheel = (e) => {
					e.preventDefault();
					const rect = barAreaRef.current?.getBoundingClientRect();
					if (!rect || !(rect.width > 0)) return;
					const hit = readWheel(e, rect);
					if (hit === null) return;
					const target = zoomApi.targetRef.current;
					const shown = zoomApi.viewRef.current;
					const full = target.from <= 1 + 1e-6 && target.to >= maxIdx - 1e-6;
					const shownFull = shown.from <= 1 + 1e-6 && shown.to >= maxIdx - 1e-6;
					const zoomingIn = hit.factor < 1;
					if (!zoomingIn && full) {
						// 等全步视图真的落定再退：向外滚动途中经过的全步分布图
						// 是可停留的一层，不能因为 target 已到全段就提前跳回总览。
						if (shownFull) { if (typeof onZoomOutRef.current === "function") onZoomOutRef.current(); }
						else zoomApi.zoomAt(hit.ratio, hit.factor);
						return;
					}
					if (zoomingIn && (target.to - target.from) <= 1 + 1e-6) {
						// 只有 1 步稀疏视图已经显示出来，下一格向内才进账本；
						// 动画还在从宽窗口收拢时先让它落定，绝不跳过 ≤4 说明层。
						if ((shown.to - shown.from) > 1 + 1e-6) {
							zoomApi.zoomAt(hit.ratio, hit.factor);
							return;
						}
						const col = stepColumnAt(hit.ratio, target, n);
						if (col !== null) {
							const st = steps[col.index];
							if (st !== undefined) {
								applyNow(target);
								if (wheelBridge !== null && wheelBridge !== undefined && typeof wheelBridge.hold === "function") wheelBridge.hold();
								setSelectedStep(st.step);
								setLastSpotStep(st.step);
							}
						}
						return;
					}
					zoomApi.zoomAt(hit.ratio, hit.factor);
				};
				if (wheelBridge !== null && wheelBridge !== undefined && typeof wheelBridge.register === "function") {
					return wheelBridge.register("turn", onWheel);
				}
				const el = zoomRef.current;
				if (!el) return undefined;
				el.addEventListener("wheel", onWheel, { passive: false });
				return () => el.removeEventListener("wheel", onWheel);
			}, [maxIdx, n, turnId, selectedStep === null, wheelBridge, wheelRevision]);
			// 账本/聚焦态：滚轮向外一格先回分布图（保留当前步窗），继续向外
			// 则由分布图逐级拉远、全步后再一格退出回合。
			useEffect(() => {
				if (selectedStep === null) return undefined;
				const onWheel = (e) => {
					e.preventDefault();
					const dy = Number(e.deltaY) || 0;
					if (dy > 0) {
						if (wheelBridge !== null && wheelBridge !== undefined && typeof wheelBridge.hold === "function") wheelBridge.hold();
						setSelectedStep(null);
					}
				};
				if (wheelBridge !== null && wheelBridge !== undefined && typeof wheelBridge.register === "function") {
					return wheelBridge.register("turn", onWheel);
				}
				const el = spotRef.current;
				if (!el) return undefined;
				el.addEventListener("wheel", onWheel, { passive: false });
				return () => el.removeEventListener("wheel", onWheel);
			}, [selectedStep, wheelBridge, wheelRevision]);
			const stepAt = (clientX) => {
				const rect = barAreaRef.current?.getBoundingClientRect();
				if (!rect || !(rect.width > 0)) return null;
				const ratio = clamp01((clientX - rect.left) / rect.width);
				const w = winRef.current;
				return w.from + ratio * (w.to - w.from);
			};
			const rawStepOf = (st) => (st === null || st === undefined || detail === null || detail === undefined || !Array.isArray(detail.steps)
				? null : (detail.steps[st.rawIndex] ?? null));
			/** 断点落点统一计算（拖入预览 / armed 悬停 / armed 单击共用）：
			 *  按真实渲染列取 step，再把列内比例映回该步真实 [start, end]；
			 *  在 8px 屏幕距离内吸附到当前可见步的起止边界（与绘制同一套
			 *  等宽列坐标），否则自由落点。返回 {time, snapped, pct} 或 null。 */
			const breakTargetAt = (clientX, clientY) => {
				if (selectedStep !== null) return null;
				const rect = barAreaRef.current?.getBoundingClientRect();
				if (!rect || !(rect.width > 0)) return null;
				if (clientX < rect.left || clientX > rect.right) return null;
				if (clientY !== undefined && Number.isFinite(clientY)) {
					const zone = zoomRef.current?.getBoundingClientRect?.();
					// 原.dragHit 的纵向命中范围：指针必须落在整个 Step 绘图区
					// （上下轨）矩形内，柱区上/下方的空白不产生引导线/落点。
					if (!zone || clientY < zone.top || clientY > zone.bottom) return null;
				}
				const col = stepColumnAt(clamp01((clientX - rect.left) / rect.width), winRef.current, n);
				if (col === null) return null;
				const st = steps[col.index];
				if (st === undefined) return null;
				const rawList = Array.isArray(detail?.steps) ? detail.steps : [];
				let time = stepTimeAt(rawStepOf(st), col.local);
				if (time === null) return null;
				const w0 = Math.max(0, Math.floor(winRef.current.from) - 1);
				const w1 = Math.min(n - 1, Math.ceil(winRef.current.to) - 2);
				const count = Math.max(1, w1 - w0 + 1);
				const projectCoord = (index, local) => rect.left + ((index - w0 + local) / count) * rect.width;
				let snapped = null;
				let bestD = BREAK_SNAP_PX;
				for (let v = w0; v <= w1; v += 1) {
					const rw = rawStepOf(steps[v]);
					if (rw === null) continue;
					const s = Number(rw.start);
					const e2 = Number.isFinite(rw.end) ? Number(rw.end) : NaN;
					if (!Number.isFinite(s) || !(e2 > s)) continue;
					for (const [edge, local] of [[s, 0], [e2, 1]]) {
						const d = Math.abs(projectCoord(v, local) - clientX);
						if (d <= bestD) { bestD = d; snapped = { t: edge, index: v, local }; }
					}
				}
				let index = col.index;
				let local = col.local;
				if (snapped !== null) { time = snapped.t; index = snapped.index; local = snapped.local; }
				return { time, snapped: snapped !== null, pct: ((index - w0 + local) / count) * 100 };
			};
			/** 落点提交（拖入与 armed 单击同一套）：上限/近重复给出短提示并
			 *  拒绝，绝不静默、绝不误删已有断点；成功才解除 armed。近重复 =
			 *  与任一已有断点时间相等或绘制 x 距离 ≤ 6px。 */
			const placeBreakTarget = (hit) => {
				if (hit === null || hit === undefined) return false;
				if (breaks.length >= MAX_SESSION_BREAKS) { showBreakNotice("sessionBreakLimit"); return false; }
				const rawList = Array.isArray(detail?.steps) ? detail.steps : [];
				const rect = barAreaRef.current?.getBoundingClientRect();
				let dup = breaks.includes(hit.time);
				if (!dup && rect && rect.width > 0) {
					const w0 = Math.max(0, Math.floor(winRef.current.from) - 1);
					const w1 = Math.min(n - 1, Math.ceil(winRef.current.to) - 2);
					const count = Math.max(1, w1 - w0 + 1);
					const pxOf = (time) => {
						const coord = timeToStepCoord(time, rawList);
						if (coord === null) return null;
						return rect.left + ((coord.index - w0 + coord.local) / count) * rect.width;
					};
					const px = pxOf(hit.time);
					if (px !== null) {
						dup = breaks.some((b) => {
							const bx = pxOf(b);
							return bx !== null && Math.abs(bx - px) <= BREAK_DUP_PX;
						});
					}
				}
				if (dup) { showBreakNotice("sessionBreakDup"); return false; }
				if (typeof onBreakAdd !== "function") return false;
				onBreakAdd(hit.time);
				if (typeof onBreakArmedChange === "function") onBreakArmedChange(false);
				return true;
			};
			/** Drag-from-button preview/drop: valid only over the whole Step plot
			 *  (both bands), and never in the request-ledger spotlight. */
			const dragHit = (clientX, clientY) => breakTargetAt(clientX, clientY);
			dragTargetRef.current = {
				previewAt(clientX, clientY) {
					const hit = dragHit(clientX, clientY);
					setBreakDragPreview(hit);
					return hit;
				},
				dropAt(clientX, clientY) {
					const hit = dragHit(clientX, clientY);
					setBreakDragPreview(null);
					return placeBreakTarget(hit);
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
			const onPointerDown = (e) => {
				if (e.pointerType === "mouse" && e.button !== 0) return;
				const at = stepAt(e.clientX);
				if (at === null) return;
				e.preventDefault();
				e.currentTarget.setPointerCapture?.(e.pointerId);
				bandRef.current = { t1: at, t2: at, downX: e.clientX };
				setBand({ from: at, to: at });
			};
			const onPointerMove = (e) => {
				const g = bandRef.current;
				if (g === null) {
					// armed 悬停：与拖入同一套落点计算与同一条引导线（含吸附
					// 态标记），预览即所见即所落；未 armed 不残留预览。
					if (breakArmed && selectedStep === null) setBreakDragPreview(breakTargetAt(e.clientX, e.clientY));
					else setBreakDragPreview((prev) => (prev === null ? prev : null));
					return;
				}
				const at = stepAt(e.clientX);
				if (at === null) return;
				g.t2 = at;
				setBand({ from: Math.min(g.t1, g.t2), to: Math.max(g.t1, g.t2) });
			};
			const onPointerUp = (e) => {
				const g = bandRef.current;
				if (g === null) return;
				bandRef.current = null;
				setBand(null);
				const rect = barAreaRef.current?.getBoundingClientRect();
				const width = rect && rect.width > 0 ? rect.width : 0;
				const movedPx = width > 0 ? Math.abs(e.clientX - g.downX) : 0;
				const span = Math.abs(g.t2 - g.t1);
				// 拖过阈值 → 放大；没过阈值 → 它是点击，开/关该 step 的详情聚焦。
				if (movedPx >= DRAG_START_PX && span >= MIX_MIN_STEPS) {
					animateTo(mixClampWindow(Math.min(g.t1, g.t2), Math.max(g.t1, g.t2), maxIdx));
				} else if (movedPx < DRAG_START_PX) {
					if (breakArmed && typeof onBreakAdd === "function") {
						placeBreakTarget(breakTargetAt(e.clientX, e.clientY));
						return;
					}
					const hit = steps.find((st) => st.step === Math.floor(g.t1)) ?? steps[Math.floor(g.t1) - 1];
					if (hit !== undefined) {
						setSelectedStep((prev) => (prev === hit.step ? null : hit.step));
						if (selectedStep !== hit.step) setLastSpotStep(hit.step);
					}
				}
			};
			const onPointerCancel = () => { bandRef.current = null; setBand(null); };
			const onPointerLeave = () => { setBreakDragPreview((prev) => (prev === null ? prev : null)); };
			const wrapMixView = (node) => {
				lastViewNodeRef.current = node;
				const outgoing = outgoingViewRef.current;
				return jsxs("div", { className: "dp_uvMixStage", children: [
					outgoing !== null && jsx("div", { key: "out", className: "dp_uvMixStageLayerOut", "aria-hidden": true, inert: "", children: outgoing }),
					jsx("div", { key: `active:${viewMode}`, className: "dp_uvMixStageLayerIn", children: node }),
				] });
			};

			if (n === 0) return wrapMixView(jsx("div", { className: "dp_uvTdEmpty", children: t("usageTurnNoDetail") }));
			// Canvas 模式下每个 bar 只留一个透明的命中/原生 title 载体；旧的
			// DOM 柱（耗时柱 + Token 色段）只在拿不到 2D canvas 的环境里渲染。
			const durCol = (st, v) => {
				const title = st.dur !== null
					? fill(t("usageTurnMixDurTitle"), { n: st.step, dur: fmtDurShort(st.dur), pct: Math.round((st.dur / spanMs) * 1000) / 10 })
					: fill(t("usageTurnMixNoDur"), { n: st.step });
				return jsx("div", {
					className: `dp_uvMixCol${lastSpotStep === st.step ? " dp_uvMixColOn" : ""}`,
					title,
					children: canCanvas ? null : (st.dur !== null && st.dur > 0 && visDurMax > 0
						? jsx("span", { className: "dp_uvMixDurBar", style: { height: `${Math.max(2, (st.dur / visDurMax) * 100)}%` } })
						: jsx("span", { className: "dp_uvMixDurEmpty" })),
				}, `d${first + v}`);
			};
			const tokCol = (st, v) => {
				const i = first + v;
				const total = st.input + st.output + st.cacheRead + st.cacheWrite;
				return jsx("div", {
					className: `dp_uvMixCol${lastSpotStep === st.step ? " dp_uvMixColOn" : ""}`,
					title: mixTitle(st, i),
					children: canCanvas ? null : (total > 0 && visTokMax > 0 ? jsx("span", {
						className: "dp_uvMixSegs",
						style: { height: `${Math.max(2, (total / visTokMax) * 100)}%` },
						children: tokenSegsOf(st).map((sg) => jsx("span", { className: `dp_uvMixSeg ${sg.cls}`, style: { flexGrow: sg.v, flexBasis: 0 } }, sg.k)),
					}) : jsx("span", { className: "dp_uvMixDurEmpty" })),
				}, `t${first + v}`);
			};
			const first = Math.max(0, Math.floor(win.from) - 1);
			const last = Math.min(n - 1, Math.ceil(win.to) - 2);
			const visible = steps.slice(first, last + 1);
			const cumulative = showCumulative ? stepCumulativePoints(model, first, visible.length) : null;
			const rawSteps = Array.isArray(detail?.steps) ? detail.steps : [];
			const breakMarks = breaks.length === 0 || visible.length === 0 ? [] : breaks.map((b) => {
				const coord = timeToStepCoord(b, rawSteps);
				if (coord === null || coord.index < first || coord.index > last) return null;
				return { b, x: ((coord.index - first + coord.local) / visible.length) * 100 };
			}).filter((m) => m !== null);
			const tickEvery = Math.max(1, Math.ceil(visible.length / 10));
			const isFull = win.from <= 1 && win.to >= maxIdx;
			// 柱高按「当前可见窗口」的最大值归一（同曲线缩窄后重缩 y 轴）：
			// 缩进安静段后矮柱也能看出差别；全段视图下 visible 即全部，与
			// 全局最大值一致，默认表现不变。缩略条仍用全局 silhouette。
			const visDurMax = Math.max(0, ...visible.map((st) => st.dur ?? 0));
			const visTokMax = Math.max(0, ...visible.map((st) => st.input + st.output + st.cacheRead + st.cacheWrite));
			const mixTitle = (st, i) => {
				const total = st.input + st.output + st.cacheRead + st.cacheWrite;
				const head = st.dur !== null
					? fill(t("usageTurnMixDurTitle"), { n: st.step, dur: fmtDurShort(st.dur), pct: Math.round((st.dur / spanMs) * 1000) / 10 })
					: fill(t("usageTurnMixNoDur"), { n: st.step });
				const tokLine = fill(t("usageTurnMixTokTitle"), {
					n: st.step, total: fmtTokens(total),
					pct: tokTurnTotal > 0 ? Math.round((total / tokTurnTotal) * 1000) / 10 : 0,
					cr: fmtTokens(st.cacheRead), in: fmtTokens(st.input), out: fmtTokens(st.output),
				}) + (st.cacheWrite > 0 ? ` · ${fill(t("usageTurnMixTokCw"), { cw: fmtTokens(st.cacheWrite) })}` : "");
				return `${head}\n${tokLine}\n${fill(t("usageTurnMixCum"), { total: fmtTokens(cum[i]), pct: tokTurnTotal > 0 ? Math.round((cum[i] / tokTurnTotal) * 1000) / 10 : 0 })}`;
			};
			const totalOf = (st) => st.input + st.output + st.cacheRead + st.cacheWrite;
			const pctOf = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
			const durMaxAll = model === null ? 0 : model.durMaxAll;
			// Token 柱的分段口径处处一致：分布图、选中柱、前后邻柱都按
			// cacheRead → cacheWrite → input → output 的同一色序堆叠，并按
			// 各自 token 数占 flex-grow（不是等分的假色块）。
			const tokenSegsOf = (st) => [
				{ k: "cr", cls: "dp_uvTyCr", v: st.cacheRead, lk: "expCacheRead" },
				{ k: "cw", cls: "dp_uvTyCw", v: st.cacheWrite, lk: "expCacheWrite" },
				{ k: "in", cls: "dp_uvTyIn", v: st.input, lk: "expInput" },
				{ k: "out", cls: "dp_uvTyOut", v: st.output, lk: "expOutput" },
			].filter((sg) => sg.v > 0);
			const tokenSegNodes = (st) => tokenSegsOf(st).map((sg) => jsx("span", {
				className: `dp_uvMixSeg ${sg.cls}`, title: t(sg.lk), style: { flexGrow: sg.v, flexBasis: 0 },
			}, sg.k));
			const noteLines = (st, i) => {
				const total = totalOf(st);
				const parts = fill(t("usageTurnMixNoteParts"), { cr: fmtTokens(st.cacheRead), in: fmtTokens(st.input), out: fmtTokens(st.output) })
					+ (st.cacheWrite > 0 ? ` / ${fill(t("usageTurnMixTokCw"), { cw: fmtTokens(st.cacheWrite) })}` : "");
				return [
					fill(t("usageStepN"), { n: st.step }),
					st.dur === null ? t("usageTurnMixNoDurShort") : fill(t("usageTurnMixNoteDur"), { dur: fmtDurShort(st.dur), pct: pctOf(st.dur, spanMs) }),
					fill(t("usageTurnMixNoteTok"), { total: fmtTokens(total), pct: pctOf(total, tokTurnTotal) }),
					parts,
					fill(t("usageTurnMixCum"), { total: fmtTokens(cum[i]), pct: pctOf(cum[i], tokTurnTotal) }),
				];
			};
			const selected = selectedStep === null ? null : (steps.find((st) => st.step === selectedStep) ?? null);
			const selectedRaw = selected === null || detail === null || detail === undefined || !Array.isArray(detail.steps)
				? null : (detail.steps.find((st) => st.step === selected.step) ?? null);
			const selectedCalls = selected === null || detail === null || detail === undefined || !Array.isArray(detail.toolCalls)
				? [] : detail.toolCalls.filter((c) => c.step === selected.step);
			// 聚焦态只留相邻可点的柱：向左最边上一根是前一步，右边只放
			// 紧邻的后三步（不足就少放）。其余 step 不渲染、不压缩——不再
			// 把整轮十几根柱挤成一张不可读的缩略墙。
			const selectedIndex = selected === null ? -1 : steps.findIndex((st) => st.step === selected.step);
			const prevStep = selectedIndex > 0 ? steps[selectedIndex - 1] : null;
			const nextSteps = selectedIndex >= 0 ? steps.slice(selectedIndex + 1, selectedIndex + 4) : [];
			/** 聚焦态里点前后邻柱：选中项换到新 step 的同时，把步号视窗
			 *  以同一宽度平移到它周围，退出后分布图也停在新 step 附近。 */
			const selectSpotStep = (step) => {
				setSelectedStep(step);
				setLastSpotStep(step);
				const span = Math.max(1, winRef.current.to - winRef.current.from);
				const center = step + 0.5;
				animateTo(mixClampWindow(center - span / 2, center + span / 2, maxIdx));
			};
			const spotMini = (st) => jsxs("button", {
				type: "button", className: "dp_uvMixSpotMini",
				onClick: () => selectSpotStep(st.step),
				title: fill(t("usageTurnStepSwitch"), { n: st.step }),
				"aria-label": fill(t("usageTurnStepSwitch"), { n: st.step }),
				children: [
					jsx("span", { className: "dp_uvMixSpotMiniStep", children: String(st.step) }),
					jsxs("span", { className: "dp_uvMixSpotMiniPlot", children: [
						jsx("span", { className: "dp_uvMixSpotMiniTrack", children: jsx("span", { className: "dp_uvMixSpotMiniDur", style: { height: `${st.dur === null || durMaxAll <= 0 ? 0 : Math.max(4, pctOf(st.dur, durMaxAll))}%` } }) }),
						jsx("span", { className: "dp_uvMixSpotMiniTrack", children: jsx("span", { className: "dp_uvMixSpotMiniTok", style: { height: `${tokMax <= 0 ? 0 : Math.max(4, pctOf(totalOf(st), tokMax))}%` }, children: tokenSegNodes(st) }) }),
					] }),
				],
			}, st.step);
			const showNotes = selected === null && visible.length <= MIX_SPARSE_NOTE_MAX;
			if (selected !== null) {
				const selRaw = selectedRaw ?? selected;
				const selTokens = selRaw.tokens ?? { input: selRaw.input ?? 0, output: selRaw.output ?? 0, cacheRead: selRaw.cacheRead ?? 0, cacheWrite: selRaw.cacheWrite ?? 0 };
				const selDur = Number.isFinite(selRaw.durationMs) ? selRaw.durationMs : selected.dur;
				const modelLabel = selRaw.model ? ((names !== null && typeof names?.labelOf === "function" ? names.labelOf(selRaw.provider ?? "", selRaw.model) : "") || selRaw.model) : "—";
				const kv = [
					[t("usageStepWhen"), Number.isFinite(selRaw.start) ? fmtClockMs(selRaw.start) : "—"],
					[t("usageStepDuration"), selDur === null || selDur === undefined ? "—" : fmtDurShort(selDur)],
					[t("usageStepModel"), modelLabel],
					[t("usageRequestsKpi"), selRaw.requests === undefined ? "—" : String(selRaw.requests)],
					[t("expInput"), fmtTokens(selTokens.input ?? 0)],
					[t("expCacheRead"), fmtTokens(selTokens.cacheRead ?? 0)],
					[t("expOutput"), fmtTokens(selTokens.output ?? 0)],
					[t("expCacheWrite"), fmtTokens(selTokens.cacheWrite ?? 0)],
					[t("usageTotal"), fmtTokens(totalOf(selected))],
				];
				return wrapMixView(jsxs("div", { key: `spot-${selected.step}`, ref: spotRef, className: "dp_uvMix dp_uvMixSpot", children: [
					jsxs("div", { className: "dp_uvMixHead", children: [
						jsx("span", { className: "dp_uvMixRange", children: fill(t("usageTurnStepDetailTitle"), { n: selected.step }) }),
						jsx(Btn, { variant: "ghost", size: "sm", onClick: () => setSelectedStep(null), children: t("usageTurnStepBack") }),
					] }),
					jsxs("div", { className: "dp_uvMixSpotBody", children: [
						prevStep !== null && jsxs("div", { className: "dp_uvMixSpotPrev", children: [
							jsx("div", { className: "dp_uvMixSpotNavTitle", children: t("usageTurnStepPrev") }),
							spotMini(prevStep),
						] }),
						jsxs("button", { type: "button", className: "dp_uvMixSpotLead", onClick: () => setSelectedStep(null), title: t("usageTurnStepBack"), children: [
							jsx("span", { className: "dp_uvMixSpotStep", children: fill(t("usageStepN"), { n: selected.step }) }),
							jsxs("span", { className: "dp_uvMixSpotLeadPlot", children: [
								jsxs("span", { className: "dp_uvMixSpotLeadCol", children: [
									jsx("span", { className: "dp_uvMixSpotLeadNum", children: selected.dur === null ? "—" : fmtDurShort(selected.dur) }),
									jsx("span", { className: "dp_uvMixSpotLeadTrack", children: jsx("span", { className: "dp_uvMixSpotDur", style: { height: `${selected.dur === null || durMaxAll <= 0 ? 0 : Math.max(4, pctOf(selected.dur, durMaxAll))}%` } }) }),
									jsx("span", { className: "dp_uvMixSpotLeadLab", children: t("usageStepDuration") }),
								] }),
								jsxs("span", { className: "dp_uvMixSpotLeadCol", children: [
									jsx("span", { className: "dp_uvMixSpotLeadNum", children: fmtTokens(totalOf(selected)) }),
									jsx("span", { className: "dp_uvMixSpotLeadTrack", children: jsx("span", { className: "dp_uvMixSpotTok", style: { height: `${tokMax <= 0 ? 0 : Math.max(4, pctOf(totalOf(selected), tokMax))}%` }, children: tokenSegNodes(selected) }) }),
									jsx("span", { className: "dp_uvMixSpotLeadLab", children: t("colTokens") }),
								] }),
							] }),
						] }),
						jsxs("div", { className: "dp_uvStepPanel", children: [
							jsx("div", { className: "dp_uvStepPanelTitle", children: t("usageTurnStepLedger") }),
							jsx("div", { className: "dp_uvStepGrid", children: kv.map(([k, v]) => jsxs("span", { className: "dp_uvStepKV", children: [
								jsx("span", { className: "dp_uvStepK", children: k }),
								jsx("b", { className: "dp_uvStepV", children: v }),
							] }, k)) }),
							selRaw.text ? jsxs("div", { className: "dp_uvStepText", children: [
								jsx("span", { className: "dp_uvStepK", children: t("usageStepText") }),
								jsx("span", { children: selRaw.text }),
							] }) : null,
							jsx("div", { className: "dp_uvStepPanelTitle", children: t("usageTurnStepTools") }),
							selectedCalls.length === 0
								? jsx("div", { className: "dp_uvTdEmpty", children: t("usageTurnStepNoTools") })
								: jsx("div", { className: "dp_uvTdScroll dp_uvTdTools", children: selectedCalls.map((c, i) => jsxs("div", { className: "dp_uvTdToolRow", children: [
									jsx("span", { className: "dp_uvTdToolName", title: c.name, children: c.name }),
									jsx("span", { className: "dp_uvTdToolArg", title: c.args, children: String(c.args ?? "").slice(0, 80) }),
									jsx("span", { className: "dp_uvTdNum", children: fmtDurShort(c.durationMs) }),
									c.resultChars !== null && c.resultChars !== undefined ? jsx("span", { className: "dp_uvTdToolRes", children: fill(t("usageTurnToolResult"), { n: c.resultChars }) }) : null,
									c.isError === true ? jsx("span", { className: "dp_uvTdToolErr", children: t("usageTurnToolError") }) : null,
								] }, `${c.callId ?? i}`)) }),
						] }),
						nextSteps.length > 0 && jsxs("div", { className: "dp_uvMixSpotNext", children: [
							jsx("div", { className: "dp_uvMixSpotNavTitle", children: t("usageTurnStepNext") }),
							jsx("div", { className: "dp_uvMixSpotNextCols", children: nextSteps.map((st) => spotMini(st)) }),
						] }),
					] }),
				] }));
			}
			return wrapMixView(jsxs("div", { key: "mix", className: "dp_uvMix dp_uvStageFrame", children: [
				jsxs("div", { className: "dp_uvMixHead", children: [
					jsx("span", { className: "dp_uvMixRange", children: fill(t("usageTurnMixRange"), { from: visible[0]?.step ?? 1, to: visible[visible.length - 1]?.step ?? n, n }) }),
					!isFull && jsx(Btn, { variant: "ghost", size: "sm", onClick: () => animateTo(fullWin), children: t("usageTurnMixReset") }),
					headerExtra,
				] }),
				jsxs("div", {
					className: `dp_uvMixZoom${canCanvas ? " dp_uvAtlasStep" : ""}${breakDragPreview !== null ? " dp_uvMixDropTarget" : ""}`, ref: zoomRef,
					onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onPointerLeave,
					children: [
						jsxs("div", { className: "dp_uvMixTracks", children: [
							jsx("span", { className: "dp_uvMixTrackName", children: t("usageStepDuration") }),
							jsx("div", { className: "dp_uvMixBars dp_uvMixBarsDur", ref: barAreaRef, children: visible.map(durCol) }),
							jsx("span", { className: "dp_uvMixTrackName", children: t("usageTurnMixTokTrack") }),
							jsx("div", { className: "dp_uvMixBars dp_uvMixBarsTok", children: [
								// 背景只在下轨背后、跟随弹性轨道实际高度；无 title/事件。
								!canCanvas && cumulative !== null && jsx("svg", {
									key: "cum", className: "dp_uvMixCum", viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": true,
									children: jsx("polyline", { className: "dp_uvMixCumLine", points: cumulative.points, vectorEffect: "non-scaling-stroke" }),
								}),
								...visible.map(tokCol),
							] }),
							jsx("span", { className: "dp_uvMixTrackName", "aria-hidden": true }),
							jsxs("div", { className: "dp_uvMixBars dp_uvMixBarsAxis", children: visible.map((st, v) => jsx("span", {
								className: "dp_uvMixAxisLab",
								children: v % tickEvery === 0 ? String(st.step) : "",
							}, `a${first + v}`)) }),
							// 选区带的定位层：与柱区（grid 第 2 列）左右完全对齐，
							// band 的相对百分比就贴在真正的步号上（不背 4.5em 标签列）。
							jsxs("div", { className: "dp_uvMixOverlay", children: [
								breakDragPreview !== null && jsxs("span", {
									className: `dp_uvMixDragGuide${breakDragPreview.snapped ? " dp_curveDragGuideSnapped" : ""}`, style: { left: `${Math.max(0, Math.min(100, breakDragPreview.pct)).toFixed(2)}%` }, "aria-hidden": true,
									children: jsx("span", { className: "dp_uvMixDragTag", children: `${fmtClockMs(breakDragPreview.time)}${breakDragPreview.snapped ? ` · ${t("sessionBreakSnapTag")}` : ""}` }),
								}),
								breakNotice !== null && jsx("span", { className: "dp_breakNotice", role: "status", children: t(breakNotice) }),
								breakMarks.map((m) => jsx("span", {
									className: "dp_uvMixBreakMark", style: { left: `${m.x.toFixed(2)}%` }, "aria-hidden": true,
								}, `b${m.b}`)),
								band !== null && jsxs("div", {
									className: "dp_uvMixBand",
									title: fill(t("usageTurnMixBand"), { a: Math.max(1, Math.floor(band.from)), b: Math.min(n, Math.ceil(band.to) - 1) }),
									style: mixRangePct(band.from, band.to, win.from, win.to),
									children: jsx("span", {
										className: "dp_uvMixBandTag",
										children: fill(t("usageTurnMixBand"), { a: Math.max(1, Math.floor(band.from)), b: Math.min(n, Math.ceil(band.to) - 1) }),
									}),
								}),
							] }),
						] }),
						canCanvas && jsx(AtlasStepCanvas, { model, win, lastSpotStep, showCumulative: cumulative !== null, onAtlasError: () => setAtlasCanvasBroken(true) }),
					],
				}),
				showNotes && jsxs("div", { className: "dp_uvMixNotes", style: { gridTemplateColumns: `repeat(${visible.length}, minmax(0, 1fr))` }, children: visible.map((st, v) => jsxs("div", { className: "dp_uvMixNote", children: noteLines(st, first + v).map((line, k) => jsx("div", {
					className: k === 0 ? "dp_uvMixNoteHead" : "dp_uvMixNoteLine", children: line,
				}, k)) }, `nt${first + v}`)) }),
				jsxs("div", { className: "dp_uvMixMetaRow", children: [
					jsxs("div", { className: "dp_uvMixLegend", children: [
						["expCacheRead", "dp_uvTyCr"], ["expInput", "dp_uvTyIn"], ["expOutput", "dp_uvTyOut"], ["expCacheWrite", "dp_uvTyCw"],
					].map(([key, cls]) => jsxs("span", { className: "dp_uvMixLegendItem", children: [
						jsx("span", { className: `dp_uvSwatch ${cls}` }),
						t(key),
					] }, key)).concat(cumulative !== null ? [jsxs("span", { className: "dp_uvMixLegendItem", children: [
						jsx("span", { className: "dp_uvSwatch dp_uvMixCumSwatch" }),
						t("usageTurnMixCumBg"),
					] }, "cum")] : []) }),
					jsx("div", { className: "dp_uvMixFoot", children: fill(t("usageTurnMixFoot"), {
						span: quotaDur(spanMs, t),
						sum: fmtDurShort(steps.reduce((s, st) => s + (st.dur ?? 0), 0)),
						gap: fmtDurShort(Math.max(0, spanMs - steps.reduce((s, st) => s + (st.dur ?? 0), 0))),
					}) }),
				] }),
			] }));
		}

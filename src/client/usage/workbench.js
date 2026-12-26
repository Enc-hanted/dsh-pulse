import { useState, useEffect, useRef, jsx, jsxs } from "../react.js";
import { SkeletonLine, SkeletonBlock } from "../loading.js";

/**
 * usage/workbench.js — 用量页常驻工作台的布局积木。
 *
 * 计算与图形仍分别归 view.js / overview.js / step-mix.js；这里只固定
 * 「KPI 条 → 主图卡（时间柱 + 累计曲线）→ 下方详情槽」这套顺序。
 * 常驻壳不关心当前是总览还是回合，也不自行发请求。
 */

		/** Shared, interruptible swap duration for stage/KPI/details layers. */
		const STAGE_MIX_MS = 180;
		function swapAnimates() {
			try {
				return typeof window !== "undefined" && typeof window.matchMedia === "function"
					&& !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			} catch { return false; }
		}
		function kpiRowsNodes(rows) {
			return rows.map((k) => jsxs("div", { className: "dp_uvKpi", children: [
				jsx("span", { className: "dp_uvKpiLabel", children: k.label }),
				jsx("span", { className: "dp_uvKpiValue", title: k.title ?? k.value, children: k.value }),
			] }, k.key));
		}
		/** KPI 槽：固定高度的单行容器内整组交叉淡化，绝不改变列宽/高度。
		 *  skeleton 模式是同一组件的加载变体：沿用真实 .dp_uvKpis /
		 *  .dp_uvKpiLayer / .dp_uvKpi 网格与卡高，只放静态灰条，无假数字/
		 *  假标签；整组 aria-hidden。 */
		const USAGE_KPI_SKELETON_COUNT = 5;
		export function UsageKpiStrip({ rows = [], skeleton = false }) {
			const signature = rows.map((k) => `${k.key}\u0002${k.label}\u0002${k.value}\u0002${k.title ?? ""}`).join("\u0001");
			const prevSigRef = useRef(signature);
			const prevRowsRef = useRef(rows);
			const leavingRef = useRef(null);
			const [, bump] = useState(0);
			if (prevSigRef.current !== signature) {
				leavingRef.current = swapAnimates() ? prevRowsRef.current : null;
				prevSigRef.current = signature;
			}
			prevRowsRef.current = rows;
			useEffect(() => {
				if (leavingRef.current === null) return undefined;
				const leaving = leavingRef.current;
				const timer = setTimeout(() => {
					if (leavingRef.current === leaving) { leavingRef.current = null; bump((v) => v + 1); }
				}, STAGE_MIX_MS);
				return () => clearTimeout(timer);
			}, [signature]);
			const leaving = leavingRef.current;
			if (skeleton) {
				return jsxs("div", { className: "dp_uvKpis", "data-dp-kpi-transition": "idle", "aria-hidden": "true", children: [
					jsx("div", { className: "dp_uvKpiLayer", children: Array.from({ length: USAGE_KPI_SKELETON_COUNT }, (_, i) => jsxs("div", { className: "dp_uvKpi", children: [
						jsx(SkeletonLine, { className: "dp_uvSkKpiLabel" }),
						jsx(SkeletonBlock, { className: "dp_uvSkKpiValue" }),
					] }, `sk${i}`)) }),
				] });
			}
			return jsxs("div", { className: "dp_uvKpis", "data-dp-kpi-transition": leaving !== null ? "mix" : "idle", children: [
				leaving !== null && jsx("div", { key: "out", className: "dp_uvKpiLayer dp_uvKpiLayerOut", "aria-hidden": true, inert: "", children: kpiRowsNodes(leaving) }),
				jsx("div", { key: `in:${signature}`, className: "dp_uvKpiLayer dp_uvKpiLayerIn", children: kpiRowsNodes(rows) }),
			] });
		}

		/** Details region: keep a stable slot and crossfade the whole group when
		 *  the structural mode changes; data-only refreshes keep the same key
		 *  and update in place without replaying an entrance. */
		export function UsageDetailsSwap({ signature, mode = null, children }) {
			const prevSigRef = useRef(signature);
			const prevChildrenRef = useRef(children);
			const leavingRef = useRef(null);
			const [, bump] = useState(0);
			if (prevSigRef.current !== signature) {
				leavingRef.current = swapAnimates() ? prevChildrenRef.current : null;
				prevSigRef.current = signature;
			}
			prevChildrenRef.current = children;
			useEffect(() => {
				if (leavingRef.current === null) return undefined;
				const leaving = leavingRef.current;
				const timer = setTimeout(() => {
					if (leavingRef.current === leaving) { leavingRef.current = null; bump((v) => v + 1); }
				}, STAGE_MIX_MS);
				return () => clearTimeout(timer);
			}, [signature]);
			const leaving = leavingRef.current;
			return jsxs("div", { className: "dp_uvDetails", "data-dp-detail": mode, "data-dp-details-transition": leaving !== null ? "mix" : "idle", children: [
				leaving !== null && jsx("div", { key: "out", className: "dp_uvDetailsLayer dp_uvDetailsLayerOut", "aria-hidden": true, inert: "", children: leaving }),
				jsx("div", { key: `in:${signature}`, className: "dp_uvDetailsLayer dp_uvDetailsLayerIn", children }),
			] });
		}

		/** Shared frame for the two plot layers. The outgoing layer is kept only
		 *  for the opacity crossfade window and is aria-hidden/inert; it is
		 *  unmounted afterwards so no hidden canvas/esc listeners stay alive. */
		export function UsageStageCard({ title, subtitle = null, nav = null, bars = null, plotHead = null, chart = null, turn = null, mode = "overview", sceneKey = mode, wheelBridge = null, pending = false, ariaHidden = false, hiddenDelay = false }) {
			const current = { mode, sceneKey, bars, plotHead, chart, turn };
			const bodyRef = useRef(null);
			const prevPropsRef = useRef(current);
			const prevModeRef = useRef(mode);
			const prevSceneRef = useRef(sceneKey);
			const leavingRef = useRef(null);
			const [, bump] = useState(0);
			const modeChanged = prevModeRef.current !== mode;
			const sceneChanged = prevSceneRef.current !== sceneKey;
			if (modeChanged || sceneChanged) {
				const previous = prevPropsRef.current;
				// 进入回合的淡出层用本次已带回合 zoom 的总览节点：过渡中先看到
				// 选中区间推满同一画框，再与长出的 Step 双带交叉渐变。
				leavingRef.current = swapAnimates()
					? (modeChanged && previous.mode === "overview" && mode === "turn"
						? { ...previous, bars: bars ?? previous.bars, plotHead: plotHead ?? previous.plotHead, chart: chart ?? previous.chart }
						: previous)
					: null;
				prevModeRef.current = mode;
				prevSceneRef.current = sceneKey;
			}
			prevPropsRef.current = current;
			useEffect(() => {
				if (leavingRef.current === null) return undefined;
				const leaving = leavingRef.current;
				const timer = setTimeout(() => {
					if (leavingRef.current === leaving) { leavingRef.current = null; bump((v) => v + 1); }
				}, STAGE_MIX_MS);
				return () => clearTimeout(timer);
			}, [mode, sceneKey]);
			useEffect(() => {
				if (wheelBridge === null || wheelBridge === undefined || typeof wheelBridge.attach !== "function") return undefined;
				return wheelBridge.attach(bodyRef.current);
			}, [wheelBridge, mode]);
			if (wheelBridge !== null && wheelBridge !== undefined && typeof wheelBridge.setMode === "function") wheelBridge.setMode(mode);
			if (sceneChanged && !modeChanged && wheelBridge !== null && wheelBridge !== undefined && typeof wheelBridge.touch === "function") wheelBridge.touch();
			const layer = (p, side) => {
				if (p === null || p === undefined) return null;
				const cls = `dp_uvStageLayer ${p.mode === "turn" ? "dp_uvStageLayerTurn" : "dp_uvStageLayerOverview dp_uvStageFrame"} ${side === "out" ? "dp_uvStageLayerOut" : "dp_uvStageLayerIn"}`;
				const common = {
					// 进入层必须随 mode 换 key：复用同一个 DOM 节点时同名 CSS
					// 动画不会重新播放，新画面就会瞬间不透明地“闪”出来。
					className: cls, "data-stage-layer": p.mode, key: `${side}:${p.mode}:${p.sceneKey ?? p.mode}`,
					"aria-hidden": side === "out" ? "true" : undefined,
					inert: side === "out" ? "" : undefined,
				};
				if (p.mode === "turn") return jsx("div", { ...common, children: p.turn });
				return jsxs("div", { ...common, children: [
					p.plotHead,
					jsx("div", { className: "dp_uvChartSlot", "data-dp-slot": "time", children: p.bars }, "bars"),
					p.chart,
					jsx("div", { className: "dp_uvStageMetaSlot", "aria-hidden": true }, "meta"),
				] });
			};
			const leaving = leavingRef.current;
			// data-dp-family-detail：家族子代理明细 pending 的稳定状态标记，
			// 挂在常驻的舞台卡上（不是占位卡）；数据到达后自动消失。
			return jsxs("section", { className: `dp_uvCard dp_uvStageCard${hiddenDelay ? " dp_skHidden" : ""}`, "data-dp-stage": "usage", "data-dp-stage-mode": mode, "data-dp-stage-transition": leaving !== null ? "mix" : "idle", "data-dp-family-detail": pending ? "pending" : undefined, "aria-hidden": ariaHidden ? "true" : undefined, children: [
				jsxs("div", { className: "dp_uvCardTitle dp_uvStageHead", children: [
					jsx("span", { children: title }),
					subtitle !== null && subtitle !== undefined && jsx("span", { key: `${mode}:${sceneKey}:${typeof subtitle === "string" ? subtitle : "slot"}`, className: "dp_uvCardSub dp_uvStageSubSwap", children: subtitle }),
					nav,
				] }),
				jsxs("div", { ref: bodyRef, className: "dp_uvStageBody", children: [
					leaving !== null && layer(leaving, "out"),
					layer(current, "in"),
				] }),
			] });
		}

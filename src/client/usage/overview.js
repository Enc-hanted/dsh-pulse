import { useEffect, useRef, useState, jsx, jsxs } from "../react.js";
import { fill } from "../i18n.js";
import { fmtTokens } from "../stores/format.js";
import { cacheHitRateOf, costOf, fmtClockMs, moneyCny, splitModelKey } from "../../view.js";
import { quotaDur } from "../quota.js";
import { fmtDurShort } from "./shared.js";
import { DRAG_START_PX } from "../use-zoom-viewport.js";
import { SkeletonLine } from "../loading.js";

/**
 * usage/overview.js — 用量页总览区的展示组件（纯移动）。
 *
 * 模型分布环图（UsageDonut）、Token 类型 100% 堆叠条（UsageTypeBar）、
 * 峰谷两段条（UsagePeakBar）、日/时柱（UsageTimeBars）、工具行
 * （UsageTools + toolRowTitle）与单轮摘要 KPI 行（turnKpiRows，总览
 * 与「含子代理」第 3 层共用同一套口径）。曲线卡外壳留在 usage-view.js
 * 的组合层，不在这里。
 */

		/** 模型分布环图：一个整体切几块，模型数通常 2–4。skeleton 模式是
		 *  同一组件、同一套容器的加载变体：外层仍是真实
		 *  .dp_uvDonutWrap > .dp_uvDonutBox（120×120 槽位），里面放真正
		 *  占满槽位的圆形 SVG 环（不是圆角矩形），图例沿用真实
		 *  .dp_uvLegend 行结构；加载态用稳定的典型行数，无数字/颜色/文字。 */
		export function UsageDonut({ rows, total, t, skeleton = false }) {
			if (skeleton) {
				return jsxs("div", { className: "dp_uvDonutWrap", "aria-hidden": "true", children: [
					jsxs("div", { className: "dp_uvDonutBox dp_uvSkDonutBox", children: [
						jsx("svg", { viewBox: "0 0 100 100", className: "dp_uvDonutSvg", children:
							jsx("circle", { cx: 50, cy: 50, r: 42, fill: "none", stroke: "currentColor", strokeWidth: 14 }),
						}),
					] }),
					jsx("div", { className: "dp_uvLegend", children: [0, 1, 2].map((i) => jsxs("div", { className: "dp_uvLegendRow dp_uvSkLegendRow", children: [
								jsx("span", { className: "dp_uvSwatch dp_uvSkSwatch" }),
								jsx(SkeletonLine, { className: "dp_uvSkLegendName" }),
								jsx(SkeletonLine, { className: "dp_uvSkLegendNum" }),
								jsx(SkeletonLine, { className: "dp_uvSkLegendPct" }),
					] }, `sk${i}`)) }),
				] });
			}
			const C = 2 * Math.PI * 42;
			let acc = 0;
			return jsxs("div", { className: "dp_uvDonutWrap", children: [
				jsxs("div", { className: "dp_uvDonutBox", children: [
					jsx("svg", { viewBox: "0 0 100 100", className: "dp_uvDonutSvg", children: [
						jsx("circle", { cx: 50, cy: 50, r: 42, fill: "none", stroke: "var(--dsw-alias-border-l1)", strokeWidth: 14 }),
						rows.map((row) => {
							const len = (row.pct / 100) * C;
							const el = jsx("circle", {
								cx: 50, cy: 50, r: 42, fill: "none", stroke: row.color, strokeWidth: 14,
								strokeDasharray: `${len} ${C - len}`, strokeDashoffset: -acc, transform: "rotate(-90 50 50)",
							}, row.key);
							acc += len;
							return el;
						}),
					] }),
					jsxs("div", { className: "dp_uvDonutCenter", children: [
						jsx("span", { className: "dp_uvDonutVal", children: fmtTokens(total) }),
						jsx("span", { className: "dp_uvDonutLab", children: t("usageTotalShort") }),
					] }),
				] }),
				jsx("div", { className: "dp_uvLegend", children: rows.map((row) => jsxs("div", { className: "dp_uvLegendRow", children: [
							jsx("span", { className: "dp_uvSwatch", style: { background: row.color } }),
							jsx("span", { className: "dp_uvLegendName", title: row.name, children: row.name }),
							jsx("span", { className: "dp_uvLegendNum", children: fmtTokens(row.total) }),
							jsx("span", { className: "dp_uvLegendPct", children: `${Math.round(row.pct)}%` }),
							row.costText !== null && jsx("span", { className: "dp_uvLegendCost", children: row.costText }),
				] }, row.key)) }),
			] });
		}

		/** Token 类型：100% 堆叠横条（缓存读常占八成以上，饼图会被压扁）。
		 *  skeleton 模式在 total 判断前接住：保留真实 .dp_uvTypeBlock /
		 *  .dp_uvTypeBar（10px）/ .dp_uvLegend 行结构 / N/A 提示行位置，
		 *  内容换成静态占位；真实模式行为不变。 */
		export function UsageTypeBar({ tokens, total, t, skeleton = false }) {
			if (skeleton) {
				return jsxs("div", { className: "dp_uvTypeBlock", "aria-hidden": "true", children: [
					jsx("div", { className: "dp_uvTypeBar", children: [
						jsx("span", { className: "dp_uvTypeSeg dp_uvSkTypeSeg" }),
						jsx("span", { className: "dp_uvTypeSeg dp_uvSkTypeSegAlt" }),
						jsx("span", { className: "dp_uvTypeSeg dp_uvSkTypeSeg" }),
					] }),
					jsx("div", { className: "dp_uvLegend", children: [0, 1, 2, 3].map((i) => jsxs("div", { className: "dp_uvLegendRow dp_uvSkLegendRow", children: [
								jsx("span", { className: "dp_uvSwatch dp_uvSkSwatch" }),
								jsx(SkeletonLine, { className: "dp_uvSkLegendName" }),
								jsx(SkeletonLine, { className: "dp_uvSkLegendNum" }),
								jsx(SkeletonLine, { className: "dp_uvSkLegendPct" }),
					] }, `sk${i}`)) }),
					jsx("div", { className: "dp_uvNote dp_uvSkNoteRow", children: jsx(SkeletonLine, { className: "dp_uvSkNote" }) }),
				] });
			}
			if (!(total > 0)) return null;
			const rows = [
				{ key: "cacheRead", label: t("expCacheRead"), cls: "dp_uvTyCr", value: tokens.cacheRead || 0 },
				// 缓存写入只在数据源真的上报它时才是一类 Token。DeepSeek /
				// WorkBuddy 等 OpenAI 兼容路由没有 cacheWriteTokens，缺失被
				// num() 折成 0——那不是「写入为零」，不该画一行 0 / 0%。
				...(tokens.cacheWrite > 0
					? [{ key: "cacheWrite", label: t("expCacheWrite"), cls: "dp_uvTyCw", value: tokens.cacheWrite }]
					: []),
				{ key: "input", label: t("expInput"), cls: "dp_uvTyIn", value: tokens.input || 0 },
				{ key: "output", label: t("expOutput"), cls: "dp_uvTyOut", value: tokens.output || 0 },
			];
			return jsxs("div", { className: "dp_uvTypeBlock", children: [
				jsx("div", { className: "dp_uvTypeBar", children: rows.filter((r) => r.value > 0).map((r) => jsx("span", {
					className: `dp_uvTypeSeg ${r.cls}`, style: { width: `${(r.value / total) * 100}%` },
				}, r.key)) }),
				jsx("div", { className: "dp_uvLegend", children: rows.map((r) => jsxs("div", { className: "dp_uvLegendRow", children: [
							jsx("span", { className: `dp_uvSwatch ${r.cls}` }),
							jsx("span", { className: "dp_uvLegendName", children: r.label }),
							jsx("span", { className: "dp_uvLegendNum", children: fmtTokens(r.value) }),
							jsx("span", { className: "dp_uvLegendPct", children: `${Math.round((r.value / total) * 100)}%` }),
				] }, r.key)) }),
				!(tokens.cacheWrite > 0) && jsx("div", { className: "dp_uvNote", children: t("usageCacheWriteNA") }),
			] });
		}

		/** 峰谷：两段条。skeleton 模式保留真实 .dp_uvPeakBlock /
		 *  .dp_uvPeakBar（8px）/ .dp_uvPeakText 的位置与行高。 */
		export function UsagePeakBar({ models, t, skeleton = false }) {
			if (skeleton) {
				return jsxs("div", { className: "dp_uvPeakBlock", "aria-hidden": "true", children: [
					jsx("div", { className: "dp_uvPeakBar", children: [
						jsx("span", { className: "dp_uvPeakSeg dp_uvSkPeakSeg" }),
						jsx("span", { className: "dp_uvPeakSeg dp_uvSkPeakSegAlt" }),
					] }),
					jsxs("div", { className: "dp_uvPeakText dp_uvSkPeakRow", children: [
						jsx(SkeletonLine, { className: "dp_uvSkPeakText" }),
						jsx(SkeletonLine, { className: "dp_uvSkPeakText" }),
					] }),
				] });
			}
			let peak = 0; let off = 0;
			for (const m of models) {
				for (const k of ["input", "output", "cacheRead", "cacheWrite"]) {
					peak += m.peak?.[k] || 0;
					off += m.offpeak?.[k] || 0;
				}
			}
			const total = peak + off;
			if (!(total > 0)) return null;
			return jsxs("div", { className: "dp_uvPeakBlock", children: [
				jsx("div", { className: "dp_uvPeakBar", children: [
					peak > 0 && jsx("span", { className: "dp_uvPeakSeg dp_uvPeakPeak", style: { width: `${(peak / total) * 100}%` } }),
					off > 0 && jsx("span", { className: "dp_uvPeakSeg dp_uvPeakOff", style: { width: `${(off / total) * 100}%` } }),
				] }),
				jsxs("div", { className: "dp_uvPeakText", children: [
					jsx("span", { children: `${t("usagePeakPeak")} ${fmtTokens(peak)}` }),
					jsx("span", { children: `${t("usagePeakOff")} ${fmtTokens(off)}` }),
				] }),
			] });
		}

		/** 用量时间柱入口：跨多日走「按天分组的 24 小时柱」，否则保持原来
		 *  的单日小时柱（0–23）。外层不持有 hook，以便两种分支各自保持稳定
		 *  的 hook 顺序。 */
		export function UsageTimeBars(props) {
			const groups = Array.isArray(props.groups) ? props.groups : null;
			if (groups !== null && groups.length > 1) return jsx(UsageTimeBarsGrouped, props);
			const items = groups !== null && groups.length === 1 ? groups[0].hours : (Array.isArray(props.items) ? props.items : []);
			return jsx(UsageTimeBarsFlat, { ...props, items });
		}

		/** 确定性高度档位（1..6），供 pending 时间柱骨架使用；不随机、不循环。 */
		const USAGE_BAR_SKELETON_PATTERN = Object.freeze([2, 4, 1, 5, 3, 6, 2, 4, 1, 3, 5, 2, 4, 1, 6, 3, 2, 5, 1, 4, 2, 3, 1, 2]);
		const USAGE_BAR_SKELETON_GROUPS = Object.freeze([0, 1, 2]);
		const USAGE_BAR_SKELETON_HOURS = 24;
		const USAGE_BAR_SKELETON_TICKS = Object.freeze([0, 1, 2, 3]);

		/** pending 时间柱：约 3 个日期分组 × 24 根浅色确定性高度占位柱，
		 *  每组有日标题短条、时间刻度与基线占位。纯视觉、aria-hidden；没有
		 *  .dp_uvBarCol、title、数字、事件或指针处理，也绝不使用真实柱的
		 *  选择/悬停样式。外层沿用 .dp_uvBars(.dp_uvBarsGrouped) 的舞台
		 *  高度约束，因此骨架↔真实柱切换不改变网格行高。 */
		export function UsageTimeBarsSkeleton() {
			return jsx("div", {
				className: "dp_uvBars dp_uvBarsGrouped dp_uvBarsSkeleton",
				"aria-hidden": "true",
				children: USAGE_BAR_SKELETON_GROUPS.map((g) => jsxs("div", { className: "dp_uvBarSkelGroup", children: [
					jsx("span", { className: "dp_uvBarSkelDay" }),
					jsx("div", { className: "dp_uvBarSkelHours", children: Array.from({ length: USAGE_BAR_SKELETON_HOURS }, (_, i) => {
						const tier = USAGE_BAR_SKELETON_PATTERN[(i + g * 5) % USAGE_BAR_SKELETON_PATTERN.length];
						return jsx("span", { className: "dp_uvBarSkelCol", children: jsx("span", { className: `dp_uvBarSkelBar dp_uvBarSkelH${tier}` }) }, `b${i}`);
					}) }),
					jsx("div", { className: "dp_uvBarSkelTicks", children: USAGE_BAR_SKELETON_TICKS.map((i) => jsx("span", { className: `dp_uvBarSkelTick dp_uvBarSkelTick${i + 1}` }, `t${i}`)) }),
				] }, `g${g}`)),
			});
		}

		/** 单日小时柱：每柱带自己的时间边界 `from`/`to`；给了 `onSelect` 时
		 *  可以单击或拖过连续几柱选中一个时间范围（usage-view 负责按回合成
		 *  整后把曲线放大到它）。选区与 dp_curveWrap 同一套：按下先进入
		 *  pending，位移超过阈值才出现半透明选区带 + 时间标签；按下即
		 *  preventDefault，柱区禁选文本。 */
		export function UsageTimeBarsFlat({ items = [], t, onSelect = null }) {
			const [sel, setSel] = useState(null);
			const gestureRef = useRef(null);
			const boxRef = useRef(null);
			const max = Math.max(1, ...items.map((it) => it.value));
			const selectable = typeof onSelect === "function";
			const idxAt = (clientX) => {
				const el = boxRef.current;
				if (el === null || typeof el.getBoundingClientRect !== "function") return null;
				const rect = el.getBoundingClientRect();
				if (!(rect.width > 0) || items.length === 0) return null;
				return Math.max(0, Math.min(items.length - 1, Math.floor(((clientX - rect.left) / rect.width) * items.length)));
			};
			const endGesture = (e) => {
				const g = gestureRef.current;
				if (g === null) return;
				gestureRef.current = null;
				setSel(null);
				const i = idxAt(e.clientX);
				const a = Math.min(g.start, i === null ? g.start : i);
				const b = Math.max(g.start, i === null ? g.start : i);
				const first = items[a];
				const last = items[b];
				if (typeof onSelect === "function" && first !== undefined && last !== undefined && first.from !== undefined && last.to !== undefined) {
					onSelect({ from: first.from, to: last.to });
				}
			};
			let peakAt = -1; let peakVal = -1;
			for (let i = 0; i < items.length; i += 1) if (items[i].value > peakVal) { peakVal = items[i].value; peakAt = i; }
			const bandGeom = (() => {
				if (sel === null || items.length === 0) return null;
				const rect = boxRef.current && typeof boxRef.current.getBoundingClientRect === "function"
					? boxRef.current.getBoundingClientRect() : null;
				const width = rect && Number.isFinite(rect.width) ? rect.width : 0;
				const gap = 2;
				const col = width > 0 ? (width - gap * (items.length - 1)) / items.length : 0;
				if (col > 0) {
					return {
						left: sel.from * (col + gap),
						width: (sel.to - sel.from + 1) * col + (sel.to - sel.from) * gap,
					};
				}
				return {
					left: `${(sel.from / items.length) * 100}%`,
					width: `${((sel.to - sel.from + 1) / items.length) * 100}%`,
				};
			})();
			const bandText = sel === null ? "" : (() => {
				const first = items[sel.from]; const last = items[sel.to];
				const from = first?.from; const to = last?.to;
				const range = Number.isFinite(from) && Number.isFinite(to)
					? `${fmtClockMs(from)} → ${fmtClockMs(to)} · ${quotaDur(Math.max(1, to - from), t)} · ${t("sessionDragZoomHint")}`
					: t("sessionDragZoomHint");
				return range;
			})();
			return jsx("div", {
				className: `dp_uvBars${selectable ? " dp_uvBarsSelectable" : ""}`, ref: boxRef,
				onPointerDown: selectable ? (e) => {
					if (e.pointerType === "mouse" && e.button !== 0) return;
					const i = idxAt(e.clientX);
					if (i === null) return;
					if (typeof e.preventDefault === "function") e.preventDefault();
					gestureRef.current = { start: i, downX: e.clientX, dragging: false };
					e.currentTarget.setPointerCapture?.(e.pointerId);
				} : undefined,
				onPointerMove: selectable ? (e) => {
					const g = gestureRef.current;
					if (g === null) return;
					if (!g.dragging) {
						if (Math.abs(e.clientX - g.downX) <= DRAG_START_PX) return;
						g.dragging = true;
					}
					const i = idxAt(e.clientX);
					if (i !== null) setSel({ from: Math.min(g.start, i), to: Math.max(g.start, i) });
				} : undefined,
				onPointerUp: selectable ? endGesture : undefined,
				onPointerCancel: selectable ? () => { gestureRef.current = null; setSel(null); } : undefined,
				children: [...items.map((it, i) => jsxs("div", {
					className: "dp_uvBarCol", title: `${it.title} · ${fmtTokens(it.value)}`,
					children: [
						jsx("div", { className: "dp_uvBarTrack", children: jsx("span", { className: `dp_uvBarFill${i === peakAt ? " dp_uvBarPeak" : ""}`, style: { height: `${(it.value / max) * 100}%` } }) }),
						jsx("span", { className: "dp_uvBarLab", children: items.length > 12 && i % 3 !== 0 ? "" : it.label }),
					],
				}, it.key)),
				bandGeom !== null && jsx("div", { className: "dp_uvBarBand", style: bandGeom, children:
					jsx("span", { className: "dp_curveTag", children: bandText }) }, "bar_band")],
			});
		}

		/** 跨日：每天 24 根小时柱排在同一天背景色块前面，背景只做低饱和
		 *  的日期容器，不抢小时柱。点/拖小时柱仍是原来的时间范围选择；
		 *  点日背景（顶部日期条或两侧留白）聚焦到该日的 24 小时，并同步把
		 *  折线放大到该日。聚焦后顶部有「全部日期」可回总览，点日背景本身
		 *  也能再次切回。 */
		export function UsageTimeBarsGrouped({ groups = [], focusDay = null, onFocusDayChange = null, t, onSelect = null, onSelectDay = null }) {
			const [sel, setSel] = useState(null);
			const gestureRef = useRef(null);
			const hoursRef = useRef(new Map());
			useEffect(() => {
				gestureRef.current = null;
				setSel(null);
			}, [focusDay]);
			const selectable = typeof onSelect === "function";
			const allGroups = Array.isArray(groups) ? groups : [];
			const focused = typeof focusDay === "string" && allGroups.some((g) => g.day === focusDay) ? focusDay : null;
			const visible = focused === null ? allGroups : allGroups.filter((g) => g.day === focused);
			const flat = [];
			const offsets = new Map();
			for (const g of visible) {
				offsets.set(g.day, flat.length);
				for (const h of g.hours) flat.push(h);
			}
			if (visible.length === 0) return null;
			let max = 1; let peakVal = -1; let peakKey = null;
			for (const g of visible) {
				for (const h of g.hours) {
					if (h.value > max) max = h.value;
					if (h.value > peakVal) { peakVal = h.value; peakKey = h.key; }
				}
			}
			const hourAt = (clientX, fallbackDay = null, fallbackRect = null) => {
				let best = null;
				for (const g of visible) {
					const el = hoursRef.current.get(g.day);
					let rect = null;
					if (el && typeof el.getBoundingClientRect === "function") rect = el.getBoundingClientRect();
					else if (g.day === fallbackDay) rect = fallbackRect;
					if (!rect || !(rect.width > 0)) continue;
					const local = (clientX - rect.left) / rect.width;
					if (local >= 0 && local <= 1) {
						const slot = Math.max(0, Math.min(g.hours.length - 1, Math.floor(local * g.hours.length)));
						return offsets.get(g.day) + slot;
					}
					const dist = clientX < rect.left ? rect.left - clientX : clientX - (rect.left + rect.width);
					if (best === null || dist < best.dist) best = { dist, g, rect };
				}
				if (best === null) return null;
				const slot = clientX < best.rect.left ? 0 : best.g.hours.length - 1;
				return offsets.get(best.g.day) + slot;
			};
			const endGesture = (e) => {
				const g = gestureRef.current;
				if (g === null) return;
				gestureRef.current = null;
				setSel(null);
				const hit = hourAt(e.clientX, g.day, g.rect);
				const i = hit === null ? g.start : hit;
				const a = Math.min(g.start, i);
				const b = Math.max(g.start, i);
				const first = flat[a];
				const last = flat[b];
				if (typeof onSelect === "function" && first !== undefined && last !== undefined && first.from !== undefined && last.to !== undefined) {
					onSelect({ from: first.from, to: last.to });
				}
			};
			const bandText = sel === null ? "" : (() => {
				const first = flat[sel.from]; const last = flat[sel.to];
				const from = first?.from; const to = last?.to;
				return Number.isFinite(from) && Number.isFinite(to)
					? `${fmtClockMs(from)} → ${fmtClockMs(to)} · ${quotaDur(Math.max(1, to - from), t)} · ${t("sessionDragZoomHint")}`
					: t("sessionDragZoomHint");
			})();
			const bandFor = (g) => {
				if (sel === null) return null;
				const off = offsets.get(g.day);
				const end = off + g.hours.length - 1;
				const from = Math.max(sel.from, off);
				const to = Math.min(sel.to, end);
				if (from > to) return null;
				const a = from - off;
				const b = to - off;
				return {
					left: `${(a / g.hours.length) * 100}%`,
					width: `${((b - a + 1) / g.hours.length) * 100}%`,
					tag: sel.from >= off && sel.from <= end,
				};
			};
			const downOn = (g) => (e) => {
				if (!selectable) return;
				if (e.pointerType === "mouse" && e.button !== 0) return;
				const rect = e.currentTarget.getBoundingClientRect?.();
				if (!rect || !(rect.width > 0)) return;
				const local = Math.max(0, Math.min(g.hours.length - 1, Math.floor(((e.clientX - rect.left) / rect.width) * g.hours.length)));
				if (typeof e.preventDefault === "function") e.preventDefault();
				gestureRef.current = { start: offsets.get(g.day) + local, downX: e.clientX, day: g.day, rect, dragging: false };
				e.currentTarget.setPointerCapture?.(e.pointerId);
			};
			const moveGesture = (e) => {
				const g = gestureRef.current;
				if (g === null) return;
				if (!g.dragging) {
					if (Math.abs(e.clientX - g.downX) <= DRAG_START_PX) return;
					g.dragging = true;
				}
				const i = hourAt(e.clientX, g.day, g.rect);
				if (i !== null) setSel({ from: Math.min(g.start, i), to: Math.max(g.start, i) });
			};
			const cancelGesture = () => {
				gestureRef.current = null;
				setSel(null);
			};
			const hourStride = focused !== null ? 3 : (visible.length <= 2 ? 6 : visible.length <= 5 ? 12 : 0);
			const setHoursRef = (day) => (el) => {
				if (el === null || el === undefined) hoursRef.current.delete(day);
				else hoursRef.current.set(day, el);
			};
			return jsx("div", {
				className: `dp_uvBars dp_uvBarsGrouped${selectable ? " dp_uvBarsSelectable" : ""}`,
				children: visible.map((g) => {
					const focusedGroup = focused === g.day;
					const dayTitle = `${g.title} · ${fmtTokens(g.total)} · ${focusedGroup ? t("usageTimeAllDays") : t("usageTimeFocusDay")}`;
					const band = bandFor(g);
					return jsxs("div", { className: `dp_uvBarGroup${focusedGroup ? " dp_uvBarGroupOn" : ""}`, children: [
						typeof onFocusDayChange === "function" ? jsx("button", {
							type: "button", className: "dp_uvBarGroupBg", title: dayTitle, "aria-label": dayTitle,
							"aria-pressed": focusedGroup,
							onClick: () => {
								if (focusedGroup) { onFocusDayChange(null); return; }
								onFocusDayChange(g.day);
								const selectDayRange = typeof onSelectDay === "function" ? onSelectDay : onSelect;
								if (typeof selectDayRange === "function") selectDayRange({ from: g.from, to: g.to });
							},
						}) : jsx("div", { className: "dp_uvBarGroupBg", title: dayTitle }),
						jsxs("div", { className: "dp_uvBarGroupHead", children: [
							jsx("span", { className: "dp_uvBarGroupLab", title: g.title, children: g.label }),
							focusedGroup && typeof onFocusDayChange === "function" && jsx("button", {
								type: "button", className: "dp_uvBarAll",
								onClick: () => onFocusDayChange(null), children: t("usageTimeAllDays"),
							}),
						] }),
						jsx("div", {
							className: "dp_uvBarHours", ref: setHoursRef(g.day),
							onPointerDown: selectable ? downOn(g) : undefined,
							onPointerMove: selectable ? moveGesture : undefined,
							onPointerUp: selectable ? endGesture : undefined,
							onPointerCancel: selectable ? cancelGesture : undefined,
							children: [
								...g.hours.map((it, hi) => jsxs("div", {
									className: "dp_uvBarCol", title: `${it.title} · ${fmtTokens(it.value)}`,
									children: [
										jsx("div", { className: "dp_uvBarTrack", children: jsx("span", {
											className: `dp_uvBarFill${it.key === peakKey ? " dp_uvBarPeak" : ""}`,
											style: { height: `${(it.value / max) * 100}%` },
										}) }),
										jsx("span", { className: "dp_uvBarLab", children: hourStride > 0 && hi % hourStride === 0 ? it.label : "" }),
									],
								}, it.key)),
								band !== null && jsx("div", {
									className: "dp_uvBarBand", style: { left: band.left, width: band.width },
									children: band.tag ? jsx("span", { className: "dp_curveTag", children: bandText }) : null,
								}, "bar_band"),
							],
						}),
					] }, g.day);
				}),
			});
		}

		/** 按工具汇总一行的悬停说明：次数、累计耗时、失败数（可算才说）。 */
		const toolRowTitle = (x, t) => {
			const parts = [`${x.name} · ${fill(t("usageTurnCallsN"), { n: x.count })}`];
			if (Number.isFinite(x.ms) && x.ms > 0) parts.push(`${t("usageStepDuration")} ${fmtDurShort(x.ms)}`);
			if (x.errs > 0) parts.push(fill(t("usageTurnToolErrN"), { n: x.errs }));
			return parts.join(" · ");
		};

		export function UsageTools({ tools, t }) {
			const top = (Array.isArray(tools) ? tools : []).slice(0, 8);
			if (top.length === 0) return null;
			const max = Math.max(1, top[0].count);
			return jsx("div", { className: "dp_uvTools", children: top.map((x) => jsxs("div", { className: "dp_uvToolRow", title: toolRowTitle(x, t), children: [
				jsx("span", { className: "dp_uvToolName", children: x.name }),
				jsx("span", { className: "dp_uvToolTrack", children: jsx("span", { className: "dp_uvToolFill", style: { width: `${(x.count / max) * 100}%` } }) }),
				jsx("span", { className: "dp_uvToolNum", children: String(x.count) }),
				Number.isFinite(x.ms) && x.ms > 0 && jsx("span", { className: "dp_uvToolNum", children: fmtDurShort(x.ms) }),
				x.errs > 0 && jsx("span", { className: "dp_uvTdToolErr", children: fill(t("usageTurnToolErrN"), { n: x.errs }) }),
			] }, x.name)) });
		}

		/** 单轮摘要 KPI 行：总览与「含子代理」第 3 层共用同一套口径
		 *  （请求数 = Σ step.requests，绝不把步数叫请求数）。 */
		export function turnKpiRows(block, detail, totalAll, { t, names, pricing, fx, monthly }) {
			const steps = detail === null ? [] : (Array.isArray(detail.steps) ? detail.steps : []);
			const calls = detail === null ? [] : (Array.isArray(detail.toolCalls) ? detail.toolCalls : []);
			const requests = steps.reduce((n, s) => n + (Number.isFinite(s.requests) ? s.requests : 0), 0);
			const hit = cacheHitRateOf(block.tokens);
			const cost = costOf(block.models, pricing, fx, monthly);
			const isMonthly = block.models.length > 0 && block.models.every((m) => monthly.includes(splitModelKey(m.key).provider));
			const costText = isMonthly ? t("sessionMonthly") : cost !== null && cost.configured === true ? moneyCny(cost.total ?? 0) : null;
			const topKey = block.topKey === null ? null : splitModelKey(block.topKey);
			const sharePct = totalAll > 0 ? Math.round((block.total / totalAll) * 1000) / 10 : 0;
			const totalTitle = totalAll > 0 ? `${fmtTokens(block.total)} · ${fill(t("usageTurnShare"), { pct: sharePct })}` : fmtTokens(block.total);
			const modelFull = topKey === null ? "—" : (names.labelOf(topKey.provider, topKey.model) || topKey.model);
			const modelShort = topKey === null ? "—" : ((typeof names.displayNameOf === "function" ? names.displayNameOf(topKey.provider, topKey.model) : "") || modelFull);
			return [
				// 卡片值固定单行：总 Token 的完整占比说明放 title；主要模型只放
				// 模型自身显示名（不拼长路由），完整带提供方标签放 title。
				{ key: "total", label: t("usageTotal"), value: totalAll > 0 ? `${fmtTokens(block.total)} · ${sharePct}%` : fmtTokens(block.total), title: totalTitle },
				{ key: "steps", label: t("usageTurnStepsKpi"), value: detail === null ? "—" : String(steps.length) },
				{ key: "requests", label: t("usageRequestsKpi"), value: detail === null ? "—" : String(requests) },
				{ key: "tools", label: t("usageTools"), value: detail === null ? "—" : String(calls.length) },
				{ key: "hit", label: t("usageHit"), value: hit === null ? "—" : `${Math.round(hit * 100)}%` },
				{ key: "model", label: t("usageTopModelKpi"), value: modelShort, title: modelFull },
				{ key: "cost", label: t("usageCost"), value: costText ?? "—" },
				{ key: "span", label: t("usageSpanKpi"), value: quotaDur(Math.max(0, block.end - block.start), t) },
			];
		}

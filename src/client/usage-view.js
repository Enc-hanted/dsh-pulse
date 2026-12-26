import { useState, useEffect, useLayoutEffect, useMemo, useRef, jsx, jsxs } from "./react.js";
import { Btn, Seg } from "./adapter.js";
import { catalogNames, useCatalog } from "./stores/catalog.js";
import { fill } from "./i18n.js";
import { fmtTokens } from "./stores/format.js";
import { loadTheme, subscribeTheme } from "./stores/preferences.js";
import { accentEntryOf, cacheHitRateOf, costOf, curveClampWindow, curveExpandToTurns, curveZoomThreshold, localDay, modelAccentMap, moneyCny, recordTokens, ruleFor, ruleMaps, sessionModelRows, tierAtMs, usageFamilyOf, usageFamilySummary, usageTurnBlocks } from "../view.js";
import { SessionDetail, SessionAnalysisFooter, SessionPlotHead, SessionTurnTools } from "./charts.session-detail.js";
import { quotaDur } from "./quota.js";
import { bucketTotal, fmtDurShort } from "./usage/shared.js";
import { UsageLoading, UsageError, UsageNoData } from "./usage/status.js";
import { UsageDonut, UsageTypeBar, UsagePeakBar, UsageTimeBars, UsageTimeBarsSkeleton, UsageTools, turnKpiRows } from "./usage/overview.js";
import { usageHourlyGroups } from "./usage/time-buckets.js";
import { UsageTurnDeep, UsageTurnPage, UsageTurnStageNav } from "./usage/turn-page.js";
import { UsageStepMix, timeWindowToSteps, stepsToTimeWindow } from "./usage/step-mix.js";
import { UsageTreemap, UsageRestFootnote, turnItemsOf } from "./usage/treemap.js";
import { UsageKpiStrip, UsageStageCard, UsageDetailsSwap } from "./usage/workbench.js";
import { useSessionPayload, useSettings, useFamilyPayload, useFamilyActivity, useChildPayload, seedChildCacheFromSession } from "./usage/usage-fetch.js";
import { familySnapshotKey, readFamilySnapshot, writeFamilySnapshot, buildFamilySnapshot, seedChildrenFromSnapshot } from "./usage/family-snapshot.js";
import { useTurnDrill } from "./usage/turn-drill.js";
import { useSessionBreaks } from "./usage/session-breaks.js";
import { createBreakDragBridge } from "./usage/break-drag.js";
import { createStageWheelBridge } from "./usage/stage-wheel-bridge.js";
import { usagePerfEnabled, usagePerfNow, usagePerfRecord, usagePerfFrames, usagePerfMark, usagePerfObserve } from "./usage/perf.js";
import { playAtlasMorph } from "./usage/atlas-morph.js";
import { PulseProgress } from "./pulse-progress.js";
import { useLoadingFrame, SkeletonLine, LoadingStatus } from "./loading.js";

const EMPTY_ARRAY_FOR_ANALYSIS = [];

/** Host chat activity signature used only as an input to client-side usage
 *  payload reuse. Stable when no new conversation nodes/running calls exist;
 *  changes as soon as the conversation actually advances. */
const chatRevisionIds = new WeakMap();
let chatRevisionSeq = 0;
function chatRevisionOf(value) {
	if (value === null || value === undefined || typeof value !== "object") return 0;
	let rev = chatRevisionIds.get(value);
	if (rev === undefined) { rev = ++chatRevisionSeq; chatRevisionIds.set(value, rev); }
	return rev;
}
function chatActivityKey(conversation) {
	const views = conversation?.views;
	const chat = views !== null && views !== undefined && typeof views.get === "function" ? views.get("chat") : undefined;
	if (chat === null || chat === undefined) return null;
	const order = Array.isArray(chat.order) ? chat.order : [];
	const legacy = chat.legacy;
	const nodes = Array.isArray(legacy?.nodes) ? legacy.nodes : [];
	const tail = nodes.length > 0 ? nodes[nodes.length - 1] : null;
	const tailKey = tail !== null && typeof tail === "object" ? `${tail.key ?? ""}:${tail.kind ?? ""}:${tail.id ?? ""}:${chatRevisionOf(tail)}` : "";
	const running = Array.isArray(legacy?.runningCalls) ? legacy.runningCalls : [];
	const runningKey = running.map((call) => (call !== null && typeof call === "object" ? (call.key ?? call.id ?? "") : "") + ":" + chatRevisionOf(call)).join(",");
	const partial = legacy?.partial ?? null;
	// Tail-only (not total counts): loading older history prepends rows but must
	// not invalidate an otherwise unchanged latest activity. Object revisions
	// catch streaming updates to the active tail/running calls.
	return `${order[order.length - 1] ?? ""}>${order[order.length - 2] ?? ""}|${tailKey}|${running.length}:${runningKey}|${chatRevisionOf(partial)}`;
}

/** Decorative click-origin cue: one fixed ghost from the clicked treemap
 *  cell/curve band to the persistent stage frame. Wheel-driven focus never
 *  calls this (continuous gestures must not gain lag); missing DOM/rects and
 *  reduced-motion simply no-op. */
function morphUsageToStage(sourceRect) {
	if (sourceRect === null || sourceRect === undefined) return;
	const morphFrom = sourceRect;
	if (typeof morphFrom.width !== "number" && typeof morphFrom.height !== "number") return;
	if (!(morphFrom.width > 0) || !(morphFrom.height > 0)) return;
	try {
		if (typeof document === "undefined" || typeof document.querySelector !== "function") return;
		const usageRoot = document.querySelector(".dp_uv");
		const stageTarget = document.querySelector(".dp_uv .dp_uvStageBody");
		if (usageRoot === null || stageTarget === null || typeof stageTarget.getBoundingClientRect !== "function") return;
		const stageRect = stageTarget.getBoundingClientRect();
		if (!(stageRect.width > 0) || !(stageRect.height > 0)) return;
		playAtlasMorph(usageRoot, { left: morphFrom.left, top: morphFrom.top, width: morphFrom.width, height: morphFrom.height }, { left: stageRect.left, top: stageRect.top, width: stageRect.width, height: stageRect.height }, { duration: 240 });
	} catch { /* decorative only */ }
}

/**
 * usage-view.js — conversation.view「用量」页签的入口：PulseUsageView
 * 本体（状态机与组合）。
 *
 * 展示组件、取数 hooks、Step 分布图、树图与会话导航能力已按职责拆出：
 * usage/overview.js、usage/turn-page.js、usage/step-mix.js、
 * usage/treemap.js、usage/usage-fetch.js、usage/status.js、
 * usage/shared.js 与 session-open.js。这里只留下三层下钻状态机
 * （L1 树图 / L2 回合树图 / L3 单轮分析）、与回合曲线的阈值互钻、
 * 滚动记忆还原，以及测试 pin 名字的兼容转出。
 */

/** 测试 pin 的名字从拆分后的模块转出：`"./usage-view.js"` 的这些导入仍可用。 */
export { UsageStepMix, MIX_SPARSE_NOTE_MAX, mixClampWindow, mixAnchorZoom, mixRangePct, timeWindowToSteps, stepsToTimeWindow } from "./usage/step-mix.js";

		//#region usage view (conversation.view "用量" tab)

		/** 连续缩放的窗口工具：阈值常数（0.98/1.18）与几何收口都收在
		 *  view.js 供纯函数与 node 测试共用；这里只留命中判定。 */
		function curveZoomWindow(zoom, events) {
			if (zoom === null || zoom === undefined || !Array.isArray(events) || events.length === 0) return null;
			const minT = events[0].t;
			const maxT = events[events.length - 1].t;
			if (!Number.isFinite(minT) || !Number.isFinite(maxT) || maxT <= minT) return null;
			return curveClampWindow(Number(zoom.from), Number(zoom.to), minT, maxT, 1);
		}

		/** The turn most exposed by the current zoom window (max time overlap). */
		function curveZoomHit(turnBlocks, zoom, events) {
			const win = curveZoomWindow(zoom, events);
			if (win === null) return null;
			let block = null;
			let overlap = 0;
			for (const b of Array.isArray(turnBlocks) ? turnBlocks : []) {
				const ov = Math.max(0, Math.min(win.to, b.end) - Math.max(win.from, b.start));
				if (ov > overlap) { block = b; overlap = ov; }
			}
			if (block === null) return null;
			return { block, ratio: overlap / win.span, span: win.span, turnSpan: Math.max(1, block.end - block.start) };
		}

		/** Handoff window when wheel-out leaves the Step layer for the time
		 *  overview: about one wheel step wider than the turn, so the overview
		 *  curve appears already zoomed around that turn instead of at full
		 *  width, and subsequent wheel-out events continue zooming it out. */
		function curveExitWindow(block, events, factor = 1.08) {
			const start = Number(block?.start);
			const end = Number(block?.end);
			if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) return null;
			const half = Math.max(1, end - start) * factor / 2;
			const center = (start + end) / 2;
			let minT = Infinity;
			let maxT = -Infinity;
			for (const ev of Array.isArray(events) ? events : []) {
				if (ev === null || typeof ev !== "object" || !Number.isFinite(ev.t)) continue;
				if (ev.t < minT) minT = ev.t;
				if (ev.t > maxT) maxT = ev.t;
			}
			if (!Number.isFinite(minT) || !Number.isFinite(maxT) || !(maxT > minT)) return { from: center - half, to: center + half };
			return curveClampWindow(center - half, center + half, minT, maxT, 1);
		}
		function sameZoomWindow(a, b) {
			return a !== null && a !== undefined && b !== null && b !== undefined && a.from === b.from && a.to === b.to;
		}

		/** 「子代理视图」的合并数据集：把全部后代会话各自已载入的 /pulse/session
		 *  payload 拼成一条累计曲线。只收子代理（familyRecords 不含根），事件
		 * 按时间排序；拿不到任何一个孩子的 payload 就返回 null（按钮置灰），
		 * 绝不用根会话数据冒充。 */
		export function subagentCurveDataset(familyRecords, cache) {
			const records = Array.isArray(familyRecords) ? familyRecords : [];
			const events = []; const turns = []; const turnDetails = []; const aux = [];
			let loaded = 0;
			for (let recIndex = 0; recIndex < records.length; recIndex += 1) {
				const rec = records[recIndex];
				const hit = cache.get(rec?.id);
				if (hit === undefined || hit.status !== "ok" || hit.data === null || hit.data === undefined) continue;
				loaded += 1;
				const data = hit.data;
				const who = rec.label ?? rec.title ?? String(rec.id).slice(-8);
				const role = `Sub${recIndex + 1}`;
				const blocks = usageTurnBlocks(Array.isArray(data.events) ? data.events : [], Array.isArray(data.turns) ? data.turns : []);
				if (Array.isArray(data.events)) for (const e of data.events) if (e !== null && typeof e === "object" && Number.isFinite(e.t)) events.push(e);
				if (Array.isArray(data.turns)) for (let i = 0; i < data.turns.length; i += 1) {
					const tr = data.turns[i];
					if (tr !== null && typeof tr === "object" && Number.isFinite(tr.start)) turns.push({ ...tr, preview: tr.preview ? `${who} · ${tr.preview}` : who, __sessionId: rec.id, __blockIndex: i + 1, __label: who, __role: role, __flow: `Main → ${role}`, total: blocks[i]?.total ?? 0 });
				}
				if (Array.isArray(data.turnDetails)) for (const td of data.turnDetails) turnDetails.push(td);
				if (Array.isArray(data.aux)) for (const a of data.aux) aux.push(a);
			}
			if (loaded === 0 || events.length === 0) return null;
			events.sort((a, b) => a.t - b.t);
			turns.sort((a, b) => a.start - b.start);
			return { id: "__subagent_curve__", events, turns, turnDetails, aux };
		}

		/** 当前会话首屏摘要：只用 `/pulse/session` 的 events/turns/turnDetails，
		 *  不提前等 `/pulse/stats` 的全量家族。字段形状与 usageFamilySummary
		 *  相同，后续全家数据到手仍走同一条渲染。 */
		export function usageSummaryFromPayload(data, pricing = []) {
			if (data === null || data === undefined) return null;
			const events = Array.isArray(data.events) ? data.events : [];
			const emptyTokens = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
			const byDay = {}; const modelsByDay = {}; const hoursByDay = {}; const tiersByDay = {};
			const toolHistogramByDay = {}; const auxByDay = {};
			const maps = ruleMaps(pricing);
			let lastAt = 0;
			for (const e of events) {
				if (e === null || typeof e !== "object" || !Number.isFinite(e.t)) continue;
				const day = localDay(e.t);
				const hh = String(new Date(e.t).getHours()).padStart(2, "0");
				const key = typeof e.key === "string" && e.key !== "" ? e.key : "unknown";
				if (e.t > lastAt) lastAt = e.t;
				const dayBucket = byDay[day] ?? (byDay[day] = emptyTokens());
				const dayModels = modelsByDay[day] ?? (modelsByDay[day] = {});
				const modelBucket = dayModels[key] ?? (dayModels[key] = emptyTokens());
				const dayHours = hoursByDay[day] ?? (hoursByDay[day] = {});
				const hourModels = dayHours[hh] ?? (dayHours[hh] = {});
				const hourBucket = hourModels[key] ?? (hourModels[key] = emptyTokens());
				const dayTiers = tiersByDay[day] ?? (tiersByDay[day] = {});
				const tier = dayTiers[key] ?? (dayTiers[key] = { input: { peak: 0, offpeak: 0 }, output: { peak: 0, offpeak: 0 }, cacheRead: { peak: 0, offpeak: 0 }, cacheWrite: { peak: 0, offpeak: 0 } });
				const tierName = tierAtMs(e.t, ruleFor(maps, key)?.peakHours);
				for (const [field, raw] of [["input", e.i], ["output", e.o], ["cacheRead", e.cr], ["cacheWrite", e.cw]]) {
					const n = Number(raw) || 0;
					dayBucket[field] += n; modelBucket[field] += n; hourBucket[field] += n; tier[field][tierName] += n;
				}
			}
			for (const td of Array.isArray(data.turnDetails) ? data.turnDetails : []) {
				for (const c of Array.isArray(td?.toolCalls) ? td.toolCalls : []) {
					const day = localDay(Number.isFinite(c?.startedAt) ? c.startedAt : (td?.start ?? 0));
					const count = toolHistogramByDay[day] ?? (toolHistogramByDay[day] = {});
					count[c.name] = (count[c.name] ?? 0) + 1;
				}
			}
			for (const a of Array.isArray(data.aux) ? data.aux : []) {
				if (a === null || typeof a !== "object" || !Number.isFinite(a.t)) continue;
				const day = localDay(a.t);
				const rec = auxByDay[day] ?? (auxByDay[day] = {});
				if (a.kind === "search" || a.kind === "title") {
					const kind = rec[a.kind] ?? (rec[a.kind] = { peak: 0, offpeak: 0 });
					kind[tierAtMs(a.t, undefined)] += 1;
				} else if (a.kind === "timeline") rec.timelineReports = (rec.timelineReports ?? 0) + 1;
				else if (a.kind === "timeline-failure") rec.timelineFailures = (rec.timelineFailures ?? 0) + 1;
			}
			const turnCount = Array.isArray(data.turns) ? data.turns.length : 0;
			const record = {
				id: data.id ?? null,
				createdAt: Number.isFinite(data.header?.createdAt) ? data.header.createdAt : 0,
				lastAt,
				firstDay: Object.keys(byDay).sort()[0] ?? null,
				byDay, modelsByDay, hoursByDay, tiersByDay,
				turnsByDay: { all: turnCount },
				toolHistogramByDay, auxByDay,
			};
			const summary = usageFamilySummary([record]);
			summary.turns = turnCount;
			return summary;
		}

		/** 用量页首载骨架的详情区：真实卡片组合的加载变体——同一个
		 *  .dp_uvGrid > .dp_uvCard 外框、.dp_uvCardTitle 标题行与卡片内边距，
		 *  图体交给 UsageDonut / UsageTypeBar / UsagePeakBar / UsageTreemap
		 *  各自的 skeleton 模式，几何与真实页同源（真实卡结构变了骨架跟着变）。
		 *  纯装饰，整组对辅助技术隐藏。 */
		function usageSkeletonDetails() {
			const skelTitle = jsx("div", { className: "dp_uvCardTitle dp_uvSkTitleRow", children: jsx(SkeletonLine, { className: "dp_uvSkCardTitle" }) });
			return jsxs("div", { key: "details", className: "dp_uvDetails", "data-dp-detail": "overview", children: [
				jsxs("div", { className: "dp_uvDetailsLayer", "aria-hidden": "true", children: [
					jsxs("div", { className: "dp_uvGrid", children: [
						jsxs("section", { className: "dp_uvCard", children: [
							skelTitle,
							jsx(UsageDonut, { skeleton: true }),
						] }, "models"),
						jsxs("section", { className: "dp_uvCard", children: [
							skelTitle,
							jsx(UsageTypeBar, { skeleton: true }),
							skelTitle,
							jsx(UsagePeakBar, { skeleton: true }),
						] }, "types"),
					] }, "grid"),
					jsxs("section", { className: "dp_uvCard", children: [
						skelTitle,
						jsx("div", { className: "dp_uvCardSub dp_uvSkSubRow", children: jsx(SkeletonLine, { className: "dp_uvSkCardSub" }) }),
						jsx(UsageTreemap, { skeleton: true }),
					] }, "tree"),
				] }),
			] });
		}

		/** conversation.view entry: the per-session 「用量」 tab. Session-scoped,
		 *  whole-lifecycle, 默认含子代理（family scope）；当前会话有后代时提供
		 *  一个「仅看当前会话」可见开关（默认关）。Three levels live behind
		 *  the family scope: L1 the family treemap (one cell per session, all
		 *  clickable),
		 *  L2 the chosen session's own turn treemap (its own /pulse/session
		 *  payload, cached), L3 the existing single-turn analysis page over
		 *  that session's data — crumbs and backs walk back up one level each.
		 *  The root session's treemap click (or the curve's zoom threshold —
		 *  both land in the SAME focus state) opens the single-turn page with
		 *  a FLIP ghost from the clicked cell; exiting shrinks back and
		 *  restores the scroll position. */
		function PulseUsageViewImpl({ t, sessionId, useConversation }) {
			const conversationKey = typeof useConversation === "function" ? useConversation(chatActivityKey) : null;
			const [theme, setThemeUi] = useState(loadTheme);
			useEffect(() => subscribeTheme(setThemeUi), []);
			const [state] = useSessionPayload(sessionId, conversationKey);
			// 首屏根数据的加载表现：延迟出现 + 最短停留。所有 early return 之前
			// 调用，hook 顺序固定；根错误分支仍立即显示，不等这段门控。
			const rootLoading = state.status === "loading";
			const rootLoadingVisible = useLoadingFrame(rootLoading);
			const settings = useSettings();
			const [scope, setScope] = useState("family");
			const fromDay = useMemo(() => {
				if (state.status !== "ready" || state.data === null) return null;
				const ev = Array.isArray(state.data.events) ? state.data.events : [];
				if (ev.length > 0 && Number.isFinite(ev[0].t)) return localDay(ev[0].t);
				const c = state.data.header?.createdAt;
				return Number.isFinite(c) ? localDay(c) : null;
			}, [state.status, state.data]);
			const familyState = useFamilyPayload(sessionId, fromDay, scope === "family", conversationKey);
			// 「展示快照」与「新鲜度 TTL」分开：familyState.data 只在 TTL 内
			// 直接可用；过期/未到时回退到最后完整家族快照（usage/family-snapshot.js，
			// 键 = rootId|activityKey|fromDay|today）。TTL 只驱动后台校验刷新，
			// 不决定屏幕上有没有东西；快照含全部已 settled 的后代条目（含失败
			// 态），保证回访时能立即画出完整家族舞台。换会话/换活动签名/换
			// 时间窗口都不命中，走正常加载。
			const today = localDay(Date.now());
			const snapshotKey = scope === "family" ? familySnapshotKey(sessionId, conversationKey, fromDay, today) : null;
			const familySnapshot = snapshotKey === null ? null : readFamilySnapshot(snapshotKey);
			const liveFamilyData = familyState.data;
			const catalog = useCatalog();
			// familyRecords：活动预取用的「真实」后代集合（只来自 live payload）；
			// 展示派生（汇总/曲线/时间柱/树图）统一用 displayRecords——快照展示
			// 期保持快照自己的后代集合，绝不冒充部分家族视图。
			const familyRecords = useMemo(() => (liveFamilyData === null ? [] : usageFamilyOf(liveFamilyData.sessions, sessionId)), [liveFamilyData, sessionId]);
			const [subagentView, setSubagentView] = useState(false);
			const [subagentZoom, setSubagentZoom] = useState(null);
			const [familyZoom, setFamilyZoom] = useState(null);
			const [timeFocusDay, setTimeFocusDay] = useState(null);
			const [familyTreeMode, setFamilyTreeMode] = useState("session");
			const changeScope = (next) => {
				usagePerfMark("scope:click", String(next));
				setScope(next);
				usagePerfFrames("scope:change", String(next));
			};
			const changeFamilyTreeMode = (next) => {
				usagePerfMark("familyTreeMode:click", String(next));
				setFamilyTreeMode(next);
				usagePerfFrames("familyTreeMode:change", String(next));
			};
			// ---- 「含子代理」三层下钻的状态（与 scope/self 的下钻完全分开，
			//      互不串场；family 的回合数据来自子会话自己的 payload）----
			const [familySessionId, setFamilySessionId] = useState(null);
			const [childNonce, setChildNonce] = useState(0);
			const childCacheRef = useRef(new Map());
			const pendingFamilyTurnRef = useRef(null);
			const pendingFamilyTurnRectRef = useRef(null);
			const pendingFamilySessionRectRef = useRef(null);
			// The resets stay separate effects, exactly as they always were.
			// 默认 scope 是含子代理（family）：切会话回到默认；scope 不进
			// localStorage / snapshot，跨会话不记忆。这里【不】调
			// familyState.reset()：reset 会把新 session 可能命中 TTL 缓存的
			// ready 状态打成 idle，TTL 过期后 hook deps 未变就不会重新请求，
			// 页面卡死在预览。cacheKey 含 rootId，换会话后 hook 的 current
			// 自然是 idle，无需外部 reset。
			// 两侧的下钻状态（root：drillKey/curveZoom/lastTurnKey/滚动记忆；
			// family：familyDrillKey/famZoom/L2 滚动记忆）已各自收进
			// useTurnDrill 实例，复位也随 resetKey=[sessionId, scope] 走 hook
			// 自己的 effect；这里只剩与下钻不同生命周期的 scope / family 会话
			// 选择 / childData。
			useEffect(() => {
				setScope("family");
				setFamilySessionId(null);
				setChildData(null);
				childCacheRef.current.clear();
			}, [sessionId]);
			useEffect(() => { setFamilySessionId(null); setChildData(null); setSubagentView(false); setSubagentZoom(null); setFamilyZoom(null); setFamilyTreeMode("session"); setTimeFocusDay(null); }, [sessionId, scope]);
			// 子代理明细预取只在含子代理 scope 下启动（仅看当前会话时不为
			// 子代理发 /pulse/session）；activityRetryNonce 是显式重试把手，
			// 失败条目只在 nonce 变化时重新请求。effect 天然在 L2 渲染
			// commit 后触发，家族汇总不再被整页 loading 挡住。
			const [activityRetryNonce, setActivityRetryNonce] = useState(0);
			const familyActivityTick = useFamilyActivity(familyRecords, sessionId, childCacheRef, conversationKey, scope === "family", activityRetryNonce);
			const retryFamilyActivity = () => {
				usagePerfMark("family-activity:retry");
				setActivityRetryNonce((v) => v + 1);
			};
			// 交付①：render 期、pending 判定与家族 memo 之前，把共享
			// sessionPayloadCache 里当前后代的 payload 同步种进 childCacheRef。
			// 纯内存命中时第一帧即非 pending（不出现「重挂先骨架再折线」）；
			// 真正缺失项仍由 useFamilyActivity 在 effect 里照旧请求并推进 tick。
			seedChildCacheFromSession(familyRecords, sessionId, conversationKey, childCacheRef);
			// 展示选择（交付②核心）：live 家族的后代明细全部 settled（或确认
			// 无后代）才切到 live。同 key 快照存在而 live 未齐（后台 TTL 刷新
			// 刚回来、新后代 payload 还在补）时继续显示快照的 familyData/
			// displayRecords——旧完整家族图绝不被骨架替换；live 一旦完整本帧
			// 立即原子切换，不延迟。live 未齐且无快照 = 冷加载，显示 live 家族
			// 汇总预览 + family pending 骨架（与既有行为一致）。
			const liveFamilySettled = liveFamilyData === null ? false
				: (familyRecords.length === 0 ? true : familyRecords.every((rec) => {
					const entry = childCacheRef.current.get(rec?.id);
					return entry !== undefined && entry.activityKey === conversationKey
						&& (entry.status === "ok" || entry.status === "error");
				}));
			const fromSnapshot = familySnapshot !== null && !liveFamilySettled;
			const familyData = fromSnapshot ? familySnapshot.familyData : liveFamilyData;
			const displayRecords = useMemo(() => (familyData === null ? [] : usageFamilyOf(familyData.sessions, sessionId)), [familyData, sessionId]);
			const rootRecord = useMemo(() => (familyData === null ? null : (familyData.sessions ?? []).find((r) => r.id === sessionId) ?? null), [familyData, sessionId]);
			// 快照展示期把快照里的后代条目种进 childCacheRef（不覆盖
			// 本地条目，保留 error/retry 语义），汇总/曲线第一帧即可画完整家族。
			if (fromSnapshot) seedChildrenFromSnapshot(displayRecords, familySnapshot.children, conversationKey, childCacheRef.current);
			const familyActivityPoints = useMemo(() => {
				const out = [];
				for (const rec of displayRecords) {
					const hit = childCacheRef.current.get(rec?.id);
					const data = hit?.status === "ok" ? hit.data : null;
					if (data === null || data === undefined) continue;
					for (const e of Array.isArray(data.events) ? data.events : []) if (Number.isFinite(e?.t)) out.push(e.t);
					for (const tr of Array.isArray(data.turns) ? data.turns : []) if (Number.isFinite(tr?.start)) out.push(tr.start);
					for (const d of Array.isArray(data.turnDetails) ? data.turnDetails : []) {
						for (const st of Array.isArray(d?.steps) ? d.steps : []) {
							if (Number.isFinite(st?.start)) out.push(st.start);
							if (Number.isFinite(st?.end)) out.push(st.end);
						}
					}
				}
				return out;
			}, [displayRecords, familyActivityTick]);
			const subagentCurve = useMemo(() => subagentCurveDataset(displayRecords, childCacheRef.current), [displayRecords, familyActivityTick]);
			const useFamily = scope === "family" && displayRecords.length > 0;
			// 子代理明细就绪度：每个后代在当前 conversationKey 下 settled
			// （ok 或 error）才算数。还有未 settled 的就视为明细 pending——
			// 此时不渲染任何只含根会话/部分子代理的家族曲线、时间柱、按
			// 回合家族树或子代理视图（绝不冒充完整家族视图）。
			const childDetailPending = useFamily && familyRecords.some((rec) => {
				const entry = childCacheRef.current.get(rec?.id);
				return entry === undefined || entry.activityKey !== conversationKey || (entry.status !== "ok" && entry.status !== "error");
			});
			const childDetailPendingShown = useFamily && displayRecords.some((rec) => {
				const entry = childCacheRef.current.get(rec?.id);
				return entry === undefined || entry.activityKey !== conversationKey || (entry.status !== "ok" && entry.status !== "error");
			});
			const childDetailFailedCount = useFamily && !childDetailPendingShown
				? displayRecords.reduce((n, rec) => {
					const entry = childCacheRef.current.get(rec?.id);
					return n + (entry !== undefined && entry.activityKey === conversationKey && entry.status === "error" ? 1 : 0);
				}, 0)
				: 0;
			// 依赖写 state 对象会每 render 都换引用（useSessionPayload 每次返回新的
			// 包装对象）：familyCurve 随之换新 → SessionDetail 的 [preloaded] effect
			// 每次把 familyZoom 重置为 null，含子代理下滚轮就永远落不了地。只依赖
			// 解构出的稳定字段 state.status / state.data。
			const familyCurve = useMemo(() => {
				// 明细 pending 时家族合并曲线只含根会话事件——返回 null，
				// 让上层渲染明细加载占位而不是一根「假家族」曲线。
				if (!useFamily || childDetailPendingShown || state.status !== "ready" || state.data === null) return null;
				const rootEvents = Array.isArray(state.data.events) ? state.data.events : [];
				const rootRawTurns = Array.isArray(state.data.turns) ? state.data.turns : [];
				const rootBlocks = usageTurnBlocks(rootEvents, rootRawTurns);
				// 主从通信：User→Main（普通用户提问）、Main→SubN（子代理收到 lead
				// 的派单）、SubN→Main（主会话收到「Agent X sent a message」）。
				// 消息文本的发送者名（如 wp3c）按家族记录 label/title 认领成 SubN。
				const roleForName = (name) => {
					const needle = String(name).toLowerCase();
					for (let ri = 0; ri < displayRecords.length; ri += 1) {
						const rec = displayRecords[ri];
						const hay = `${rec?.label ?? ""} ${rec?.title ?? ""}`.toLowerCase();
						if (hay.includes(needle)) return `Sub${ri + 1}`;
					}
					return "Sub";
				};
				const rootTurns = rootRawTurns.map((tr, i) => {
					if (tr === null || typeof tr !== "object") return tr;
					const m = typeof tr.preview === "string" ? /^Agent\s+(\S+)\s+sent a message:/.exec(tr.preview) : null;
					const from = m === null ? null : (m[1].toLowerCase() === "lead" ? "Main" : roleForName(m[1]));
					return { ...tr, __sessionId: sessionId, __blockIndex: i + 1, __label: t("usageScopeSelf"), __role: "Main",
						__flow: from === null ? "User → Main" : `${from} → Main`, total: rootBlocks[i]?.total ?? 0 };
				});
				const events = [...rootEvents, ...(subagentCurve === null ? [] : subagentCurve.events)].sort((a, b) => a.t - b.t);
				const turns = [...rootTurns, ...(subagentCurve === null ? [] : subagentCurve.turns)]
					.filter((tr) => tr !== null && typeof tr === "object" && Number.isFinite(tr.start))
					.sort((a, b) => a.start - b.start);
				const turnDetails = [...(Array.isArray(state.data.turnDetails) ? state.data.turnDetails : []), ...(subagentCurve === null ? [] : subagentCurve.turnDetails)];
				const aux = [...(Array.isArray(state.data.aux) ? state.data.aux : []), ...(subagentCurve === null ? [] : subagentCurve.aux)];
				return { id: "__family_curve__", events, turns, turnDetails, aux };
			}, [useFamily, childDetailPendingShown, state.status, state.data, subagentCurve, displayRecords, sessionId, t]);
			const subagentOn = subagentView && subagentCurve !== null && displayRecords.length > 0 && !childDetailPendingShown;
			// 跨日小时柱必须来自完整事件流（聚合层的 hoursByDay 只保留最近
			// 3 天）；这里和当前曲线使用同一份事件范围：本会话 = 根 payload，
			// 含子代理 = 家族合并曲线，子代理视图 = 仅后代合并曲线。
			const timeEvents = subagentOn
				? subagentCurve.events
				: useFamily
					? (familyCurve === null ? [] : familyCurve.events)
					: (Array.isArray(state.data?.events) ? state.data.events : []);
			const timeGroups = useMemo(() => usageHourlyGroups(timeEvents), [timeEvents]);
			const [childData, setChildData] = useChildPayload({ useFamily, familySessionId, childNonce, sessionId, sessionStatus: state.status, sessionData: state.data, childCacheRef, activityKey: conversationKey });
			// Breakpoints, armed state and hide-idle live at the workbench owner,
			// not in the curve/turn plot, so stage layer swaps never reset them.
			const breakScopeId = useFamily && familySessionId !== null ? familySessionId : sessionId;
			const breakAnalysis = useSessionBreaks(breakScopeId);
			const [hideIdle, setHideIdle] = useState(true);
			const breakDragRef = useRef(null);
			if (breakDragRef.current === null) breakDragRef.current = createBreakDragBridge();
			const breakDragBridge = breakDragRef.current;
			const stageWheelRef = useRef(null);
			if (stageWheelRef.current === null) stageWheelRef.current = createStageWheelBridge();
			const stageWheelBridge = stageWheelRef.current;
			const rootExitGuardRef = useRef(null);
			// 进入用量页（挂载）以及同一页面切到另一个 sessionId 时，把宿主
			// 共享滚动容器一次性置顶：useLayoutEffect 尽量在绘制前完成；容器
			// 不存在（tests / 宿主未渲染该属性）时安全 no-op。页面内的下钻、
			// 展开、返回不经过这里，不影响滚动记忆/overlay 恢复。
			const usageRootRef = useRef(null);
			useLayoutEffect(() => {
				try {
					if (typeof document === "undefined") return;
					// 优先从自己所在的根节点向上找宿主共享滚动容器（多滚动容器
					// 时避免取错）；ref 尚未挂上或找不到时退回全局查询，仍没有
					// （tests / 宿主未渲染该属性）则安全 no-op。根骨架与稳定页
					// 根 div 都挂着同一 ref，骨架→稳定页切换时 ref 随新节点更新。
					const rootEl = usageRootRef.current;
					const scroller = rootEl !== null && rootEl !== undefined && typeof rootEl.closest === "function"
						? rootEl.closest("[data-conversation-scroll]")
						: null;
					const hit = scroller !== null && scroller !== undefined ? scroller : document.querySelector("[data-conversation-scroll]");
					if (hit !== null && hit !== undefined) hit.scrollTop = 0;
				} catch { /* 容器缺失：安全 no-op */ }
			}, [sessionId]);
			const pricing = useMemo(() => settings?.pricing ?? [], [settings]);
			const fx = useMemo(() => settings?.fx ?? {}, [settings]);
			const monthly = useMemo(() => settings?.monthly ?? [], [settings]);
			const costEnabled = settings === null || settings.costEnabled !== false;
			// 首屏只靠当前会话自己的 /pulse/session 数据算摘要；/pulse/stats
			// 的家族记录未就绪时先渲染这份「本会话预览」，家族 L2 汇总到了
			// 再原位接管 KPI/费用/模型构成。
			const currentSummary = useMemo(() => (state.status === "ready" ? usageSummaryFromPayload(state.data, pricing) : null), [state.status, state.data, pricing]);
			const familySummary = useMemo(() => (rootRecord === null ? null : usageFamilySummary([rootRecord, ...displayRecords])), [rootRecord, displayRecords]);
			const summary = useFamily ? familySummary : currentSummary;
			const cost = useMemo(() => (summary === null ? null : costOf(summary.models, pricing, fx, monthly)), [summary, pricing, fx, monthly]);
			const accentMap = useMemo(() => modelAccentMap(summary === null ? [] : summary.models, settings?.modelColors ?? {}, { bw: theme === "bw" }), [summary, settings, theme]);
			const names = useMemo(() => catalogNames(catalog, summary === null ? [] : summary.models.map((m) => m.key)), [catalog, summary]);
			const turnBlocks = useMemo(() => {
				const ev = state.data?.events ?? [];
				const ts = state.data?.turns ?? [];
				return usageTurnBlocks(ev, ts).filter((b) => b.total > 0);
			}, [state.data]);
			const sortedTurnBlocks = useMemo(() => [...turnBlocks].sort((a, b) => b.total - a.total), [turnBlocks]);
			const restTurnBlocks = useMemo(() => sortedTurnBlocks.slice(12), [sortedTurnBlocks]);
			// 「含子代理」的全家回合块：每个会话的真实回合各占一块（带会话名），
			// 不是把重叠的时间拼成一个混合回合；点击落到原始会话的那一回合。
			const familyTurnBlocks = useMemo(() => {
				if (!useFamily || state.status !== "ready" || state.data === null) return [];
				const all = [];
				const add = (data, sid, who) => {
					for (const b of usageTurnBlocks(data?.events ?? [], data?.turns ?? [])) {
						if (b.total > 0) all.push({ ...b, __sessionId: sid, __who: who });
					}
				};
				add(state.data, sessionId, t("usageScopeSelf"));
				for (const rec of displayRecords) {
					const hit = childCacheRef.current.get(rec?.id);
					if (hit !== undefined && hit.status === "ok" && hit.data !== null && hit.data !== undefined) {
						add(hit.data, rec.id, rec.label ?? rec.title ?? String(rec.id).slice(-8));
					}
				}
				return all.sort((a, b) => b.total - a.total);
			}, [useFamily, state.status, state.data, displayRecords, familyActivityTick, sessionId, t]);
			const familyTurnItems = useMemo(() => (summary === null ? [] : familyTurnBlocks.slice(0, 12).map((b, i) => {
				const pct = summary.total > 0 ? Math.round((b.total / summary.total) * 1000) / 10 : 0;
				const turnName = fill(t("usageTurnN"), { n: b.index });
				return {
					key: `ft${i}`, turnIndex: i + 1,
					head: `${b.__who} · ${turnName} · ${fmtTokens(b.total)} · ${pct}%`,
					sub: b.preview ? b.preview : "",
					value: b.total,
					title: `${b.__who} · ${turnName} · ${fmtTokens(b.total)}${b.preview ? ` · ${b.preview}` : ""}`,
					topKey: b.topKey,
				};
			})), [familyTurnBlocks, summary, t]);
			// root（本会话 scope）的下钻层：L1 树图 / L3 单轮分析共用。
			const rootDrill = useTurnDrill({ blocks: turnBlocks, resetKey: [sessionId, scope] });
			// ---- family L2/L3 的数据：所选会话自己的 payload（root 格直接用
			//      当前已加载的这份，不发请求；其余查缓存或拉取）。childData
			//      带 id 标记且 childReady 校验 id——切子代理的第一帧绝不把
			//      上一个孩子的树画到新子代理名下。----
			const childReady = childData !== null && childData.id === familySessionId && childData.status === "ok" ? childData.data : null;
			const famTurnBlocks = useMemo(() => (childReady === null ? [] : usageTurnBlocks(childReady.events ?? [], childReady.turns ?? []).filter((b) => b.total > 0)), [childReady]);
			const famTotalAll = famTurnBlocks.reduce((s, b) => s + b.total, 0);
			const famSortedBlocks = useMemo(() => [...famTurnBlocks].sort((a, b) => b.total - a.total), [famTurnBlocks]);
			const famRestBlocks = useMemo(() => famSortedBlocks.slice(12), [famSortedBlocks]);
			const famRecs = useMemo(() => (rootRecord === null ? [] : [rootRecord, ...displayRecords]), [rootRecord, displayRecords]);
			// family（含子代理 scope 的 L2/L3）的下钻层：数据全是所选子会话
			// 自己的 turnBlocks。lastTurnKey 这层没人消费（家族树图高亮只用
			// 选中键），与现状一致。
			const famDrill = useTurnDrill({ blocks: famTurnBlocks, resetKey: [sessionId, scope] });
			const famSessionRec = familySessionId === null ? null : famRecs.find((r) => String(r.id) === String(familySessionId)) ?? null;
			const famSessionLabel = familySessionId === null ? ""
				: famSessionRec === null ? String(familySessionId).slice(-8)
					: (famSessionRec.label ?? famSessionRec.title ?? String(famSessionRec.id).slice(-8));
			const famBlock = useFamily && familySessionId !== null && famDrill.turnKey !== null && childReady !== null
				? famTurnBlocks.find((b) => `t${b.index}` === famDrill.turnKey) ?? null
				: null;
			const famDetail = famBlock === null || childReady === null ? null : ((Array.isArray(childReady.turnDetails) ? childReady.turnDetails : []).find((d) => d.index === famBlock.index) ?? null);
			const famTurnLevel = useFamily && familySessionId !== null && famBlock !== null;
			const famSessLevel = useFamily && familySessionId !== null && !famTurnLevel;
			// L2 的第一帧已经选了子代理但 payload 还没回来：主工作台继续用
			// 上一层（含子代理总览）的数据占住同一个舞台，不塌成空白页；等
			// childReady 到了再原位换成这个子会话的数据。
			const childPending = useFamily && familySessionId !== null && childReady === null;
			const stageUseChild = useFamily && familySessionId !== null && childReady !== null;
			const stageEvents = stageUseChild ? (Array.isArray(childReady.events) ? childReady.events : []) : timeEvents;
			const stageTimeGroups = useMemo(() => usageHourlyGroups(stageEvents), [stageEvents]);
			const stageTimeMode = stageTimeGroups.length > 1 ? t("usageTimeDayHour") : t("usageTimeHour");
			/** 「含子代理」L1：点会话格 → L2 该会话的回合树图（root 格直接
			 *  复用当前 payload）。舞台常驻，不重置滚动位置。 */
			const selectFamilySession = (r, sourceRect = null) => {
				if (r === null || r === undefined || r.sessionId === undefined) return;
				usagePerfMark("family:selectSession", String(r.sessionId).slice(-8));
				pendingFamilySessionRectRef.current = sourceRect !== null && sourceRect !== undefined && sourceRect.width > 0 && sourceRect.height > 0
					? { left: sourceRect.left, top: sourceRect.top, width: sourceRect.width, height: sourceRect.height }
					: null;
				famDrill.reset();
				// 进入子会话后把家族总览的缩放状态归零：返回或被滚轮退出时回到
				// 完整总览，也不会让旧的命中窗口立刻再次自动下钻。
				setFamilyZoom(null);
				setSubagentZoom(null);
				// 先丢旧孩子的数据：effect 要 render 后才跑，不先清会把上一个
				// 子代理的 childReady 闪进新子代理的 L2。
				setChildData(null);
				setFamilySessionId(r.sessionId);
				usagePerfFrames("family:selectSession");
			};
			/** 全家回合块 → 那个子会话的该回合 L3。先换 familySessionId 拉它的
			 *  payload，等 childReady 后由下面的 effect 补一次 focusTurn。 */
			const openFamilyTurnBlock = (block, sourceRect = null) => {
				if (block === null || block === undefined) return;
				usagePerfMark("family:openTurn", String(block.index));
				if (sourceRect !== null && sourceRect !== undefined) morphUsageToStage(sourceRect);
				pendingFamilyTurnRef.current = block.index;
				pendingFamilyTurnRectRef.current = sourceRect;
				selectFamilySession({ sessionId: block.__sessionId });
			};
			const backToFamilyOverview = () => {
				usagePerfMark("family:backOverview");
				setFamilySessionId(null);
				setChildData(null);
				famDrill.reset();
				setFamilyZoom(null);
				setSubagentZoom(null);
				usagePerfFrames("family:backOverview");
			};
			/** Controlled child-curve zoom commit. Only a user-initiated settle
			 *  that reaches full range can exit the focused family turn; a
			 *  single-turn child (whose full range IS that turn) stays in L3.
			 *  Programmatic focus settle is suppressed in CurveCanvas, so
			 *  famDrill.zoom keeps its non-null turn window in that case. */
			const changeFamZoom = (next, meta = null) => {
				if (next === null && meta?.cause === "user" && famTurnLevel && famBlock !== null && childReady !== null) {
					const ev = Array.isArray(childReady.events) ? childReady.events : [];
					const win = meta.win ? curveZoomWindow(meta.win, ev) : null;
					if (win === null || curveZoomThreshold(win.span, Math.max(1, famBlock.end - famBlock.start), true) !== "exit") {
						if (meta.win) famDrill.setZoom(meta.win);
						return;
					}
					backToFamilyOverview();
					return;
				}
				famDrill.setZoom(next);
			};
			/** 「含子代理」L2：点该会话的回合格 → L3 单轮分析（数据全是这
			 *  个子会话自己的 turnBlocks/turnDetails）。 */
			const selectFamTurn = (r, rect = null) => {
				if (rect !== null && rect !== undefined) morphUsageToStage(rect);
				famDrill.selectItem(r, rect);
			};
			const retryChild = () => {
				childCacheRef.current.delete(familySessionId);
				setChildData(null);
				setChildNonce((v) => v + 1);
			};
			useEffect(() => {
				const pending = pendingFamilyTurnRef.current;
				if (pending === null || childReady === null) return;
				const block = famTurnBlocks.find((b) => b.index === pending);
				pendingFamilyTurnRef.current = null;
				const pendingRect = pendingFamilyTurnRectRef.current;
				pendingFamilyTurnRectRef.current = null;
				if (block !== undefined) famDrill.focusTurn(block, pendingRect);
			}, [childReady, familySessionId, famTurnBlocks]);
			// 家族 L1 点会话格 → L2 该会话的回合树图：同样用单元素 ghost 从
			// 被点的会话格推到回合树卡片，代替整页切换的硬跳。没有源矩形或
			// 目标不可量时直接 no-op。
			useEffect(() => {
				if (!famSessLevel || childReady === null) return;
				const source = pendingFamilySessionRectRef.current;
				if (source === null || source === undefined) return;
				pendingFamilySessionRectRef.current = null;
				try {
					if (typeof document === "undefined" || typeof document.querySelector !== "function") return;
					const root = document.querySelector(".dp_uv");
					const targetEl = document.querySelector(".dp_uv [data-dp-atlas='famTree']");
					if (root === null || targetEl === null || typeof targetEl.getBoundingClientRect !== "function") return;
					const tr = targetEl.getBoundingClientRect();
					if (!(tr.width > 0) || !(tr.height > 0)) return;
					playAtlasMorph(root, source, { left: tr.left, top: tr.top, width: tr.width, height: tr.height }, { duration: 200 });
				} catch { /* decorative only */ }
			}, [famSessLevel, childReady]);
			// 连续缩放：global（没下钻）时滚轮收窄到某个回合的 98% 以内 →
			// 和点击块一样进入该回合；drill 时滚轮放宽到回合的 118% 以上 →
			// 退出到 global。曲线组件只在动画落点（settle）提交一次视口，
			// 所以这里的判定一次状态变化跑一次，不再被 wheel event 追着
			// setDrillKey 造成二次闪烁。0.98 与 1.18 之间是迟滞带。
			useEffect(() => {
				if (useFamily || subagentView || rootDrill.zoom === null || state.status !== "ready" || state.data?.id !== sessionId) return;
				if (rootExitGuardRef.current !== null) {
					if (sameZoomWindow(rootDrill.zoom, rootExitGuardRef.current)) return;
					rootExitGuardRef.current = null;
				}
				// 点日背景是明确的「只看这一天」：精确日窗口不能因为跨日长
				// 回合覆盖曲线多数区域就被自动下钻成整回合分析。用户之后
				// 继续滚轮/拖选产生的新窗口不再等于该日窗口，自动聚焦照常。
				if (timeFocusDay !== null) {
					const focusedDay = timeGroups.find((g) => g.day === timeFocusDay);
					if (focusedDay !== undefined && rootDrill.zoom.from === focusedDay.from && rootDrill.zoom.to === focusedDay.to) return;
				}
				const ev = Array.isArray(state.data?.events) ? state.data.events : [];
				const win = curveZoomWindow(rootDrill.zoom, ev);
				if (win === null) return;
				if (rootDrill.turnKey !== null) {
					const block = turnBlocks.find((b) => `t${b.index}` === rootDrill.turnKey);
					if (block !== undefined && curveZoomThreshold(win.span, Math.max(1, block.end - block.start), true) === "exit") rootDrill.leave();
					return;
				}
				const hit = curveZoomHit(turnBlocks, rootDrill.zoom, ev);
				if (hit !== null && hit.ratio >= 0.8 && curveZoomThreshold(win.span, hit.turnSpan, false) === "enter") {
					rootDrill.focusTurn(hit.block);
				}
			}, [rootDrill.zoom, rootDrill.turnKey, useFamily, subagentView, state, turnBlocks, timeFocusDay, timeGroups]);
			// family 父层/子代理合并视图不再「滚轮命中回合 → 自动进 Step」：
			// 多泳道成立时滚轮只缩放，要进某回合的 Step 必须点那条泳道带；
			// 缩小只回到更宽视窗/总览。
			// 含子代理 L3 的「滚轮拉远 → 退出该回合」与 root 侧同一套阈值
			// （放大到 98% 进回合、拉远超过 118% 出回合）。历史实现只给了
			// root 侧这个 effect；family L3 的曲线绑的是子会话 payload，
			// 缺少它就会缩放停在全段却永远留在回合页（退不回 L2 整体视图）。
			useEffect(() => {
				if (!useFamily || !famTurnLevel) return;
				// 拉到全段（曲线 settle 报 null）与超过 118% 一样退出回合层；
				// root 侧由 changeCurveZoom 在 null 时 leave，family 侧在这里对齐。
				if (famDrill.zoom === null) { backToFamilyOverview(); return; }
				if (childReady === null) return;
				const ev = Array.isArray(childReady.events) ? childReady.events : [];
				const win = curveZoomWindow(famDrill.zoom, ev);
				if (win === null) return;
				const block = famTurnBlocks.find((b) => `t${b.index}` === famDrill.turnKey);
				// 与 root 侧一样拉远到 118% 以外就退出「回合」这一层；含子代理
				// 的「整体时间轴」在主会话总览（L1）里，所以这里直接回 L1 并恢复
				// 当时的滚动位（而不是停在只有回合树图的 L2）。
				if (block !== undefined && curveZoomThreshold(win.span, Math.max(1, block.end - block.start), true) === "exit") backToFamilyOverview();
			}, [useFamily, famTurnLevel, famDrill.zoom, famDrill.turnKey, childReady, famTurnBlocks]);
			const turnPos = (index) => turnBlocks.findIndex((b) => b.index === index);
			const changeCurveZoom = (next, meta = null) => {
				// A null from the curve only counts as "user zoomed out" when the
				// settle was sourced by user input. Programmatic focus (external
				// zoom prop) never reaches here — CurveCanvas does not commit sync
				// settle — so a single-turn / full-cover turn keeps its non-null
				// block window (reset chip and curve↔step linkage stay alive).
				if (next === null && rootDrill.turnKey !== null && meta?.cause === "user") {
					const focused = turnBlocks.find((b) => `t${b.index}` === rootDrill.turnKey);
					const win = meta.win ? curveZoomWindow(meta.win, events) : null;
					if (focused !== undefined && (win === null || curveZoomThreshold(win.span, Math.max(1, focused.end - focused.start), true) !== "exit")) {
						if (meta.win) rootDrill.setZoom(meta.win);
						return;
					}
					rootDrill.leave();
					return;
				}
				rootDrill.setZoom(next);
				// SessionDetail's own 「复位缩放」 button calls setZoom(null) with
				// no provenance: explicit reset keeps its legacy leave semantics.
				if (next === null && rootDrill.turnKey !== null) rootDrill.leave();
			};
			/** dp_uvBars 的点击/拖动范围 → 曲线视窗：先扩到所交叠回合的完整
			 *  边界（截断了回合对话段就前后取整），再交给同一个 changeCurveZoom。 */
			const selectTimeRange = (range) => {
				if (range === null || range === undefined) return;
				changeCurveZoom(curveExpandToTurns(range.from, range.to, turnBlocks));
			};
			const selectSubagentTimeRange = (range) => {
				if (range === null || range === undefined) return;
				setSubagentZoom(curveExpandToTurns(range.from, range.to, subagentCurve === null ? [] : subagentCurve.turns));
			};
			const selectFamilyTimeRange = (range) => {
				if (range === null || range === undefined) return;
				setFamilyZoom(curveExpandToTurns(range.from, range.to, familyCurve === null ? [] : familyCurve.turns));
			};
			/** 点日背景的缩放与点小时不同：它是精确的自然日窗口，不扩交叠
			 *  回合（跨日长回合会把日窗口扩回大半段历史，等于没聚焦）。 */
			const selectTimeDayRange = (range) => {
				if (range === null || range === undefined) return;
				const win = { from: range.from, to: range.to };
				if (subagentOn) setSubagentZoom(win);
				else if (useFamily) setFamilyZoom(win);
				else changeCurveZoom(win);
			};
			/** 用量时间的日聚焦：进入某日的小时柱由组件同时选中该日范围；
			 *  退出（再点日背景 / 全部日期）时把这个作用域里的曲线视窗也
			 *  复位，二者保持同一层级。 */
			const changeTimeFocusDay = (day) => {
				setTimeFocusDay(day === null || day === undefined ? null : String(day));
				if (day === null || day === undefined) {
					if (subagentOn) setSubagentZoom(null);
					else if (useFamily) setFamilyZoom(null);
					else changeCurveZoom(null);
				}
			};
			/** 头部【子代理视图】开关：把同一条曲线切到全部子代理的合并累计。
			 *  进视图清脏的旧窗口；退回去不清根会话的视窗状态（只清子视图）。 */
			const changeSubagentView = (next) => {
				const on = next === true;
				usagePerfMark("subagentView:click", String(on));
				setSubagentView(on);
				setSubagentZoom(null);
				setTimeFocusDay(null);
				if (on) rootDrill.setZoom(null);
				usagePerfFrames("subagentView:change", String(on));
			};
			// 含子代理视图：payload 标记部分会话读取失败时显示非阻塞提示条。
			// 仅 family scope 且 familyData 存在且 degraded 时出现；self 视图与
			// 健康 payload 不渲染。计算提前到早返回分支之前，主渲染与下面的
			// 无用量早返回分支共用同一条件（两分支互斥，不会重复 key）。
			const familyDegraded = scope === "family" && familyData !== null
				&& (familyData.degraded === true || Number(familyData.unreadableSessions) > 0);
			const familyMissing = (() => {
				const n = Number(familyData?.unreadableSessions);
				return Number.isFinite(n) && n >= 1 ? n : 1;
			})();
			// 家族 payload 未就绪（根数据已可看）时：非阻塞提示条 + 本会话
			// 预览，不整页 loading；失败时提示条带重试（familyState.reload）。
			// 与 familyDegraded / 明细失败提示互斥：familyData 为 null 时
			// degraded 恒 false，明细提示要求 familyRecords 非空。
			// 展示快照时后台校验刷新不打扰（无 banner）；失败时仍给非阻塞
			// 告警 + 重试，绝不把失败悄悄当作新数据。
			const familyPreviewPending = scope === "family" && liveFamilyData === null && familyState.status !== "error" && !fromSnapshot;
			// 展示快照时后台校验失败仍要非阻塞告警 + 重试（不能悄悄当新数据）；
			// familyState.status==="error" 只在家族 payload 读取失败时出现。
			const familyPreviewFailed = scope === "family" && familyState.status === "error";
			const familyPreviewBanner = (familyPreviewPending || familyPreviewFailed) ? jsxs("div", {
				key: "familyPreview", role: "status",
				className: familyPreviewFailed ? "dp_uvNotice dp_uvNoticeErr" : "dp_uvNotice",
				children: [
					jsx("span", { children: familyPreviewFailed ? fill(t("usageFamilyPreviewFailed"), { err: familyState.error }) : t("usageFamilyPreviewLoading") }),
					familyPreviewPending && jsx(PulseProgress, { t, compact: true, progress: familyState.progress }),
					familyPreviewFailed && jsx(Btn, { variant: "ghost", size: "sm", onClick: familyState.reload, children: t("usageFamRetry") }),
				],
			}, "familyPreview") : null;
			// 子代理明细部分失败：页面继续用已成功成员渲染，但必须以非阻塞
			// 告警 + 重试说明图表不完整，不能当作完整家族视图无警告。
			const familyDetailFailedBanner = useFamily && !childDetailPendingShown && childDetailFailedCount > 0
				? jsxs("div", { key: "familyDetailFailed", className: "dp_uvNotice dp_uvNoticeErr", role: "status", children: [
					jsx("span", { children: fill(t("usageFamilyDetailFailed"), { n: childDetailFailedCount }) }),
					jsx(Btn, { variant: "ghost", size: "sm", onClick: retryFamilyActivity, children: t("usageFamRetry") }),
				] }, "familyDetailFailed")
				: null;
			// 方案 A 统一舞台生命周期：默认 family scope 下，家族汇总未到
			// （无快照）或后代明细 pending 时，family-parent 舞台从首帧起就
			// pending=true 且 preloaded 为空——绝不先画根预览折线。家族汇总
			// 失败且无快照时错误立即显示（banner + 根预览兜底），不套骨架；
			// 有完整快照时直接显示快照（种子后 shown-pending 为 false），后台
			// 按既有 30s TTL 校验刷新，新后代集合未齐前继续显示旧完整快照。
			// 明细 pending 期间主图卡不消失、不换组件：同一个 UsageStageCard
			// （同 key / 同 sceneKey / 同高度结构），等齐后同一 SessionDetail
			// 实例 pending:false 用真实 familyCurve 原地接管。
			const familyErrorNoSnapshot = scope === "family" && familyState.status === "error" && familyData === null;
			const familyStagePending = scope === "family" && !familyErrorNoSnapshot
				&& (familyData === null || (useFamily && childDetailPendingShown));
			// 共享加载门控（useLoadingFrame）：延迟期内用隐藏壳占位保持高度，
			// 不露根预览折线也不露可见骨架；骨架一旦出现至少停留
			// LOADING_MIN_VISIBLE_MS——数据提前到齐也 hold 到门控释放，再让
			// 同一实例以真实数据原地 morph。所有 hook 均在早期 return 之前。
			const familyGateVisible = useLoadingFrame(familyStagePending);
			const familyHold = familyStagePending || familyGateVisible;
			const familyDelayHidden = familyStagePending && !familyGateVisible;
			// 交付②：真实（非快照）家族数据 + 全部后代 settled 时记录最后
			// 完整快照，供下次回访（重挂 / 切页签回来）立即画出完整家族舞台。
			useEffect(() => {
				if (scope !== "family" || snapshotKey === null || !useFamily || childDetailPending || liveFamilyData === null || fromSnapshot) return;
				const snap = buildFamilySnapshot(displayRecords, childCacheRef.current, conversationKey);
				if (snap !== null) writeFamilySnapshot(snapshotKey, { familyData: liveFamilyData, ...snap });
			}, [scope, snapshotKey, useFamily, childDetailPending, liveFamilyData, displayRecords, conversationKey, familyActivityTick]);
			const usageHead = jsxs("div", { key: "head", className: "dp_uvHead", children: [
				jsx("span", { className: "dp_uvTitle", children: t("usageTitle") }),
				// 「仅看当前会话（不含子代理）」开关：只在已确认当前会话有
				// 子代理（familyRecords 非空）时显示，默认关（scope=family）。
				// 原生 checkbox 复用 dp_setSwitchBox 视觉；可见文字只出现一
				// 次、键盘可达。切回 family 时 TTL 内的 familyData 仍可直接
				// 使用，开关不会闪没。
				displayRecords.length > 0 && jsxs("label", { className: "dp_uvScopeSwitch", children: [
					jsx("input", {
						type: "checkbox", className: "dp_setSwitchBox", checked: scope === "self",
						onChange: (e) => changeScope(e.target.checked ? "self" : "family"),
					}),
					jsx("span", { children: t("usageOnlySelf") }),
				] }, "onlySelf"),
			] }, "head");

			if (state.status === "error") {
				return jsx("div", { className: "dp_themeScope dp_uv", "data-dp-theme": theme, children: jsx(UsageError, { t, error: state.error }) });
			}
			if (rootLoading || rootLoadingVisible) {
				// 首屏页面骨架：与主返回同构。根 div 类型相同，usageHead / kpis /
				// curve / analysis / details 的键位一致；其中 "curve" 的 UsageStageCard
				// 保持同一 key、mode 与 sceneKey，chart 传同一个 SessionDetail
				// 组件类型、key "root"。加载期（含 delay 内隐藏时）就挂载 pending
				// 图表，根数据就绪后在同一实例上从 pending→ready 起曲线 morph，
				// 不另挂载新 Canvas。stats 横幅槽位首载时不显示，只用空位对齐 key。
				const rootOverviewSceneKey = ["overview", sessionId, scope, "aggregate", "root", "no-root-turn", "no-fam-turn"].join("|");
				const skelPlotHead = jsx("div", { className: "dp_uvPlotHead dp_uvSkPlotHead", "aria-hidden": "true", children: [
					jsx(SkeletonLine, { className: "dp_uvSkPlotLead" }),
					jsx(SkeletonLine, { className: "dp_uvSkPlotAction" }),
				] }, "stagePlotHead");
				// 与主路径 family 舞台同一个 key 与元素位置：根页骨架 → 真实
				// 家族曲线是同一个 SessionDetail 实例连续（scope=self 仍用 "root"）。
				const skelChart = jsx(SessionDetail, { sessionId, t, pending: true, chrome: "plot" }, scope === "family" ? "family-parent" : "root");
				const skelStage = jsx(UsageStageCard, {
					title: jsx(SkeletonLine, { className: "dp_uvSkStageTitle" }),
					subtitle: jsx(SkeletonLine, { className: "dp_uvSkStageSub" }),
					bars: jsx(UsageTimeBarsSkeleton, {}),
					plotHead: skelPlotHead, chart: skelChart, mode: "overview",
					sceneKey: rootOverviewSceneKey, ariaHidden: true,
				}, "curve");
				return jsxs("div", {
					ref: usageRootRef,
					className: rootLoadingVisible ? "dp_themeScope dp_uv" : "dp_themeScope dp_uv dp_skHidden",
					"data-dp-theme": theme, "data-dp-skeleton": "page",
					"aria-busy": "true", "aria-hidden": rootLoadingVisible ? undefined : "true",
					children: [
						usageHead,
						null, false, null,
						jsx(UsageKpiStrip, { skeleton: true }, "kpis"),
						skelStage,
						// 安静位置：唯一的加载状态行（真实进度，没有总量就是不确定轨道）。
						// 分析区用真实 SessionAnalysisFooter 的 skeleton 模式：同一套
						// chrome/提示行/分段表框架，status 是唯一可读的加载状态。
						jsx("div", { key: "analysis", className: "dp_sessDetail dp_uvAnalysis", "data-dp-analysis": "session", children: jsx(SessionAnalysisFooter, {
							skeleton: true, t,
							status: jsx(LoadingStatus, { t, label: t("usageRootLoading"), progress: state.progress }),
						}) }),
						usageSkeletonDetails(),
					],
				});
			}
			if (summary === null) {
				return jsxs("div", { className: "dp_themeScope dp_uv", "data-dp-theme": theme, children: [
					usageHead,
					jsx(UsageLoading, { t, progress: state.progress }, "loading"),
				] });
			}
			if (summary.total <= 0 && summary.turns === 0) {
				// 无可见用量但 family payload 标记部分失败时，提示条仍要在
				// 「无数据」页出现（root 完整性门已过，只是读数全为 0）。
				return jsxs("div", { className: "dp_themeScope dp_uv", "data-dp-theme": theme, children: [
					usageHead,
					familyPreviewBanner,
					familyDegraded && jsx("div", { className: "dp_uvWarn", role: "status", children: fill(t("usageFamilyPartial"), { n: familyMissing }) }, "familyPartial"),
					jsx(UsageNoData, { t }),
				] });
			}
			const hit = cacheHitRateOf(summary.tokens);
			const allMonthly = summary.models.length > 0 && summary.models.every((m) => monthly.includes(m.provider));
			const costText = allMonthly ? t("sessionMonthly") : cost !== null && cost.configured === true ? moneyCny(cost.total ?? 0) : "—";
			const events = state.data?.events ?? [];
			const spanMs = (() => {
				if (useFamily) return summary.lastAt > 0 && summary.createdAt > 0 ? summary.lastAt - summary.createdAt : 0;
				if (events.length < 2) return 0;
				return Math.max(0, events[events.length - 1].t - events[0].t);
			})();
			const modelRows = summary.models.map((m) => {
				const v = bucketTotal(m);
				const c = costOf([m], pricing, fx, monthly);
				return {
					key: m.key, name: names.labelOf(m.provider ?? "", m.model ?? "") || m.model || m.key,
					total: v, pct: summary.total > 0 ? (v / summary.total) * 100 : 0,
					color: accentEntryOf(accentMap, m.provider ?? "", m.model ?? "")?.fill ?? "var(--dsw-alias-label-tertiary)",
					costText: monthly.includes(m.provider ?? "") ? t("sessionMonthly") : c.configured === true ? moneyCny(c.total ?? 0) : null,
				};
			});
			const timeMode = timeGroups.length > 1 ? t("usageTimeDayHour") : t("usageTimeHour");
			// 树图条目：self = 本会话前 12 个真实回合；family L1 = 每个会话
			// 一格（root + 全部后代，全部可点，不裁剪）。
			const familyItems = famRecs.map((rec) => {
				const v = bucketTotal(recordTokens(rec));
				const top = sessionModelRows(rec)[0]?.key ?? null;
				const name = rec.label ?? rec.title ?? String(rec.id).slice(-8);
				const pct = summary.total > 0 ? Math.round((v / summary.total) * 1000) / 10 : 0;
				return {
					key: String(rec.id), sessionId: rec.id,
					head: `${name.length > 12 ? `${name.slice(0, 12)}…` : name} · ${fmtTokens(v)} · ${pct}%`, sub: "", value: v, title: `${name} · ${fmtTokens(v)}`, topKey: top,
				};
			});
			const turnItems = turnItemsOf(sortedTurnBlocks, summary.total, t);
			const famTurnItems = turnItemsOf(famSortedBlocks, famTotalAll, t);
			const drillBlock = useFamily || rootDrill.turnKey === null ? null : turnBlocks.find((b) => `t${b.index}` === rootDrill.turnKey) ?? null;
			const drillPos = drillBlock === null ? -1 : turnPos(drillBlock.index);
			const drillDetail = drillBlock === null ? null : (Array.isArray(state.data?.turnDetails) ? state.data.turnDetails.find((d) => d.index === drillBlock.index) ?? null : null);
			// 回合内「回合曲线 ⇄ Step 分布图」共用视窗：曲线的 settle zoom
			// 反算出与之相交的步号窗传给 Step；Step 的窗再换回时间窗写回
			// 同一个 curveZoom / famZoom。只在已进入回合后成立。
			const rootStepLink = drillBlock === null ? null : timeWindowToSteps(rootDrill.zoom, drillDetail === null ? [] : drillDetail.steps);
			const famStepLink = famTurnLevel && famBlock !== null ? timeWindowToSteps(famDrill.zoom, famDetail === null ? [] : famDetail.steps) : null;
			// 家族合并曲线 / 子代理合并曲线上的回合带带着所属会话 id 与
			// 该会话里的回合序号。泳道命中后按这两个字段进入那个具体回合，
			// 不再从「重叠最多」或「数组第一个」反推会话。
			const curveDrillTurns = subagentOn ? (subagentCurve === null ? [] : subagentCurve.turns) : (familyCurve === null ? [] : familyCurve.turns);
			const drillFamilyCurveTurn = useFamily ? (i, rect) => {
				const tr = curveDrillTurns[i];
				if (tr === undefined || tr === null) return;
				const index = Number.isFinite(tr.__blockIndex) ? tr.__blockIndex : tr.index;
				if (!Number.isFinite(index) || tr.__sessionId === undefined || tr.__sessionId === null) return;
				openFamilyTurnBlock({ ...tr, index }, rect);
			} : null;
			const zoomHit = !useFamily && rootDrill.zoom !== null ? curveZoomHit(turnBlocks, rootDrill.zoom, events) : null;
			const zoomHint = useFamily || rootDrill.zoom === null ? null
				: drillBlock !== null
					? t("usageZoomOutHint")
					: zoomHit === null ? null : fill(t("usageZoomInHint"), { n: zoomHit.block.index });
			const highlightTurn = drillBlock !== null ? drillBlock.index : (zoomHit === null ? null : zoomHit.block.index);
			const topDurStep = (drillDetail === null ? [] : (Array.isArray(drillDetail.steps) ? drillDetail.steps : [])).reduce((best, st) => (best === null || (Number.isFinite(st.durationMs) ? st.durationMs : -1) > (Number.isFinite(best.durationMs) ? best.durationMs : -1) ? st : best), null);
			const famDurStep = (famDetail === null ? [] : (Array.isArray(famDetail.steps) ? famDetail.steps : [])).reduce((best, st) => (best === null || (Number.isFinite(st.durationMs) ? st.durationMs : -1) > (Number.isFinite(best.durationMs) ? best.durationMs : -1) ? st : best), null);
			const kpis = [
				{ key: "total", label: t("usageTotal"), value: fmtTokens(summary.total) },
				{ key: "cost", label: t("usageCost"), value: costText },
				{ key: "turns", label: t("usageTurnsKpi"), value: String(summary.turns) },
				{ key: "hit", label: t("usageHit"), value: hit === null ? "—" : `${Math.round(hit * 100)}%` },
				{ key: "span", label: t("usageSpanKpi"), value: spanMs > 0 ? quotaDur(spanMs, t) : "—" },
			];
			const rootTurnKpis = drillBlock === null ? null : turnKpiRows(drillBlock, drillDetail, summary.total, { t, names, pricing, fx, monthly });
			const famTurnKpis = famBlock === null ? null : turnKpiRows(famBlock, famDetail, famTotalAll, { t, names, pricing, fx, monthly });
			// L2（已选子代理但未进回合）的摘要用该子代理自己的 payload 汇总
			// （总 Token/回合数/命中率/时长/费用），绝不挂全家族的数字。
			const famSessKpis = (() => {
				if (childReady === null) return [];
				const ev = Array.isArray(childReady.events) ? childReady.events : [];
				const toks = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
				let first = 0; let last = 0;
				const byKey = new Map();
				for (const e of ev) {
					if (e === null || typeof e !== "object" || !Number.isFinite(e.t)) continue;
					toks.input += e.i || 0; toks.output += e.o || 0; toks.cacheRead += e.cr || 0; toks.cacheWrite += e.cw || 0;
					if (first === 0 || e.t < first) first = e.t;
					if (e.t > last) last = e.t;
					if (typeof e.key === "string" && e.key !== "") {
						const row = byKey.get(e.key) ?? { key: e.key, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
						row.input += e.i || 0; row.output += e.o || 0; row.cacheRead += e.cr || 0; row.cacheWrite += e.cw || 0;
						byKey.set(e.key, row);
					}
				}
				const hit = cacheHitRateOf(toks);
				const childSpan = last > first ? last - first : 0;
				const childCost = costOf([...byKey.values()], pricing, fx, monthly);
				return [
					{ key: "total", label: t("usageTotal"), value: fmtTokens(toks.input + toks.output + toks.cacheRead + toks.cacheWrite) },
					{ key: "turns", label: t("usageTurnsKpi"), value: String(Array.isArray(childReady.turns) ? childReady.turns.length : 0) },
					{ key: "hit", label: t("usageHit"), value: hit === null ? "—" : `${Math.round(hit * 100)}%` },
					{ key: "span", label: t("usageSpanKpi"), value: childSpan > 0 ? quotaDur(childSpan, t) : "—" },
					{ key: "cost", label: t("usageCost"), value: childCost !== null && childCost.configured === true ? moneyCny(childCost.total ?? 0) : "—" },
				];
			})();
			const overviewBody = drillBlock === null && !famSessLevel && !famTurnLevel;
			const shownKpis = drillBlock !== null ? rootTurnKpis : famTurnLevel ? famTurnKpis : (famSessLevel && !childPending) ? famSessKpis : kpis;
			const shownTools = overviewBody ? summary.tools : [];
			const rootTurnPageBlock = drillBlock === null ? null : {
				...drillBlock,
				prev: drillPos > 0 ? turnBlocks[drillPos - 1].index : NaN,
				next: drillPos >= 0 && drillPos < turnBlocks.length - 1 ? turnBlocks[drillPos + 1].index : NaN,
				onPrev: () => rootDrill.gotoTurn(drillPos > 0 ? turnBlocks[drillPos - 1].index : NaN),
				onNext: () => rootDrill.gotoTurn(drillPos >= 0 && drillPos < turnBlocks.length - 1 ? turnBlocks[drillPos + 1].index : NaN),
				onBack: rootDrill.leave,
			};
			const famTurnPos = famBlock === null ? -1 : famTurnBlocks.findIndex((b) => b.index === famBlock.index);
			const famTurnPageBlock = famBlock === null ? null : {
				...famBlock,
				prev: famTurnPos > 0 ? famTurnBlocks[famTurnPos - 1].index : NaN,
				next: famTurnPos >= 0 && famTurnPos < famTurnBlocks.length - 1 ? famTurnBlocks[famTurnPos + 1].index : NaN,
				onPrev: () => famDrill.gotoTurn(famTurnPos > 0 ? famTurnBlocks[famTurnPos - 1].index : NaN),
				onNext: () => famDrill.gotoTurn(famTurnPos >= 0 && famTurnPos < famTurnBlocks.length - 1 ? famTurnBlocks[famTurnPos + 1].index : NaN),
				onBack: famDrill.leave,
			};

			// 主图卡标题行的回合导航：与下方 UsageTurnPage 共用同一组 block
			// 回调；返回/上一回合/下一回合都留在视线里，且不改变卡片高度。
			let stageNav = null;
			if (drillBlock !== null && rootTurnPageBlock !== null) {
				stageNav = jsx(UsageTurnStageNav, { block: rootTurnPageBlock, total: turnBlocks.length, t }, "stageTurnNav");
			} else if (famTurnLevel && famTurnPageBlock !== null) {
				stageNav = jsx(UsageTurnStageNav, { block: famTurnPageBlock, total: famTurnBlocks.length, t, backLabel: t("usageFamTurnBack") }, "stageFamTurnNav");
			} else if (famSessLevel) {
				stageNav = jsxs("span", { className: "dp_uvStageNav", children: [
					jsx(Btn, { variant: "ghost", size: "sm", onClick: backToFamilyOverview, children: t("usageFamBack") }),
					jsx("span", { className: "dp_uvStagePos", children: famSessionLabel }),
				] }, "stageFamSessNav");
			}

			// 同一张主图卡在五个层级里共用：只有数据上下文、视窗和交互开关
			// 变化；本会话总览↔回合保持同一个 SessionDetail 实例和同一批
			// 时间柱。含子代理 L2/L3 换到选中子会话自己的 payload。
			let stageSessionId = sessionId;
			let stagePreloaded = state.data;
			let stageZoom = rootDrill.zoom;
			let stageOnZoomChange = changeCurveZoom;
			let stageOnZoomReset;
			const selectRootTurn = (r, rect = null) => {
				if (rect !== null && rect !== undefined) morphUsageToStage(rect);
				rootDrill.selectItem(r, rect);
			};
			let stageOnTurnDrill = drillBlock === null ? (i, rect) => selectRootTurn({ turnIndex: i + 1 }, rect) : null;
			// 回合层只剩可交互的 Step 双带，没有时间曲线可继续拉远；旧的
			// 「继续缩小恢复全局」提示只在总览曲线仍挂载时成立。
			let stageZoomHint = drillBlock === null ? zoomHint : null;
			let stageHighlight = highlightTurn;
			let stageActivityExtra;
			let stageSubagentView = false;
			let stageSubagentReady = false;
			let stageSubagentCount = 0;
			let stageOnSubagentViewChange = null;
			let stageLaneMode = false;
			if (useFamily) {
				if (stageUseChild) {
					stageSessionId = familySessionId;
					stagePreloaded = childReady;
					stageZoom = famDrill.zoom;
					stageOnZoomChange = changeFamZoom;
					stageOnZoomReset = backToFamilyOverview;
					stageOnTurnDrill = famTurnLevel ? null : (i, rect) => {
						const hit = famTurnBlocks.find((b) => b.index === i + 1);
						if (hit !== undefined) famDrill.focusTurn(hit, rect);
					};
					stageZoomHint = null;
					stageHighlight = famTurnLevel && famBlock !== null ? famBlock.index : null;
				} else {
					stageSessionId = sessionId;
					stagePreloaded = subagentOn ? subagentCurve : familyCurve;
					stageZoom = subagentOn ? subagentZoom : familyZoom;
					stageOnZoomChange = subagentOn ? setSubagentZoom : setFamilyZoom;
					stageOnTurnDrill = drillFamilyCurveTurn;
					stageZoomHint = null;
					stageHighlight = null;
					stageActivityExtra = familyActivityPoints;
					// pending 时 subagentOn 被强制为 false（不能展示部分数据），
					// 但用户已经选中的「子代理视图」意图要继续显示为激活态，
					// 数据到达后同一开关不会从关变开地跳一下。
					stageSubagentView = subagentOn || (childDetailPendingShown && subagentView);
					// pending 期间子代理视图开关保持原位但禁用（数据不全时不能
					// 切到只含部分后代的合并曲线）；settled 后原位恢复。
					stageSubagentReady = subagentCurve !== null && !childDetailPendingShown;
					stageSubagentCount = displayRecords.length;
					stageOnSubagentViewChange = overviewBody ? changeSubagentView : null;
					stageLaneMode = true;
				}
			}
			if (!useFamily && drillBlock !== null) stageOnZoomReset = rootDrill.leave;

			let stageBars;
			if (familyHold) {
				// 明细 pending 时时间柱显示完整骨架：约 3 个日分组 × 24 根确定性
				// 高度的浅色占位柱 + 日标题/刻度/基线占位；纯视觉 aria-hidden、
				// 无选择/聚焦回调或假数值。外层沿用真实 `.dp_uvBars(.dp_uvBarsGrouped)`
				// 的舞台高度约束，就绪后恢复下面真实分支。
				stageBars = jsx(UsageTimeBarsSkeleton, {});
			} else if (stageUseChild) {
				// 选中子会话后，时间柱只读展示该会话自己的时间段；缩放交给
				// 曲线，避免点击柱时误改上层家族的 famZoom。
				stageBars = jsx(UsageTimeBars, { groups: stageTimeGroups, focusDay: null, onFocusDayChange: null, t, onSelect: null, onSelectDay: null });
			} else if (useFamily) {
				stageBars = jsx(UsageTimeBars, {
					groups: timeGroups, focusDay: timeFocusDay, onFocusDayChange: changeTimeFocusDay, t,
					onSelect: subagentOn ? selectSubagentTimeRange : selectFamilyTimeRange,
					onSelectDay: selectTimeDayRange,
				});
			} else {
				const interactive = drillBlock === null;
				stageBars = jsx(UsageTimeBars, {
					groups: timeGroups, focusDay: timeFocusDay, onFocusDayChange: interactive ? changeTimeFocusDay : null, t,
					onSelect: interactive ? selectTimeRange : null,
					onSelectDay: interactive ? selectTimeDayRange : null,
				});
			}
			// pending 时真实 events 还没到，由空数据算出的 timeMode 会先说「按小时」、
			// 就绪后再变成「按天 · 按小时」，看起来不像同一张图。明细加载期间用
			// 不撒谎的短骨架条占住副标题位（真实分组模式未知时不冒充），标题行
			// 高度不变；数据到达后原位恢复真实模式文案。
			const stageSubtitle = familyHold
				? jsx("span", { className: "dp_uvStageSubSkel", "aria-hidden": "true" })
				: useFamily && stageUseChild
					? stageTimeMode
					: stageSubagentView ? fill(t("usageSubagentViewN"), { n: displayRecords.length }) : timeMode;
			// 根会话总览↔回合的 key 不变，保证是同一个 SessionDetail 实例；
			// 换到另一个子会话的 payload 时换 key，让初始 state 直接取新数据，
			// 不出现「KPI/时间柱已是子会话、曲线还画着上一份」的过渡帧。
			// family scope 从首帧（根页骨架）到稳定页都固定 "family-parent"：
			// 根页骨架 → family pending → 真实家族曲线（或确认零后代后的本
			// 会话曲线）是同一个 SessionDetail 实例连续；选中子会话换 key
			// （换 payload 不串场）；scope=self 仍用原来的 "root" 逻辑。
			const stageChartKey = scope !== "family" ? "root" : stageUseChild ? `family-child:${familySessionId}` : "family-parent";
			const turnLayer = drillBlock !== null || famTurnLevel;
			const turnBlock = drillBlock !== null ? drillBlock : famBlock;
			const turnDetail = drillBlock !== null ? drillDetail : famDetail;
			const turnLayerKey = `${stageChartKey}:${stageSessionId}:${turnBlock === null ? "-" : turnBlock.index}`;
			const exitTurnByWheel = () => {
				if (typeof stageWheelBridge.setMode === "function") stageWheelBridge.setMode("overview");
				if (drillBlock !== null) {
					const handoff = curveExitWindow(drillBlock, Array.isArray(events) ? events : [], 1.08);
					if (handoff === null) { rootDrill.leave(); return; }
					rootExitGuardRef.current = handoff;
					rootDrill.leaveAt(handoff);
					return;
				}
				if (famBlock === null) { backToFamilyOverview(); return; }
				const overviewEvents = subagentOn
					? (subagentCurve === null ? [] : subagentCurve.events)
					: (familyCurve === null ? [] : familyCurve.events);
				const handoff = curveExitWindow(famBlock, overviewEvents, 1.08);
				if (handoff === null) { backToFamilyOverview(); return; }
				setFamilySessionId(null);
				setChildData(null);
				famDrill.reset();
				if (subagentOn) { setSubagentZoom(handoff); setFamilyZoom(null); }
				else { setFamilyZoom(handoff); setSubagentZoom(null); }
			};
			const stageTurn = turnLayer && turnBlock !== null ? jsx("div", { className: "dp_uvStageTurn", "data-dp-turn-stage": "step", children: jsx(UsageStepMix, {
				block: turnBlock, detail: turnDetail, t, names, linkedWindow: drillBlock !== null ? rootStepLink : famStepLink,
				turnId: turnLayerKey,
				breaks: breakAnalysis.breaks, breakArmed: breakAnalysis.breakArmed,
				onBreakAdd: breakAnalysis.commitBreak, onBreakArmedChange: breakAnalysis.armBreak,
				showCumulative: true,
				headerExtra: jsx(SessionTurnTools, { breaks: breakAnalysis.breaks, breakArmed: breakAnalysis.breakArmed, onBreakArmToggle: breakAnalysis.armBreak, t, breakDragBridge }),
				breakDragBridge,
				wheelBridge: stageWheelBridge,
				onZoomOut: exitTurnByWheel,
				onWindowChange: drillBlock !== null
					? (w) => {
						const tw = stepsToTimeWindow(w, turnDetail === null ? [] : turnDetail.steps);
						if (tw !== null) changeCurveZoom(tw);
					}
					: (w) => {
						const tw = stepsToTimeWindow(w, turnDetail === null ? [] : turnDetail.steps);
						if (tw !== null) famDrill.setZoom(tw);
					},
			}) }) : null;
			const stageChart = jsx(SessionDetail, {
				sessionId: stageSessionId, pricing, fx, monthly, costEnabled, auxShape: null, catalog, names, t,
				zoom: stageZoom, onZoomChange: stageOnZoomChange, onZoomReset: stageOnZoomReset,
				onTurnDrill: stageOnTurnDrill, zoomHint: stageZoomHint, highlightTurn: stageHighlight,
				preloaded: familyHold ? null : stagePreloaded, pending: familyHold, activityExtra: stageActivityExtra,
				subagentView: stageSubagentView, subagentReady: stageSubagentReady, subagentCount: stageSubagentCount,
				onSubagentViewChange: stageOnSubagentViewChange, laneMode: stageLaneMode,
				breaks: breakAnalysis.breaks, breakArmed: breakAnalysis.breakArmed,
				onBreakAdd: breakAnalysis.commitBreak, onBreakRemove: breakAnalysis.removeBreak, onBreakArmToggle: breakAnalysis.armBreak,
				hideIdle, onHideIdleChange: setHideIdle, chrome: "plot",
				breakDragBridge,
				wheelBridge: stageWheelBridge,
			}, stageChartKey);
			const stagePlotHead = jsx(SessionPlotHead, {
				data: familyHold ? null : (stagePreloaded ?? null), events: familyHold ? EMPTY_ARRAY_FOR_ANALYSIS : stageEvents,
				turns: (!familyHold && Array.isArray(stagePreloaded?.turns)) ? stagePreloaded.turns : EMPTY_ARRAY_FOR_ANALYSIS, activityExtra: stageActivityExtra,
				breaks: breakAnalysis.breaks, breakArmed: breakAnalysis.breakArmed, onBreakArmToggle: breakAnalysis.armBreak,
				hideIdle, onToggleHideIdle: () => setHideIdle((v) => !v),
				t, pricing, fx, monthly, costEnabled, auxShape: null,
				subagentView: stageSubagentView, subagentReady: stageSubagentReady, subagentCount: stageSubagentCount,
				onSubagentViewChange: stageOnSubagentViewChange,
				breakDragBridge, pending: familyHold,
			}, "stagePlotHead");
			const stageAnalysis = jsx(SessionAnalysisFooter, {
				data: familyHold ? null : (stagePreloaded ?? null), events: familyHold ? EMPTY_ARRAY_FOR_ANALYSIS : stageEvents,
				turns: (!familyHold && Array.isArray(stagePreloaded?.turns)) ? stagePreloaded.turns : EMPTY_ARRAY_FOR_ANALYSIS, activityExtra: stageActivityExtra,
				breaks: breakAnalysis.breaks, onBreakRemove: breakAnalysis.removeBreak,
				t, pricing, fx, monthly, costEnabled, catalog, names,
				// pending 时没有真实时间轴：不把受控 zoom 交给分析区，避免
				// 空数据下算出假的时间区间标签。数据到达后原位恢复。
				zoom: familyHold ? null : stageZoom,
				onZoomReset: typeof stageOnZoomReset === "function" ? stageOnZoomReset : () => { if (typeof stageOnZoomChange === "function") stageOnZoomChange(null); },
			}, "stageAnalysis");

			const detailMode = drillBlock !== null ? "turn" : famTurnLevel ? "family-turn" : famSessLevel ? "family-session" : "overview";
			// 场景键里的子代理维度取「用户意图」而不是 subagentOn：明细
			// pending 时 subagentOn 被强制为 false，若拿它拼键会在同一张
			// 家族父层卡 pending→ready 的瞬间从 aggregate 翻成 subagent，
			// 触发 UsageStageCard 整层淡出重建（曲线 surface 被替换）。意图
			// 在 pending 与 ready 之间不变，因此键稳定；用户点开关切视图
			// 时意图变化，仍照旧触发层切换。
			const stageSubagentIntent = useFamily && subagentView && displayRecords.length > 0;
			const stageSceneKey = [
				detailMode,
				stageSessionId,
				scope,
				stageSubagentIntent ? "subagent" : "aggregate",
				familySessionId ?? "root",
				drillBlock?.index ?? "no-root-turn",
				famBlock?.index ?? "no-fam-turn",
			].join("|");
			const detailsSignature = `${stageSceneKey}|${childData?.status ?? "none"}`;
			return jsxs("div", { ref: usageRootRef, className: "dp_themeScope dp_uv", "data-dp-theme": theme, "data-dp-skeleton": "stable", children: [
				usageHead,
				familyPreviewBanner,
				familyDegraded && jsx("div", { className: "dp_uvWarn", role: "status", children: fill(t("usageFamilyPartial"), { n: familyMissing }) }, "familyPartial"),
				familyDetailFailedBanner,
				jsx(UsageKpiStrip, { rows: shownKpis }, "kpis"),
				jsx(UsageStageCard, {
					title: t("usageTime"), subtitle: turnLayer ? t("usageTurnStepMix") : stageSubtitle, nav: stageNav,
					bars: stageBars, plotHead: stagePlotHead, chart: stageChart, turn: stageTurn, mode: turnLayer ? "turn" : "overview",
					sceneKey: stageSceneKey,
					wheelBridge: stageWheelBridge,
					pending: familyHold, hiddenDelay: familyDelayHidden,
				}, "curve"),
				// 分析区常驻：pending 时是空段表（无假数据），数据到达后
				// 直接在原槽位填充行，不再整块挂载/卸载造成下方跳动。
				jsx("div", { key: "analysis", className: "dp_sessDetail dp_uvAnalysis", "data-dp-analysis": "session", children: stageAnalysis }),
				jsx(UsageDetailsSwap, { signature: detailsSignature, mode: detailMode, children: [
					// 总览详情：模型/类型摘要 → 回合树图 → 工具。不再插在
					// KPI 和主图之间，因此不会把主图往下推。
					overviewBody && jsxs("div", { key: "grid", className: "dp_uvGrid", children: [
						jsxs("section", { className: "dp_uvCard", children: [
							jsx("div", { className: "dp_uvCardTitle", children: t("usageModels") }),
							jsx(UsageDonut, { rows: modelRows, total: summary.total, t }),
						] }),
						jsxs("section", { className: "dp_uvCard", children: [
							jsx("div", { className: "dp_uvCardTitle", children: t("usageType") }),
							jsx(UsageTypeBar, { tokens: summary.tokens, total: summary.total, t }),
							jsx("div", { className: "dp_uvCardTitle", children: t("usagePeak") }),
							jsx(UsagePeakBar, { models: summary.models, t }),
						] }),
					] }, "grid"),
					overviewBody && jsxs("section", { key: "tree", className: "dp_uvCard", children: [
						jsxs("div", { className: "dp_uvCardTitle", children: [
							jsx("span", { children: useFamily ? t("usageFamilyMix") : t("usageTurns") }),
							useFamily && jsx(Seg, {
								id: "dp-uv-family-mix", value: familyTreeMode, label: t("usageFamilyMixLabel"), onChange: changeFamilyTreeMode,
								options: [
									{ value: "session", label: t("usageFamilyMixBySession") },
									{ value: "turn", label: t("usageFamilyMixByTurn") },
								],
							}),
							!useFamily && turnItems.length > 0 && jsx("span", { className: "dp_uvCardSub", children: fill(t("usageTurnBiggest"), { label: turnItems[0].head }) }),
							useFamily && familyTreeMode === "turn" && !childDetailPendingShown && familyTurnItems.length > 0 && jsx("span", { className: "dp_uvCardSub", children: fill(t("usageTurnBiggest"), { label: familyTurnItems[0].head }) }),
						] }),
						jsx("div", { className: "dp_uvCardSub", children: useFamily && familyTreeMode === "session" ? t("usageFamilySessionNote") : t("usageTurnNote") }),
						useFamily
							? (familyTreeMode === "turn"
								? (childDetailPendingShown
									// 按回合家族树依赖子代理 payload：明细未 settled
									// 时不渲染只含部分成员的树，给局部加载占位。
									? jsxs("div", { className: "dp_uvDetailLoad dp_uvDetailLoadSlim", role: "status", children: [
										jsx(PulseProgress, { t, compact: true }),
										jsx("span", { children: t("usageFamilyDetailLoading") }),
									] })
									: jsx(UsageTreemap, { blocks: familyTurnItems, accentMap, t, onSelect: (r, rect) => openFamilyTurnBlock(familyTurnBlocks[r.turnIndex - 1], rect) }))
								: jsx(UsageTreemap, { blocks: familyItems, accentMap, t, activeKey: familySessionId !== null ? String(familySessionId) : null, onSelect: selectFamilySession }))
							: jsx(UsageTreemap, { blocks: turnItems, accentMap, t, activeKey: rootDrill.turnKey ?? rootDrill.lastTurnKey, onSelect: selectRootTurn }),
						!useFamily && jsx(UsageRestFootnote, { rest: restTurnBlocks, totalAll: summary.total, names, onSelect: selectRootTurn, t }),
					] }, "tree"),
					overviewBody && shownTools.length > 0 && jsxs("section", { key: "tools", className: "dp_uvCard", children: [
						jsx("div", { className: "dp_uvCardTitle", children: t("usageTools") }),
						jsx(UsageTools, { tools: shownTools, t }),
					] }, "tools"),

					// 本会话回合：页头/提问、最久一步、Step 和账本全部在主图
					// 之后展开；主图仍是同一张时间柱 + 累计曲线。
					drillBlock !== null && rootTurnPageBlock !== null && jsx(UsageTurnPage, {
						key: "turnHead", block: rootTurnPageBlock, total: turnBlocks.length, detail: drillDetail, t, showNav: false,
					}, "turnHead"),
					drillBlock !== null && topDurStep !== null && jsx("div", { key: "extremes", className: "dp_uvExtremes", children: jsx("span", { children: fill(t("usageTurnLongestStep"), { step: fill(t("usageStepN"), { n: topDurStep.step }), dur: fmtDurShort(topDurStep.durationMs) }) }) }, "extremes"),
					drillBlock !== null && jsx(UsageTurnDeep, { key: "deep", detail: drillDetail, block: drillBlock, t, names }, "deep"),

					// 含子代理 L2：标题与返回已在主图卡标题行，这里只放加载/失败
					// 状态和该会话的回合树图，避免同一组导航出现两遍。
					famSessLevel && childData !== null && (childData.status === "loading" || childData.status === "error") && jsxs("div", { key: "famHead", className: "dp_uvTurn", children: [
						childData.status === "loading" && jsxs("div", { className: "dp_uvTdMeta dp_progressInline", role: "status", children: [
							jsx(PulseProgress, { t, compact: true }),
							jsx("span", { children: t("usageLoading") }),
						] }),
						childData.status === "error" && jsxs("div", { className: "dp_uvTdMeta", children: [
							jsx("span", { className: "dp_uvTdEmpty", children: fill(t("usageFamLoadFail"), { err: childData.error }) }),
							jsx(Btn, { variant: "ghost", size: "sm", onClick: retryChild, children: t("usageFamRetry") }),
						] }),
					] }, "famHead"),
					famSessLevel && jsxs("section", { key: "famTree", className: "dp_uvCard", "data-dp-atlas": "famTree", children: [
						jsxs("div", { className: "dp_uvCardTitle", children: [
							jsx("span", { children: t("usageTurns") }),
							jsx("span", { className: "dp_uvCardSub", children: famSessionLabel }),
						] }),
						jsx("div", { className: "dp_uvCardSub", children: t("usageTurnNote") }),
						childReady !== null && jsx(UsageTreemap, { blocks: famTurnItems, accentMap, t, activeKey: famDrill.turnKey, onSelect: selectFamTurn }),
						childReady !== null && jsx(UsageRestFootnote, { rest: famRestBlocks, totalAll: famTotalAll, names, onSelect: selectFamTurn, t }),
					] }, "famTree"),

					// 含子代理 L3：同上的回合详情槽落在子会话主图之后。
					famTurnLevel && jsxs("div", { key: "famCrumb", className: "dp_uvCrumb", children: [
						jsx(Btn, { variant: "ghost", size: "sm", onClick: () => setScope("self"), children: t("usageTitle") }),
						jsx("span", { "aria-hidden": true, children: "›" }),
						jsx(Btn, { variant: "ghost", size: "sm", onClick: backToFamilyOverview, children: t("usageFamCrumb") }),
						jsx("span", { "aria-hidden": true, children: "›" }),
						jsx("span", { children: famSessionLabel }),
					] }, "famCrumb"),
					famTurnLevel && famTurnPageBlock !== null && jsx(UsageTurnPage, {
						key: "famTurnHead", backLabel: t("usageFamTurnBack"), block: famTurnPageBlock, total: famTurnBlocks.length, detail: famDetail, t, showNav: false,
					}, "famTurnHead"),
					famTurnLevel && famBlock !== null && famDurStep !== null && jsx("div", { key: "famExtremes", className: "dp_uvExtremes", children: jsx("span", { children: fill(t("usageTurnLongestStep"), { step: fill(t("usageStepN"), { n: famDurStep.step }), dur: fmtDurShort(famDurStep.durationMs) }) }) }, "famExtremes"),
					famTurnLevel && famBlock !== null && jsx(UsageTurnDeep, { key: "famDeep", detail: famDetail, block: famBlock, t, names }, "famDeep"),
				] }, "details"),
			] });
		}
		/**
		 * conversation.view 入口的渲染外壳：只加一个可选计时。默认关闭时
		 * 只是一次布尔判断 + 直接调用实现（零 hook 差异）；打开探针后记录
		 * 顶层 render 耗时，并安装长任务观察器。
		 */
		export function PulseUsageView(props) {
			useEffect(() => { usagePerfObserve(); }, []);
			if (!usagePerfEnabled()) return PulseUsageViewImpl(props);
			const t0 = usagePerfNow();
			try {
				return PulseUsageViewImpl(props);
			} finally {
				usagePerfRecord("PulseUsageView:render", usagePerfNow() - t0);
			}
		}
		//#endregion

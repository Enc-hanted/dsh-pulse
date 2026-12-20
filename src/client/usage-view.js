import { useState, useEffect, useMemo, useRef, jsx, jsxs } from "./react.js";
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
import { UsageDonut, UsageTypeBar, UsagePeakBar, UsageTimeBars, UsageTools, turnKpiRows } from "./usage/overview.js";
import { usageHourlyGroups } from "./usage/time-buckets.js";
import { UsageTurnDeep, UsageTurnPage, UsageTurnStageNav } from "./usage/turn-page.js";
import { UsageStepMix, timeWindowToSteps, stepsToTimeWindow } from "./usage/step-mix.js";
import { UsageTreemap, UsageRestFootnote, turnItemsOf } from "./usage/treemap.js";
import { UsageKpiStrip, UsageStageCard, UsageDetailsSwap } from "./usage/workbench.js";
import { useSessionPayload, useSettings, useFamilyPayload, useFamilyActivity, useChildPayload } from "./usage/usage-fetch.js";
import { useTurnDrill } from "./usage/turn-drill.js";
import { useSessionBreaks } from "./usage/session-breaks.js";
import { createBreakDragBridge } from "./usage/break-drag.js";
import { createStageWheelBridge } from "./usage/stage-wheel-bridge.js";
import { usagePerfEnabled, usagePerfNow, usagePerfRecord, usagePerfFrames, usagePerfMark, usagePerfObserve } from "./usage/perf.js";
import { playAtlasMorph } from "./usage/atlas-morph.js";
import { PulseProgress } from "./pulse-progress.js";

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

		/** Family/subagent turns overlap each other (a child turn usually sits
		 *  inside its parent's turn window). Zoom focus therefore prefers the
		 *  most exposed turn, and on equal overlap the narrower/more specific
		 *  turn: zooming into a child's span must open that child, not the
		 *  enclosing root turn. */
		function curveZoomSpecificHit(turnBlocks, zoom, events) {
			const win = curveZoomWindow(zoom, events);
			if (win === null) return null;
			let best = null;
			for (const b of Array.isArray(turnBlocks) ? turnBlocks : []) {
				if (b === null || typeof b !== "object" || !Number.isFinite(b.start) || !Number.isFinite(b.end)) continue;
				const ov = Math.max(0, Math.min(win.to, b.end) - Math.max(win.from, b.start));
				if (!(ov > 0)) continue;
				const turnSpan = Math.max(1, b.end - b.start);
				if (best === null || ov > best.overlap || (ov === best.overlap && turnSpan < best.turnSpan)) best = { block: b, overlap: ov, turnSpan };
			}
			return best === null ? null : { block: best.block, ratio: best.overlap / win.span, span: win.span, turnSpan: best.turnSpan };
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

		/** conversation.view entry: the per-session 「用量」 tab. Session-scoped,
		 *  whole-lifecycle, with the 含子代理（N） toggle (manual, default 本会话)
		 *  when the session has descendants. Three levels live behind that
		 *  toggle: L1 the family treemap (one cell per session, all clickable),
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
			const settings = useSettings();
			const [scope, setScope] = useState("self");
			const fromDay = useMemo(() => {
				if (state.status !== "ready" || state.data === null) return null;
				const ev = Array.isArray(state.data.events) ? state.data.events : [];
				if (ev.length > 0 && Number.isFinite(ev[0].t)) return localDay(ev[0].t);
				const c = state.data.header?.createdAt;
				return Number.isFinite(c) ? localDay(c) : null;
			}, [state.status, state.data]);
			const familyState = useFamilyPayload(fromDay, scope === "family", conversationKey);
			const familyData = familyState.data;
			const catalog = useCatalog();
			const familyRecords = useMemo(() => (familyData === null ? [] : usageFamilyOf(familyData.sessions, sessionId)), [familyData, sessionId]);
			const rootRecord = useMemo(() => (familyData === null ? null : (familyData.sessions ?? []).find((r) => r.id === sessionId) ?? null), [familyData, sessionId]);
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
			// The resets stay separate effects, exactly as they always were:
			// folding setScope("self") into the [sessionId, scope] reset let it
			// cancel… (and 默认本会话 is user-confirmed: no auto-family switch).
			// 两侧的下钻状态（root：drillKey/curveZoom/lastTurnKey/滚动记忆；
			// family：familyDrillKey/famZoom/L2 滚动记忆）已各自收进
			// useTurnDrill 实例，复位也随 resetKey=[sessionId, scope] 走 hook
			// 自己的 effect；这里只剩与下钻不同生命周期的 scope / family 会话
			// 选择 / childData。
			useEffect(() => {
				setScope("self");
				setFamilySessionId(null);
				setChildData(null);
				childCacheRef.current.clear();
				familyState.reset();
			}, [sessionId]);
			useEffect(() => { setFamilySessionId(null); setChildData(null); setSubagentView(false); setSubagentZoom(null); setFamilyZoom(null); setFamilyTreeMode("session"); setTimeFocusDay(null); }, [sessionId, scope]);
			const familyActivityTick = useFamilyActivity(familyRecords, sessionId, childCacheRef, conversationKey);
			const familyActivityPoints = useMemo(() => {
				const out = [];
				for (const rec of familyRecords) {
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
			}, [familyRecords, familyActivityTick]);
			const subagentCurve = useMemo(() => subagentCurveDataset(familyRecords, childCacheRef.current), [familyRecords, familyActivityTick]);
			const useFamily = scope === "family" && familyRecords.length > 0;
			// 依赖写 state 对象会每 render 都换引用（useSessionPayload 每次返回新的
			// 包装对象）：familyCurve 随之换新 → SessionDetail 的 [preloaded] effect
			// 每次把 familyZoom 重置为 null，含子代理下滚轮就永远落不了地。只依赖
			// 解构出的稳定字段 state.status / state.data。
			const familyCurve = useMemo(() => {
				if (!useFamily || state.status !== "ready" || state.data === null) return null;
				const rootEvents = Array.isArray(state.data.events) ? state.data.events : [];
				const rootRawTurns = Array.isArray(state.data.turns) ? state.data.turns : [];
				const rootBlocks = usageTurnBlocks(rootEvents, rootRawTurns);
				// 主从通信：User→Main（普通用户提问）、Main→SubN（子代理收到 lead
				// 的派单）、SubN→Main（主会话收到「Agent X sent a message」）。
				// 消息文本的发送者名（如 wp3c）按家族记录 label/title 认领成 SubN。
				const roleForName = (name) => {
					const needle = String(name).toLowerCase();
					for (let ri = 0; ri < familyRecords.length; ri += 1) {
						const rec = familyRecords[ri];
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
			}, [useFamily, state.status, state.data, subagentCurve, familyRecords, sessionId, t]);
			const subagentOn = subagentView && subagentCurve !== null && familyRecords.length > 0;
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
			const familyExitGuardRef = useRef(null);
			const pricing = useMemo(() => settings?.pricing ?? [], [settings]);
			const fx = useMemo(() => settings?.fx ?? {}, [settings]);
			const monthly = useMemo(() => settings?.monthly ?? [], [settings]);
			const costEnabled = settings === null || settings.costEnabled !== false;
			// 首屏只靠当前会话自己的 /pulse/session 数据算摘要；/pulse/stats 的
			// 家族记录只在点「含子代理」后才拿，没到之前不阻塞当前会话。
			const currentSummary = useMemo(() => (state.status === "ready" ? usageSummaryFromPayload(state.data, pricing) : null), [state.status, state.data, pricing]);
			const familySummary = useMemo(() => (rootRecord === null ? null : usageFamilySummary([rootRecord, ...familyRecords])), [rootRecord, familyRecords]);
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
				for (const rec of familyRecords) {
					const hit = childCacheRef.current.get(rec?.id);
					if (hit !== undefined && hit.status === "ok" && hit.data !== null && hit.data !== undefined) {
						add(hit.data, rec.id, rec.label ?? rec.title ?? String(rec.id).slice(-8));
					}
				}
				return all.sort((a, b) => b.total - a.total);
			}, [useFamily, state.status, state.data, familyRecords, familyActivityTick, sessionId, t]);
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
			const famRecs = useMemo(() => (rootRecord === null ? [] : [rootRecord, ...familyRecords]), [rootRecord, familyRecords]);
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
			// 含子代理总览 / 子代理合并视图的同一套「滚轮命中回合 → Step」：
			// 不再依赖泳道活跃（深度放大后没有重叠，lane 计划会关闭），与根
			// 会话共用相同的 0.8 重叠率与 0.98/1.18 阈值。
			useEffect(() => {
				if (!useFamily || familySessionId !== null || state.status !== "ready" || state.data?.id !== sessionId) return;
				const curve = subagentOn ? subagentCurve : familyCurve;
				const zoomNow = subagentOn ? subagentZoom : familyZoom;
				if (curve === null || zoomNow === null || zoomNow === undefined) return;
				if (familyExitGuardRef.current !== null) {
					if (sameZoomWindow(zoomNow, familyExitGuardRef.current)) return;
					familyExitGuardRef.current = null;
				}
				if (timeFocusDay !== null) {
					const focusedDay = timeGroups.find((g) => g.day === timeFocusDay);
					if (focusedDay !== undefined && zoomNow.from === focusedDay.from && zoomNow.to === focusedDay.to) return;
				}
				const ev = Array.isArray(curve.events) ? curve.events : [];
				const win = curveZoomWindow(zoomNow, ev);
				if (win === null) return;
				const turns = (Array.isArray(curve.turns) ? curve.turns : []).filter((tr) => tr !== null && typeof tr === "object" && Number.isFinite(tr.start) && Number(tr.total) > 0);
				const hit = curveZoomSpecificHit(turns, zoomNow, ev);
				if (hit === null || hit.ratio < 0.8 || curveZoomThreshold(win.span, hit.turnSpan, false) !== "enter") return;
				const tr = hit.block;
				const index = Number.isFinite(tr.__blockIndex) ? tr.__blockIndex : tr.index;
				if (!Number.isFinite(index) || tr.__sessionId === undefined || tr.__sessionId === null) return;
				openFamilyTurnBlock({ ...tr, index }, null);
			}, [useFamily, familySessionId, subagentOn, familyZoom, subagentZoom, familyCurve, subagentCurve, state.status, state.data, sessionId, timeFocusDay, timeGroups]);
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
			const familyPending = scope === "family" && familyData === null;
			const usageHead = jsxs("div", { key: "head", className: "dp_uvHead", children: [
				jsx("span", { className: "dp_uvTitle", children: t("usageTitle") }),
				jsx(Seg, {
					id: "dp-uv-scope", value: scope, label: t("usageScopeLabel"), onChange: changeScope,
					options: [
						{ value: "self", label: t("usageScopeSelf") },
						{ value: "family", label: familyRecords.length > 0 ? fill(t("usageScopeFamily"), { n: familyRecords.length }) : t("usageScopeFamilyPlain") },
					],
				}),
			] }, "head");

			if (state.status === "loading") {
				return jsxs("div", { className: "dp_themeScope dp_uv", "data-dp-theme": theme, children: [
					usageHead,
					jsx(UsageLoading, { t, progress: state.progress }, "loading"),
				] });
			}
			if (state.status === "error") {
				return jsx("div", { className: "dp_themeScope dp_uv", "data-dp-theme": theme, children: jsx(UsageError, { t, error: state.error }) });
			}
			if (familyPending) {
				return jsxs("div", { className: "dp_themeScope dp_uv", "data-dp-theme": theme, children: [
					usageHead,
					familyState.status === "error"
						? jsx("div", { className: "dp_uvErr", role: "alert", children: fill(t("usageFamilyLoadFailed"), { err: familyState.error }) }, "familyError")
						: jsx(UsageLoading, { t, label: t("usageFamilyLoading"), hint: t("usageFamilyLoadingHint"), progress: familyState.progress }, "loading"),
				] });
			}
			if (summary === null) {
				return jsxs("div", { className: "dp_themeScope dp_uv", "data-dp-theme": theme, children: [
					usageHead,
					jsx(UsageLoading, { t, progress: state.progress }, "loading"),
				] });
			}
			if (summary.total <= 0 && summary.turns === 0) {
				return jsx("div", { className: "dp_themeScope dp_uv", "data-dp-theme": theme, children: jsx(UsageNoData, { t }) });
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
					stageSubagentView = subagentOn;
					stageSubagentReady = subagentCurve !== null;
					stageSubagentCount = familyRecords.length;
					stageOnSubagentViewChange = overviewBody ? changeSubagentView : null;
					stageLaneMode = true;
				}
			}
			if (!useFamily && drillBlock !== null) stageOnZoomReset = rootDrill.leave;

			let stageBars;
			if (stageUseChild) {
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
			const stageSubtitle = useFamily && stageUseChild
				? stageTimeMode
				: subagentOn ? fill(t("usageSubagentViewN"), { n: familyRecords.length }) : timeMode;
			// 根会话总览↔回合的 key 不变，保证是同一个 SessionDetail 实例；
			// 换到另一个子会话的 payload 时换 key，让初始 state 直接取新数据，
			// 不出现「KPI/时间柱已是子会话、曲线还画着上一份」的过渡帧。
			const stageChartKey = !useFamily ? "root" : stageUseChild ? `family-child:${familySessionId}` : "family-parent";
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
				familyExitGuardRef.current = handoff;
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
				preloaded: stagePreloaded, activityExtra: stageActivityExtra,
				subagentView: stageSubagentView, subagentReady: stageSubagentReady, subagentCount: stageSubagentCount,
				onSubagentViewChange: stageOnSubagentViewChange, laneMode: stageLaneMode,
				breaks: breakAnalysis.breaks, breakArmed: breakAnalysis.breakArmed,
				onBreakAdd: breakAnalysis.commitBreak, onBreakRemove: breakAnalysis.removeBreak, onBreakArmToggle: breakAnalysis.armBreak,
				hideIdle, onHideIdleChange: setHideIdle, chrome: "plot",
				breakDragBridge,
				wheelBridge: stageWheelBridge,
			}, stageChartKey);
			const stagePlotHead = jsx(SessionPlotHead, {
				data: stagePreloaded ?? null, events: stageEvents,
				turns: Array.isArray(stagePreloaded?.turns) ? stagePreloaded.turns : EMPTY_ARRAY_FOR_ANALYSIS, activityExtra: stageActivityExtra,
				breaks: breakAnalysis.breaks, breakArmed: breakAnalysis.breakArmed, onBreakArmToggle: breakAnalysis.armBreak,
				hideIdle, onToggleHideIdle: () => setHideIdle((v) => !v),
				t, pricing, fx, monthly, costEnabled, auxShape: null,
				subagentView: stageSubagentView, subagentReady: stageSubagentReady, subagentCount: stageSubagentCount,
				onSubagentViewChange: stageOnSubagentViewChange,
				breakDragBridge,
			}, "stagePlotHead");
			const stageAnalysis = jsx(SessionAnalysisFooter, {
				data: stagePreloaded ?? null, events: stageEvents,
				turns: Array.isArray(stagePreloaded?.turns) ? stagePreloaded.turns : EMPTY_ARRAY_FOR_ANALYSIS, activityExtra: stageActivityExtra,
				breaks: breakAnalysis.breaks, onBreakRemove: breakAnalysis.removeBreak,
				t, pricing, fx, monthly, costEnabled, catalog, names,
				zoom: stageZoom,
				onZoomReset: typeof stageOnZoomReset === "function" ? stageOnZoomReset : () => { if (typeof stageOnZoomChange === "function") stageOnZoomChange(null); },
			}, "stageAnalysis");

			const detailMode = drillBlock !== null ? "turn" : famTurnLevel ? "family-turn" : famSessLevel ? "family-session" : "overview";
			const stageSceneKey = [
				detailMode,
				stageSessionId,
				scope,
				subagentOn ? "subagent" : "aggregate",
				familySessionId ?? "root",
				drillBlock?.index ?? "no-root-turn",
				famBlock?.index ?? "no-fam-turn",
			].join("|");
			const detailsSignature = `${stageSceneKey}|${childData?.status ?? "none"}`;
			return jsxs("div", { className: "dp_themeScope dp_uv", "data-dp-theme": theme, "data-dp-skeleton": "stable", children: [
				usageHead,
				jsx(UsageKpiStrip, { rows: shownKpis }, "kpis"),
				jsx(UsageStageCard, {
					title: t("usageTime"), subtitle: turnLayer ? t("usageTurnStepMix") : stageSubtitle, nav: stageNav,
					bars: stageBars, plotHead: stagePlotHead, chart: stageChart, turn: stageTurn, mode: turnLayer ? "turn" : "overview",
					sceneKey: stageSceneKey,
					wheelBridge: stageWheelBridge,
				}, "curve"),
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
							useFamily && familyTreeMode === "turn" && familyTurnItems.length > 0 && jsx("span", { className: "dp_uvCardSub", children: fill(t("usageTurnBiggest"), { label: familyTurnItems[0].head }) }),
						] }),
						jsx("div", { className: "dp_uvCardSub", children: useFamily && familyTreeMode === "session" ? t("usageFamilySessionNote") : t("usageTurnNote") }),
						useFamily
							? (familyTreeMode === "turn"
								? jsx(UsageTreemap, { blocks: familyTurnItems, accentMap, t, onSelect: (r, rect) => openFamilyTurnBlock(familyTurnBlocks[r.turnIndex - 1], rect) })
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

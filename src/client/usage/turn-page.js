import { useState, useEffect, useMemo, jsx, jsxs } from "../react.js";
import { Btn, primitives, isComponent } from "../adapter.js";
import { fill } from "../i18n.js";
import { fmtTokens, fmtClockMs } from "../../view.js";
import { quotaDur } from "../quota.js";
import { bucketTotal, fmtDurShort, shortArg } from "./shared.js";
import { UsageTools } from "./overview.js";

/**
 * usage/turn-page.js — 单轮分析页的组件（纯移动）。
 *
 * UsageFold（宿主 DisclosureRow / 旧宿主 Btn 降级的折叠行，treemap 的
 * 脚注也复用）、UsageTurnDeep（账本 + 工具两节）、UsageTurnPage（页头：
 * 返回、回合位置、上一/下一回合、完整提问原文、起止时间与总时长）。
 */

		/** Section title row: the host DisclosureRow when the host provides it
		 *  (row click toggles, chevron preview, summary inline in the title),
		 *  a host-styled Btn on older hosts — never a bare native button. */
		export function UsageFold({ title, open, onToggle, children }) {
			const Row = primitives.DisclosureRow;
			if (isComponent(Row)) {
				return jsx(Row, {
					icon: jsx("span", { "aria-hidden": true, children: "▸" }),
					title, open, expandable: true, onToggle, expandOnRowClick: true, previewChevron: false,
					children,
				});
			}
			return jsxs("div", { className: "dp_uvFold", children: [
				jsx(Btn, { variant: "ghost", size: "sm", "aria-expanded": open, onClick: onToggle, children: title }),
				open && children,
			] });
		}

		/** 单轮分析页的账本 + 工具两节：DisclosureRow 本身就是标题行——
		 *  折叠时行内带摘要（「共 62 步」「64 次调用 · 6 种工具」），整行
		 *  可点展开看全量；没有 Top5 排行（那是个坏排行，Step 分布图已经
		 *  覆盖「哪几步吞大头」）。detail 缺席（旧数据）给诚实的空态。 */
		export function UsageTurnDeep({ detail, block, t, names }) {
			const [showAllSteps, setShowAllSteps] = useState(false);
			const [showAllCalls, setShowAllCalls] = useState(false);
			useEffect(() => { setShowAllSteps(false); setShowAllCalls(false); }, [block.index]);
			const steps = useMemo(() => (Array.isArray(detail?.steps) ? detail.steps : []), [detail]);
			const calls = useMemo(() => (Array.isArray(detail?.toolCalls) ? detail.toolCalls : []), [detail]);
			const toolList = useMemo(() => {
				const agg = new Map();
				for (const c of calls) {
					const cur = agg.get(c.name) ?? { name: c.name, count: 0, ms: 0, errs: 0 };
					cur.count += 1;
					cur.ms += Number.isFinite(c.durationMs) ? c.durationMs : 0;
					if (c.isError === true) cur.errs += 1;
					agg.set(c.name, cur);
				}
				return [...agg.values()].sort((a, b) => b.count - a.count || b.ms - a.ms);
			}, [calls]);
			if (detail === null || detail === undefined) {
				return jsx("div", { className: "dp_uvTdEmpty", children: t("usageTurnNoDetail") });
			}
			const headCols = [t("usageStepCol"), t("usageStepWhen"), t("usageStepDuration"), t("usageStepModel"), t("expInput"), t("expCacheRead"), t("expOutput"), t("usageTotal")];
			const stepTable = (list) => jsx("div", { className: "dp_uvTdScroll", children: jsxs("table", { className: "dp_uvTdTable", children: [
				jsx("thead", { children: jsx("tr", { children: headCols.map((h, i) => jsx("th", { children: h }, i)) }) }),
				jsx("tbody", { children: list.map((st) => {
					const total = bucketTotal(st.tokens);
					const modelLabel = st.model ? (names.labelOf(st.provider ?? "", st.model) || st.model) : "—";
					return jsxs("tr", { children: [
						jsx("td", { children: fill(t("usageStepN"), { n: st.step }) }),
						jsx("td", { children: fmtClockMs(st.start) }),
						jsx("td", { className: "dp_uvTdNum", children: fmtDurShort(st.durationMs) }),
						jsxs("td", { title: st.text ? `${t("usageStepText")}: ${st.text}` : undefined, children: [
							jsx("div", { children: modelLabel }),
							st.text ? jsx("div", { className: "dp_uvTdStepText", children: st.text }) : null,
						] }),
						jsx("td", { className: "dp_uvTdNum", children: fmtTokens(st.tokens.input) }),
						jsx("td", { className: "dp_uvTdNum", children: fmtTokens(st.tokens.cacheRead) }),
						jsx("td", { className: "dp_uvTdNum", children: fmtTokens(st.tokens.output) }),
						jsx("td", { className: "dp_uvTdNum", children: fmtTokens(total) }),
					] }, st.step);
				}) }),
			] }) });
			return jsxs("div", { className: "dp_uvTd", children: [
				steps.length === 0 ? jsx("div", { className: "dp_uvTdEmpty", children: t("usageTurnNoDetail") }) : jsxs("div", { className: "dp_uvTdSec", children: [
					jsx(UsageFold, {
						title: showAllSteps
							? `${t("usageTurnSteps")} · ${fill(t("usageTurnStepsAll"), { n: steps.length })}`
							: `${t("usageTurnSteps")} · ${fill(t("usageTurnStepsMeta"), { n: steps.length })}`,
						open: showAllSteps, onToggle: () => setShowAllSteps((v) => !v),
						// Collapsed ledger rows are not built at all: 163 steps ×
						// 8 columns used to be constructed on every drill even
						// while folded. Children appear when the fold opens.
						children: showAllSteps ? stepTable(steps) : null,
					}),
					!showAllSteps && jsx("div", { className: "dp_uvTdMeta", children: t("usageTurnLedgerHint") }),
				] }),
				calls.length > 0 && jsxs("div", { className: "dp_uvTdSec", children: [
					jsx(UsageFold, {
						title: showAllCalls
							? `${t("usageTurnTools")} · ${fill(t("usageTurnCallsAll"), { n: calls.length })}`
							: `${t("usageTurnTools")} · ${fill(t("usageTurnCallsMeta"), { calls: calls.length, kinds: toolList.length })}`,
						open: showAllCalls, onToggle: () => setShowAllCalls((v) => !v),
						children: showAllCalls ? jsxs("div", { className: "dp_uvTdToolsBody", children: [
							jsx(UsageTools, { tools: toolList, t }),
							jsx("div", { className: "dp_uvTdScroll dp_uvTdTools", children: calls.map((c, i) => jsxs("div", { className: "dp_uvTdToolRow", children: [
								jsx("span", { className: "dp_uvTdToolStep", children: fill(t("usageStepN"), { n: c.step ?? "?" }) }),
								jsx("span", { className: "dp_uvTdToolName", title: c.name, children: c.name }),
								jsx("span", { className: "dp_uvTdToolArg", title: c.args, children: shortArg(c.args) }),
								jsx("span", { className: "dp_uvTdNum", children: fmtDurShort(c.durationMs) }),
								c.resultChars !== null && c.resultChars !== undefined ? jsx("span", { className: "dp_uvTdToolRes", children: fill(t("usageTurnToolResult"), { n: c.resultChars }) }) : null,
								c.isError === true ? jsx("span", { className: "dp_uvTdToolErr", children: t("usageTurnToolError") }) : null,
							] }, `${c.callId ?? i}`)) }),
						] }) : null,
					}),
				] }),
			] });
		}

		/** 单轮分析页头：返回、回合位置、上一/下一回合、完整提问原文（默
		 *  认约两行可展开）、起止时间与总时长。切换回合由父层换 drillKey
		 *  并把曲线视口带到该回合。backLabel 换返回键文案（含子代理 L3
		 *  返回的是该会话的回合树图，不是用量总览）。 */
		export function UsageTurnPage({ block, total, detail, t, backLabel = null, showNav = true }) {
			const [promptOpen, setPromptOpen] = useState(false);
			const promptText = typeof detail?.prompt === "string" && detail.prompt !== "" ? detail.prompt : (block.preview ?? t("usageTurnNoPrompt"));
			return jsxs("div", { className: "dp_uvTurn", children: [
				showNav && jsxs("div", { className: "dp_uvTurnHead", children: [
					jsx(Btn, { variant: "ghost", size: "sm", onClick: block.onBack, children: backLabel ?? t("usageTurnBack") }),
					jsx("span", { className: "dp_uvTurnTitle", children: fill(t("usageTurnPosition"), { n: block.index, total }) }),
					jsxs("span", { className: "dp_uvTurnNav", children: [
						jsx(Btn, { variant: "ghost", size: "sm", disabled: !Number.isFinite(block.prev), onClick: block.onPrev, children: t("usageTurnPrev") }),
						jsx(Btn, { variant: "ghost", size: "sm", disabled: !Number.isFinite(block.next), onClick: block.onNext, children: t("usageTurnNext") }),
					] }),
				] }),
				jsxs("div", { className: "dp_uvTdPrompt", children: [
					jsx("span", { className: "dp_uvTdPromptLab", children: t("usageTurnPromptLab") }),
					jsxs("div", { className: "dp_uvTurnPromptBody", children: [
						jsx("div", { className: `dp_uvTdPromptText${promptOpen ? "" : " dp_uvPromptClamped"}`, children: promptText }),
						jsx(Btn, { variant: "ghost", size: "sm", className: "dp_uvPromptToggle", onClick: () => setPromptOpen((v) => !v), children: promptOpen ? t("usageTurnPromptLess") : t("usageTurnPromptMore") }),
					] }),
				] }),
				jsx("div", { className: "dp_uvTdMeta", children: `${fmtClockMs(block.start)} → ${fmtClockMs(block.end)} · ${quotaDur(Math.max(0, block.end - block.start), t)}` }),
			] });
		}

		/** 主图卡标题行里的紧凑回合导航：进入回合时卡片和折线不再移动，
		 *  返回 / 前后切换留在用户当前视野的同一个位置。与下方
		 *  UsageTurnPage 共用同一组 block 回调，不另建一套状态。 */
		export function UsageTurnStageNav({ block, total, t, backLabel = null }) {
			return jsxs("span", { className: "dp_uvStageNav", children: [
				jsx(Btn, { variant: "ghost", size: "sm", onClick: block.onBack, children: backLabel ?? t("usageTurnBack") }),
				jsx("span", { className: "dp_uvStagePos", children: fill(t("usageTurnPosition"), { n: block.index, total }) }),
				jsx(Btn, { variant: "ghost", size: "sm", disabled: !Number.isFinite(block.prev), onClick: block.onPrev, children: t("usageTurnPrev") }),
				jsx(Btn, { variant: "ghost", size: "sm", disabled: !Number.isFinite(block.next), onClick: block.onNext, children: t("usageTurnNext") }),
			] });
		}

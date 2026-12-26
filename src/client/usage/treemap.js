import { useState, jsx, jsxs } from "../react.js";
import { fill } from "../i18n.js";
import { fmtTokens } from "../stores/format.js";
import { accentEntryOf, splitModelKey, usageTreemap } from "../../view.js";
import { clipText } from "./shared.js";
import { UsageFold } from "./turn-page.js";

/**
 * usage/treemap.js — 回合 / 家族 / 子会话矩形树图（纯移动）。
 *
 * UsageTreemap（面积 = tokens、颜色 = 主要模型；可点格子两类——回合块
 * 与家族会话块，交出被点格子的矩形供铺开过渡）、UsageRestFootnote
 * （「其他」脚注：前 12 之外的较小回合收进可展开普通列表）与
 * turnItemsOf（前 12 个真实回合的树图条目）。
 */

		/** 树图加载态的静态几何：确定性分块示意（无数据、无颜色语义），
		 *  外层沿用真实 .dp_uvTm 的宽度/比例/圆角，不复现数据相关布局。 */
		const TREEMAP_SKELETON_CELLS = Object.freeze([
			{ x: 0, y: 0, w: 0.38, h: 0.56 }, { x: 0.39, y: 0, w: 0.34, h: 0.34 },
			{ x: 0.74, y: 0, w: 0.26, h: 0.22 }, { x: 0.39, y: 0.35, w: 0.20, h: 0.27 },
			{ x: 0.60, y: 0.23, w: 0.16, h: 0.19 }, { x: 0, y: 0.57, w: 0.26, h: 0.43 },
			{ x: 0.27, y: 0.63, w: 0.18, h: 0.37 }, { x: 0.77, y: 0.23, w: 0.23, h: 0.41 },
		]);

		/** 回合/家族/子会话 矩形树图：面积 = tokens，颜色 = 主要模型。可点
		 *  的格子有两类——回合块（turnIndex，进该回合的单轮分析）与家族会
		 *  话块（sessionId，进「含子代理」第 2 层的该会话回合树图）；把被
		 *  点格子的矩形一起交出去，供铺开过渡用。skeleton 模式用真实
		 *  .dp_uvTm 容器 + 静态几何小块示意（aria-hidden、不可点）。 */
		export function UsageTreemap({ blocks, accentMap, t, activeKey = null, onSelect = null, skeleton = false }) {
			if (skeleton) {
				return jsx("div", { className: "dp_uvTm", "aria-hidden": "true", children: TREEMAP_SKELETON_CELLS.map((r, i) => jsx("div", {
					className: "dp_uvTmCell dp_uvSkTmCell",
					style: { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` },
				}, `sk${i}`)) });
			}
			if (blocks.length === 0) return null;
			const rects = usageTreemap(blocks);
			return jsx("div", { className: "dp_uvTm", children: rects.map((r) => {
				const parts = splitModelKey(r.topKey ?? "");
				const fill = accentEntryOf(accentMap, parts.provider, parts.model)?.fill ?? "var(--dsw-alias-border-l1)";
				const big = r.w * r.h >= 0.02;
				const clickable = typeof onSelect === "function" && (r.turnIndex !== undefined || r.sessionId !== undefined);
				return jsx("div", {
					className: `dp_uvTmCell${clickable ? " dp_uvTmCellClick" : ""}${activeKey === r.key ? " dp_uvTmCellOn" : ""}`,
					title: r.title, "aria-label": r.title,
					role: clickable ? "button" : undefined, tabIndex: clickable ? 0 : undefined,
					onClick: clickable ? (e) => onSelect(r, e.currentTarget.getBoundingClientRect()) : undefined,
					onKeyDown: clickable ? (e) => {
						if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(r, e.currentTarget.getBoundingClientRect()); }
					} : undefined,
					style: { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%`, background: fill },
					children: big ? [
						jsx("span", { className: "dp_uvTmHead", children: r.head ?? r.label }, "head"),
						r.sub ? jsx("span", { className: "dp_uvTmSub", children: r.sub }, "sub") : null,
					] : null,
				}, r.key);
			}) });
		}

		/** 「其他」脚注：树图只画前 12 个真实回合，剩下的较小回合收在这条
		 *  可展开的普通列表里（按 Token 降序），点行仍走同一条 selectTurn
		 *  路径进单轮分析。没有较小回合就不渲染。 */
		export function UsageRestFootnote({ rest, totalAll, names, onSelect, t }) {
			const [open, setOpen] = useState(false);
			if (!Array.isArray(rest) || rest.length === 0) return null;
			const restTotal = rest.reduce((s, b) => s + b.total, 0);
			const pct = totalAll > 0 ? Math.round((restTotal / totalAll) * 1000) / 10 : 0;
			const title = open ? fill(t("usageTurnRestAll"), { n: rest.length }) : fill(t("usageTurnRestN"), { n: rest.length, tokens: fmtTokens(restTotal), pct });
			return jsxs("div", { className: "dp_uvRest", children: [
				jsx(UsageFold, {
					title, open, onToggle: () => setOpen((v) => !v),
					children: jsx("div", { className: "dp_uvRestList", children: rest.map((b) => {
						const top = b.topKey === null || b.topKey === undefined ? null : splitModelKey(b.topKey);
						const model = top === null ? "—" : (names.labelOf(top.provider, top.model) || top.model);
						const rowPct = totalAll > 0 ? Math.round((b.total / totalAll) * 1000) / 10 : 0;
						const pick = () => onSelect({ turnIndex: b.index, key: `t${b.index}`, topKey: b.topKey }, null);
						return jsxs("div", {
							className: "dp_uvRestRow", role: "button", tabIndex: 0,
							"aria-label": `${fill(t("usageTurnN"), { n: b.index })} · ${fmtTokens(b.total)}`,
							onClick: (e) => onSelect({ turnIndex: b.index, key: `t${b.index}`, topKey: b.topKey }, e.currentTarget.getBoundingClientRect()),
							onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } },
							children: [
								jsx("span", { className: "dp_uvRestName", children: fill(t("usageTurnN"), { n: b.index }) }),
								jsx("span", { className: "dp_uvRestNum", children: fmtTokens(b.total) }),
								jsx("span", { className: "dp_uvRestNum", children: `${rowPct}%` }),
								jsx("span", { className: "dp_uvRestModel", title: model, children: model }),
								b.preview ? jsx("span", { className: "dp_uvRestPreview", title: b.preview, children: clipText(b.preview) }) : null,
							],
						}, `r${b.index}`);
					}) }),
				}),
			] });
		}

		/** 树图条目：前 12 个真实回合（turnIndex 保留，「最大块」名副其实）。 */
		export function turnItemsOf(sortedBlocks, totalAll, t) {
			return sortedBlocks.slice(0, 12).map((b) => {
				const pct = totalAll > 0 ? Math.round((b.total / totalAll) * 1000) / 10 : 0;
				const turnName = fill(t("usageTurnN"), { n: b.index });
				return {
					key: `t${b.index}`, turnIndex: b.index,
					head: `${turnName} · ${fmtTokens(b.total)} · ${pct}%`,
					sub: b.preview ? clipText(b.preview) : "",
					value: b.total,
					title: `${turnName} · ${fmtTokens(b.total)}${b.preview ? ` · ${b.preview}` : ""}`,
					topKey: b.topKey,
				};
			});
		}

import { useMemo, jsx, jsxs } from "../react.js";
import { fill } from "../i18n.js";
import { fmtTokens } from "../stores/format.js";
import { AUX_MODEL_KEY, accentEntryOf, costOf, modelAccentMap, modelKey, moneyCny } from "../../view.js";
		//#region model-bars — the per-model share bars

		/** Horizontal share bars for per-model token splits, each carrying its
		 *  priced cost (CNY) as a secondary value when rates cover it. `names`
		 *  (from {@link catalogNames}) resolves the display label: the model
		 *  config's name, provider-prefixed only for same-named collisions. */
		export function ModelBars({ models, modelColors, pricing = [], fx, costEnabled = false, monthly = [], names, legendSel = null, onLegendToggle, auxTip = null, bw = false, t }) {
			const rows = (Array.isArray(models) ? models : [])
				.filter((m) => (m.input || 0) + (m.output || 0) + (m.cacheRead || 0) + (m.cacheWrite || 0) > 0)
				.slice(0, 6);
			const accents = useMemo(() => modelAccentMap(rows, modelColors, { bw }), [rows, modelColors, bw]);
			const max = rows.reduce((m, r) => Math.max(m,
				(r.input || 0) + (r.cacheRead || 0) + (r.cacheWrite || 0) + (r.output || 0)), 0) || 1;
			// One costOf per row (≤6 rows) — cheap, and unpriced rows report
			// configured:false so they simply show no cost line.
			const costs = useMemo(() => rows.map((row) => costOf([row], pricing, fx, monthly)), [rows, pricing, fx, monthly]);
			// 标题由调用方渲染在卡外（与工作区排行/走势区同构），卡内只有
			// 条形列表——三种区块从此同构。
			return jsxs("div", { className: "dp_listBox", children: [
				rows.length === 0 && jsx("div", { className: "dp_ringSideRow", children: jsx("span", { children: t("cacheNa") }) }),
				rows.map((row, i) => {
					const total = (row.input || 0) + (row.cacheRead || 0) + (row.cacheWrite || 0) + (row.output || 0);
					const inSide = (row.input || 0) + (row.cacheRead || 0) + (row.cacheWrite || 0);
					const cost = costEnabled === true ? costs[i] : null;
					const label = row.model === "unknown" ? t("unknownModel")
					: row.model === AUX_MODEL_KEY ? t("auxModelName")
					: names.labelOf(row.provider ?? "", row.model);
					const toggleable = typeof onLegendToggle === "function" && row.key !== undefined;
					const dimmed = legendSel !== null && !legendSel.has(row.key ?? modelKey(row.provider ?? "", row.model));
					return jsxs("div", {
						className: `dp_barRow${toggleable ? " dp_barRowBtn" : ""}${dimmed ? " dp_barRowDim" : ""}`,
						onClick: toggleable ? () => onLegendToggle(row.key ?? modelKey(row.provider ?? "", row.model)) : undefined,
						role: toggleable ? "button" : undefined,
						title: row.model === AUX_MODEL_KEY && auxTip !== null ? auxTip : (toggleable ? t("legendFilterHint") : row.key ?? row.model),
						children: [
							jsx("span", { className: "dp_barRowName", children: label }),
							jsx("span", { className: "dp_barRowTrack", children: jsx("span", {
								className: `dp_barRowFill${accentEntryOf(accents, row.provider ?? "", row.model)?.custom === true ? " dp_accentCustom" : ""}`,
								style: { width: `${(total / max) * 100}%`, "--dp-accent-fill": accentEntryOf(accents, row.provider ?? "", row.model)?.fill },
							}) }),
							jsxs("span", {
								className: "dp_barRowVal",
								title: `${fill(t("inOf"), { n: fmtTokens(inSide) })} / ${fill(t("outOf"), { n: fmtTokens(row.output || 0) })}`,
								children: [
									fmtTokens(total),
									cost !== null && cost.configured === true
										? jsx("span", { className: "dp_barRowCost", children: moneyCny(cost.total ?? 0) })
										: null,
								],
							}),
						],
					}, row.key ?? row.model);
				}),
			] });
		}

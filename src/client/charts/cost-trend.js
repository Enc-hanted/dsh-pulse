import { useState, jsx, jsxs } from "../react.js";
import { fill } from "../i18n.js";
import { AUX_MODEL_KEY, bucketOf, isOffPeakDay, moneyCny, niceMax, splitModelKey } from "../../view.js";
import { accentOf, costPeriodRows } from "../stats-utils.js";
import { chartPrelude, tipOffset } from "./shared.js";
import { topSegments, useBarDrill } from "./drill-bar.js";
		//#region cost-trend — the cost trend panel (peak/off-peak vs per-model)

		/** Full-width cost trend panel: per-day cost bars split into peak /
		 *  off-peak billing contributions or per-model costs — the same drill
		 *  grammar as the usage trend (click a day and the bar sweeps out to
		 *  that day's composition; back via the button, an empty click, or
		 *  Escape). Weekend and holiday columns are shaded: under the official
		 *  weekday-only peak windows those days bill entirely off-peak. The
		 *  billed-actual figure from the official balance series rides in the
		 *  drill header when known. */
		export function CostTrendPanel({ costs, today, actualByDay, accentMap, byModel, names, bucket = "day", legendSel = null, onLegendToggle, auxTip = null, drilled = null, onDrillChange, children, t }) {
			const [hover, setHover] = useState(null);
			const rows = costPeriodRows(Array.isArray(costs) ? costs : [], bucket);
			// The shared drill skeleton (drill-bar.js); this panel owns no
			// inner focus level, so Escape always closes the drill itself and
			// the only transient is the column hover.
			const { drillIdx, enterDrill, exitDrill, seedStyle, outerRef } = useBarDrill({
				rows, drilled, onDrillChange, deps: [costs, byModel],
				isEmpty: (row) => (row.peak || 0) + (row.offpeak || 0) <= 0,
				onEnter: () => setHover(null),
				onExit: () => setHover(null),
			});
			const maxRaw = rows.reduce((m, b) => Math.max(m, (b.peak || 0) + (b.offpeak || 0)), 0);
			const max = niceMax(maxRaw);
			const total = rows.reduce((m, b) => m + (b.peak || 0) + (b.offpeak || 0), 0);
			const todayKey = bucketOf("day", today);
			const hovered = hover !== null && rows[hover] !== undefined ? rows[hover] : null;
			const actualMap = new Map((Array.isArray(actualByDay) ? actualByDay : [])
				.map((row) => [row?.key, Number.isFinite(row?.spend) ? row.spend : null]));
			const otherFill = "var(--dsw-alias-label-tertiary)";
			const peakFill = "var(--dsw-alias-state-business-primary)";
			const offFill = "color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,var(--dsw-alias-label-tertiary))";
			const segsFor = (row) => {
				if (!byModel) {
					return [
						{ key: "peak", tokens: row.peak || 0, fill: peakFill, cls: "dp_segModel" },
						{ key: "off", tokens: row.offpeak || 0, fill: offFill, cls: "dp_segModel" },
					];
				}
				const entries = row.byModel instanceof Map
					? [...row.byModel.values()]
						.map((bm) => ({ key: bm.model, bare: bm.model, provider: bm.provider, tokens: bm.cost }))
						.filter((seg) => seg.tokens > 0)
						.sort((a, b) => b.tokens - a.tokens)
					: [];
				return topSegments(entries, (provider, bare, fallback) => accentOf(accentMap, provider, bare, fallback));
			};
			const segLabel = (seg) => (!byModel
				? (seg.key === "peak" ? t("legendPeak") : t("legendOffpeak"))
				: (seg.key === "__other__" ? t("stackOther") : seg.key === AUX_MODEL_KEY ? t("auxModelName") : names.labelOf(seg.provider ?? "", seg.bare)));
			if (drillIdx !== null && rows[drillIdx] !== undefined) {
				const row = rows[drillIdx];
				const dayTotal = (row.peak || 0) + (row.offpeak || 0);
				const segs = segsFor(row);
				const actual = actualMap.get(row.key);
				// Same frame + stage heights as the usage drill (dp_chartOuter
				// with an 18px head + a 152px stage = the chart grid's 10px
				// margin + 168px), so switching views never shifts the layout.
				return jsxs("div", { children: [
					jsxs("div", { className: "dp_chartOuter", onClick: () => exitDrill(), children: [
						jsxs("div", { className: "dp_drillHead", children: [
							jsx("button", { type: "button", className: "dp_setLink", onClick: () => exitDrill(), children: `← ${t("backToDays")}` }),
							jsxs("span", { className: "dp_drillTotal", children: [
								jsx("b", { children: (() => {
									const start = row.start ?? row.key;
									const end = row.end ?? row.key;
									if (start !== end) return `${start} ~ ${end}`;
									return row.key === todayKey ? `${row.key} · ${t("today")}` : row.key;
								})() }),
								jsx("span", { children: moneyCny(dayTotal) }),
								actual !== null && actual !== undefined && jsx("span", { children: fill(t("actualTip"), { v: moneyCny(actual) }) }),
							] }),
						] }),
						jsx("div", { className: "dp_drillStage", children: jsx("div", { className: "dp_drillBar", style: seedStyle, children: segs.map((seg) => {
							const pct = dayTotal > 0 ? (seg.tokens / dayTotal) * 100 : 0;
							return jsx("div", {
								className: "dp_drillSeg",
								style: { width: `${pct}%`, background: seg.fill },
								children: pct >= 14 ? `${Math.round(pct)}%` : null,
							}, seg.key);
						}) }) }),
					] }),
					jsxs("div", { className: "dp_legend", children: segs.map((seg) => jsxs("span", { children: [
						jsx("i", { className: "dp_legendDot", style: { background: seg.fill } }),
						segLabel(seg),
						jsx("span", { className: "dp_legendVal", children: moneyCny(seg.tokens) }),
					] }, seg.key)) }),
				] });
			}
			const windowCostByModel = new Map();
			rows.forEach((row) => {
				if (row.byModel instanceof Map) row.byModel.forEach((bm, key) => {
					windowCostByModel.set(key, (windowCostByModel.get(key) ?? 0) + bm.cost);
				});
			});
			const modelLegend = [...windowCostByModel.entries()]
				.map(([mid, cost]) => {
					const split = splitModelKey(mid);
					return { key: mid, label: mid === AUX_MODEL_KEY ? t("auxModelName") : names.labelOf(split.provider, split.model), fill: accentOf(accentMap, split.provider, split.model, otherFill), cost };
				})
				.sort((a, b) => b.cost - a.cost)
				.slice(0, 4);
			const multiLegend = byModel
				? modelLegend.map((row) => jsxs("span", {
					className: typeof onLegendToggle === "function" ? `dp_legendBtn${legendSel !== null && !legendSel.has(row.key) ? " dp_legendDim" : ""}` : undefined,
					onClick: typeof onLegendToggle === "function" ? () => onLegendToggle(row.key) : undefined,
					role: typeof onLegendToggle === "function" ? "button" : undefined,
					title: row.key === AUX_MODEL_KEY && auxTip !== null ? auxTip : (typeof onLegendToggle === "function" ? t("legendFilterHint") : undefined),
					children: [
						jsx("i", { className: "dp_legendDot", style: { background: row.fill } }),
						row.label,
						jsx("span", { className: "dp_legendVal", children: moneyCny(row.cost) }),
					],
				}, row.label))
				: [
					jsxs("span", { children: [jsx("i", { className: "dp_legendDot", style: { background: peakFill } }), t("legendPeak")] }),
					jsxs("span", { children: [jsx("i", { className: "dp_legendDot", style: { background: offFill } }), t("legendOffpeak")] }),
				];
			return jsxs("div", { children: [
				jsx("div", { ref: outerRef, className: "dp_chartOuter", children: jsxs("div", { className: "dp_chartGrid", children: [
					...chartPrelude([
					jsx("span", { key: "l0", className: "dp_gridlabel dp_g0", children: moneyCny(max) }),
					jsx("span", { key: "l50", className: "dp_gridlabel dp_g50", children: moneyCny(max / 2) }),
					], total === 0, t),
					rows.map((row, i) => {
						const sum = (row.peak || 0) + (row.offpeak || 0);
						const height = sum > 0 ? (sum / max) * 100 : 0;
						const stack = segsFor(row).sort((a, b) => a.tokens - b.tokens);
						// Day rows highlight by key; week/month periods by range.
						const coversToday = row.start !== undefined
							? row.start <= today && today <= row.end
							: row.key === todayKey;
						return jsx("div", {
							className: `dp_col${bucket === "day" && isOffPeakDay(row.key) ? " dp_colOff" : ""}${sum === 0 ? " dp_colZero" : ""}`,
							onMouseEnter: () => setHover(i),
							onMouseLeave: () => setHover(null),
							onClick: (e) => enterDrill(i, e),
							children: [
								jsx("div", { key: "hit", className: "dp_colHit" }),
								sum === 0 ? jsx("div", { key: "zero", className: "dp_barZero" }) : null,
								jsxs("div", {
									key: "bar",
									className: `dp_bar${coversToday ? " dp_barToday" : ""}${sum > 0 ? " dp_barNonzero" : ""}`,
									style: { height: `${height}%` },
									children: stack.map((seg) => jsx("div", {
										className: seg.cls,
										style: { height: `${sum > 0 ? (seg.tokens / sum) * 100 : 0}%`, background: seg.fill },
									}, seg.key)),
								}),
							],
						}, row.key);
					}),
					hovered !== null && hover !== null && jsx("div", {
						key: "tip",
						className: "dp_tipAnchor",
						style: { left: `${((hover + 0.5) / rows.length) * 100}%` },
						children: jsx("div", {
							className: "dp_tip",
							style: tipOffset(hover, rows.length),
							children: jsxs("div", { className: "dp_tipStack", children: [
								jsx("b", { children: hovered.key === todayKey ? `${hovered.key} ${t("today")}` : hovered.key }),
								jsx("span", { children: fill(t("costTipPeak"), { v: moneyCny(hovered.peak || 0) }) }),
								jsx("span", { children: fill(t("costTipOff"), { v: moneyCny(hovered.offpeak || 0) }) }),
								jsx("span", { children: fill(t("costTipTotal"), { v: moneyCny((hovered.peak || 0) + (hovered.offpeak || 0)) }) }),
							] }),
						}),
					}),
				] }) }),
				children ?? null,
				jsxs("div", { className: "dp_legend", children: multiLegend }),
			] });
		}

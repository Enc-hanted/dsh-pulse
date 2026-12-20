import { useState, jsx, jsxs } from "../react.js";
import { fill } from "../i18n.js";
import { fmtTokens } from "../stores/format.js";
import { moneyCny, niceMax } from "../../view.js";
import { chartPrelude, tipOffset } from "./shared.js";
		//#region hourly — the intraday token line and the single-day cost bars

		/** Intraday line chart for the "today" view: one SVG polyline per token
		 *  class (uncached input / cache read / output) over 24 hours. */
		export function HourlyChart({ hours, t }) {
			const [hover, setHover] = useState(null);
			const rows = Array.isArray(hours) ? hours : [];
			const sumOf = (h) => (h.input || 0) + (h.cacheRead || 0) + (h.cacheWrite || 0) + (h.output || 0);
			const total = rows.reduce((m, h) => m + sumOf(h), 0);
			// Dual axes: cache reads own the left axis; uncached input and
			// output share the right axis, so 95%+ hit rates no longer squash
			// the two small series into the floor.
			const cacheMaxRaw = rows.reduce((m, h) => Math.max(m, h.cacheRead || 0), 0);
			const rightMaxRaw = rows.reduce((m, h) => Math.max(m, (h.input || 0) + (h.cacheWrite || 0), h.output || 0), 0);
			const cacheMax = niceMax(cacheMaxRaw);
			const rightMax = niceMax(rightMaxRaw);
			const px = (i) => ((i + 0.5) / 24) * 100;
			const pyCache = (v) => 100 - (v / cacheMax) * 100;
			const pyRight = (v) => 100 - (v / rightMax) * 100;
			const lineCache = rows.map((h, i) => `${px(i)},${pyCache(h.cacheRead || 0)}`).join(" ");
			const lineIn = rows.map((h, i) => `${px(i)},${pyRight((h.input || 0) + (h.cacheWrite || 0))}`).join(" ");
			const lineOut = rows.map((h, i) => `${px(i)},${pyRight(h.output || 0)}`).join(" ");
			const hovered = hover !== null && rows[hover] !== undefined ? rows[hover] : null;
			return jsxs("div", { className: "dp_hourWrap", children: [
				jsx("div", { className: "dp_chartOuter", children: jsxs("div", { className: "dp_hourGrid", children: [
					...chartPrelude([
					cacheMaxRaw > 0 && jsx("span", { key: "cl0", className: "dp_gridlabel dp_gridlabelAxisL dp_g0", children: fmtTokens(cacheMax) }),
					cacheMaxRaw > 0 && jsx("span", { key: "cl50", className: "dp_gridlabel dp_gridlabelAxisL dp_g50", children: fmtTokens(cacheMax / 2) }),
					rightMaxRaw > 0 && jsx("span", { key: "rl0", className: "dp_gridlabel dp_g0", children: fmtTokens(rightMax) }),
					rightMaxRaw > 0 && jsx("span", { key: "rl50", className: "dp_gridlabel dp_g50", children: fmtTokens(rightMax / 2) }),
					], total === 0, t),
					jsx("svg", {
						key: "plot",
						className: "dp_hourSvg",
						viewBox: "0 0 100 100",
						preserveAspectRatio: "none",
						"aria-hidden": "true",
						children: [
							jsx("polyline", { key: "in", className: "dp_hourLine dp_hourLineIn", points: lineIn }),
							jsx("polyline", { key: "cache", className: "dp_hourLine dp_hourLineCache", points: lineCache }),
							jsx("polyline", { key: "out", className: "dp_hourLine dp_hourLineOut", points: lineOut }),
						],
					}),
					rows.map((h, i) => jsx("div", {
						key: h.key,
						className: "dp_hourHover",
						style: { left: `${(i / 24) * 100}%`, width: `${100 / 24}%` },
						onMouseEnter: () => setHover(i),
						onMouseLeave: () => setHover(null),
					})),
					hovered !== null && jsx("div", {
						key: "cursor",
						className: "dp_hourCursor",
						style: { left: `${px(hover)}%` },
					}),
					hovered !== null && jsx("div", {
						key: "tip",
						className: "dp_tipAnchor",
						style: { left: `${px(hover)}%` },
						children: jsx("div", {
							className: "dp_tip",
							style: tipOffset(hover, 24, 4),
							children: jsxs("div", { className: "dp_tipStack", children: [
								jsx("b", { children: `${hovered.key}:00` }),
								jsx("span", { children: fill(t("tipIn"), { n: fmtTokens((hovered.input || 0) + (hovered.cacheWrite || 0)) }) }),
								jsx("span", { children: fill(t("tipCache"), { n: fmtTokens(hovered.cacheRead || 0) }) }),
								jsx("span", { children: fill(t("tipOut"), { n: fmtTokens(hovered.output || 0) }) }),
							] }),
						}),
					}),
				] }) }),
				jsxs("div", { className: "dp_hourXlabels", children: ["00", "06", "12", "18", "23"].map((label) => jsx("span", { key: label, children: label })) }),
				jsxs("div", { className: "dp_legend", children: [
					jsxs("span", { children: [jsx("i", { key: "d", className: "dp_legendDot dp_legendIn" }), t("legendInput")] }),
					jsxs("span", { children: [jsx("i", { key: "d", className: "dp_legendDot dp_legendCache" }), t("legendCache")] }),
					jsxs("span", { children: [jsx("i", { key: "d", className: "dp_legendDot dp_legendOut" }), t("legendOutput")] }),
					jsx("span", { className: "dp_axisNote", children: t("axisNote") }),
				] }),
			] });
		}

		/** Single-day hourly cost, the official-console shape: 24 bars over
		 *  one ¥ axis, each hour colored by its own billing tier (peak hours
		 *  in the business fill, off-peak in the muted mix), hover reading
		 *  峰/谷/合计. Aux estimates have no hour of their own — the caller
		 *  footnotes them below the chart. */
		export function HourlyCostChart({ hours, t }) {
			const [hover, setHover] = useState(null);
			const rows = Array.isArray(hours) ? hours : [];
			const maxRaw = rows.reduce((m, h) => Math.max(m, h.cost || 0), 0);
			const max = niceMax(maxRaw);
			const peakTotal = rows.reduce((s, h) => s + (h.peak || 0), 0);
			const offTotal = rows.reduce((s, h) => s + (h.offpeak || 0), 0);
			const total = peakTotal + offTotal;
			const hovered = hover !== null && rows[hover] !== undefined ? rows[hover] : null;
			const peakFill = "var(--dsw-alias-state-business-primary)";
			const offFill = "color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,var(--dsw-alias-label-tertiary))";
			return jsxs("div", { children: [
				jsx("div", { className: "dp_chartOuter", children: jsxs("div", { className: "dp_chartGrid", children: [
					...chartPrelude([
					maxRaw > 0 && jsx("span", { key: "l0", className: "dp_gridlabel dp_g0", children: moneyCny(max) }),
					maxRaw > 0 && jsx("span", { key: "l50", className: "dp_gridlabel dp_g50", children: moneyCny(max / 2) }),
					], total === 0, t),
					rows.map((h, i) => {
						const cost = h.cost || 0;
						const height = cost > 0 ? (cost / max) * 100 : 0;
						return jsxs("div", {
							className: `dp_col${cost === 0 ? " dp_colZero" : ""}`,
							onMouseEnter: () => setHover(i),
							onMouseLeave: () => setHover(null),
							children: [
								jsx("div", { key: "hit", className: "dp_colHit" }),
								cost === 0 && jsx("div", { key: "zero", className: "dp_barZero" }),
								cost > 0 && jsx("div", {
									key: "bar",
									className: "dp_bar dp_barNonzero",
									style: { height: `${height}%`, background: (h.peak || 0) > 0 ? peakFill : offFill },
								}),
							],
						}, h.key);
					}),
					hovered !== null && hover !== null && jsx("div", {
						key: "tip",
						className: "dp_tipAnchor",
						style: { left: `${((hover + 0.5) / Math.max(rows.length, 1)) * 100}%` },
						children: jsx("div", {
							className: "dp_tip",
							style: tipOffset(hover, rows.length),
							children: jsxs("div", { className: "dp_tipStack", children: [
								jsx("b", { children: `${hovered.key}:00` }),
								jsx("span", { children: fill(t("costTipPeak"), { v: moneyCny(hovered.peak || 0) }) }),
								jsx("span", { children: fill(t("costTipOff"), { v: moneyCny(hovered.offpeak || 0) }) }),
								jsx("span", { children: fill(t("costTipTotal"), { v: moneyCny((hovered.peak || 0) + (hovered.offpeak || 0)) }) }),
							] }),
						}),
					}),
				] }) }),
				jsxs("div", { className: "dp_hourXlabels", children: ["00", "06", "12", "18", "23"].map((label) => jsx("span", { key: label, children: label })) }),
				jsxs("div", { className: "dp_legend", children: [
					jsxs("span", { children: [jsx("i", { className: "dp_legendDot", style: { background: peakFill } }), t("legendPeak"), jsx("span", { className: "dp_legendVal", children: moneyCny(peakTotal) })] }),
					jsxs("span", { children: [jsx("i", { className: "dp_legendDot", style: { background: offFill } }), t("legendOffpeak"), jsx("span", { className: "dp_legendVal", children: moneyCny(offTotal) })] }),
				] }),
			] });
		}

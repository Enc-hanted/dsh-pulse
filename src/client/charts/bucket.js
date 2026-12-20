import { useState, useRef, jsx, jsxs } from "../react.js";
import { fill } from "../i18n.js";
import { fmtTokens } from "../stores/format.js";
import { AUX_MODEL_KEY, bucketDaySum, bucketLabel, bucketOf, dayAuxTokens, niceMax, splitModelKey } from "../../view.js";
import { accentOf } from "../stats-utils.js";
import { chartPrelude, tipOffset } from "./shared.js";
import { topSegments, useBarDrill } from "./drill-bar.js";
		//#region bucket — the daily token trend chart and its X-axis labels

		/** Stacked bucket bar chart built from divs - responsive without
		 *  measurement. The stack dimension switches between token types and
		 *  per-model accent colors (v0.5). Clicking a column drills into that
		 *  day: the multi-day grid yields to a full-width horizontal bar that
		 *  sweeps out of the clicked column, segments show each model's share,
		 *  and hovering a segment unfolds a second bar with that model's
		 *  input / cache-hit / output split. Back via the button, a click on
		 *  the empty surroundings, or Escape. */
		export function BucketChart({ buckets, granularity, today, modelBuckets, accentMap, byModel, names, legendRows, legendSel = null, onLegendToggle, hourlyFrom = null, onDrillHourly = null, drilled = null, onDrillChange, children, t }) {
			const [hover, setHover] = useState(null);
			const [hoverSeg, setHoverSeg] = useState(null);
			const [pinnedSeg, setPinnedSeg] = useState(null);
			const drillOuterRef = useRef(null);
			const rows = Array.isArray(buckets) ? buckets : [];
			const matrices = Array.isArray(modelBuckets) ? modelBuckets : [];
			// The shared drill skeleton (drill-bar.js); this panel's own
			// transient state is the pinned model split + segment hover, the
			// column hover rides enterDrill only.
			const clearSegs = () => { setHoverSeg(null); setPinnedSeg(null); };
			const { drillIdx, enterDrill, exitDrill, seedStyle, outerRef } = useBarDrill({
				rows, drilled, onDrillChange, deps: [buckets, byModel],
				isEmpty: (_, i) => daySumOf(i) <= 0,
				onEnter: () => { setHover(null); setHoverSeg(null); },
				onExit: clearSegs,
				onReset: clearSegs,
				escapeDeeper: () => {
					if (pinnedSeg === null) return false;
					setPinnedSeg(null);
					return true;
				},
			});
			/** Aux-aware day sums (view.js): model mode adds the estimate
			 *  segment back into heights, the drill gate and the empty state;
			 *  type mode stays real-only. */
			const auxTokensOf = (i) => dayAuxTokens(matrices[i]);
			const daySumOf = (i) => bucketDaySum(rows[i], matrices[i], { byModel });
			const max = niceMax(rows.reduce((m, _, i) => Math.max(m, daySumOf(i)), 0));
			const total = rows.reduce((m, _, i) => m + daySumOf(i), 0);
			const todayKey = bucketOf(granularity, today);
			const hovered = hover !== null && rows[hover] !== undefined ? rows[hover] : null;
			const otherFill = "var(--dsw-alias-label-tertiary)";
			/** One column's stack: token-type rows (the default) or that day's
			 *  per-model rows heavy-first — top-4 named plus an 其他 remainder,
			 *  every fill from the shared accent map so colors agree with the
			 *  模型分布 card. Model rows carry their raw four-field tokens
			 *  (`tk`) for the drill's hover split. */
			const segsFor = (i, bucket) => {
				const inSide = (bucket.input || 0) + (bucket.cacheWrite || 0);
				const cacheRead = bucket.cacheRead || 0;
				const out = bucket.output || 0;
				if (!byModel) {
					return [
						{ key: "out", tokens: out, cls: "dp_segOut" },
						{ key: "cache", tokens: cacheRead, cls: "dp_segCache" },
						{ key: "in", tokens: inSide, cls: "dp_segIn" },
					];
				}
				const matrix = matrices[i];
				const entries = matrix instanceof Map
					? [...matrix.entries()]
						.map(([mid, tk]) => ({
							key: mid,
							bare: mid === "" ? "" : String(splitModelKey(mid).model ?? mid),
							provider: mid === "" ? "" : String(splitModelKey(mid).provider ?? ""),
							tokens: (tk?.input || 0) + (tk?.output || 0) + (tk?.cacheRead || 0) + (tk?.cacheWrite || 0),
							tk: tk ?? {},
						}))
						.filter((seg) => seg.tokens > 0)
						.sort((a, b) => b.tokens - a.tokens)
					: [];
				return topSegments(entries, (provider, bare, fallback) => accentOf(accentMap, provider, bare, fallback));
			};
			if (drillIdx !== null && rows[drillIdx] !== undefined) {
				const bucket = rows[drillIdx];
				const dayTotal = daySumOf(drillIdx);
				const segs = segsFor(drillIdx, bucket);
				const dateLabel = bucket.key === todayKey ? `${bucket.key} · ${t("today")}` : bucket.key;
				// Hover previews a model's split; a click pins it so the reading
				// survives the cursor leaving the segment.
				const focusSeg = hoverSeg ?? pinnedSeg;
				const subSeg = focusSeg !== null ? segs.find((seg) => seg.key === focusSeg) ?? null : null;
				const subTk = subSeg?.tk ?? null;
				const subIn = (subTk?.input || 0) + (subTk?.cacheWrite || 0);
				const subCache = subTk?.cacheRead || 0;
				const subOut = subTk?.output || 0;
				const subSum = subIn + subCache + subOut;
				// Percentages that round to zero are the story here (54M cache
				// reads against 200k output is a real 0.4%), so small shares
				// keep a decimal and near-zero ones say "<0.1%" instead of
				// collapsing to a lying 0%.
				const fmtPct = (v) => {
					if (subSum <= 0 || v <= 0) return "0%";
					const p = (v / subSum) * 100;
					return p >= 10 ? `${Math.round(p)}%` : p >= 0.1 ? `${p.toFixed(1)}%` : "<0.1%";
				};
				const subLabel = subSeg === null ? ""
					: subSeg.key === "__other__" || subSeg.bare === "" ? t("stackOther")
					: subSeg.key === AUX_MODEL_KEY ? t("auxModelName")
					: names.labelOf(subSeg.provider ?? "", subSeg.bare);
				// Second drill level: the pinned model's token-type split, shown
				// as ANOTHER full-width bar (horizontal, same grammar as level
				// 1 — never a vertical stack). Semantic colors follow the type
				// legend, not the model accent, so both levels read alike.
				const level2 = byModel && pinnedSeg !== null ? segs.find((s) => s.key === pinnedSeg) ?? null : null;
				const level2Tk = level2 === null ? null : (level2.tk ?? null);
				const l2Parts = level2 === null ? [] : [
					{ key: "in", label: t("legendInput"), v: (level2Tk?.input || 0) + (level2Tk?.cacheWrite || 0), fill: "var(--dsw-alias-state-business-primary)" },
					{ key: "cache", label: t("legendCache"), v: level2Tk?.cacheRead || 0, fill: "color-mix(in srgb,var(--dsw-alias-state-business-primary) 60%,var(--dsw-alias-state-business-tertiary))" },
					{ key: "out", label: t("legendOutput"), v: level2Tk?.output || 0, fill: "var(--dsw-alias-state-success-primary)" },
				];
				const l2Sum = l2Parts.reduce((s, p) => s + p.v, 0);
				// Same frame as the day chart (dp_chartOuter) so the swap is
				// seamless: head row + a stage whose inner height matches the
				// chart grid exactly; the legend sits below the frame in both
				// modes. Clicks on the frame's empty space unwind one level:
				// model split first, then back to the day chart.
				return jsxs("div", { children: [
					jsxs("div", { ref: drillOuterRef, className: "dp_chartOuter", onClick: () => { if (pinnedSeg !== null) setPinnedSeg(null); else exitDrill(); }, children: [
						jsxs("div", { className: "dp_drillHead", children: [
							/** 返回按钮随层级变化：模型占比层 → 返回上一层；当日
							 *  模型层 → 返回多日视图（与点图内空白同语义）。 */
							jsx("button", {
								type: "button", className: "dp_setLink",
								onClick: () => { if (pinnedSeg !== null) setPinnedSeg(null); else exitDrill(); },
								children: pinnedSeg !== null ? `← ${t("back")}` : `← ${t("backToDays")}`,
							}),
							jsxs("span", { className: "dp_drillTotal", title: auxTokensOf(drillIdx) > 0 ? `${t("auxModelName")} ${fmtTokens(auxTokensOf(drillIdx))}` : undefined, children: [
								jsx("b", { children: dateLabel }),
								jsx("span", { children: fmtTokens(dayTotal) }),
								jsx("span", { children: fill(t("tipSessions"), { n: bucket.sessions || 0 }) }),
								typeof onDrillHourly === "function" && (hourlyFrom === null || bucket.key >= hourlyFrom) && jsx("button", {
									type: "button", className: "dp_setLink",
									onClick: (e) => { e.stopPropagation(); onDrillHourly(bucket.key); },
									children: t("drillByHour"),
								}),
							] }),
							// The focused model's split rides in the head so even a
							// 0.3% share stays readable (its segment is too thin
							// for inline text).
							byModel && subSeg !== null && jsx("div", { className: "dp_drillSubNote dp_drillCap", children: `${subLabel} · ${t("legendInput")} ${fmtPct(subIn)} (${fmtTokens(subIn)}) · ${t("legendCache")} ${fmtPct(subCache)} (${fmtTokens(subCache)}) · ${t("legendOutput")} ${fmtPct(subOut)} (${fmtTokens(subOut)})` }),
						] }),
						jsxs("div", { className: "dp_drillStage", children:
						jsx("div", { className: "dp_drillBar", style: seedStyle, children: level2 !== null
								? l2Parts.map((p) => {
									const pct = l2Sum > 0 ? (p.v / l2Sum) * 100 : 0;
									return jsx("div", {
										className: "dp_drillSeg",
										style: { width: `${pct}%`, background: p.fill },
										onClick: (e) => e.stopPropagation(),
										children: pct >= 14 ? `${Math.round(pct)}%` : null,
									}, p.key);
								})
								: segs.map((seg) => {
									const pct = dayTotal > 0 ? (seg.tokens / dayTotal) * 100 : 0;
									return jsx("div", {
										className: seg.cls === "dp_segModel" ? "dp_drillSeg" : `dp_drillSeg ${seg.cls}`,
										style: { width: `${pct}%`, ...(seg.fill !== undefined ? { background: seg.fill } : {}) },
										onMouseEnter: () => byModel && setHoverSeg(seg.key),
										onMouseLeave: () => setHoverSeg(null),
										onClick: (e) => {
											// Clicking a model drills into it: the full-width
											// bar re-fills with that model's token split,
											// sweeping out from the clicked segment's span.
											e.stopPropagation();
											if (pinnedSeg === seg.key) { setPinnedSeg(null); return; }
											const rect = e.currentTarget.getBoundingClientRect();
											const outerRect = drillOuterRef.current?.getBoundingClientRect();
											const outerW = outerRect?.width || 0;
											setSeed(outerW > 0 ? { x: rect.left - outerRect.left, scale: Math.max(0.02, rect.width / outerW) } : null);
											setPinnedSeg(seg.key);
										},
										children: pct >= 14 ? `${Math.round(pct)}%` : null,
									}, seg.key);
								})
							}),
						}),
					] }),
					jsxs("div", { className: "dp_legend", children: level2 !== null
						? l2Parts.map((p) => jsxs("span", { children: [
							jsx("i", { className: "dp_legendDot", style: { background: p.fill } }),
							p.label,
							jsx("span", { className: "dp_legendVal", children: fmtTokens(p.v) }),
						] }, p.key))
						: segs.map((seg) => jsxs("span", { children: [
							jsx("i", { className: "dp_legendDot", style: { background: seg.fill ?? otherFill } }),
							seg.key === "__other__" || seg.bare === "" ? t("stackOther") : seg.key === AUX_MODEL_KEY ? t("auxModelName") : names.labelOf(seg.provider ?? "", seg.bare),
							jsx("span", { className: "dp_legendVal", children: fmtTokens(seg.tokens) }),
						] }, seg.key)) }),
				] });
			}
			const multiLegend = byModel
				? (Array.isArray(legendRows) ? legendRows : []).map((row) => jsxs("span", {
					className: typeof onLegendToggle === "function" && row.key !== undefined ? `dp_legendBtn${legendSel !== null && !legendSel.has(row.key) ? " dp_legendDim" : ""}` : undefined,
					onClick: typeof onLegendToggle === "function" && row.key !== undefined ? () => onLegendToggle(row.key) : undefined,
					role: typeof onLegendToggle === "function" && row.key !== undefined ? "button" : undefined,
					title: row.title !== undefined && row.title !== null ? row.title : (typeof onLegendToggle === "function" && row.key !== undefined ? t("legendFilterHint") : undefined),
					children: [
						jsx("i", { className: "dp_legendDot", style: row.fill !== undefined ? { background: row.fill } : undefined }),
						row.label,
					],
				}, row.label))
				: [
					jsxs("span", { children: [jsx("i", { className: "dp_legendDot dp_legendIn" }), t("legendInput")] }),
					jsxs("span", { children: [jsx("i", { className: "dp_legendDot dp_legendCache" }), t("legendCache")] }),
					jsxs("span", { children: [jsx("i", { className: "dp_legendDot dp_legendOut" }), t("legendOutput")] }),
				];
			return jsxs("div", { children: [
				jsx("div", { ref: outerRef, className: "dp_chartOuter", children: jsxs("div", { className: "dp_chartGrid", children: [
					...chartPrelude([
					jsx("span", { key: "l0", className: "dp_gridlabel dp_g0", children: fmtTokens(max) }),
					jsx("span", { key: "l50", className: "dp_gridlabel dp_g50", children: fmtTokens(max / 2) }),
					], total === 0, t),
					rows.map((bucket, i) => {
					const inSide = (bucket.input || 0) + (bucket.cacheWrite || 0);
					const cacheRead = bucket.cacheRead || 0;
					const out = bucket.output || 0;
					const sum = daySumOf(i);
						const isToday = bucket.key === todayKey;
						const height = sum > 0 ? (sum / max) * 100 : 0;
						const stack = segsFor(i, bucket).sort((a, b) => a.tokens - b.tokens);
						return jsx("div", {
							className: `dp_col${sum === 0 ? " dp_colZero" : ""}`,
							onMouseEnter: () => setHover(i),
							onMouseLeave: () => setHover(null),
							onClick: (e) => enterDrill(i, e),
							children: [
								jsx("div", { key: "hit", className: "dp_colHit" }),
								sum === 0 ? jsx("div", { key: "zero", className: "dp_barZero" }) : null,
								jsxs("div", {
									key: "bar",
									className: `dp_bar${isToday ? " dp_barToday" : ""}${sum > 0 ? " dp_barNonzero" : ""}`,
									style: { height: `${height}%` },
									children: stack.map((seg) => jsx("div", {
										className: seg.cls,
										style: { height: `${sum > 0 ? (seg.tokens / sum) * 100 : 0}%`, ...(seg.fill !== undefined ? { background: seg.fill } : {}) },
									}, seg.key)),
								}),
							],
						}, bucket.key ?? i);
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
								jsx("span", { children: fill(t("tipIn"), { n: fmtTokens((hovered.input || 0) + (hovered.cacheWrite || 0)) }) }),
								jsx("span", { children: fill(t("tipCache"), { n: fmtTokens(hovered.cacheRead || 0) }) }),
								jsx("span", { children: fill(t("tipOut"), { n: fmtTokens(hovered.output || 0) }) }),
								byModel && auxTokensOf(hover) > 0 && jsx("span", { children: fill(t("tipAux"), { n: fmtTokens(auxTokensOf(hover)) }) }),
								jsx("span", { children: fill(t("tipSessions"), { n: hovered.sessions || 0 }) }),
							] }),
						}),
					}),
				] }) }),
				children ?? null,
				jsxs("div", { className: "dp_legend", children: multiLegend }),
			] });
		}

		/** X-axis labels under the bucket chart. Ticks run on a fixed cadence
		 *  anchored at the LAST day (today in live windows): the rhythm stays
		 *  even and the newest day is always labeled. The old peak/today
		 *  extra anchors piled irregular ticks onto the tail. */
		export function BucketXLabels({ buckets, granularity, today, t }) {
			const rows = Array.isArray(buckets) ? buckets : [];
			const labelStep = rows.length <= 12 ? 1 : Math.max(1, Math.ceil(rows.length / 6));
			const todayKey = bucketOf(granularity, today);
			return jsx("div", { className: "dp_xlabels", children: rows.map((bucket, i) => jsx("span", {
				className: `dp_xlabel${bucket.key === todayKey ? " dp_xlabelToday" : ""}`,
				children: (rows.length - 1 - i) % labelStep === 0 ? bucketLabel(bucket.key) : "",
			}, bucket.key ?? i)) });
		}

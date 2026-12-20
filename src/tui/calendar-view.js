/**
 * TUI face — calendar views (month grid + year heatmap): the pure layout
 * budget (`layoutBudget`) and the whole calendar renderer
 * (`renderCalendar`), both exported for test/tui-test.mjs through
 * src/tui.js (and re-exported from src/tui/scene.js). Pure rendering over
 * the precomputed `cal` slice — no store access, no I/O.
 */

import {
	dayStart, daysInMonth, monthLabelOfWeek, monthOf, shiftDay, weekdayOf,
	yearWindow, WEEKDAYS, YEAR_WEEKS,
} from "./data.js";
import {
	barString, compactTokensTight, fitDisplay, fmtTokens, heatLevel, hexMix,
	modelLayout, money, padDisplayStart, sparkTrend, weeklyBars, wrapDisplay,
	yearTiles,
} from "./draw.js";

/** Whole days from `a` to `b` (`b - a`). */
function dayDiff(a, b) {
	return Math.round((dayStart(b) - dayStart(a)) / 86400000);
}

/** Year grid width: 3-col weekday gutter + 53 one-char week tiles. The
 *  GitHub-density grid needs this many columns to show the whole year at
 *  once — shared by the layout math and the paging hints. */
const YEAR_GRID_COLS = 3 + YEAR_WEEKS;
export { YEAR_GRID_COLS };

/**
 * The calendar's full layout budget, ONE pure function: the horizontal split
 * (the 56-column year grid vs the inspector), the vertical model-row budget,
 * and the month grid's offset/total — previously computed twice, once in the
 * budget block and again inside each grid branch. Exported through src/tui.js
 * for test/tui-test.mjs.
 */
export function layoutBudget({ contentW, termRows, cal, month, monthMode }) {
	const rightMin = 46;
	const leftW = monthMode
		? 44
		: Math.min(contentW, Math.min(YEAR_GRID_COLS, Math.floor(contentW * 0.6)));
	const twoCol = contentW >= 92 && contentW - leftW >= rightMin;
	const rightW = twoCol ? Math.max(rightMin, contentW - leftW - 3) : contentW;
	const gridBudget = twoCol ? leftW : contentW;
	const fitWeeks = monthMode
		? 0
		: Math.max(8, Math.min(YEAR_WEEKS, gridBudget - 3));

	/* ---- P0: vertical budget — model rows and extras shrink with the
	 * terminal so header and footer always stay on screen. */
	const avail = Math.max(8, termRows - 6); // chrome: header + divider + blank + hint + slack
	const notesN = (cal.unpriced.length > 0 ? 1 : 0) + (cal.windowCost.estimated ? 1 : 0);
	const offset = monthMode ? weekdayOf(`${month}-01`) : 0;
	const total = monthMode ? daysInMonth(month) : 0;
	const weekCount = monthMode ? Math.ceil((offset + total) / 7) : 7;
	const leftH = monthMode ? weekCount + 8 : 15; // grid + inspector + chips + legend + range hint
	const fixedRight = 12 + notesN; // trend(2-5) + tier(1) + 模型标题(1) + footer(1) + gaps(4)
	let dropTrend = false, dropTier = false;
	let modelN;
	if (twoCol) {
		modelN = Math.min(8, Math.max(2, avail - fixedRight));
	} else {
		modelN = Math.min(6, Math.max(1, avail - leftH - 1 - fixedRight));
		if (modelN <= 1) {
			dropTrend = true;
			dropTier = true;
			modelN = Math.min(6, Math.max(1, avail - leftH - 1 - (fixedRight - 4)));
		}
	}
	return { twoCol, leftW, rightW, gridBudget, fitWeeks, weekCount, offset, total, modelN, dropTrend, dropTier };
}

/**
 * Render the day/year calendar view. Exported for the wide-terminal
 * regression test (the two-column layout once referenced an undestructured
 * `leftW` and threw only at contentW ≥ 92).
 *
 * @param {any} kit - the dsh-tui React surface (`h`, `Box`, `Text`).
 * @param {any} props - the calendar state bundle. The caller passes `data`
 *   along, but the calendar reads its precomputed `cal` instead — the prop
 *   is accepted and ignored.
 */
export function renderCalendar(kit, {
	cal, pricing, cursor, metric, level, contentW, termRows, ramp, today, theme, days,
	yearOffset, focusModel, setFocusModel, hoverDay, setHoverDay,
	setCursor, setLevel, onStepWeek,
}) {
	const { h, Box, Text } = kit;
	const monthMode = level === "month";
	const accent = theme?.accent ?? "#5f87ff";
	const text = theme?.text ?? "#ffffff";
	const byCost = metric === "cost" && pricing.costEnabled;
	const valueOf = (day) => {
		const v = cal.values.get(day);
		return !v ? 0 : byCost ? v.cost : v.tok;
	};
	const maxValue = byCost ? cal.maxCost : cal.maxTok;

	/* ---- P0: decide the layout BEFORE building the grid. The old code
	 * sized the year grid to the full terminal (weeks ≈ cols/3) and then
	 * asked a `cols >= 100` row layout to fit a second column next to it —
	 * the right column collapsed to ~2 chars and wrapped per character.
	 * Now the left column gets a bounded budget and the two-column split
	 * only happens when BOTH sides truly fit. Year cells are one char wide
	 * with no week gaps (GitHub density), so the whole 53-week year needs
	 * only 56 columns: leftW is content-driven — the grid takes what it
	 * needs and the inspector keeps the rest. Narrower terminals slice the
	 * window and keep [ ] paging as the fallback. */
	const month = monthOf(cursor);
	const { twoCol, leftW, rightW, fitWeeks, weekCount, offset, total, modelN, dropTrend, dropTier } =
		layoutBudget({ contentW, termRows, cal, month, monthMode });

	/* ---- grid cells. Month cells always carry their two-digit day number;
	 * foreground is mixed from the cell's heat color toward the theme text
	 * so every heat level keeps contrast, weekends stay dimmer, and today
	 * reads in accent. Hover brightens the candidate cell (mouse). */
	const yearTile = monthMode ? null : yearTiles(theme.yearAnchor, theme.accent);
	const cellFor = (day, inMonth) => {
		if (!inMonth) return h(Text, { key: day }, "  ");
		const hovered = day === hoverDay && day !== cursor && day <= today;
		if (day === cursor) {
			if (!monthMode) {
				// Solid inverted tile: the selection must read as a cursor ON
				// the tile field. A "██" glyph fills with the terminal's
				// default foreground, so it read as just another data block.
				return h(Text, { key: day, backgroundColor: theme.text }, " ");
			}
			return h(Text, {
				key: day, inverse: true, color: "accent",
				onClick: () => setLevel("day"),
			}, day.slice(8));
		}
		if (day > today) return h(Text, { key: day }, "  ");
		if (day === today && !monthMode) {
			// Today marks itself as a solid accent tile — distinct from the
			// cursor's inverted tile and from every heat step (top heat sits
			// just under full accent).
			return h(Text, { key: day, backgroundColor: theme.accent }, " ");
		}
		const lv = heatLevel(valueOf(day), maxValue);
		if (monthMode) {
			const weekend = weekdayOf(day) >= 5;
			const bg = lv > 0 ? ramp[lv] : ramp[0];
			const fg = day === today
				? "accent"
				: hexMix(bg, text, weekend && !hovered ? 0.55 : 0.85);
			return h(Text, {
				key: day, backgroundColor: bg, color: fg,
				onClick: () => { setCursor(day); setHoverDay(null); },
				onMouseEnter: () => setHoverDay(day),
				onMouseLeave: () => setHoverDay((d) => (d === day ? null : d)),
			}, day.slice(8));
		}
		// Year cells paint GitHub-graph tiles: the empty lattice keeps the
		// 7×N grid visible on any terminal (the old "vertical bars" regression
		// was the tile COLOR — a saturated badge fill — not background paint
		// itself), heat deepens toward accent, and hover brightens the target.
		// Cells are ONE char wide with no week gaps so all 53 weeks fit.
		const bg = lv > 0 ? yearTile[lv] : yearTile[0];
		return h(Text, {
			key: day,
			backgroundColor: hovered ? hexMix(bg, theme.text, 0.3) : bg,
			onClick: () => { setCursor(day); setHoverDay(null); },
			onMouseEnter: () => setHoverDay(day),
			onMouseLeave: () => setHoverDay((d) => (d === day ? null : d)),
		}, " ");
	};

	const gridRows = [];
	let gridTitle = null, weekHeader = null, monthLabels = null, rangeHint = null, legend = null;
	if (monthMode) {
		gridTitle = h(Box, { gap: 0 },
			h(Text, { color: "inactive" }, "近一年 ▸ "),
			h(Text, { bold: true, color: "text" }, `${month.slice(0, 4)}年${Number(month.slice(5, 7))}月`));
		// Header cells are exactly 2 columns wide so the pitch matches the
		// day cells (the old " 一" headers drifted one column per week).
		weekHeader = h(Box, { gap: 1 }, ...WEEKDAYS.map((w) => h(Text, { key: w, color: "subtle" }, w)));
		for (let w = 0; w < weekCount; w++) {
			const cells = [];
			for (let wd = 0; wd < 7; wd++) {
				const d = w * 7 + wd - offset + 1;
				cells.push(d >= 1 && d <= total
					? cellFor(`${month}-${String(d).padStart(2, "0")}`, true)
					: h(Text, { key: `${month}-x${w}${wd}` }, "  "));
			}
			gridRows.push(h(Box, { key: `w${w}`, gap: 1 }, ...cells));
		}
	} else {
		const { start } = yearWindow();
		// Slide the visible week range so the cursor's week is always drawn.
		// With the one-char grid the whole year usually fits — clampedFirst
		// pins to 0 and [ ] paging goes dormant until the terminal is narrow.
		const clampedFirst = clampedFirstSafe(yearOffset, fitWeeks, cursor, start);
		const clampedLast = clampedFirst + fitWeeks - 1;
		for (let wd = 0; wd < 7; wd++) {
			const cells = [];
			for (let w = 0; w < fitWeeks; w++) cells.push(cellFor(shiftDay(start, (clampedFirst + w) * 7 + wd), true));
			gridRows.push(h(Box, { key: `d${wd}`, gap: 0 },
				h(Text, { color: "subtle" }, wd % 2 === 0 ? `${WEEKDAYS[wd]} ` : "   "),
				...cells));
		}
		// P0(+P2): a label marks the week that CONTAINS a 1st-of-month — the
		// old month-change test dropped every month whose 1st is a Monday
		// (June 2026's "06" vanished). At the 1-char cell pitch the label row
		// is ONE string: each 2-char month mark is written into the week's
		// column and covers the next one (months start ≥4 weeks apart, so
		// marks never collide) — a child-per-week row would be 65 cols wide
		// and wrap every mark onto its own line.
		const labelRow = Array.from({ length: fitWeeks }, () => " ");
		for (let w = 0; w < fitWeeks; w++) {
			const label = monthLabelOfWeek(shiftDay(start, (clampedFirst + w) * 7));
			if (!label) continue;
			const at = Math.min(w, fitWeeks - 2);
			labelRow[at] = label[0];
			if (at + 1 < fitWeeks) labelRow[at + 1] = label[1];
		}
		monthLabels = h(Text, { color: "inactive" }, `   ${labelRow.join("")}`);
		// P2: explicit visible range replaces the bare "26/53 周" — the
		// reader must know WHICH half of the year is on screen.
		const firstDay = shiftDay(start, clampedFirst * 7);
		const lastDay = shiftDay(start, clampedLast * 7 + 6);
		const shownTo = lastDay > today ? today : lastDay;
		const paged = fitWeeks < YEAR_WEEKS;
		rangeHint = h(Text, { color: "inactive" },
			`${firstDay} → ${shownTo} · ${fitWeeks}/${YEAR_WEEKS} 周${paged ? (yearOffset > 0 ? " · ] 回到今周" : " · [ 前翻") : " · 整年"}`);
		legend = h(Box, { gap: 1 },
			h(Text, { color: "subtle" }, "少"),
			...yearTile.slice(1).map((c, i) => h(Text, { key: `lg${i}`, backgroundColor: c }, " ")),
			h(Text, { color: "subtle" }, "多"),
			h(Text, { color: "subtle" },
				`· 峰值 ${byCost ? money(maxValue, cal.windowCost.estimated) : `${fmtTokens(maxValue)} tok`}`));
	}
	const grid = h(Box, {
		flexDirection: "column",
		onWheel: typeof onStepWeek === "function"
			? (event) => {
				const delta = Number(event?.deltaY) || 0;
				if (delta !== 0) onStepWeek(delta > 0 ? 1 : -1);
			}
			: undefined,
	},
		gridTitle, weekHeader, monthLabels, ...gridRows, rangeHint, legend);

	/* inspector: the cursor day's detail, parked under the grid (≈ on days
	 * whose money came partly from the estimate layer) */
	const cv = cal.values.get(cursor) ?? { tok: 0, cost: 0, estimated: false };
	const inspector = h(Box, { gap: 1 },
		h(Text, { color: "accent", bold: true }, `◂ ${cursor} 周${WEEKDAYS[weekdayOf(cursor)]} ▸`),
		h(Text, null, `${fmtTokens(cv.tok)} tok`),
		pricing.costEnabled ? h(Text, { color: "subtle" }, money(cv.cost, cv.estimated)) : null);

	/* activity chips — scoped so "峰值 08-14" can't masquerade as the
	 * viewed month when the year window is on screen (P3) */
	const chips = h(Box, { gap: 2 },
		h(Text, { color: "subtle" }, `${monthMode ? "当月" : "近一年"}活跃 ${cal.activeDays} 天`),
		h(Text, { color: "subtle" }, `${cal.turns} 轮`),
		h(Text, { color: "subtle" }, `${cal.toolCalls} 工具`),
		cal.peakDay ? h(Text, { color: "subtle" }, `峰值 ${cal.peakDay.slice(5)}`) : null);

	/* ---- trend, redesigned (P2). Month = weekly columns; year = one
	 * log-scaled block sparkline over the shown weeks. The old braille dot
	 * chart smeared 30 daily points across sub-character columns and read
	 * as noise under any heavy-tailed data. */
	let trend = null;
	const trendKinds = byCost ? "成本" : "token";
	if (monthMode) {
		const weekSums = [], weekLabels = [];
		for (let w = 0; ; w++) {
			let sum = 0, any = false, startD = null;
			for (let wd = 0; wd < 7; wd++) {
				const d = w * 7 + wd - offset + 1;
				if (d < 1 || d > total) continue;
				if (startD === null) startD = d;
				sum += valueOf(`${month}-${String(d).padStart(2, "0")}`);
				any = true;
			}
			if (!any) break;
			weekSums.push(sum);
			weekLabels.push(String(startD).padStart(2, "0"));
		}
		const bars = weeklyBars(weekSums, weekLabels, 3);
		const peakText = byCost ? money(bars.peakVal, false) : `${fmtTokens(bars.peakVal)} tok`;
		trend = bars.peakVal > 0
			? h(Box, { flexDirection: "column" },
				h(Text, { color: "subtle" }, `周趋势 · ${trendKinds} · 峰 ${peakText}${bars.peakIdx >= 0 ? ` · ${weekLabels[bars.peakIdx]}日当周` : ""}`),
				...bars.lines.map((line, i) => h(Text, { key: i, color: "accent" }, line)),
				h(Text, { color: "inactive" }, bars.labelLine))
			: h(Box, { flexDirection: "column" },
				h(Text, { color: "subtle" }, `周趋势 · ${trendKinds}`),
				h(Text, { color: "subtle" }, "（当月无用量）"));
	} else {
		const series = [];
		let acc = 0;
		[...(cal.values?.entries() ?? [])].forEach(([day, v], i) => {
			acc += byCost ? v.cost : v.tok;
			if ((i + 1) % 7 === 0 || i === days.length - 1) { series.push(acc); acc = 0; }
		});
		const { start } = yearWindow();
		const peakVal = series.reduce((m, v) => Math.max(m, v), 0);
		const peakIdx = series.indexOf(peakVal);
		// `series` chunks the FULL year window in weeks — its index maps from
		// `start` directly; folding in the viewport offset (clampedFirstSafe)
		// pushed the label into the future ("12-14当周").
		const peakWeek = peakIdx >= 0 ? shiftDay(start, peakIdx * 7) : null;
		const peakText = byCost ? money(peakVal, false) : `${fmtTokens(peakVal)} tok`;
		trend = peakVal > 0
			? h(Box, { flexDirection: "column" },
				h(Text, { color: "subtle" }, `周走势 · ${trendKinds} · 对数 · 峰 ${peakText}${peakWeek ? ` · ${peakWeek.slice(5)}当周` : ""}`),
				h(Text, { color: "accent" }, sparkTrend(series)))
			: h(Box, { flexDirection: "column" },
				h(Text, { color: "subtle" }, `周走势 · ${trendKinds} · 对数`),
				h(Text, { color: "subtle" }, "（窗口内无用量）"));
	}

	/* peak / off-peak split */
	const tierTotal = cal.peak + cal.offpeak;
	const tierLine = cal.hasTiers && tierTotal > 0
		? h(Box, { gap: 1 },
			h(Text, { color: "subtle" }, "峰/谷"),
			h(Text, { color: "warning", backgroundColor: "inactive" }, barString(cal.peak / tierTotal, 16)),
			h(Text, { color: "subtle" }, `峰 ${Math.round((cal.peak / tierTotal) * 100)}%`))
		: null;

	/* model breakdown with the four honest states (P1): 按量 / 估算 / 包月 /
	 * 未定价 — amber is reserved for data that is actually missing. The row
	 * follows the responsive ladder (P0) and filters on click (P3). */
	const tokTotal = cal.models.reduce((s, m) => s + m.tok, 0);
	const L = modelLayout(twoCol ? rightW : contentW);
	const modelLines = cal.models.slice(0, modelN).map((m) => {
		const share = tokTotal > 0 ? m.tok / tokTotal : 0;
		const dimmed = focusModel !== null && focusModel !== m.key;
		const dim = dimmed ? "inactive" : undefined;
		const tag = m.state === "monthly" ? "包月"
			: m.state === "unpriced" ? "未定价"
			: m.state === "estimated" ? "估算" : "按量";
		const tagColor = dimmed ? "inactive"
			: m.state === "monthly" ? "success"
			: m.state === "unpriced" ? "warning"
			: m.state === "estimated" ? "subtle" : "subtle";
		const fill = dimmed ? "inactive" : (pricing.modelColors[m.model] || pricing.modelColors[m.key] || accent);
		const costText = pricing.costEnabled && (m.state === "priced" || m.state === "estimated") && m.cost > 0
			? money(m.cost, m.estimated)
			: null;
		return h(Box, {
			key: m.key, gap: 1,
			onClick: () => setFocusModel(focusModel === m.key ? null : m.key),
		},
			h(Text, { color: dim }, fitDisplay(m.model, L.name)),
			L.bar > 0 ? h(Text, { color: fill, backgroundColor: "inactive" }, barString(share, L.bar)) : null,
			L.pct ? h(Text, { color: dim ?? "subtle" }, `${String(Math.round(share * 100)).padStart(2)}%`) : null,
			h(Text, { color: dim ?? "subtle" }, padDisplayStart(L.tight ? compactTokensTight(m.tok) : fmtTokens(m.tok), L.tokPad)),
			h(Text, { color: tagColor }, tag),
			costText ? h(Text, { color: dim ?? "subtle" }, costText) : null);
	});

	/* honest-money notes — hand-wrapped to the column (P0): the estimate
	 * note once wrapped a lone "）" onto its own line under Ink's naive
	 * char-count wrap. */
	const noteW = Math.max(20, (twoCol ? rightW : contentW) - 1);
	const notes = [];
	if (cal.unpriced.length > 0) {
		const text = `⚠ 未匹配价目表：${cal.unpriced.slice(0, 3).join("、")}${cal.unpriced.length > 3 ? " 等" : ""} — 金额未计入，可在网页端 pulse 设置补价`;
		notes.push(...wrapDisplay(text, noteW).map((line, i) => h(Text, { key: `u${i}`, color: "warning" }, line)));
	}
	if (cal.windowCost.estimated) {
		notes.push(...wrapDisplay("≈部分金额为估算：计费生效日前的用量按已发布价目计（历史价格留存）", noteW)
			.map((line, i) => h(Text, { key: `e${i}`, color: "subtle" }, line)));
	}
	const footer = h(Text, { color: "subtle" }, "数据源 ~/.dsh/sessions · 成本按定价表估算");

	const left = h(Box, { flexDirection: "column", gap: 1, flexShrink: 0, width: twoCol ? leftW : undefined },
		grid, inspector, chips);
	const right = h(Box, { flexDirection: "column", gap: 1, flexShrink: 0, width: twoCol ? rightW : undefined },
		...(dropTrend ? [] : [trend]),
		...(dropTier || tierLine === null ? [] : [tierLine]),
		h(Box, { flexDirection: "column" },
			h(Text, { color: "subtle" }, "模型"),
			...(modelLines.length > 0 ? modelLines : [h(Text, { key: "e", color: "subtle" }, "暂无模型用量")])),
		...notes, footer);

	// Wide terminals go two-column (calendar | analysis); narrow stacks.
	if (twoCol) {
		return h(Box, { gap: 3 }, left, right);
	}
	return h(Box, { flexDirection: "column", gap: 1 }, left, right);
}

/** Year-grid first visible week under the [ ] page offset, shared by the
 *  grid and the trend's peak-week label. */
function clampedFirstSafe(yearOffset, fitWeeks, cursor, start) {
	const cursorWeek = Math.floor(dayDiff(start, cursor) / 7);
	const anchor = Math.min(YEAR_WEEKS - 1, Math.max(fitWeeks - 1, cursorWeek));
	const maxFirst = YEAR_WEEKS - fitWeeks;
	return Math.max(0, Math.min(maxFirst, anchor - Math.max(0, yearOffset)));
}

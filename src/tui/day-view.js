/**
 * TUI face — day view: the drill-down ledger for ONE day. `dayRowsOf`
 * builds the honest per-session rows (dominant-hour clock, 搜N aux marker,
 * per-day money), `renderDay` draws the 分时 gantt + session table, and
 * `crumbLine` renders the 近一年 ▸ 月 ▸ 日 breadcrumb. Pure rendering over
 * the passed `data` — no store access, no I/O.
 */

import {
	dayCost, dayEstimatedOf, eqId, monthOf, peakHoursFor, tokSum,
	weekdayOf, WEEKDAYS,
} from "./data.js";
import {
	barString, clockOf, fitDisplay, fmtTokens, ganttRows, money,
	padDisplay, padDisplayStart, shortSessionId,
} from "./draw.js";

/** Cross-component breadcrumb: 近一年 ▸ 2026年9月 ▸ 09-28 周一. Ancestors
 *  render dim so "where am I" survives the mini-card → 全量 → drill path. */
function crumbLine(kit, parts) {
	const { h, Box, Text } = kit;
	const out = [];
	parts.forEach((p, i) => {
		if (i > 0) out.push(h(Text, { key: `s${i}`, color: "inactive" }, " ▸ "));
		out.push(h(Text, { key: `p${i}-${p.label}`, bold: !!p.hot, color: p.hot ? "accent" : "inactive" }, p.label));
	});
	return h(Box, null, ...out);
}

/** When did this session act ON this day? The session's dominant hour from
 *  its own `hoursByDay` bucket — the recency clock would stamp every row
 *  with the session's last-ever activity time. */
function dayClockOf(record, day, fallbackMs) {
	let best = null, bestTok = 0;
	for (const [hh, models] of Object.entries(record?.hoursByDay?.[day] ?? {})) {
		const i = Number(hh);
		if (!Number.isInteger(i) || i < 0 || i > 23) continue;
		let sum = 0;
		for (const t of Object.values(models ?? {})) sum += tokSum(t);
		if (sum > bestTok) { bestTok = sum; best = i; }
	}
	if (best !== null) return `${String(best).padStart(2, "0")}:00`;
	return clockOf(fallbackMs);
}

/** Day-level session rows with honest per-day money. Sessions that issued
 *  auxiliary search calls carry a plain-text 「搜N」 suffix inside the fixed
 *  title budget — no emoji, no extra column. */
export function dayRowsOf(data, day, pricing, sort, currentId) {
	const rows = data.sessions
		.filter((s) => s.record?.byDay?.[day])
		.map((s) => {
			const aux = s.record?.auxByDay?.[day]?.search;
			const search = (aux?.peak ?? 0) + (aux?.offpeak ?? 0);
			const title = s.title ?? shortSessionId(s.id);
			return {
				id: s.id,
				title: search > 0 ? `${title} 搜${search}` : title,
				clock: dayClockOf(s.record, day, s.recency),
				recency: s.recency ?? 0,
				turns: s.record?.turnsByDay?.[day] ?? 0,
				tokens: tokSum(s.record.byDay[day]),
				cost: pricing.costEnabled ? dayCost(s.record, day, pricing) : 0,
				estimated: dayEstimatedOf(s.record, day, pricing),
				current: eqId(s.id, currentId),
			};
		});
	rows.sort((a, b) => sort === "tokens" ? b.tokens - a.tokens : b.recency - a.recency);
	return rows;
}

export function renderDay(kit, { data, pricing, cursor, sort, contentW, termRows, currentId, onStepDay }) {
	const { h, Box, Text } = kit;
	const day = cursor;
	const dayTok = data.record?.byDay?.[day];
	const cost = pricing.costEnabled ? dayCost(data.record, day, pricing) : 0;
	const dayEstimated = dayEstimatedOf(data.record, day, pricing);

	const rows = dayRowsOf(data, day, pricing, sort, currentId);
	const activeSessions = rows.length > 0
		? data.sessions.filter((s) => s.record?.byDay?.[day])
		: [];

	/* 分时 gantt (P2): sessions × 0-23时 spans over the peak-billing band,
	 * with the old hourly strip demoted to the 合计 row. */
	const peakSet = peakHoursFor(pricing.strictFor(day), day);
	const gantRows = activeSessions.slice(0, 5);
	const g = ganttRows(gantRows, day, contentW, peakSet);
	const anyHour = g.hours.some((v) => v > 0);
	const ganttLines = 1 + (peakSet ? 1 : 0) + (anyHour ? gantRows.length : 0) + (anyHour ? 1 : 0);
	const gantt = !anyHour ? null : h(Box, { flexDirection: "column", gap: 0 },
		h(Box, { gap: 1 },
			h(Text, { color: "subtle" }, "分时"),
			h(Text, { color: "subtle" }, `0→23时 峰 ${String(g.peakHour).padStart(2, "0")}:00`),
			peakSet ? h(Text, { color: "inactive" }, "▓ 峰值计费段") : null),
		peakSet ? h(Box, { gap: 1 },
			h(Text, { color: "subtle" }, padDisplay("峰段", g.labelW)),
			h(Text, { color: "warning" }, g.band)) : null,
		...g.rows.map((r) => h(Box, { key: r.id, gap: 1 },
			h(Text, { color: "subtle" }, r.label),
			h(Text, { color: "accent" }, r.span))),
		h(Box, { gap: 1 },
			h(Text, { color: "subtle" }, padDisplay("合计", g.labelW)),
			h(Text, { color: "accent" }, g.total)));

	/* wheel scrolls days (P3) — clamped stepping lives in renderScene */
	const onWheelDay = (event) => {
		const delta = Number(event?.deltaY) || 0;
		if (delta === 0) return;
		if (typeof onStepDay === "function") onStepDay(delta > 0 ? 1 : -1);
	};

	const maxTok = rows.reduce((m, r) => Math.max(m, r.tokens), 0);
	const ganttH = gantt === null ? 0 : ganttLines;
	const budget = Math.max(3, termRows - 15 - ganttH);
	const shown = rows.slice(0, budget);
	const titleWidth = Math.max(16, Math.min(44, contentW - 64));
	const costColW = pricing.costEnabled ? 11 : 0;
	const showBar = contentW >= 78;
	const barW = showBar ? Math.max(6, Math.min(20, contentW - 36 - titleWidth - costColW)) : 0;

	const dayAux = data.record?.auxByDay?.[day]?.search;
	const daySearch = (dayAux?.peak ?? 0) + (dayAux?.offpeak ?? 0);
	const summary = h(Box, { gap: 2 },
		h(Text, null, `${rows.length} 会话`),
		h(Text, { color: "accent", bold: true }, `${fmtTokens(tokSum(dayTok))} tok`),
		pricing.costEnabled ? h(Text, null, money(cost, dayEstimated)) : null,
		daySearch > 0 ? h(Text, { color: "subtle" }, `搜索 ×${daySearch}`) : null,
		h(Text, { color: "subtle" }, `按${sort === "tokens" ? "用量" : "时间"}`));

	const table = shown.length === 0
		? h(Text, { color: "subtle" }, "当天没有会话记录。")
		: h(Box, { flexDirection: "column", onWheel: onWheelDay },
			...shown.map((row) => h(Box, { key: row.id, gap: 1 },
				// One marker glyph for EVERY row — ▶ was East-Asian wide
				// (2 cols) against ▍'s 1, staircase-ing the current row's
				// whole ledger; the accent+bold already carries "current".
				h(Text, { color: row.current ? "accent" : "inactive", bold: row.current }, "▍"),
				h(Text, { color: "subtle" }, (row.clock ?? "—").padStart(5)),
				// The ▸当前 badge lives INSIDE the fixed title budget — a
				// per-row wider budget would re-staircase the columns.
				h(Text, null, fitDisplay(row.current ? `${row.title} ▸当前` : row.title, titleWidth)),
				h(Text, { color: "subtle" }, padDisplayStart(`${row.turns}轮`, 5)),
				barW > 0 ? h(Text, { color: "accent", backgroundColor: "inactive" }, barString(maxTok > 0 ? row.tokens / maxTok : 0, barW)) : null,
				h(Text, null, ` ${padDisplayStart(fmtTokens(row.tokens), 7)} tok`),
				pricing.costEnabled ? h(Text, { color: "subtle" }, ` ${money(row.cost, row.estimated)}`) : null)),
			rows.length > shown.length ? h(Text, { color: "subtle" }, `… 另 ${rows.length - shown.length} 个会话未显示`) : null);

	return h(Box, { flexDirection: "column", gap: 1 },
		crumbLine(kit, [
			{ label: "近一年" },
			{ label: `${monthOf(day).slice(0, 4)}年${Number(monthOf(day).slice(5, 7))}月` },
			{ label: `${day.slice(5)} 周${WEEKDAYS[weekdayOf(day)]}`, hot: true },
		]),
		summary, gantt, table);
}

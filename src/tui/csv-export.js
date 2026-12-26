/**
 * TUI face — CSV export. The row assembly (`buildDayCsv` for the day
 * ledger, `buildWindowRows` for the month/year window) is PURE — same
 * columns, same quote-doubling, same header + 单位行 pair the scene has
 * always produced — so it can be unit-tested and reused without React.
 * `writeCsv` is the one thin sync write (BOM + \n), keeping the file
 * naming and encoding decisions at the caller.
 */

import { writeFileSync } from "node:fs";

import { costOf, dayModelRows, pricingLabelOf, splitModelKey } from "./data.js";
import { dayRowsOf } from "./day-view.js";

/** One CSV cell: strings get quote-wrapped with doubled inner quotes; a
 *  string that could be read as a formula (leading = + - @, tab or CR) is
 *  defused with a leading `'` before the wrap, so Excel never executes it.
 *  Numbers and other non-strings pass through untouched. */
function csvCell(value) {
	if (typeof value !== "string") return value;
	const inner = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
	return `"${inner.replace(/"/g, '""')}"`;
}

/** Day-level CSV rows: the session ledger for ONE day (2 header rows + one
 *  row per session, titles quote-doubled for embedded quotes). */
export function buildDayCsv(data, cursor, pricing, sort, currentId) {
	const cost = pricing.costEnabled;
	const rows = [
		["session", "title", "date", "time", "turns", "tokens", ...(cost ? ["cost_cny", "pricing"] : [])],
		["会话ID", "标题", "日期", "时段", "轮次", "tokens数", ...(cost ? ["费用(CNY)", "计价"] : [])],
	];
	for (const r of dayRowsOf(data, cursor, pricing, sort, currentId)) {
		rows.push([
			csvCell(r.id),
			csvCell(r.title),
			cursor, r.clock ?? "", r.turns, r.tokens,
			...(cost ? [r.cost.toFixed(4), r.estimated ? "估算" : "按量"] : []),
		]);
	}
	return rows;
}

/** Window-level CSV rows: one row per (day, model) with tokens — zero-use
 *  models are skipped — plus the honest cost/pricing columns when cost is
 *  enabled. */
export function buildWindowRows(data, days, pricing) {
	const cost = pricing.costEnabled;
	const rows = [
		["date", "provider", "model", "input", "output", "cache_read", "cache_write", "tokens", ...(cost ? ["cost_cny", "pricing"] : [])],
		["日期", "厂商", "模型", "输入", "输出", "缓存读", "缓存写", "tokens数", ...(cost ? ["费用(CNY)", "计价"] : [])],
	];
	for (const day of days) {
		for (const row of dayModelRows(data.record, day)) {
			const meta = splitModelKey(row.key);
			const tokens = (row.input ?? 0) + (row.output ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0);
			if (tokens === 0) continue;
			const c = cost ? costOf([row], pricing.fullFor(day), pricing.fx, pricing.monthly).total : null;
			rows.push([
				day, csvCell(meta.provider), csvCell(meta.model),
				row.input ?? 0, row.output ?? 0, row.cacheRead ?? 0, row.cacheWrite ?? 0, tokens,
				...(cost ? [c === null ? "" : c.toFixed(4), pricingLabelOf(row, day, pricing)] : []),
			]);
		}
	}
	return rows;
}

/** The single sync write: UTF-8 with the Excel-friendly BOM, `\n` line
 *  endings. Path and filename stay the caller's decision. */
export function writeCsv(file, rows) {
	writeFileSync(file, "\uFEFF" + rows.map((r) => r.join(",")).join("\n") + "\n", "utf8");
}

/**
 * Formatting primitives — the ONE clock face and the ONE token
 * abbreviation shared by the dashboard, the session panels and the TUI.
 *
 * @module dsh-pulse/view/format
 */

/** `HH:MM` for an epoch-ms stamp; null for a non-finite input — the ONE
 *  clock face (the fold's null contract wins over printing a fake midnight). */
export function clockOf(ms) {
	const d = new Date(ms);
	if (!Number.isFinite(d.getTime())) return null;
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Token-count formatting: 1.2k / 3.4M / 5.6B — the ONE abbreviation for
 *  both faces (the two ladders had already split: 1.5B here printed as
 *  1500.0M on the TUI). A whole number prints bare — 689k, never 689.0k;
 *  the lone decimal is kept only when it says something (830.4k). */
export function fmtTokens(n) {
	const v = Number(n) || 0;
	const compact = (x) => {
		const s = x.toFixed(1);
		return s.endsWith(".0") ? s.slice(0, -2) : s;
	};
	if (v >= 1e9) return `${compact(v / 1e9)}B`;
	if (v >= 1e6) return `${compact(v / 1e6)}M`;
	if (v >= 1e3) return `${compact(v / 1e3)}k`;
	return String(Math.round(v));
}

/** `MM-DD HH:MM:SS` short stamp for an epoch-ms value (break ruler labels). */
export function fmtClockMs(timeMs) {
  const d = new Date(Number(timeMs) || 0);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * TUI face — scene shell: theme resolution (dsh-tui 0.13 hands back a
 * theme NAME, not a palette), the session picker, and the help overlay.
 * The state machine, keyboard, and `apply` wiring live in ./scene-app.js,
 * the calendar/day views in ./calendar-view.js and ./day-view.js, the CSV
 * rows in ./csv-export.js. This module re-exports `layoutBudget` and
 * `renderCalendar` so test/tui-test.mjs keeps its import paths (the
 * src/tui.js facade surface is unchanged).
 */

import { fitDisplay, fmtTokens, money, padDisplay, padDisplayStart } from "./draw.js";
import { YEAR_GRID_COLS } from "./calendar-view.js";

const THEME_FALLBACKS = {
	dark: { accent: "#7DA1DE", text: "#E8E6E0" },
	light: { accent: "#3F6CC4", text: "#343945" },
};

/** dsh-tui 0.13's useTheme() hands back the theme NAME ("dark"), not the
 *  palette — the palette itself is unexported through `ui` (and its
 *  `background` field is a badge fill, not the terminal background, so it
 *  must never be mixed against anyway). Adapt: pass objects through (the
 *  0.1.x shape), probe ui.getTheme for forward-compat, else fall back to
 *  the host's built-in Gentle Mist Blue values. `background` is a
 *  deliberate #000 — the only surface heat tiles ever mix toward. */
/** Exported for test/tui-test.mjs. */
export function resolveTheme(ui, name) {
	if (name && typeof name === "object") return name;
	if (typeof name === "string") {
		try {
			const get = ui?.getTheme;
			if (typeof get === "function") {
				const palette = get(name);
				if (palette && typeof palette === "object") return palette;
			}
		} catch { /* palette lookup unavailable — fall through */ }
		return THEME_FALLBACKS[name === "light" ? "light" : "dark"];
	}
	return THEME_FALLBACKS.dark;
}

function themeLike(palette, name = "dark") {
	return {
		background: "#000000", accent: palette?.accent ?? "#5f87ff", text: palette?.text ?? "#ffffff",
		// Year tiles anchor on the REAL terminal background, which no 0.13
		// API exposes — near-black on dark themes, near-white on light ones
		// (the two GitHub graph palettes). Mixing from #000 on a light
		// terminal would paint dark tiles on a light field.
		yearAnchor: name === "light" ? "#ffffff" : "#000000",
	};
}

export { themeLike };

/* ---- pulse strip: the mini card docked ABOVE THE PROMPT ----
 *
 * Rendered through `ctx.tuiStatus.registerView` — host chrome in the chat
 * screen, the slot family of the approval panel. The chat stays live around
 * it (scrollable, typable) while the card shows the pulse summary. Host
 * rules: pointer-interactive but keyboard-less, clipped at 3 rows, so every
 * line is load-bearing — head(截至/✕), the 今日 ●当前/○其余 tree, month +
 * log sparkline + ⚠未计价 + 点击提示. Clicking the body opens the full
 * observatory on today; ✕ (or alt+p, or /pulse again) dismisses it. */


function renderPicker(kit, { rows, picker, cols, termRows, pricing }) {
	const { h, Box, Text } = kit;
	const cardW = Math.max(40, Math.min(76, cols - 4));
	const listH = Math.max(3, Math.min(12, termRows - 10));
	const sel = Math.max(0, Math.min(picker.selected, rows.length - 1));
	const start = Math.max(0, Math.min(sel - listH + 1, Math.max(0, rows.length - listH)));
	const visible = rows.slice(start, start + listH);

	const rowLines = visible.length === 0
		? [h(Text, { key: "none", color: "subtle" }, "没有匹配的会话")]
		: visible.map((r, i) => {
			const idx = start + i;
			const marker = r.current ? "●" : " ";
			const title = fitDisplay(r.title, 30);
			const day = r.day ? r.day.slice(5) : "—";
			const tok = padDisplayStart(fmtTokens(r.tok), 8);
			const cost = pricing.costEnabled ? ` ${money(r.cost, r.estimated)}` : "";
			if (idx === sel) {
				return h(Text, { key: r.id, inverse: true, color: "accent" },
					padDisplay(`${marker} ${title}  ${day}  ${tok}${cost}`, cardW - 4));
			}
			return h(Box, { key: r.id, gap: 0 },
				h(Text, { color: r.current ? "accent" : "inactive" }, `${marker} `),
				h(Text, null, title),
				h(Text, { color: "inactive" }, `  ${day}  `),
				h(Text, { color: "subtle" }, `${tok}${cost}`));
		});

	const footerText = picker.confirming
		? `↵ 确认切换到「${fitDisplay(rows[sel]?.title ?? "", Math.max(10, cardW - 24))}」 · Esc 取消`
		: "输入过滤 · ↑↓ 选择 · Enter 切换 · Esc 关闭";

	return h(Box, { flexDirection: "row", justifyContent: "center", width: cols, paddingTop: Math.max(0, Math.floor(termRows / 2) - 8) },
		h(Box, {
			flexDirection: "column", width: cardW, paddingX: 1,
			borderStyle: "round", borderColor: picker.confirming ? "warning" : "accent",
		},
			h(Box, { justifyContent: "space-between" },
				h(Text, { bold: true, color: "accent" }, "切换会话"),
				h(Text, { color: "inactive" }, `共 ${rows.length} 项`)),
			...rowLines,
			h(Text, { color: picker.confirming ? "warning" : "subtle" }, footerText)));
}

function renderHelp(kit, { cols, termRows, pricing, level }) {
	const { h, Box, Text } = kit;
	const cardW = Math.max(44, Math.min(72, cols - 4));
	const lines = [
		["导航", "Esc / q 任何视图直接退出 · y 年 · m 月 · d 日\n←→ 换日(日·月)/换周(年) · ↑↓ 换日(日·年)/换周(月) · Shift+↑↓ ±7 · Enter 钻取"],
		["视图", `t 成本/token${pricing.costEnabled ? "" : "（已停用）"} · s 排序(日)${level === "year" && cols < YEAR_GRID_COLS ? " · [ ] 年窗口翻页" : ""}`],
		["工具", "e 导出CSV（含计价列与单位行） · o 会话切换 · r 刷新 · ? 本帮助"],
		["鼠标", "点日历格选中(再点钻取) · 点模型行聚焦 · 滚轮换日/移周"],
		["迷你卡", "alt+p 或 /pulse 开关（悬浮在输入框上方） · 点卡片进今日 · × 收起"],
	];
	return h(Box, { flexDirection: "row", justifyContent: "center", width: cols, paddingTop: Math.max(0, Math.floor(termRows / 2) - 7) },
		h(Box, { flexDirection: "column", width: cardW, paddingX: 1, borderStyle: "round", borderColor: "subtle" },
			h(Text, { bold: true, color: "accent" }, "pulse 键位"),
			...lines.map(([k, v]) => h(Box, { key: k, gap: 1 },
				h(Text, { color: "subtle" }, `${k} `),
				h(Text, null, v))),
			h(Text, { color: "inactive" }, "任意键返回")));
}

export { renderHelp, renderPicker };

/* Test-locked re-export: layoutBudget / renderCalendar must stay importable
 * from src/tui/scene.js (tui-test's paths) and through the src/tui.js
 * facade — the bodies live in ./calendar-view.js. */
export { layoutBudget, renderCalendar } from "./calendar-view.js";

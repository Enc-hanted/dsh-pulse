/**
 * TUI face — scene app: the observatory's state machine, keyboard, and
 * composition (`renderScene` + `makeSceneComponent`), the arrow→day-delta
 * mapping (`cursorStep`), and `apply`, the plugin wiring (scene/command/
 * shortcut registration with soft-probe degradation). React/ink still
 * arrive through props (zero top-level react imports); theme resolution,
 * the session picker and the help overlay live in ./scene.js, the views in
 * ./calendar-view.js and ./day-view.js, the export rows in ./csv-export.js.
 */

import { join } from "node:path";

import {
	collect, dayCost, dayEstimatedOf, eqId, daysOfMonth, foldCache, localDay,
	makePricing, monthOf, shiftDay, todayDay, tokSum, viewSlice, weekdayOf,
	windowDays, yearWindow, WEEKDAYS, YEAR_WEEKS,
} from "./data.js";
import { clockOf, fmtTokens, heatRamp, money, shortSessionId } from "./draw.js";
import { noteCurrentSession, pulseStripToggle, setPulseOpenRef, stripStore } from "./strip.js";
import { buildDayCsv, buildWindowRows, writeCsv } from "./csv-export.js";
import { renderCalendar, YEAR_GRID_COLS } from "./calendar-view.js";
import { renderDay } from "./day-view.js";
import { renderHelp, renderPicker, resolveTheme, themeLike } from "./scene.js";

function makeSceneComponent(ctx, entryConfig) {
	let kit = null;
	return function PulseScene(props) {
		const { React, ui, close, channel } = props;
		kit ??= makeViewKit(React, ui);
		return renderScene(kit, { close, ctx, entryConfig, channel });
	};
}

function makeViewKit(React, ui) {
	return {
		React, ui,
		h: React.createElement,
		Box: ui.Box,
		Text: ui.Text,
		useInput: ui.useInput,
		useTheme: ui.useTheme,
		useTerminalSize: ui.useTerminalSize,
	};
}

function renderScene(kit, { close, ctx, entryConfig, channel }) {
	const { React, h, Box, Text } = kit;
	const [themeName] = kit.useTheme();
	const theme = themeLike(resolveTheme(kit.ui, themeName), themeName);
	const size = kit.useTerminalSize?.() ?? {};
	const cols = Number(size?.columns) || 80;
	const termRows = Number(size?.rows) || 24;

	/* Entry intent — command handlers stage `bootIntent` right before
	 * tuiScenes.open; the scene consumes it once on mount. The scene is
	 * ALWAYS the full observatory: the mini card lives in the chat screen
	 * as a tuiStatus view above the prompt (a scene would blank the chat
	 * — "a floating card" rendered over nothing is just an empty page). */
	const boot = React.useState(takeBootIntent)[0];
	const bootLevel = boot.kind === "full" && boot.level ? boot.level : "day";
	const [picker, setPicker] = React.useState(boot.kind === "picker" ? { query: "", selected: 0, confirming: false } : null);
	const [help, setHelp] = React.useState(false);
	const today = todayDay();
	const [level, setLevel] = React.useState(bootLevel); // month | year | day
	const [cursor, setCursor] = React.useState(boot.day ?? today);
	const [metric, setMetric] = React.useState(boot.metric ?? "tokens"); // tokens | cost
	const [sort, setSort] = React.useState("time"); // time | tokens (day level)
	const [hint, setHint] = React.useState(null);
	const [state, setState] = React.useState({ status: "loading" });
	const [yearOffset, setYearOffset] = React.useState(0); // year-grid page, in weeks back from the recent edge
	const [focusModel, setFocusModel] = React.useState(null); // click-to-dim model filter
	const [hoverDay, setHoverDay] = React.useState(null); // mouse hover highlight
	/** Pull generation: only the newest pull may land state — a slow stale
	 *  collect (30 s poll racing a manual `r` refresh) must not overwrite a
	 *  newer snapshot with older fold data. Same guard as stripStore.refresh. */
	const pullSeq = React.useRef(0);

	/* The strip's ●当前 marker needs the live session id; the scene is the
	 * only place the channel port reaches — stash it for the strip. */
	if (channel?.sessionId) noteCurrentSession(String(channel.sessionId));

	/** P0: cap the content column on very wide terminals, PER VIEW — the
	 *  year heatmap legitimately eats columns (26/53 weeks visible was the
	 *  price of the old single 148 cap), the reading views don't. */
	const contentW = Math.max(40, Math.min(cols - 2, level === "year" ? 190 : 148));

	const pull = React.useCallback((force) => {
		const seq = ++pullSeq.current;
		if (force) foldCache.clear();
		collect(ctx, entryConfig)
			.then((data) => { if (seq === pullSeq.current) setState({ status: "ok", data }); })
			.catch((error) => { if (seq === pullSeq.current) setState({ status: "error", message: error?.message ?? String(error) }); });
	}, [ctx, entryConfig]);

	React.useEffect(() => {
		pull();
		const timer = setInterval(pull, 30_000);
		return () => clearInterval(timer);
	}, [pull]);

	const data = state.status === "ok" ? state.data : null;
	const config = data?.config ?? entryConfig ?? {};
	const pricing = React.useMemo(() => makePricing(config), [config]);

	const days = React.useMemo(() => (
		data && !data.empty
			? level === "month" ? daysOfMonth(monthOf(cursor))
				: level === "year" ? windowDays(yearWindow().start, today)
					: [cursor]
			: []
	), [data, level, cursor, today]);
	const cal = React.useMemo(() => (data && !data.empty && level !== "day" ? viewSlice(data.record, days, pricing) : null),
		[data, level, days, pricing]);

	/** Session picker rows: lifetime tok + money per session, the ● 当前
	 *  marker from the channel's live sessionId, filtered by the query. */
	const pickerRows = React.useMemo(() => {
		if (!picker || !data || data.empty) return [];
		const q = String(picker.query ?? "").trim().toLowerCase();
		const rows = data.sessions.map((s) => ({
			id: s.id,
			title: s.title ?? shortSessionId(s.id),
			day: s.recency > 0 ? localDay(s.recency) : null,
			recency: s.recency ?? 0,
			tok: Object.values(s.record?.byDay ?? {}).reduce((sum, t) => sum + tokSum(t), 0),
			cost: pricing.costEnabled
				? Object.keys(s.record?.byDay ?? {}).reduce((sum, d) => sum + dayCost(s.record, d, pricing), 0)
				: 0,
			estimated: pricing.costEnabled
				&& Object.keys(s.record?.byDay ?? {}).some((d) => dayEstimatedOf(s.record, d, pricing)),
			current: eqId(s.id, channel?.sessionId),
		}));
		const filtered = q === ""
			? rows
			: rows.filter((r) => r.title.toLowerCase().includes(q) || String(r.id).toLowerCase().includes(q));
		return filtered.sort((a, b) => b.recency - a.recency);
	}, [picker, data, pricing, channel]);

	const openPicker = React.useCallback(() => {
		setPicker({ query: "", selected: 0, confirming: false });
	}, []);

	/** One-day cursor step for the day view's mouse wheel (clamped). */
	const stepDay = React.useCallback((dir) => {
		setCursor((cur) => {
			const next = shiftDay(cur, dir);
			return next > today ? today : next;
		});
	}, [today]);

	/** One-week cursor step for the month/year grids' mouse wheel. */
	const onStepWeek = React.useCallback((dir) => {
		setCursor((cur) => {
			const next = shiftDay(cur, dir * 7);
			return next > today ? today : next;
		});
	}, [today]);

	/** Two-step inline confirm, then leave the scene BEFORE swapping the
	 *  live agent — the confirmation panel must never race the unmount. */
	const switchToSession = React.useCallback(async (row) => {
		setPicker(null);
		close?.();
		if (!channel || typeof channel.resumeTo !== "function") {
			ctx.logger?.warn?.("pulse-tui: channel.resumeTo unavailable — session switch aborted");
			return;
		}
		try {
			await channel.resumeTo(row.id);
		} catch (error) {
			ctx.logger?.warn?.(`pulse-tui: resumeTo(${shortSessionId(row.id)}) failed: ${error?.message ?? error}`);
		}
	}, [channel, close, ctx]);

	const exportCsv = React.useCallback(() => {
		if (!data || data.empty) { setHint("没有可导出的数据"); return; }
		try {
			const rows = level === "day"
				? buildDayCsv(data, cursor, pricing, sort, channel?.sessionId)
				: buildWindowRows(data, days, pricing);
			const file = level === "day"
				? join(process.cwd(), `pulse-${cursor}-sessions.csv`)
				: join(process.cwd(), `pulse-${days[0]}_${days[days.length - 1]}.csv`);
			writeCsv(file, rows);
			setHint(`已导出 ${file}（${rows.length - 2} 行数据，含表头与单位行）`);
		} catch (error) {
			setHint(`导出失败：${error?.message ?? error}`);
		}
	}, [data, level, cursor, days, pricing, sort, channel]);

	/** Zoom out, keeping the cursor inside the year's visible window. */
	function zoomTo(next) {
		if (next === "year") {
			const { start } = yearWindow();
			setCursor((cur) => (cur < start ? start : cur));
		}
		setLevel(next);
	}

	kit.useInput((input, key) => {
		/* help overlay: any key dismisses */
		if (help) { setHelp(false); return; }

		/* session picker: owns the keyboard while open */
		if (picker) {
			const p = picker;
			if (key?.escape) {
				setPicker(p.confirming ? { ...p, confirming: false } : null);
				return;
			}
			if (key?.return) {
				const sel = Math.min(p.selected, pickerRows.length - 1);
				const row = pickerRows[sel];
				if (!row) return;
				if (!p.confirming) setPicker({ ...p, confirming: true });
				else void switchToSession(row);
				return;
			}
			if (key?.upArrow || key?.downArrow) {
				if (p.confirming) return;
				const delta = key.upArrow ? -1 : 1;
				setPicker({ ...p, confirming: false, selected: Math.max(0, Math.min(pickerRows.length - 1, p.selected + delta)) });
				return;
			}
			if (key?.backspace || key?.delete) {
				setPicker({ ...p, confirming: false, query: p.query.slice(0, -1), selected: 0 });
				return;
			}
			if (typeof input === "string" && input !== "" && !key?.ctrl && !key?.meta && input.trim() !== "") {
				setPicker({ ...p, confirming: false, query: p.query + input, selected: 0 });
			}
			return;
		}

		/* full observatory — Esc means LEAVE from EVERY view (no ladder);
		 * view switches are explicit keys, never an escape itinerary. */
		if (input === "q" || key?.escape) { close?.(); return; }
		if (input === "r") { pull(true); setHint("已刷新"); return; }
		if (input === "t" && pricing.costEnabled) { setMetric((m) => (m === "tokens" ? "cost" : "tokens")); return; }
		if (input === "e") { exportCsv(); return; }
		if (input === "o") { openPicker(); return; }
		if (input === "?") { setHelp(true); return; }
		if (input === "s" && level === "day") { setSort((s) => (s === "time" ? "tokens" : "time")); return; }
		if (input === "y") { zoomTo("year"); return; }
		if (input === "m") { setLevel("month"); return; }
		if (input === "d") { setLevel("day"); return; }
		if (level === "year" && (input === "[" || input === "]")) {
			setYearOffset((o) => {
				const next = input === "[" ? o + 4 : o - 4;
				return Math.max(0, Math.min(YEAR_WEEKS - 8, next));
			});
			return;
		}
		if (key?.return) {
			if (level === "year") setLevel("month");
			else if (level === "month") setLevel("day");
			return;
		}
		/* ↑↓ follow each view's spatial metaphor: the day ledger steps one
		 * DAY; the month grid (rows=weeks × cols=weekdays) steps one day
		 * across / one week down; the year heatmap is the month's TRANSPOSE
		 * (rows=weekdays × cols=weeks), so its arrows swap — "up" is always
		 * one row up ON SCREEN. Shift+↑↓ stays the ±7 fast path. */
		const step = cursorStep(level, key);
		if (step !== 0) {
			setCursor((cur) => {
				let next = shiftDay(cur, step);
				if (next > today) next = today;
				// The year grid only draws the recent window — keep the cursor on it.
				if (level === "year") {
					const { start } = yearWindow();
					if (next < start) next = start;
				}
				return next;
			});
		}
	});

	const ramp = heatRamp(theme);

	/* header */
	const totalText = level === "day" || !cal
		? null
		: metric === "cost" && pricing.costEnabled
			? `窗口合计 ${cal.windowCost.total === null ? "—" : money(cal.windowCost.total, cal.windowCost.estimated)}`
			: `窗口合计 ${fmtTokens(cal.tokens)} tok`;
	const scopeLabel = level === "month"
		? `${monthOf(cursor).slice(0, 4)}年${Number(monthOf(cursor).slice(5, 7))}月`
		: level === "year" ? "近一年" : `${cursor} 周${WEEKDAYS[weekdayOf(cursor)]}`;
	const freshLabel = data?.loadedAt ? `截至 ${clockOf(data.loadedAt)}` : null;
	const header = h(Box, { justifyContent: "space-between", width: "100%" },
		h(Text, { bold: true, color: "accent" }, `✦ pulse · ${data?.project ?? "…"}`),
		h(Box, { gap: 2 },
			totalText ? h(Text, { color: "subtle" }, totalText) : null,
			freshLabel ? h(Text, { color: "inactive" }, freshLabel) : null,
			h(Text, { color: "text" }, scopeLabel)));
	const divider = h(Text, { color: "inactive" }, "─".repeat(Math.max(10, contentW)));
	const hintLine = h(Text, { color: "subtle" },
		(hint ? `${hint}    ` : "")
		+ (level === "day"
			? "y 年 · m 月 · ←→↑↓ 换日(Shift±7) · s 排序 · o 会话 · ? 帮助 · e 导出CSV · Esc/q 关闭"
			: level === "year"
				? `y 年 · m 月 · d 日 · ←→ 换周 · ↑↓ 换日(Shift±7) · Enter 钻取${pricing.costEnabled ? " · t 成本/token" : ""}${cols >= YEAR_GRID_COLS ? "" : " · [ ] 翻页"} · o 会话 · ? 帮助 · e 导出CSV · Esc/q 关闭`
				: `y 年 · m 月 · d 日 · ←→ 换日 · ↑↓ 换周(Shift±7) · Enter 钻取${pricing.costEnabled ? " · t 成本/token" : ""} · o 会话 · ? 帮助 · e 导出CSV · Esc/q 关闭`));

	let body;
	if (state.status === "error") {
		body = h(Text, { color: "error" }, `读取失败：${state.message}`);
	} else if (state.status !== "ok") {
		body = h(Text, { color: "subtle" }, "读取中…");
	} else if (data.empty) {
		body = h(Text, { color: "subtle" }, "本工作区还没有任何会话。全量视图见 dsh web 的用量观测台。");
	} else if (picker) {
		body = renderPicker(kit, {
			rows: pickerRows, picker, cols, termRows, pricing,
		});
	} else if (help) {
		body = renderHelp(kit, { cols, termRows, pricing, level });
	} else if (level === "day") {
		body = renderDay(kit, {
			data, pricing, cursor, sort, contentW, termRows, currentId: channel?.sessionId,
			onStepDay: stepDay,
		});
	} else {
		body = renderCalendar(kit, {
			data, cal, pricing, cursor, metric, level, contentW, termRows, ramp, today, theme, days,
			yearOffset, focusModel, setFocusModel, hoverDay, setHoverDay,
			setCursor, setLevel, onStepWeek,
		});
	}

	/* P0: ultra-wide terminals centered the old layout hard-left and
	 * stranded half the screen — center the capped content column. */
	return h(Box, { flexDirection: "row", justifyContent: "center", width: cols },
		h(Box, { flexDirection: "column", paddingX: 1, width: Math.min(cols, contentW + 2) },
			header, divider, body, h(Text, null, " "), hintLine));
}

/** Pure arrow→day-delta mapping (exported for test/tui-test.mjs): one
 *  screen row or column per press, per the grid each level draws — the
 *  year heatmap is the month grid's transpose, so its ←→ / ↑↓ swap. */
export function cursorStep(level, key) {
	if (!key) return 0;
	if (level === "year") {
		if (key.leftArrow) return -7;
		if (key.rightArrow) return 7;
		if (key.upArrow) return key.shift ? -7 : -1;
		if (key.downArrow) return key.shift ? 7 : 1;
		return 0;
	}
	const unit = level === "day" ? 1 : 7;
	if (key.leftArrow) return -1;
	if (key.rightArrow) return 1;
	if (key.upArrow) return key.shift ? -7 : -unit;
	if (key.downArrow) return key.shift ? 7 : unit;
	return 0;
}

/* ------------------------------------------------------------------ */
/* composition                                                         */
/* ------------------------------------------------------------------ */

/** Entry intent staged by command handlers before the scene opens; the
 *  scene consumes it once on mount (single TUI process — module state is
 *  the cheapest safe channel into a props-less scene registry). */
let bootIntent = { kind: "mini" };

function takeBootIntent() {
	const b = bootIntent ?? { kind: "mini" };
	bootIntent = { kind: "mini" };
	return b;
}

export async function apply(ctx, config = {}) {
	// 1) scene — soft probe, degrade silently when the extensions stack is absent
	const scenes = ctx.get("tuiScenes", false);
	const sceneComponent = makeSceneComponent(ctx, config);
	/** Idempotent (re-)registration; tolerates registry wipes after reloads. */
	const registerScene = () => {
		if (!scenes || typeof scenes.register !== "function") return false;
		try {
			const dispose = scenes.register({
				id: "pulse",
				title: "用量观测台",
				titles: { "zh-CN": "用量观测台", en: "Usage observatory" },
				component: sceneComponent,
			}, ctx);
			// cordis `effect(callback)` invokes the callback immediately and
			// treats its RETURN value as the cleanup — hand it a closure that
			// yields the disposer, never the disposer itself.
			if (typeof dispose === "function") ctx.effect(() => dispose, "pulse-tui: scene");
			return true;
		} catch (error) {
			// A duplicate id after a hot reload means we are still registered.
			if (!/already registered/i.test(String(error?.message))) {
				ctx.logger?.warn?.(`pulse-tui: scene registration failed: ${error?.message ?? error}`);
				return false;
			}
			return true;
		}
	};
	registerScene();

	/** Stage the entry intent, self-heal the registration, open the scene. */
	const openScene = async (intent) => {
		const runtime = ctx.get("tuiScenes", false);
		if (!runtime || typeof runtime.open !== "function") {
			return { kind: "error", text: "用量观测台不可用（tuiScenes 服务缺失）" };
		}
		bootIntent = intent;
		const opened = runtime.open("pulse") === true
			|| (registerScene(), runtime.open("pulse") === true);
		if (!opened) {
			return { kind: "error", text: "用量观测台场景打开失败（scene 注册被拒绝，见启动日志 pulse-tui: 行）" };
		}
		return { kind: "success" };
	};

	// 2) commands — /pulse and alt+p TOGGLE the prompt-top strip (the real
	// "mini card above the input"); the sub-commands open the full scene
	// directly. Without the tuiStatus seam, /pulse degrades to the scene.
	setPulseOpenRef(openScene);
	stripStore.ctx = ctx;
	stripStore.entryConfig = config;
	const today = todayDay();
	const openFullToday = { kind: "full", level: "day", day: today };
	const toggleStrip = async () => {
		if (pulseStripToggle()) return { kind: "success" };
		return openScene(openFullToday);
	};
	const commandDefs = [
		{ name: "pulse", description: "用量观测台：迷你卡开关（输入框上方 · 点击进全量）", handler: toggleStrip },
		{ name: "pulse-day", description: "用量观测台：今日日视图（全量）", intent: openFullToday },
		{ name: "pulse-month", description: "用量观测台：本月月视图（全量）", intent: { kind: "full", level: "month" } },
		{ name: "pulse-year", description: "用量观测台：近一年热力图（全量）", intent: { kind: "full", level: "year" } },
		{ name: "pulse-cost", description: "用量观测台：今日成本口径（全量）", intent: { kind: "full", level: "day", metric: "cost", day: today } },
		{ name: "pulse-sessions", description: "用量观测台：切换本工作区会话", intent: { kind: "picker" } },
	];
	const host = ctx.get("tuiPluginHost", false);
	let mediatedDown = false;
	const registerOne = (definition) => {
		if (host && typeof host.registerCommand === "function") {
			try {
				host.registerCommand(ctx, definition);
				return true;
			} catch (error) {
				// dsh-tui 0.13+ mediates registration through a manifest-backed
				// identity; without admission every mediated call throws. Fall
				// through to the host-documented C-070 boundary — direct
				// `commands.register` stays unattributed — warning once per
				// apply, not once per command.
				if (!mediatedDown) {
					mediatedDown = true;
					ctx.logger?.warn?.(`pulse-tui: mediated command registration unavailable (${error?.message ?? error}) — falling back to direct commands.register (C-070, unattributed)`);
				}
			}
		}
		const commands = ctx.get("commands", false);
		if (commands && typeof commands.register === "function") {
			try {
				commands.register(definition);
				return true;
			} catch (error) {
				ctx.logger?.warn?.(`pulse-tui: command /${definition.name} registration failed: ${error?.message ?? error}`);
				return false;
			}
		}
		return false;
	};
	let registered = 0;
	for (const def of commandDefs) {
		if (registerOne({ name: def.name, description: def.description, handler: def.handler ?? (async () => openScene(def.intent)) })) registered += 1;
	}
	if (registered === 0) {
		ctx.logger?.warn?.("pulse-tui: no command surface found — /pulse not registered");
	}
	// Opt-in smoke diagnostic (PULSE_TUI_DEBUG=1): one stderr line asserting
	// seam visibility, command registration, and the shape of the data seams
	// (sessionQuery reachability + the live session's log length via the
	// `sessions` store). Production stays silent.
	if (process.env.PULSE_TUI_DEBUG) {
		const seam = (name) => {
			try { return ctx.get(name, false) ? "ok" : "absent"; } catch { return "blocked"; }
		};
		let live = "no-live-session";
		try {
			const listed = await ctx.get("sessionQuery", false)?.listSessions?.();
			const entry = (Array.isArray(listed) ? listed : listed?.items ?? []).find((item) => item?.live === true);
			const session = entry ? ctx.get("sessions", false)?.get?.(entry.header?.id) : undefined;
			const seq = Number(session?.seq);
			live = !entry ? "no-live-session"
				: session === undefined ? "sessions-store-miss"
				: `seq=${Number.isSafeInteger(seq) ? seq : "absent"}`;
		} catch (error) {
			live = `probe-failed:${error?.message ?? error}`;
		}
		process.stderr.write(`[pulse-tui] tuiScenes=${seam("tuiScenes")} tuiPluginHost=${seam("tuiPluginHost")} tuiStatus=${seam("tuiStatus")} tuiShortcuts=${seam("tuiShortcuts")} commands=${seam("commands")} sessionQuery=${seam("sessionQuery")} sessions=${seam("sessions")} | commands registered=${registered}/6 | live ${live}\n`);
	}

	// 3) global shortcut — alt+p toggles the strip (modifier combos only,
	// plain-chat state; the host enforces both rules).
	const shortcuts = ctx.get("tuiShortcuts", false);
	if (shortcuts && typeof shortcuts.register === "function") {
		try {
			const dispose = shortcuts.register("alt+p", { description: "pulse 迷你卡开关（输入框上方）", handler: toggleStrip }, ctx);
			if (typeof dispose === "function") ctx.effect(() => dispose, "pulse-tui: alt+p");
		} catch (error) {
			ctx.logger?.warn?.(`pulse-tui: alt+p registration failed: ${error?.message ?? error}`);
		}
	}

	// 4) plugin teardown dismisses the strip — a stale registration would
	// outlive the fold cache and render from a dead ctx.
	try {
		ctx.effect(() => () => pulseStripToggle(false), "pulse-tui: strip teardown");
	} catch { /* effect ledger unavailable — teardown best-effort */ }
}

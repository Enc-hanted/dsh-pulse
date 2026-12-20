/**
 * TUI face — strip view: the prompt-top mini card's display component
 * (pure presentation). All numbers come from the store snapshot via
 * `useSyncExternalStore`; the priority-ordered quick-display segment
 * selection and greedy packing live here so they can be exercised
 * without the store's poll machinery. Reads only — it never writes the
 * store's mutable state (that direction stays in strip-store.js, which
 * receives the mounted component injected by strip.js).
 */

import {
	todayDay, miniCardModel, makePricing,
	FOOT_WARN_PCT, pickFootSource, quotaLeadWindow,
} from "./data.js";
import { displayWidth, fitDisplay, fmtTokens, money, sparkTrend } from "./draw.js";
import { stripStore, pulseStripToggle } from "./strip-store.js";

export function makeStripComponent() {
	return function PulseStrip(props) {
		const { React, ui } = props;
		const h = React.createElement;
		const Box = ui.Box, Text = ui.Text;
		const snap = React.useSyncExternalStore(
			(listener) => stripStore.subscribe(listener),
			() => stripStore.getSnap(),
		);
		const data = snap.status === "ok" ? snap.data : null;
		const today = todayDay();
		const pricing = snap.pricing ?? makePricing({});
		const mini = data && !data.empty ? miniCardModel(data, pricing, today, stripStore.lastSeenSessionId) : null;

		const openFull = () => stripStore.pulseOpenRef?.({ kind: "full", level: "day", day: today });
		const dismiss = (event) => { event?.stopImmediatePropagation?.(); pulseStripToggle(false); };

		/* Framed card, × on the RIGHT SIDE, vertically centered — the same
		 * affordance idiom as the host composer's side icon. borderStyle
		 * draws the frame (adapts to the slot, never overflows it: a manual
		 * frame sized `cols-2` wrapped its corner out of the card). Rows:
		 * border top/bottom + 1 dense content line = 3 = the host cap. */
		const size = ui.useTerminalSize?.() ?? {};
		const cols = Number(size?.columns) || 80;
		const innerW = Math.max(24, cols - 10); // slot padding + borders + side column safety margin
		const rows = [];
		if (snap.status === "error") {
			rows.push([h(Text, { key: "err", color: "error" }, fitDisplay(`pulse 读取失败：${snap.message}`, innerW))]);
		} else if (snap.status !== "ok" || !mini) {
			rows.push([h(Text, { key: "load", color: "subtle" }, "pulse 统计中…")]);
		} else if (data.empty) {
			rows.push([h(Text, { key: "empty", color: "subtle" }, "本工作区还没有任何会话")]);
		} else {
			const t = mini.today;
			const m = mini.month;
			// Priority-ordered segments; greedy packing against innerW.
			const wanted = [];
			// The quick-display source leads — same selection the web footer
			// shows (config footSource, shared reader seam).
			const quick = snap.quick ?? null;
			const footSrc = quick !== null ? pickFootSource(quick.footSource ?? "", quick.balance ?? null, quick.quota?.providers) : null;
			if (footSrc !== null && footSrc.kind === "official" && footSrc.balance?.ok === true) {
				wanted.push({ text: `余 ${money(footSrc.balance.total, false)}` });
			} else if (footSrc !== null && footSrc.kind === "quota" && footSrc.entry !== null && footSrc.entry !== undefined) {
				const pct = quotaLeadWindow(footSrc.entry)?.usedPct;
				if (pct !== null && pct !== undefined) {
					wanted.push({ text: `${footSrc.entry.plan?.name ?? footSrc.entry.label ?? footSrc.route} ${Math.round(pct)}%`, color: pct >= FOOT_WARN_PCT ? "warning" : undefined });
				}
			}
			wanted.push({ text: t.all.count === 0
				? "今日 — 无用量"
				: `今日 ${fmtTokens(t.all.tok)} tok ${money(t.all.cost, t.all.estimated)} · ${t.all.count} 会话` });
			wanted.push({ text: `本月 ${fmtTokens(m.tok)} tok${pricing.costEnabled ? ` ${money(m.cost, m.estimated)}` : ""}` });
			if (pricing.costEnabled && m.unpricedPct > 0) {
				wanted.push({ text: `⚠未计价${Math.round(m.unpricedPct * 100)}%·${m.unpricedCount}模型`, color: "warning" });
			}
			// The ● marker needs the live session id — stashed by the scene.
			// Unknown means NO split: inventing one would be a lie.
			if (t.hasCurrent) {
				wanted.push({ text: t.current
					? `● 当前 ${fmtTokens(t.current.tok)} tok ${money(t.current.cost, t.current.estimated)}${t.all.tok > 0 ? ` 占${Math.round((t.current.tok / t.all.tok) * 100)}%` : ""}`
					: "● 当前 今日暂无用量", color: "subtle" });
			}
			if (m.series.some((v) => v > 0)) {
				wanted.push({ text: `${sparkTrend(m.series)}${m.peakDay ? ` 峰${m.peakDay.slice(5)}` : ""}`, color: "accent" });
			}
			wanted.push({ text: t.others.count > 0
				? `○ 其余 ${t.others.count} 会话 ${fmtTokens(t.others.tok)} tok`
				: `○ 今日无${t.hasCurrent ? "其他" : ""}会话`, color: "inactive" });
			const sep = " · ";
			const chosen = [];
			let used = 0;
			for (const part of wanted) {
				const add = (chosen.length > 0 ? displayWidth(sep) : 0) + displayWidth(part.text);
				if (used + add > innerW && chosen.length >= 2) break;
				chosen.push(part);
				used += add;
			}
			const cells = [];
			chosen.forEach((part, i) => {
				if (i > 0) cells.push(h(Text, { key: `s${i}`, color: "inactive" }, sep));
				cells.push(h(Text, { key: `p${i}`, color: part.color }, part.text));
			});
			rows.push(cells);
		}
		return h(Box, {
			flexDirection: "row",
			borderStyle: "round",
			borderColor: "subtle",
			onClick: openFull,
		},
			h(Box, { flexDirection: "column", flexGrow: 1, justifyContent: "center" },
				...rows.map((cells, i) => h(Box, { key: `r${i}` }, ...cells))),
			h(Box, {
				flexDirection: "column", justifyContent: "center", flexShrink: 0,
				onClick: dismiss,
			}, h(Text, { color: "subtle" }, "× ")));
	};
}

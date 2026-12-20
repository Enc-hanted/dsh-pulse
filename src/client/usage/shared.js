/**
 * usage/shared.js — 用量页各拆分模块共用的小工具（纯移动，无逻辑变化）。
 *
 * bucketTotal（四类 Token 求和）、fmtDurShort（ms/s/m+s 短时长）、
 * shortArg / clipText（截断）、clamp01。供 usage/ 下 overview /
 * turn-page / step-mix / treemap 与 usage-view.js 本体取用。
 */

		export const bucketTotal = (b) => (b?.input || 0) + (b?.output || 0) + (b?.cacheRead || 0) + (b?.cacheWrite || 0);

		export const fmtDurShort = (ms) => {
			if (!Number.isFinite(ms)) return "—";
			if (ms < 1000) return `${Math.round(ms)}ms`;
			if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
			return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
		};
		export const shortArg = (s) => { const flat = String(s ?? "").replace(/\s+/g, " ").trim(); return flat.length > 110 ? `${flat.slice(0, 110)}…` : flat; };
		export const clipText = (s, cap = 26) => { const a = Array.from(String(s ?? "")); return a.length > cap ? `${a.slice(0, cap).join("")}…` : String(s ?? ""); };
		export const clamp01 = (v) => Math.min(1, Math.max(0, v));

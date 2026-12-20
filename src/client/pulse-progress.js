import { jsx } from "./react.js";
import { fill } from "./i18n.js";
import { progressRatio } from "../progress.js";

/**
 * 统一的加载进度视觉。确定进度只在协议真的给了 done/total 时出现；未知阶段
 * 沿用同一轨道的不确定动画。三处调用方（用量页、观测台、快显）只共享这个
 * 展示组件，不互相依赖页面结构。
 */

export function progressText(progress = null, t = null, fallback = null) {
  const phase = progress !== null && typeof progress === "object" ? progress.phase : null;
  if (phase === "sessions" && t !== null) {
    const total = Number(progress.total);
    const done = Number(progress.done);
    if (Number.isFinite(total) && total > 0 && Number.isFinite(done)) {
      return fill(t("progressSessions"), { done: Math.max(0, Math.min(Math.floor(done), Math.floor(total))), total: Math.floor(total) });
    }
  }
  if (phase === "finalizing" && t !== null) return t("progressFinalizing");
  if (phase === "read" && t !== null) return t("progressSessionRead");
  if ((phase === "events" || phase === "steps") && t !== null) {
    const total = Number(progress.total);
    const done = Number(progress.done);
    if (Number.isFinite(total) && total > 0 && Number.isFinite(done)) {
      return fill(t(phase === "events" ? "progressSessionEvents" : "progressSessionSteps"), {
        done: Math.max(0, Math.min(Math.floor(done), Math.floor(total))), total: Math.floor(total),
      });
    }
    return t("progressSessionBuild");
  }
  if (phase === "build" && t !== null) return t("progressSessionBuild");
  if (fallback !== null && fallback !== undefined) return fallback;
  return t !== null ? t("loading") : "";
}

export function PulseProgress({ progress = null, t = null, label = null, compact = false }) {
  const ratio = progressRatio(progress);
  const determinate = ratio !== null;
  const text = label ?? progressText(progress, t);
  const pct = determinate ? Math.max(0, Math.min(100, ratio * 100)) : 0;
  const aria = determinate
    ? { "aria-valuemin": 0, "aria-valuemax": progress.total, "aria-valuenow": progress.done }
    : {};
  return jsx("div", {
    className: `dp_prog${compact ? " dp_progCompact" : ""}`,
    role: "progressbar",
    "aria-label": text !== "" ? text : undefined,
    "data-dp-progress": determinate ? "determinate" : "indeterminate",
    ...aria,
    children: jsx("span", {
      className: "dp_progFill",
      style: determinate ? { width: `${pct}%` } : undefined,
    }),
  });
}

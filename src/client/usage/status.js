import { jsx, jsxs } from "../react.js";
import { primitives, isComponent } from "../adapter.js";
import { fill } from "../i18n.js";
import { PulseProgress, progressText } from "../pulse-progress.js";

/**
 * usage/status.js — 用量页的加载 / 错误 / 空态组件（纯移动）。
 *
 * UsageLoading 走宿主标准 activity shimmer（无该原语降级纯文本）；
 * UsageError / UsageNoData 是 payload 拉取失败与无数据的诚实空态，
 * 类名与文案 key 与拆分前逐字相同。
 */

		/** Loading screen with the host's standard activity shimmer. */
		export function UsageLoading({ t, label = null, hint = null, progress = null }) {
			const Shimmer = primitives.TextShimmer;
			const text = label ?? t("usageLoading");
			const hintText = hint ?? t("usageLoadingHint");
			const detail = progress !== null && progress !== undefined ? progressText(progress, t, "") : "";
			return jsxs("div", { className: "dp_uvLoading", role: "status", "aria-busy": "true", children: [
				isComponent(Shimmer)
					? jsx(Shimmer, { active: true, children: text })
					: jsx("span", { children: text }),
				jsx("span", { className: "dp_uvLoadingHint", children: hintText }),
				jsx(PulseProgress, { progress, t, label: detail !== "" ? detail : text }),
				detail !== "" && jsx("span", { className: "dp_uvLoadingProgress", children: detail }),
			] });
		}

		/** 会话 payload 拉取失败：错误原文交回给调用方的 locale 模板。 */
		export function UsageError({ t, error }) {
			return jsx("div", { className: "dp_uvErr", children: fill(t("usageLoadFailed"), { err: error }) });
		}

		/** 会话没有任何可数的用量。 */
		export function UsageNoData({ t }) {
			return jsx("div", { className: "dp_uvMsg", children: t("usageNoData") });
		}

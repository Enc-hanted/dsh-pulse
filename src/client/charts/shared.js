import { jsx, jsxs } from "../react.js";
import { primitives } from "../adapter.js";
		//#region chart internals — helpers shared by the charts in this
		// directory only (imported from ./charts/*.js, never re-exported
		// through the charts.js barrel: not public API).

		/** The hover tip's edge flip: clamp left near the start, right near the
	 *  end, centered otherwise. `near` is the edge zone in rows (the 24-hour
	 *  chart widens it). */
		export function tipOffset(hover, len, near = 2) {
			if (hover < near) return { left: "0" };
			if (hover >= len - near) return { left: "0", transform: "translateX(-100%)" };
			return { left: "0", transform: "translateX(-50%)" };
		}

		/** Shared chart prelude: three gridlines + the caller's axis labels +
		 *  the empty state — the skeleton every chart face repeated. Labels stay
		 *  at the call sites on purpose: the stations disagree on WHEN labels
		 *  show (tokens unconditionally, money only over a nonzero max). */
		export function chartPrelude(labels, empty, t) {
			return [
				jsx("div", { key: "g0", className: "dp_gridline dp_g0" }),
				jsx("div", { key: "g50", className: "dp_gridline dp_g50" }),
				jsx("div", { key: "g100", className: "dp_gridline dp_g100" }),
				...labels,
				empty && jsxs("div", { key: "empty", className: "dp_emptyChart", children: [
					jsx(primitives.IconDataOutline16, { size: 20 }),
					jsx("span", { children: t("cacheNa") }),
				] }),
			];
		}

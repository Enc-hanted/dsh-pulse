import { jsx, jsxs } from "../react.js";
import { moneyCny } from "../../view.js";
		//#region recon-table — the official-vs-estimate reconciliation table

		/**
		 * The reconciliation detail table, living in the consumption card's
		 * expansion: per-day official spend vs the local estimate and their
		 * gap — pure numbers, no attribution copy. Sparse days (a snapshot
		 * gap spans them; their official figure is an interval estimate)
		 * carry an ≈ prefix, and a day breaching the drift gates reads in
		 * the danger color. Nothing here adjusts anything.
		 */
		export function ReconTable({ rows, t }) {
			const list = (Array.isArray(rows) ? rows : []).filter((r) => r !== null && typeof r === "object");
			if (list.length === 0) return null;
			return jsxs("div", { className: "dp_consRecon", children: [
				jsx("div", { className: "dp_panelTitle", children: t("reconTableTitle") }),
				jsxs("div", { className: "dp_qTable", children: [
					jsxs("div", { className: "dp_qTr", children: [
						jsx("span", { className: "dp_qTh", children: t("reconColDay") }),
						jsx("span", { className: "dp_qTh", children: t("reconColOfficial") }),
						jsx("span", { className: "dp_qTh", children: t("reconColEst") }),
						jsx("span", { className: "dp_qTh", children: t("reconColGap") }),
					] }),
					list.map((row) => {
						const est = (row.est || 0) + (row.aux || 0);
						const official = Number.isFinite(row.official) ? row.official : null;
						const drifted = official !== null && row.sparse !== true
							&& Math.abs(row.gap ?? 0) >= 0.1 && Math.abs(row.gap ?? 0) >= 0.15 * official;
						return jsxs("div", { className: "dp_qTr", children: [
							jsx("span", { className: "dp_qTd dp_qTdFirst", children: row.key }),
							jsx("span", { className: "dp_qTd", children: official === null ? "—" : `${row.sparse === true ? "≈" : ""}${moneyCny(official)}` }),
							jsx("span", { className: "dp_qTd", children: moneyCny(est) }),
							jsx("span", { className: `dp_qTd${drifted ? " dp_reconGapBad" : ""}`, children: row.gap === null ? "—" : `${(row.gap ?? 0) > 0 ? "+" : ""}${moneyCny(row.gap ?? 0)}` }),
						] }, row.key);
					}),
				] }),
			] });
		}

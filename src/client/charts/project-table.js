import { jsx, jsxs } from "../react.js";
import { fill } from "../i18n.js";
import { fmtTokens } from "../stores/format.js";
		//#region project-table — the ranked project table

		/** Ranked table of heaviest projects with share bars (row cap from payload `topProjects`). */
		export function ProjectTable({ projects, topProjects, onSelect, t }) {
			const cap = Number(topProjects) > 0 ? Math.floor(Number(topProjects)) : 8;
			const rows = (Array.isArray(projects) ? projects : []).slice(0, cap);
			const max = rows.reduce((m, r) => Math.max(m, r.total || 0), 0) || 1;
			const clickable = typeof onSelect === "function";
			return jsxs("div", { className: "dp_table", children: [
				jsxs("div", { className: "dp_tableRow dp_tableHead", children: [
					jsx("span", { children: t("colRank") }),
					jsx("span", { children: t("colProject") }),
					jsx("span", { className: "dp_thNum", children: t("colSessions") }),
					jsx("span", { className: "dp_thNum", children: t("colTokens") }),
					jsx("span", { children: "" }),
				] }),
				rows.map((row, i) => {
					const total = row.total || 0;
					const inSide = (row.input || 0) + (row.cacheRead || 0) + (row.cacheWrite || 0);
					const name = row.project === null || row.project === undefined || row.project === ""
						? t("noWorkspace") : row.project;
					const projectCell = clickable
						? jsx("button", {
							type: "button", className: "dp_tableName dp_tableNameBtn", title: name,
							onClick: () => onSelect(row.project),
							children: name,
						})
						: jsx("span", { className: "dp_tableName", title: name, children: name });
					return jsxs("div", { className: "dp_tableRow", children: [
						jsx("span", { className: "dp_tableRank", children: String(i + 1) }),
						projectCell,
						jsx("span", { className: "dp_tableNum", children: String(row.sessions || 0) }),
						jsx("span", {
							className: "dp_tableTokens",
							title: `${fill(t("inOf"), { n: fmtTokens(inSide) })} / ${fill(t("outOf"), { n: fmtTokens(row.output || 0) })}`,
							children: fmtTokens(total),
						}),
						jsx("span", { className: "dp_tableTrack", children: jsx("span", { className: "dp_barRowTrack", children: jsx("span", { className: "dp_barRowFill", style: { width: `${(total / max) * 100}%` } }) }) }),
					] }, `${row.project ?? ""}#${i}`);
				}),
			] });
		}

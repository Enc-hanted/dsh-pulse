import { accentEntryOf, ymd } from "./../view.js";
		//#region stats-utils — non-chart statistics helpers shared by the
		// dashboard surfaces (hero card, slots, charts)

		/** Accent fill for a (provider, model) pair — the three identity forms
		 *  the surfaces actually hold: composite key, family-rolled key, bare id.
		 *  One lookup for every call site, so no chart can colour a segment by a
		 *  different identity than its own legend. */
		export function accentOf(map, provider, model, fallback = "var(--dsw-alias-label-tertiary)") {
			return accentEntryOf(map, provider, model)?.fill ?? fallback;
		}

		/** Aggregate day cost rows into week (Monday-anchored) or month rows
		 *  for the 90-day / 1-year cost trend. Peak/off-peak and per-model
		 *  cost sums fold; each period keeps its start/end day keys so the
		 *  drill header can show the covered range. Day granularity is a
		 *  pass-through. */
		export function costPeriodRows(rows, bucket) {
			const list = Array.isArray(rows) ? rows : [];
			if (bucket !== "week" && bucket !== "month") return list;
			const map = new Map();
			const out = [];
			for (const row of list) {
				let key;
				let start = row.key;
				if (bucket === "month") {
					key = row.key.slice(0, 7);
				} else {
					const [y, m, d] = [Number(row.key.slice(0, 4)), Number(row.key.slice(5, 7)), Number(row.key.slice(8, 10))];
					const monday = new Date(y, m - 1, d - ((new Date(y, m - 1, d).getDay() + 6) % 7));
					start = ymd(monday.getFullYear(), monday.getMonth() + 1, monday.getDate());
					key = start;
				}
				let acc = map.get(key);
				if (acc === undefined) {
					acc = { key, start, end: row.key, peak: 0, offpeak: 0, byModel: new Map() };
					map.set(key, acc);
					out.push(acc);
				}
				acc.end = row.key;
				acc.peak += row.peak || 0;
				acc.offpeak += row.offpeak || 0;
				if (row.byModel instanceof Map) row.byModel.forEach((bm, mk) => {
					const prev = acc.byModel.get(mk) ?? { model: bm.model, provider: bm.provider, cost: 0 };
					prev.cost += bm.cost;
					acc.byModel.set(mk, prev);
				});
			}
			return out;
		}

		/** Runway: balance total divided by the average of the most recent
		 *  known daily spends (≤7 days of the official reconciliation
		 *  series). CNY only — a foreign-currency balance can't be compared
		 *  with the CNY spend series. Shared by the balance bar and the chip. */
		export function balanceRunwayDays(data, series) {
			if (data?.currency !== "CNY") return null;
			const total = Number(data.total);
			if (!(total > 0)) return null;
			const spends = (Array.isArray(series) ? series : [])
				.map((row) => (Number.isFinite(row?.spend) && row.spend > 0 ? row.spend : null))
				.filter((v) => v !== null)
				.slice(-7);
			if (spends.length === 0) return null;
			return Math.max(1, Math.floor(total / (spends.reduce((a, b) => a + b, 0) / spends.length)));
		}

		/** Resolve the workspace label a focus session belongs to: prefer the
		 *  payload's own session record (it carries the host's configured
		 *  projectDepth label verbatim), then fall back to trailing-segment
		 *  labels derived from the session's cwd, depth 1..3, against the
		 *  projects the payload actually knows. `null` = not resolvable yet. */
		export function focusProjectLabel(data, focus) {
			if (focus === null || !Array.isArray(data?.sessions)) return null;
			const id = focus.id === null || focus.id === undefined ? "" : String(focus.id);
			if (id !== "") {
				const own = data.sessions.find((s) => s?.id !== null && s?.id !== undefined && String(s.id) === id);
				if (typeof own?.project === "string" && own.project !== "") return own.project;
			}
			const cwd = typeof focus.cwd === "string" ? focus.cwd : "";
			if (cwd === "") return null;
			const parts = cwd.split(/[\\/]/).filter((p) => p.length > 0);
			for (let d = 1; d <= Math.min(3, parts.length); d += 1) {
				const label = parts.slice(-d).join("/");
				if (data.sessions.some((s) => s?.project === label)) return label;
			}
			return null;
		}

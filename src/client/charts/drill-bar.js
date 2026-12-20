import { useEffect, useRef, useState } from "../react.js";
import { useEscape } from "../stores/escape.js";
		//#region drill-bar — the ONE column-drill skeleton shared by the bucket chart and the cost trend panel

		/** The drill grammar both bar charts speak (R5-4, extracted verbatim):
		 *  clicking a column sweeps a full-width bar out of its on-screen
		 *  span (seed 入场), the FIRST arrival of data never pops the drill
		 *  (退出保留: a restored drill waits for exactly that data), a new
		 *  window/dimension invalidates it, and Escape unwinds level by
		 *  level — `escapeDeeper` consumes an inner level (the bucket's
		 *  pinned model split) before the drill itself closes. The escape
		 *  path stays flagged on `onDrillChange(null, true)` so the exit-
		 *  cascade collapse never overwrites the view snapshot. Panels keep
		 *  only their render differences; `onEnter` / `onExit` / `onReset`
		 *  are where each panel clears its own hover/pin transient state,
		 *  matching its original per-site behavior. */
		export function useBarDrill({ rows, drilled, onDrillChange, deps, isEmpty = null, onEnter = null, onExit = null, onReset = null, escapeDeeper = null }) {
			const [drillIdx, setDrillIdx] = useState(() => (typeof drilled === "number" ? drilled : null));
			const [seed, setSeed] = useState(null);
			const outerRef = useRef(null);
			const exitDrill = (viaEscape = false) => {
				setDrillIdx(null);
				onExit?.();
				onDrillChange?.(null, viaEscape);
			};
			// A new window or dimension invalidates the drilled day. The FIRST
			// arrival of data does not: a restored drill (退出保留) waits for
			// exactly this data — reporting null on mount would wipe the seed
			// one tick after the panel reopens.
			const dataReadyRef = useRef(false);
			useEffect(() => {
				if (!dataReadyRef.current) {
					if (rows.length === 0) return;
					dataReadyRef.current = true;
					if (drillIdx !== null && rows[drillIdx] === undefined) exitDrill();
					return;
				}
				onReset?.();
				setDrillIdx(null);
				onDrillChange?.(null);
			}, deps);
			// The drill bar starts at the clicked column's on-screen span and
			// sweeps to full width; clearing the seed lets the transition run.
			useEffect(() => {
				if (drillIdx === null || seed === null) return undefined;
				const frame = requestAnimationFrame(() => setSeed(null));
				return () => cancelAnimationFrame(frame);
			}, [drillIdx, seed]);
			// Escape unwinds level by level: an inner focus level first (via
			// escapeDeeper), then the drill itself.
			useEscape(drillIdx !== null, () => {
				if (escapeDeeper?.() === true) return;
				exitDrill(true);
			}, { target: "window" });
			const enterDrill = (i, e) => {
				// Empty columns have nothing to break down — stay inert (the
				// zero stub and hover totals still render).
				const row = rows[i];
				if (row === undefined || (isEmpty !== null && isEmpty(row, i))) return;
				const rect = e.currentTarget.getBoundingClientRect();
				const outerRect = outerRef.current?.getBoundingClientRect();
				const outerW = outerRect?.width || 0;
				onEnter?.();
				setSeed(outerW > 0 ? { x: rect.left - outerRect.left, scale: Math.max(0.02, rect.width / outerW) } : null);
				setDrillIdx(i);
				onDrillChange?.(i);
			};
			const seedStyle = seed !== null
				? { transform: `translateX(${seed.x}px) scaleX(${seed.scale})` }
				: undefined;
			return { drillIdx, enterDrill, exitDrill, seedStyle, outerRef };
		}

		/** The model-stack fold both panels share: heavy-first entries cut to
		 *  the top-`cap` named models plus ONE 「其他」 remainder carrying the
		 *  folded four-field token split (tk), every fill from the shared
		 *  accent map so colors agree across cards. Entries arrive already
		 *  filtered to tokens > 0; sorting, the cut and the fold live here. */
		export function topSegments(entries, accentFor, cap = 4, otherFill = "var(--dsw-alias-label-tertiary)") {
			const sorted = [...entries].sort((a, b) => b.tokens - a.tokens);
			const top = sorted.slice(0, cap);
			const restRows = sorted.slice(cap);
			const restTokens = restRows.reduce((s, seg) => s + seg.tokens, 0);
			if (restTokens > 0) top.push({
				key: "__other__", bare: "", provider: "", tokens: restTokens,
				tk: restRows.reduce((acc, seg) => {
					acc.input += seg.tk?.input || 0;
					acc.output += seg.tk?.output || 0;
					acc.cacheRead += seg.tk?.cacheRead || 0;
					acc.cacheWrite += seg.tk?.cacheWrite || 0;
					return acc;
				}, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
			});
			return top.map((seg) => ({
				...seg,
				cls: "dp_segModel",
				fill: seg.key === "__other__" || seg.bare === "" ? otherFill : accentFor(seg.provider, seg.bare, otherFill),
			}));
		}

		//#endregion

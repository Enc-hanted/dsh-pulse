import { useEffect, useState } from "../react.js";
import { MAX_SESSION_BREAKS } from "../../view.js";
import { loadSessionDetailSnapshot, saveSessionDetailSnapshot } from "../stores/preferences.js";

/**
 * Session break analysis state shared by the persistent usage stage, the
 * curve, the StepMix turn layer and the analysis footer. One session id owns
 * one list: switching root/family/subagent re-seeds from that session's
 * snapshot; staying on the same session survives overview/turn/spotlight
 * layer swaps because this hook is owned by PulseUsageView, never by a plot.
 *
 * @param {string|null} sessionId
 * @returns {{
 *   breaks: number[], breakArmed: boolean, setBreakArmed: Function,
 *   armBreak: Function, commitBreak: Function, removeBreak: Function,
 *   breakArmDisabled: boolean
 * }}
 */
export function useSessionBreaks(sessionId) {
	const [breaks, setBreaks] = useState(() => loadSessionDetailSnapshot(sessionId)?.breaks ?? []);
	const [breakArmed, setBreakArmed] = useState(false);
	useEffect(() => {
		setBreaks(loadSessionDetailSnapshot(sessionId)?.breaks ?? []);
		setBreakArmed(false);
	}, [sessionId]);
	const commitBreak = (t) => {
		if (!Number.isFinite(t)) return;
		setBreaks((prev) => {
			if (prev.length >= MAX_SESSION_BREAKS || prev.includes(t)) return prev;
			const next = [...prev, t].sort((a, b) => a - b);
			saveSessionDetailSnapshot(sessionId, next);
			return next;
		});
	};
	const removeBreak = (bt) => {
		setBreaks((prev) => {
			const next = prev.filter((b) => b !== bt);
			saveSessionDetailSnapshot(sessionId, next);
			return next;
		});
	};
	/** Toggle on a bare call / click event; a boolean explicitly arms/disarms
	 *  (CurveCanvas's post-placement `breakArmToggle(false)`). */
	const armBreak = (next) => setBreakArmed((v) => (typeof next === "boolean" ? next : !v));
	return { breaks, breakArmed, setBreakArmed, armBreak, commitBreak, removeBreak, breakArmDisabled: breaks.length >= MAX_SESSION_BREAKS };
}

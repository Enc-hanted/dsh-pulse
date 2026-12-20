/**
 * Stage-level wheel ownership across overview ↔ Step transitions.
 *
 * The stage body is the one persistent DOM element that survives both the
 * mode switch and the 200ms crossfade. Its native non-passive wheel listener
 * therefore remains the single owner of wheel input while the active layer
 * content changes. The current layer registers its wheel handler by mode;
 * events that land between the first exit tick and the incoming handler's
 * registration are queued briefly (and their default is already prevented),
 * then replayed into the incoming handler so a continuous trackpad gesture
 * never falls through to page scrolling and never loses zoom steps.
 */
export function createStageWheelBridge() {
	let host = null;
	let mode = null;
	let seq = 0;
	let revision = 0;
	let active = null;
	const pending = [];
	const PENDING_MAX = 16;
	const PENDING_TTL_MS = 320;

	const onHostWheel = (e) => {
		if (e && typeof e.preventDefault === "function") e.preventDefault();
		if (active !== null && active.mode === mode) {
			active.handler(cloneWheel(e));
			return;
		}
		const wheelStamp = Date.now();
		while (pending.length > 0 && wheelStamp - pending[0].at > PENDING_TTL_MS) pending.shift();
		if (pending.length >= PENDING_MAX) pending.shift();
		pending.push({ at: wheelStamp, event: cloneWheel(e) });
	};
	function cloneWheel(e) {
		return {
			clientX: Number(e?.clientX) || 0,
			clientY: Number(e?.clientY) || 0,
			deltaX: Number(e?.deltaX) || 0,
			deltaY: Number(e?.deltaY) || 0,
			deltaMode: Number(e?.deltaMode) || 0,
			ctrlKey: e?.ctrlKey === true,
			shiftKey: e?.shiftKey === true,
			altKey: e?.altKey === true,
			metaKey: e?.metaKey === true,
			preventDefault() {},
			stopPropagation() {},
		};
	}
	function detachHost() {
		if (host !== null && typeof host.removeEventListener === "function") host.removeEventListener("wheel", onHostWheel);
		host = null;
	}
	function attach(el) {
		if (host === el) return () => {};
		detachHost();
		host = el;
		if (host !== null && typeof host.addEventListener === "function") host.addEventListener("wheel", onHostWheel, { passive: false });
		return () => { if (host === el) detachHost(); };
	}
	/** Called during UsageStageCard render with the incoming mode. Old-mode
	 *  handlers stop receiving input immediately; new input is queued until
	 *  the incoming active layer registers. */
	function setMode(next) {
		if (mode === next) return;
		mode = next;
		revision += 1;
		active = null;
		pending.length = 0;
	}
	function register(modeName, handler) {
		if (typeof handler !== "function") return () => {};
		if (mode === null) mode = modeName;
		if (mode !== modeName) return () => {};
		const wheelRegistration = { token: ++seq, mode: modeName, handler };
		active = wheelRegistration;
		if (pending.length > 0) {
			const wheelNow = Date.now();
			const wheelQueued = pending.splice(0).filter((wheelItem) => wheelNow - wheelItem.at <= PENDING_TTL_MS);
			for (const wheelItem of wheelQueued) {
				if (active !== wheelRegistration) break;
				try { handler(wheelItem.event); } catch { /* one stale tick must not break ownership */ }
			}
		}
		return () => { if (active === wheelRegistration) active = null; };
	}
	/** In-mode handoff (e.g. ledger → distribution): stop routing to the old
	 *  handler immediately; the next matching register flushes queued ticks. */
	function hold() {
		active = null;
	}
	/** Same-mode scene swap (scope/session/detail): invalidate the outgoing
	 *  handler without touching queued input; the new handler's revision
	 *  dependency makes it re-register and flush. */
	function touch() {
		revision += 1;
		active = null;
	}
	return { attach, setMode, register, hold, touch, get revision() { return revision; } };
}

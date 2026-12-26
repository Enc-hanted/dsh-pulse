/**
 * Pointer drag bridge for the "断点" grab button → plot drop target.
 * A single bridge is shared by the active plot and its break-arm button; the
 * plot registers a target with previewAt/dropAt/cancelPreview and receives
 * client coordinates. No React state lives here, so dragging a guide across
 * the plot re-renders only the receiving chart, never the workbench owner.
 */
export function createBreakDragBridge() {
	const DRAG_PX = 5;
	const state = {
		target: null, dragging: false, moved: false, pointerId: null,
		startX: 0, startY: 0, suppressClick: false, suppressTimer: null,
		el: null,
	};
	/** 防御式按压标记：fake element（无 setAttribute）安全 no-op。 */
	const setAttr = (el, k, v) => { try { el?.setAttribute?.(k, v); } catch { /* fake element */ } };
	const rmAttr = (el, k) => { try { el?.removeAttribute?.(k); } catch { /* fake element */ } };
	const clearPress = () => {
		const el = state.el;
		state.el = null;
		if (el === null || el === undefined) return;
		rmAttr(el, "data-pressed");
		rmAttr(el, "data-dragging");
	};
	const onKey = (e) => { if (e.key === "Escape") bridge.cancel(); };
	const detachKey = () => {
		try {
			if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("keydown", onKey);
		} catch { /* no global keyboard in node */ }
	};
	const clearSuppressLater = () => {
		if (state.suppressTimer !== null) clearTimeout(state.suppressTimer);
		state.suppressTimer = setTimeout(() => { state.suppressClick = false; state.suppressTimer = null; }, 0);
	};
	const bridge = {
		registerTarget(target) {
			state.target = target;
			return () => { if (state.target === target) state.target = null; };
		},
		get dragging() { return state.dragging; },
		begin(e) {
			if (e.pointerType === "mouse" && e.button !== undefined && e.button !== 0) return;
			if (state.suppressTimer !== null) { clearTimeout(state.suppressTimer); state.suppressTimer = null; }
			state.dragging = true;
			state.moved = false;
			state.suppressClick = false;
			state.pointerId = e.pointerId ?? null;
			state.startX = Number(e.clientX) || 0;
			state.startY = Number(e.clientY) || 0;
			state.el = e.currentTarget ?? null;
			if (state.el !== null) {
				setAttr(state.el, "data-pressed", "true");
				rmAttr(state.el, "data-dragging");
			}
			try { e.currentTarget?.setPointerCapture?.(e.pointerId); } catch { /* fake element in node */ }
			try {
				if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("keydown", onKey);
			} catch { /* ignore */ }
		},
		move(e) {
			if (!state.dragging) return;
			if (state.pointerId !== null && e.pointerId !== undefined && state.pointerId !== e.pointerId) return;
			const dx = (Number(e.clientX) || 0) - state.startX;
			const dy = (Number(e.clientY) || 0) - state.startY;
			if (!state.moved && Math.hypot(dx, dy) < DRAG_PX) return;
			state.moved = true;
			if (state.el !== null) setAttr(state.el, "data-dragging", "true");
			state.target?.previewAt?.(Number(e.clientX) || 0, Number(e.clientY) || 0);
		},
		end(e) {
			if (!state.dragging) return;
			const moved = state.moved;
			state.dragging = false;
			clearPress();
			detachKey();
			state.target?.cancelPreview?.();
			if (moved) {
				state.suppressClick = true;
				state.target?.dropAt?.(Number(e.clientX) || 0, Number(e.clientY) || 0);
				clearSuppressLater();
			}
		},
		cancel() {
			if (!state.dragging) return;
			state.dragging = false;
			state.moved = false;
			clearPress();
			detachKey();
			state.target?.cancelPreview?.();
		},
		/** Wrapper click-capture calls this: a pointer sequence that moved
		 *  across the threshold must not also toggle the arm button on release. */
		consumeClickSuppression() {
			if (!state.suppressClick) return false;
			state.suppressClick = false;
			if (state.suppressTimer !== null) { clearTimeout(state.suppressTimer); state.suppressTimer = null; }
			return true;
		},
	};
	return bridge;
}

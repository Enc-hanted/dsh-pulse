/**
 * TUI face — strip store: the mini card's data store and show/hide/toggle
 * state machine (snap / status, refresh with the generation guard, the
 * `collect` call, subscriptions, the 30s poll lifecycle and the
 * register-then-poll ordering). Deliberately React-free and view-free: the
 * mounted component is injected by strip.js (`stripStore.component`), so
 * dependencies stay one-directional and the store is testable without React.
 *
 * Two documented seams replace hidden globals: `noteCurrentSession(id)`
 * (the scene stashes the live session id; the ●当前 marker reads it) and
 * `setPulseOpenRef(fn)` (apply() hands over the full-scene opener — ESM
 * import bindings are read-only, so a plain assignment from scene.js cannot
 * reach here).
 */

import { collect, foldCache, makePricing } from "./data.js";
import { quickReaderOf, setQuickReader } from "../shared/quick-reader.js";

let stripDisposer = null;

export const stripStore = {
	ctx: null, entryConfig: null,
	snap: { status: "loading" },
	listeners: new Set(),
	timer: null,
	/** Refresh generation: only the newest refresh may write `snap`, so a
	 *  slow stale collect (30 s poll racing the toggle's immediate refresh)
	 *  can never overwrite a newer snapshot with older fold data. */
	seq: 0,
	/** The live session id stashed by the scene (●当前 marker reads it). */
	lastSeenSessionId: null,
	/** The full-scene opener handed over by apply(). */
	pulseOpenRef: null,
	/** Wiring seam: the display component, injected by strip.js so this
	 *  module never imports the view. */
	component: null,
	subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); },
	getSnap() { return this.snap; },
	emit() { for (const l of [...this.listeners]) l(); },
	async refresh(force) {
		const { ctx, entryConfig } = this;
		if (!ctx) return;
		const seq = ++this.seq;
		if (force) foldCache.clear();
		try {
			const data = await collect(ctx, entryConfig);
			let quick = null;
			if (quickReaderOf() !== null) {
				try { quick = await quickReaderOf()(); } catch { quick = null; }
			}
			if (seq === this.seq) this.snap = { status: "ok", data, pricing: makePricing(data.config ?? {}), quick };
			else return;
		} catch (error) {
			if (seq !== this.seq) return;
			this.snap = { status: "error", message: error?.message ?? String(error) };
		}
		this.emit();
	},
};

/** Seam: the scene stashes the live session's id each render. */
export function noteCurrentSession(id) {
	stripStore.lastSeenSessionId = id;
}

/** Seam: apply() hands over the full-scene opener. */
export function setPulseOpenRef(fn) {
	stripStore.pulseOpenRef = fn;
}

/** Show/hide the strip; `desired` omitted = toggle. When the tuiStatus
 *  seam is unavailable (old host / unmounted service) the caller falls
 *  back to opening the full observatory instead. */
export function pulseStripToggle(desired) {
	const ctx = stripStore.ctx;
	const status = ctx?.get?.("tuiStatus", false);
	if (!status || typeof status.registerView !== "function") {
		ctx?.logger?.warn?.("pulse-tui: tuiStatus seam unavailable — no prompt-top mini card on this host");
		return false;
	}
	const show = desired ?? stripDisposer === null;
	if (show && stripDisposer === null) {
		void stripStore.refresh(false);
		const disposer = status.registerView({ key: "pulse", maxRows: 3, component: stripStore.component }, ctx);
		if (typeof disposer !== "function") {
			// Refused: no disposer, and — the reason the interval starts below,
			// after this gate — no 30s poll leaking behind a card nobody sees.
			ctx.logger?.warn?.("pulse-tui: strip registration refused (host row budget exhausted?) — open the full scene instead");
			return false;
		}
		stripDisposer = disposer;
		stripStore.timer ??= setInterval(() => void stripStore.refresh(false), 30_000);
		return true;
	}
	if (!show && stripDisposer !== null) {
		stripDisposer();
		stripDisposer = null;
		if (stripStore.timer) { clearInterval(stripStore.timer); stripStore.timer = null; }
		return true;
	}
	return false;
}

/** Test seam: reset the module state between state-machine cases. */
export function _resetStripForTests() {
	if (stripStore.timer) { clearInterval(stripStore.timer); stripStore.timer = null; }
	if (stripDisposer) { stripDisposer(); stripDisposer = null; }
	stripStore.ctx = null;
	stripStore.entryConfig = null;
	stripStore.snap = { status: "loading" };
	stripStore.listeners.clear();
	stripStore.lastSeenSessionId = null;
	stripStore.pulseOpenRef = null;
	setQuickReader(null);
}

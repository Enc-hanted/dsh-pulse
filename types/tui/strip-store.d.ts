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
export declare const stripStore: {
    ctx: any;
    entryConfig: any;
    snap: {
        status: string;
    };
    listeners: Set<any>;
    timer: any;
    /** Refresh generation: only the newest refresh may write `snap`, so a
     *  slow stale collect (30 s poll racing the toggle's immediate refresh)
     *  can never overwrite a newer snapshot with older fold data. */
    seq: number;
    /** The live session id stashed by the scene (●当前 marker reads it). */
    lastSeenSessionId: any;
    /** The full-scene opener handed over by apply(). */
    pulseOpenRef: any;
    /** Wiring seam: the display component, injected by strip.js so this
     *  module never imports the view. */
    component: any;
    subscribe(listener: any): () => boolean;
    getSnap(): {
        status: string;
    };
    emit(): void;
    refresh(force: any): Promise<void>;
};
/** Seam: the scene stashes the live session's id each render. */
export declare function noteCurrentSession(id: any): void;
/** Seam: apply() hands over the full-scene opener. */
export declare function setPulseOpenRef(fn: any): void;
/** Show/hide the strip; `desired` omitted = toggle. When the tuiStatus
 *  seam is unavailable (old host / unmounted service) the caller falls
 *  back to opening the full observatory instead. */
export declare function pulseStripToggle(desired: any): boolean;
/** Test seam: reset the module state between state-machine cases. */
export declare function _resetStripForTests(): void;

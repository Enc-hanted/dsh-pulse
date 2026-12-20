/**
 * Payload / projection cache infrastructure for the host half: the TTL +
 * single-flight payload cache (`PAYLOAD_TTL_MS`, `inflight`, `lastServed`,
 * `serveEpoch`), the window-independent persisted-projection cache
 * (`projections`, `projectionFlight`) and the `buildStats` / `aggregate`
 * fold orchestration that consumes them. Split out of src/index.js (R1-1) —
 * pure move, no behavior change.
 *
 * Injected dependencies: none at module level — everything arrives through
 * the `ctx` argument (the injected services `sessions`, `sessionProjections`,
 * `sessionProjectionCache`, `sessionQuery`, plus the fiber runtime) and the
 * `resolveConfig` thunk the caller supplies. The one apply()-side write is
 * the boot card-apply promise, handed over via {@link setCardReady}.
 *
 * @module
 */
export type HostCtx = {
    /**
     * - live session store.
     */
    sessions?: any;
    /**
     * - projection registry (the fold driver).
     */
    sessionProjections?: any;
    /**
     * - persisted projection cache.
     */
    sessionProjectionCache?: any;
    /**
     * - 0.3 read-mode Session data seam (cold reads).
     */
    sessionData?: any;
    /**
     * - query corpus (listing + log reads).
     */
    sessionQuery?: any;
    /**
     * - prefix-route registrar.
     */
    webServer?: any;
    /**
     * - fiber logger.
     */
    logger?: any;
    /**
     * - fiber-scoped effect ledger.
     */
    effect?: any;
    /**
     * - late service injector.
     */
    inject?: any;
    /**
     * - service getter.
     */
    get?: (name: string, optional?: boolean) => any;
};
/** Drop the shared projections (settings/card change, projection
 *  re-register, loader restart): rows folded under the old tier split must
 *  never be reused. */
export declare function resetProjections(): void;
/** apply() hands the stored-card store's boot promise over here: the apply
 *  closure owns the card store; this module only awaits it in buildStats. */
export declare function setCardReady(promise: any): void;
/**
 * One session's `pulseUsage` projection values.
 *
 * The persisted-cache read ladder serves both host generations this build
 * supports:
 * - 0.2.x: `sessionProjectionCache.cachedSnapshot(meta, keys)` is the
 *   zero-I/O stored-row read; everything else goes through
 *   `sessionQuery.readSession` + the synchronous
 *   `coldSnapshot(session, inheritedEventCount, events)`.
 * - 0.3+: the cache exposes identity-checked checkpoint rows only. The
 *   registry's `getProjectionsFromCache(header, keys)` views those rows, and
 *   a session without a usable row is read through `ctx.sessionData.open(id,
 *   { mode: "read" })` + `getProjections(data)` — no log is written, and the
 *   stored record's own inherited cut stays authoritative.
 *
 * A seeded header-only listing cannot know its checkpoint cut, so it skips
 * the zero-I/O path in both generations and uses the authoritative body
 * read. A listed-live id that already left the store falls through to the
 * persisted paths instead of folding to an empty record.
 *
 * @param {HostCtx} ctx - plugin context carrying the injected services.
 * @param {{live: boolean, header: {id?: string, createdAt?: number, cwd?: string, isSeeded?: boolean, origin?: string, parentSession?: string|null, delegationDepth?: number}}} entry - one `sessionQuery.listSessions` record.
 * @returns {Promise<{pulseUsage?: any}|undefined>} the projection values map, or
 *   `undefined` when the session has no readable projection state.
 */
export declare function projectionValuesOf(ctx: HostCtx, entry: {
    live: boolean;
    header: {
        id?: string;
        createdAt?: number;
        cwd?: string;
        isSeeded?: boolean;
        origin?: string;
        parentSession?: string | null;
        delegationDepth?: number;
    };
}): Promise<{
    pulseUsage?: any;
} | undefined>;
export declare function buildStats(ctx: any, resolveConfig: any, input: any, snapshotsOf: any, now?: number, onProgress?: any): Promise<any>;
/** Invalidate both served caches and bump the epoch (settings/card change,
 *  and the clean-slate wipe at the start of every apply — the module-level
 *  TTL caches outlive a loader restart, only the fiber is recycled). */
export declare function invalidatePayload(): void;

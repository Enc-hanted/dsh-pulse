/**
 * TUI face — strip view: the prompt-top mini card's display component
 * (pure presentation). All numbers come from the store snapshot via
 * `useSyncExternalStore`; the priority-ordered quick-display segment
 * selection and greedy packing live here so they can be exercised
 * without the store's poll machinery. Reads only — it never writes the
 * store's mutable state (that direction stays in strip-store.js, which
 * receives the mounted component injected by strip.js).
 */
export declare function makeStripComponent(): (props: any) => any;

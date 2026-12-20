/**
 * TUI face — scene app: the observatory's state machine, keyboard, and
 * composition (`renderScene` + `makeSceneComponent`), the arrow→day-delta
 * mapping (`cursorStep`), and `apply`, the plugin wiring (scene/command/
 * shortcut registration with soft-probe degradation). React/ink still
 * arrive through props (zero top-level react imports); theme resolution,
 * the session picker and the help overlay live in ./scene.js, the views in
 * ./calendar-view.js and ./day-view.js, the export rows in ./csv-export.js.
 */
/** Pure arrow→day-delta mapping (exported for test/tui-test.mjs): one
 *  screen row or column per press, per the grid each level draws — the
 *  year heatmap is the month grid's transpose, so its ←→ / ↑↓ swap. */
export declare function cursorStep(level: any, key: any): number;
export declare function apply(ctx: any, config?: {}): Promise<void>;

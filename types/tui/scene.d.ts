/**
 * TUI face — scene shell: theme resolution (dsh-tui 0.13 hands back a
 * theme NAME, not a palette), the session picker, and the help overlay.
 * The state machine, keyboard, and `apply` wiring live in ./scene-app.js,
 * the calendar/day views in ./calendar-view.js and ./day-view.js, the CSV
 * rows in ./csv-export.js. This module re-exports `layoutBudget` and
 * `renderCalendar` so test/tui-test.mjs keeps its import paths (the
 * src/tui.js facade surface is unchanged).
 */
/** dsh-tui 0.13's useTheme() hands back the theme NAME ("dark"), not the
 *  palette — the palette itself is unexported through `ui` (and its
 *  `background` field is a badge fill, not the terminal background, so it
 *  must never be mixed against anyway). Adapt: pass objects through (the
 *  0.1.x shape), probe ui.getTheme for forward-compat, else fall back to
 *  the host's built-in Gentle Mist Blue values. `background` is a
 *  deliberate #000 — the only surface heat tiles ever mix toward. */
/** Exported for test/tui-test.mjs. */
export declare function resolveTheme(ui: any, name: any): any;
declare function themeLike(palette: any, name?: string): {
    background: string;
    accent: any;
    text: any;
    yearAnchor: string;
};
export { themeLike };
declare function renderPicker(kit: any, { rows, picker, cols, termRows, pricing }: {
    cols: any;
    picker: any;
    pricing: any;
    rows: any;
    termRows: any;
}): any;
declare function renderHelp(kit: any, { cols, termRows, pricing, level }: {
    cols: any;
    level: any;
    pricing: any;
    termRows: any;
}): any;
export { renderHelp, renderPicker };
export { layoutBudget, renderCalendar } from "./calendar-view.js";

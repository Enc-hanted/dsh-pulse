/**
 * TUI face — calendar views (month grid + year heatmap): the pure layout
 * budget (`layoutBudget`) and the whole calendar renderer
 * (`renderCalendar`), both exported for test/tui-test.mjs through
 * src/tui.js (and re-exported from src/tui/scene.js). Pure rendering over
 * the precomputed `cal` slice — no store access, no I/O.
 */
/** Year grid width: 3-col weekday gutter + 53 one-char week tiles. The
 *  GitHub-density grid needs this many columns to show the whole year at
 *  once — shared by the layout math and the paging hints. */
declare const YEAR_GRID_COLS: number;
export { YEAR_GRID_COLS };
/**
 * The calendar's full layout budget, ONE pure function: the horizontal split
 * (the 56-column year grid vs the inspector), the vertical model-row budget,
 * and the month grid's offset/total — previously computed twice, once in the
 * budget block and again inside each grid branch. Exported through src/tui.js
 * for test/tui-test.mjs.
 */
export declare function layoutBudget({ contentW, termRows, cal, month, monthMode }: {
    cal: any;
    contentW: any;
    month: any;
    monthMode: any;
    termRows: any;
}): {
    twoCol: boolean;
    leftW: number;
    rightW: any;
    gridBudget: any;
    fitWeeks: number;
    weekCount: number;
    offset: number;
    total: number;
    modelN: any;
    dropTrend: boolean;
    dropTier: boolean;
};
/**
 * Render the day/year calendar view. Exported for the wide-terminal
 * regression test (the two-column layout once referenced an undestructured
 * `leftW` and threw only at contentW ≥ 92).
 *
 * @param {any} kit - the dsh-tui React surface (`h`, `Box`, `Text`).
 * @param {any} props - the calendar state bundle. The caller passes `data`
 *   along, but the calendar reads its precomputed `cal` instead — the prop
 *   is accepted and ignored.
 */
export declare function renderCalendar(kit: any, { cal, pricing, cursor, metric, level, contentW, termRows, ramp, today, theme, days, yearOffset, focusModel, setFocusModel, hoverDay, setHoverDay, setCursor, setLevel, onStepWeek, }: any): any;

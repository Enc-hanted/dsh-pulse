/**
 * TUI face — day view: the drill-down ledger for ONE day. `dayRowsOf`
 * builds the honest per-session rows (dominant-hour clock, 搜N aux marker,
 * per-day money), `renderDay` draws the 分时 gantt + session table, and
 * `crumbLine` renders the 近一年 ▸ 月 ▸ 日 breadcrumb. Pure rendering over
 * the passed `data` — no store access, no I/O.
 */
/** Day-level session rows with honest per-day money. Sessions that issued
 *  auxiliary search calls carry a plain-text 「搜N」 suffix inside the fixed
 *  title budget — no emoji, no extra column. */
export declare function dayRowsOf(data: any, day: any, pricing: any, sort: any, currentId: any): any;
export declare function renderDay(kit: any, { data, pricing, cursor, sort, contentW, termRows, currentId, onStepDay }: {
    contentW: any;
    currentId: any;
    cursor: any;
    data: any;
    onStepDay: any;
    pricing: any;
    sort: any;
    termRows: any;
}): any;

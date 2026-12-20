/**
 * TUI face — CSV export. The row assembly (`buildDayCsv` for the day
 * ledger, `buildWindowRows` for the month/year window) is PURE — same
 * columns, same quote-doubling, same header + 单位行 pair the scene has
 * always produced — so it can be unit-tested and reused without React.
 * `writeCsv` is the one thin sync write (BOM + \n), keeping the file
 * naming and encoding decisions at the caller.
 */
/** Day-level CSV rows: the session ledger for ONE day (2 header rows + one
 *  row per session, titles quote-doubled for embedded quotes). */
export declare function buildDayCsv(data: any, cursor: any, pricing: any, sort: any, currentId: any): string[][];
/** Window-level CSV rows: one row per (day, model) with tokens — zero-use
 *  models are skipped — plus the honest cost/pricing columns when cost is
 *  enabled. */
export declare function buildWindowRows(data: any, days: any, pricing: any): string[][];
/** The single sync write: UTF-8 with the Excel-friendly BOM, `\n` line
 *  endings. Path and filename stay the caller's decision. */
export declare function writeCsv(file: any, rows: any): void;

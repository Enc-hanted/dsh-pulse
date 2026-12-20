/**
 * Formatting primitives — the ONE clock face and the ONE token
 * abbreviation shared by the dashboard, the session panels and the TUI.
 *
 * @module dsh-pulse/view/format
 */
/** `HH:MM` for an epoch-ms stamp; null for a non-finite input — the ONE
 *  clock face (the fold's null contract wins over printing a fake midnight). */
export declare function clockOf(ms: any): string;
/** Token-count formatting: 1.2k / 3.4M / 5.6B — the ONE abbreviation for
 *  both faces (the two ladders had already split: 1.5B here printed as
 *  1500.0M on the TUI). A whole number prints bare — 689k, never 689.0k;
 *  the lone decimal is kept only when it says something (830.4k). */
export declare function fmtTokens(n: any): string;
/** `MM-DD HH:MM:SS` short stamp for an epoch-ms value (break ruler labels). */
export declare function fmtClockMs(timeMs: any): string;

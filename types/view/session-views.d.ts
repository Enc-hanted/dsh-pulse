/**
 * Session views — the session panel's data layer: per-model rows, windowed
 * token totals, the project-grouped session list with family ordering, the
 * family/collaboration and timeline projections, and the break-sliced
 * segment analysis of one session's timeline.
 *
 * @module dsh-pulse/view/session-views
 */
/** Fold one record's per-day per-model tokens into the model-row shape the
 *  cost estimator expects (cross-day totals + peak/off-peak tier split). */
export declare function sessionModelRows(record: any): any[];
/** Windowed token totals of one record (its `byDay` is already window-sliced). */
export declare function recordTokens(record: any): {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
};
export type WindowedRecord = {
    id?: string | null;
    createdAt?: number | null;
    project?: string | null;
    subagent?: boolean;
    parentSession?: string | null;
    title?: string | null;
    delegationDepth?: number;
    firstDay?: string | null;
    /**
     * - the windowed record's anchor day.
     */
    day?: string | null;
    /**
     * - the newest event time the fold saw (ms); the
     * session rows' relative label reads from it, absent on pre-15 rows.
     */
    lastAt?: number;
    /**
     * - day → token totals.
     */
    byDay?: Record<string, any>;
    /**
     * - day → model → tokens.
     */
    modelsByDay?: Record<string, Record<string, any>>;
    /**
     * - day → `HH` → model → tokens.
     */
    hoursByDay?: Record<string, Record<string, Record<string, any>>>;
    /**
     * - day → model → peak/off-peak split.
     */
    tiersByDay?: Record<string, Record<string, any>>;
    turnsByDay?: Record<string, number>;
    toolCallsByDay?: Record<string, number>;
    /**
     * - day → tool → count.
     */
    toolHistogramByDay?: Record<string, Record<string, number>>;
    /**
     * - day → aux counters.
     */
    auxByDay?: Record<string, any>;
    /**
     * - a subagent's own descriptor label.
     */
    label?: string;
    /**
     * - the task tree the session last touched.
     */
    timelineTitle?: string;
    /**
     * - team member id → name.
     */
    teamNames?: Record<string, string>;
};
/**
 * One windowed session record as served by `/pulse/stats` (a `sliceRecord`
 * output of the host fold): per-day maps keyed `YYYY-MM-DD`, model maps
 * keyed by the composite `provider\u0000model`. Map values stay loose —
 * every reader guards shapes at runtime.
 *
 * @typedef {object} WindowedRecord
 * @property {string|null} [id]
 * @property {number|null} [createdAt]
 * @property {string|null} [project]
 * @property {boolean} [subagent]
 * @property {string|null} [parentSession]
 * @property {string|null} [title]
 * @property {number} [delegationDepth]
 * @property {string|null} [firstDay]
 * @property {string|null} [day] - the windowed record's anchor day.
 * @property {number} [lastAt] - the newest event time the fold saw (ms); the
 *   session rows' relative label reads from it, absent on pre-15 rows.
 * @property {Object.<string, any>} [byDay] - day → token totals.
 * @property {Object.<string, Object.<string, any>>} [modelsByDay] - day → model → tokens.
 * @property {Object.<string, Object.<string, Object.<string, any>>>} [hoursByDay] - day → `HH` → model → tokens.
 * @property {Object.<string, Object.<string, any>>} [tiersByDay] - day → model → peak/off-peak split.
 * @property {Object.<string, number>} [turnsByDay]
 * @property {Object.<string, number>} [toolCallsByDay]
 * @property {Object.<string, Object.<string, number>>} [toolHistogramByDay] - day → tool → count.
 * @property {Object.<string, any>} [auxByDay] - day → aux counters.
 * @property {string} [label] - a subagent's own descriptor label.
 * @property {string} [timelineTitle] - the task tree the session last touched.
 * @property {Object.<string, string>} [teamNames] - team member id → name.
 */
/**
 * Session list grouped by project — the session panel's data source. Each
 * session row carries its windowed token totals, tier-aware cost (through
 * the same estimator the dashboard uses), identity fields (`subagent`,
 * `parentSession`, `delegationDepth`) and its dominant model. Each group
 * adds the subagent subtotal (count, tokens, cost) so "project × subagent"
 * reads at a glance.
 *
 * Within a group a subagent row follows the parent it was spawned from,
 * nested ones included, so a family reads as one block; `nestDepth` is the
 * row's depth under its top-most ancestor in the list, and `childCount` /
 * `childTokens` / `childShare` summarize a row's direct children (count,
 * tokens, and their share of parent + children).
 *
 * @param {Array<WindowedRecord>} sessions - payload session records.
 * @param {{pricing?: Array<any>, fx?: {usdToCny?: number}, monthly?: string[], model?: string, models?: Array<any>, catalog?: any}} [options]
 *   - `{pricing, fx, monthly, model, catalog}` for cost estimation and an
 *   optional model filter (composite key or bare id). With `model` set,
 *   each session counts only that model's rows — sessions that never used
 *   the model drop out entirely, so the project-detail panel never
 *   surfaces other models' sessions. `catalog` (the model config) lets
 *   provider-less rows resolve their provider for monthly/cost matching.
 * @returns {Array<SessionGroup>} groups sorted by total tokens descending.
 */
export declare function sessionGroups(sessions: Array<WindowedRecord>, { pricing, fx, monthly, model, models, catalog }?: {
    pricing?: Array<any>;
    fx?: {
        usdToCny?: number;
    };
    monthly?: string[];
    model?: string;
    models?: Array<any>;
    catalog?: any;
}): Array<SessionGroup>;
export type SessionRow = {
    id: string | null;
    createdAt: number | null;
    title: string | null;
    label: string | null;
    day: string | null;
    subagent: boolean;
    parentSession: string | null;
    delegationDepth: number;
    tokens: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
    };
    total: number;
    cost: any;
    topModel: string | null;
    monthly: boolean;
    modelRows: Array<object>;
    auxSearch: number;
    offpeakShare: number | null;
    timelineTitle: string | null;
    timelineReports: number;
    timelineFailures: number;
    teamNames: Record<string, string> | null;
    nestDepth: number;
    childCount: number;
    childTokens: number;
    childShare: number;
};
export type SessionGroup = {
    project: string | null;
    sessions: SessionRow[];
    mainSessions: number;
    subagentSessions: number;
    tokens: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
    };
    subagentTokens: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
    };
    cost: any;
    /**
     * - the subagent subtotal's cost, null without subagents.
     */
    subagentCost: any;
    total: number;
};
/**
 * Families of a session list — the family view's data layer (the session
 *  rows a workspace detail shows, grouped by the parent that spawned them):
 *  every session present in the window
 * that spawned subagents, with all of them as members (nested ones
 * included, `nest` = depth under the family root) and each member's share
 * of the family's subagent tokens. A subagent whose own parent is out of
 * the window is a member of an "absent parent" family keyed by that parent
 * id (`absentParent`), so no subagent spend falls off the panel. The head
 * carries its own `tokens`, the members' sum as `memberTokens`, and the
 * team member names the head's log recorded. Families sort by member
 * tokens; members arrive in list order.
 *
 * @param {Array<SessionGroup>} groups - `sessionGroups` output.
 * @returns {Array<object>} families, busiest first.
 */
export declare function collaborationOf(groups: Array<SessionGroup>): Array<object>;
/**
 * Timeline work per session for the family view: the task tree the
 * session last touched (its title, falling back to the session's own
 * name) with the window's report and failure counts. Only sessions with a
 * tree or an outcome list.
 *
 * @param {Array<SessionGroup>} groups - `sessionGroups` output.
 * @returns {Array<{id: string|null, project: string|null, sessionTitle: string|null, title: string|null, reports: number, failures: number}>}
 *   most reports first.
 */
export declare function timelineOfWork(groups: Array<SessionGroup>): Array<{
    id: string | null;
    project: string | null;
    sessionTitle: string | null;
    title: string | null;
    reports: number;
    failures: number;
}>;
/** Hard ceiling of user break timestamps on one session timeline. */
export declare const MAX_SESSION_BREAKS = 10;
/**
 * Slice one session's event timeline at up to MAX_SESSION_BREAKS break timestamps into
 * segments, each with its token totals, tier-aware cost and per-model split.
 * Break points clamp into the timeline's span; segments are `[fromT, toT]`
 * inclusive. Each event prices at its own second-accurate tier (its rule's
 * peak hours), so a segment straddling a peak boundary costs correctly.
 *
 * @param {Array<{t: number, i: number, o: number, cr: number, cw: number, key: string}>} events
 *   - the session timeline (ascending `t`, from `timelineEvents`).
 * @param {Array<number>} breaks - ascending break timestamps (max MAX_SESSION_BREAKS).
 * @param {{pricing?: Array<any>, fx?: {usdToCny?: number}, monthly?: string[], model?: string, models?: Array<any>, catalog?: any}} [options]
 *   - `{pricing, fx, monthly, model}` for cost estimation; `model`
 *   (composite key or bare id) restricts every segment to that model's
 *   events, so a model-filtered break analysis never shows other models'
 *   consumption. `catalog` (the model config) lets provider-less events
 *   resolve their provider for monthly/cost matching.
 * @returns {Array<{from: number, to: number, tokens: object, cost: object, models: Array}>}
 */
export declare function breaksSegments(events: Array<{
    t: number;
    i: number;
    o: number;
    cr: number;
    cw: number;
    key: string;
}>, breaks: Array<number>, { pricing, fx, monthly, model, models, catalog }?: {
    pricing?: Array<any>;
    fx?: {
        usdToCny?: number;
    };
    monthly?: string[];
    model?: string;
    models?: Array<any>;
    catalog?: any;
}): Array<{
    from: number;
    to: number;
    tokens: object;
    cost: object;
    models: any[];
}>;

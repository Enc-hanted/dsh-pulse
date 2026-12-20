/**
 * Usage view aggregation — the conversation.view "用量" tab's pure data
 * layer: descendant families, the one summary all charts read, per-turn
 * token blocks and the recursive treemap geometry.
 *
 * @module dsh-pulse/view/usage-views
 */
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
 * Every descendant session record of `rootId`, from a `/pulse/stats` record
 * list: direct children first (in list order), nested ones included, cycle
 * safe. The root itself is not included.
 *
 * @param {Array<WindowedRecord>} sessions
 * @param {string|null} rootId
 * @returns {Array<WindowedRecord>}
 */
export declare function usageFamilyOf(sessions: Array<WindowedRecord>, rootId: string | null): Array<WindowedRecord>;
/**
 * Fold one or more windowed records (a session alone, or its family) into
 * the one summary the 用量 view charts read: token buckets, per-model rows
 * (with peak/offpeak), per-day totals, 24 hourly buckets, tool histogram and
 * auxiliary counters. All records are expected to cover the same window.
 *
 * @param {Array<WindowedRecord>} records
 * @returns {{tokens: object, total: number, models: Array, turns: number,
 *   days: Array<{day: string, total: number}>, hours: Array<object>,
 *   tools: Array<{name: string, count: number}>, aux: object,
 *   firstDay: string|null, lastAt: number, createdAt: number}}
 */
export declare function usageFamilySummary(records: Array<WindowedRecord>): {
    tokens: object;
    total: number;
    models: any[];
    turns: number;
    days: Array<{
        day: string;
        total: number;
    }>;
    hours: Array<object>;
    tools: Array<{
        name: string;
        count: number;
    }>;
    aux: object;
    firstDay: string | null;
    lastAt: number;
    createdAt: number;
};
/**
 * Per-turn token blocks from a session's timeline: each closed turn owns the
 * events whose `t` falls inside its `[start, end]`, with the top model key.
 * Returned in turn order; zero-token turns stay in the list for callers to
 * filter. Events outside every turn do not enter any block.
 *
 * @param {Array<{t: number, i?: number, o?: number, cr?: number, cw?: number, key?: string}>} events
 * @param {Array<{start: number, end: number, preview?: string|null}>} turns
 * @returns {Array<{index: number, start: number, end: number, preview: string|null, total: number, topKey: string|null,
 *   calls: number, tokens: {input: number, output: number, cacheRead: number, cacheWrite: number},
 *   models: Array<{key: string, total: number}>}>}
 */
export declare function usageTurnBlocks(events: Array<{
    t: number;
    i?: number;
    o?: number;
    cr?: number;
    cw?: number;
    key?: string;
}>, turns: Array<{
    start: number;
    end: number;
    preview?: string | null;
}>): Array<{
    index: number;
    start: number;
    end: number;
    preview: string | null;
    total: number;
    topKey: string | null;
    calls: number;
    tokens: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
    };
    models: Array<{
        key: string;
        total: number;
    }>;
}>;
/**
 * A simple recursive treemap layout: rectangles in [0,1]² whose areas are
 * proportional to `value` (the larger item takes the larger half). Pure
 * geometry for the 用量 view's per-turn block chart.
 *
 * @param {Array<{value: number}>} items
 * @returns {Array<object>} the input items plus `{x, y, w, h}` fractions
 */
export declare function usageTreemap(items: Array<{
    value: number;
}>): Array<object>;

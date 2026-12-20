/**
 * usage/atlas-lanes.js — 重叠回合的固定区域泳道数学（无 DOM、无 React）。
 *
 * 泳道不是新的布局：绘图区矩形、累计曲线与时间映射都不变，只把原本满高
 * 叠放的回合背景带在同一个高度内按会话分成有限几行。这里提供纯几何，
 * 绘制与命中都读同一份结果，避免「画在这里、点到那里」。
 */

export const ATLAS_LANE_MAX = 4;
/** 两个回合的交叠宽度至少占当前视窗的 6%，才算需要分道。 */
export const ATLAS_LANE_MIN_OVERLAP_SHARE = 0.06;
/** 参与判定的回合本身至少占当前视窗的 2%，避免边缘小切片反复触发行。 */
export const ATLAS_LANE_MIN_TURN_SHARE = 0.02;

export const ATLAS_LANE_EMPTY = Object.freeze({
    active: false,
    lanes: Object.freeze([]),
    rows: Object.freeze([]),
    overlaps: 0,
});

function clampedShare(lo, hi, view, mapU, span) {
    const a = Math.max(lo, view.from);
    const b = Math.min(hi, view.to);
    if (!(b > a)) return 0;
    return Math.max(0, (mapU(b) - mapU(a)) / span);
}

/** 会话身份：优先真实 session id；手写回退用角色，最后才用回合下标。 */
function laneKeyOf(tr, index) {
    const sid = tr?.__sessionId;
    if (typeof sid === "string" && sid !== "") return sid;
    if (sid !== undefined && sid !== null && String(sid) !== "") return String(sid);
    if (typeof tr?.__role === "string" && tr.__role !== "") return `role:${tr.__role}`;
    return `turn:${index}`;
}

function laneLabelOf(tr, key) {
    const role = tr?.__role;
    if (typeof role === "string" && role !== "") return role;
    const label = tr?.__label;
    if (typeof label === "string" && label !== "") return label;
    return String(key).slice(-8);
}

/** 主会话永远在最上；SubN 按编号；其余保持首次出现顺序。 */
function laneRank(label, firstIndex) {
    if (label === "Main") return [0, 0, firstIndex];
    const sub = /^Sub(\d+)$/.exec(label);
    if (sub !== null) return [1, Number(sub[1]), firstIndex];
    return [2, 0, firstIndex];
}

/**
 * 根据当前时间视窗判断是否需要泳道并计算每个回合的行号。
 *
 * @param {Array<object>} turns - 与曲线相同的 turns 数组（family/subagent
 *   合并曲线上的回合带带有 __sessionId / __role / __label）。
 * @param {{from:number,to:number}} view - 当前显示时间窗。
 * @param {{idleMap?:object|null,minT?:number,maxT?:number,maxLanes?:number,
 *   minOverlapShare?:number,minTurnShare?:number}} [opts]
 * @returns {{active:boolean,lanes:Array<{key:string,label:string}>,
 *   rows:number[],overlaps:number}}
 */
export function atlasLanePlan(turns, view, opts = {}) {
    const list = Array.isArray(turns) ? turns : [];
    if (list.length < 2 || view === null || view === undefined || !(Number(view.to) > Number(view.from))) return ATLAS_LANE_EMPTY;
    const idleMap = opts.idleMap ?? null;
    const minT = Number.isFinite(opts.minT) ? opts.minT : -Infinity;
    const maxT = Number.isFinite(opts.maxT) ? opts.maxT : Infinity;
    const mapU = (t) => {
        const x = Math.max(minT, Math.min(maxT, t));
        return idleMap !== null && typeof idleMap === "object" && typeof idleMap.toU === "function" ? idleMap.toU(x) : x;
    };
    const uFrom = mapU(view.from);
    const uTo = mapU(view.to);
    const uSpan = uTo - uFrom;
    if (!(uSpan > 0)) return ATLAS_LANE_EMPTY;
    const maxLanes = Number.isFinite(opts.maxLanes) ? Math.max(2, Math.floor(opts.maxLanes)) : ATLAS_LANE_MAX;
    const minOverlapShare = Number.isFinite(opts.minOverlapShare) ? Math.max(0, opts.minOverlapShare) : ATLAS_LANE_MIN_OVERLAP_SHARE;
    const minTurnShare = Number.isFinite(opts.minTurnShare) ? Math.max(0, opts.minTurnShare) : ATLAS_LANE_MIN_TURN_SHARE;

    // 稳定身份顺序：从完整 turns 里认领，而不是从当前可见子集重新发号。
    const laneOrder = [];
    const seen = new Map();
    for (let i = 0; i < list.length; i += 1) {
        const tr = list[i];
        if (tr === null || typeof tr !== "object" || !Number.isFinite(tr.start)) continue;
        const key = laneKeyOf(tr, i);
        if (!seen.has(key)) {
            const label = laneLabelOf(tr, key);
            seen.set(key, { key, label, first: i });
            laneOrder.push(seen.get(key));
        }
    }
    laneOrder.sort((a, b) => {
        const ra = laneRank(a.label, a.first);
        const rb = laneRank(b.label, b.first);
        return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2];
    });

    const visibleKeys = new Set();
    const infos = [];
    for (let i = 0; i < list.length; i += 1) {
        const tr = list[i];
        if (tr === null || typeof tr !== "object" || !Number.isFinite(tr.start)) continue;
        const end = Number.isFinite(tr.end) ? tr.end : tr.start;
        if (!(end > tr.start)) continue;
        const vis = clampedShare(tr.start, end, view, mapU, uSpan);
        if (!(vis > 0)) continue;
        const key = laneKeyOf(tr, i);
        visibleKeys.add(key);
        infos.push({ i, key, start: tr.start, end, vis });
    }
    if (infos.length < 2) return ATLAS_LANE_EMPTY;

    const lanes = laneOrder.filter((lane) => visibleKeys.has(lane.key)).map((lane) => ({ key: lane.key, label: lane.label }));
    if (lanes.length < 2 || lanes.length > maxLanes) return ATLAS_LANE_EMPTY;

    // 扫描线数重叠对：按开始时间推进，只保留仍可能相交的回合。
    const sorted = infos.slice().sort((a, b) => a.start - b.start || a.end - b.end || a.i - b.i);
    let active = [];
    let overlaps = 0;
    for (const cur of sorted) {
        active = active.filter((prev) => prev.end > cur.start);
        if (cur.vis >= minTurnShare) {
            for (const prev of active) {
                if (prev.key === cur.key || prev.vis < minTurnShare) continue;
                const lo = Math.max(prev.start, cur.start);
                const hi = Math.min(prev.end, cur.end, view.to);
                if (!(hi > lo) || hi <= view.from) continue;
                if (clampedShare(lo, hi, view, mapU, uSpan) + 1e-9 >= minOverlapShare) overlaps += 1;
            }
        }
        active.push(cur);
    }
    if (overlaps === 0) return ATLAS_LANE_EMPTY;

    const rowOf = new Map(lanes.map((lane, row) => [lane.key, row]));
    const rows = new Array(list.length).fill(-1);
    for (const info of infos) rows[info.i] = rowOf.get(info.key) ?? -1;
    return { active: true, lanes, rows, overlaps };
}

/**
 * 回合带在 mix∈[0,1] 时的竖直范围（与绘图区同单位）。
 * mix=0 是原来的满高叠放；mix=1 是各自泳道行内略留缝的带。
 */
export function atlasLaneBand(plan, turnIndex, mix, height) {
    const h = Number.isFinite(height) && height > 0 ? height : 0;
    const row = plan !== null && plan !== undefined && plan.active === true && Array.isArray(plan.rows) ? plan.rows[turnIndex] : -1;
    const p = Math.max(0, Math.min(1, Number.isFinite(mix) ? mix : 0));
    if (!(h > 0)) return { top: 0, bottom: 0, row: Number.isInteger(row) ? row : -1 };
    if (!(row >= 0) || !Array.isArray(plan?.lanes) || plan.lanes.length === 0) return { top: 0, bottom: h, row: -1 };
    const rowH = h / plan.lanes.length;
    const gap = Math.min(1.5, rowH * 0.08);
    const targetTop = row * rowH + gap;
    const targetBottom = (row + 1) * rowH - gap;
    return {
        top: targetTop * p,
        bottom: h * (1 - p) + targetBottom * p,
        row,
    };
}

/**
 * 命中测试：已经分到某行的回合只在它的竖直范围内命中。
 * 未启用泳道、回合不在可见行里、或未提供纵坐标时退化为原来的横向命中。
 */
export function atlasLaneHit(plan, turnIndex, mix, height, y) {
    if (plan === null || plan === undefined || plan.active !== true || !Number.isFinite(y)) return true;
    const band = atlasLaneBand(plan, turnIndex, mix, height);
    if (!(band.row >= 0)) return true;
    if (!(Number.isFinite(mix) && mix > 0)) return true;
    return y >= band.top && y < band.bottom;
}

/**
 * 在落定视窗下，指针（x 比例 + y 比例）究竟落在哪一条已经分开的泳道
 * 回合上。只在泳道已启用时返回唯一回合下标；没命中、或仍有多重命中
 * （例如同一会话内部异常重叠）时返回 null，绝不替用户猜。
 */
export function atlasLaneTurnAt(turns, view, plan, pointer, opts = {}) {
    const list = Array.isArray(turns) ? turns : [];
    if (plan === null || plan === undefined || plan.active !== true || pointer === null || pointer === undefined) return null;
    if (view === null || view === undefined || !(Number(view.to) > Number(view.from))) return null;
    const ratio = Number(pointer.ratio);
    const yNorm = Number(pointer.y);
    if (!Number.isFinite(ratio) || !Number.isFinite(yNorm) || ratio < 0 || ratio > 1 || yNorm < 0 || yNorm > 1) return null;
    const idleMap = opts.idleMap ?? null;
    const minT = Number.isFinite(opts.minT) ? opts.minT : -Infinity;
    const maxT = Number.isFinite(opts.maxT) ? opts.maxT : Infinity;
    const mapU = (t) => {
        const x = Math.max(minT, Math.min(maxT, t));
        return idleMap !== null && typeof idleMap === "object" && typeof idleMap.toU === "function" ? idleMap.toU(x) : x;
    };
    const uFrom = mapU(view.from);
    const uTo = mapU(view.to);
    const uSpan = uTo - uFrom;
    if (!(uSpan > 0)) return null;
    const uAt = uFrom + ratio * uSpan;
    const at = idleMap !== null && typeof idleMap === "object" && typeof idleMap.toT === "function" ? idleMap.toT(uAt) : uAt;
    let hit = -1;
    for (let i = 0; i < list.length; i += 1) {
        const tr = list[i];
        if (tr === null || typeof tr !== "object" || !Number.isFinite(tr.start)) continue;
        const end = Number.isFinite(tr.end) ? tr.end : tr.start;
        if (!(tr.start <= at && at < end)) continue;
        if (!atlasLaneHit(plan, i, 1, 120, yNorm * 120)) continue;
        if (hit >= 0) return null;
        hit = i;
    }
    return hit >= 0 ? hit : null;
}

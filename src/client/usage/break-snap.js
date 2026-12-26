/**
 * usage/break-snap.js — 打断点落点的轻磁吸纯数学（无 DOM、无 React）。
 *
 * 候选 = 当前视窗内可见回合/步的起止边界；只在屏幕距离 ≤ SNAP_PX 时吸
 * 最近候选，否则自由落点。屏幕投影由调用方注入（Curve 用 x()/idleMap，
 * Step 用等宽列坐标），保证「吸附的位置就是画出来的位置」。
 */

export const BREAK_SNAP_PX = 8;
export const BREAK_DUP_PX = 6;

/**
 * 当前视窗内可见回合的边界候选。零时长/非法回合整条跳过；start 与
 * end 各自成候选，且只有落在 [viewFrom, viewTo] 内的才保留。
 *
 * @param {Array<{start:number,end?:number}>} turns
 * @param {number} viewFrom
 * @param {number} viewTo
 * @returns {Array<{t:number,turnIndex:number}>}
 */
export function breakBoundariesOfTurns(turns, viewFrom, viewTo) {
	const list = Array.isArray(turns) ? turns : [];
	const out = [];
	if (!Number.isFinite(viewFrom) || !Number.isFinite(viewTo) || !(viewTo > viewFrom)) return out;
	for (let i = 0; i < list.length; i += 1) {
		const tr = list[i];
		if (tr === null || typeof tr !== "object" || !Number.isFinite(tr.start)) continue;
		const end = Number.isFinite(tr.end) ? tr.end : NaN;
		if (!Number.isFinite(end) || !(end > tr.start)) continue;
		if (tr.start >= viewFrom && tr.start <= viewTo) out.push({ t: tr.start, turnIndex: i });
		if (end >= viewFrom && end <= viewTo) out.push({ t: end, turnIndex: i });
	}
	return out;
}

/**
 * 轻磁吸：返回与指针屏幕距离最近且 ≤ snapPx 的边界时间；没有候选在
 * 阈值内就自由落点（snapped=false）。`rowOf`/`pointerRow` 同时给出时
 * （泳道已分开且指针落在某一行），只考虑该行的回合边界——该行附近没
 * 有候选就自由落点，绝不跨泳道吸。
 *
 * @param {{pointerT:number, boundaries:Array<{t:number,turnIndex:number}>,
 *   projectX:(t:number)=>number|null, pointerX:number,
 *   snapPx?:number, rowOf?:null|((turnIndex:number)=>number),
 *   pointerRow?:null|number}} args
 * @returns {{time:number,snapped:boolean}|null}
 */
export function snapBreakTime({ pointerT, boundaries, projectX, pointerX, snapPx = BREAK_SNAP_PX, rowOf = null, pointerRow = null }) {
	const at = Number(pointerT);
	if (!Number.isFinite(at) || !Array.isArray(boundaries) || typeof projectX !== "function") return null;
	const pxAt = Number(pointerX);
	if (!Number.isFinite(pxAt)) return null;
	const radius = Number.isFinite(snapPx) && snapPx > 0 ? snapPx : BREAK_SNAP_PX;
	let best = null;
	// ≤ snapPx（含恰好等于阈值）都吸附：加一个极小 epsilon 让 `d < bestD`
	// 也能接受 d === radius；并列时仍保留最先出现的候选（稳定，不偏向后者）。
	let bestD = radius + 1e-9;
	for (const b of boundaries) {
		if (b === null || typeof b !== "object" || !Number.isFinite(b.t)) continue;
		if (pointerRow !== null && pointerRow !== undefined && typeof rowOf === "function") {
			if (rowOf(b.turnIndex) !== pointerRow) continue;
		}
		const px = projectX(b.t);
		if (!Number.isFinite(px)) continue;
		const d = Math.abs(px - pxAt);
		// 严格更近才替换：同距并列时保留最先出现的候选（稳定，不偏向后者）。
		if (d < bestD) { bestD = d; best = b.t; }
	}
	if (best !== null) return { time: best, snapped: true };
	return { time: at, snapped: false };
}

/**
 * 近重复判定：提议时刻与任一已有断点完全相等，或绘制 x 距离 ≤ dupPx。
 *
 * @param {number} time - 提议落点（ms）
 * @param {number[]} breaks - 当前已有断点
 * @param {(t:number)=>number|null} projectX - 与绘制相同的屏幕投影
 * @param {number} [dupPx] - 屏幕 px 阈值（默认 BREAK_DUP_PX）
 * @returns {boolean}
 */
export function isDuplicateBreakTime(time, breaks, projectX, dupPx = BREAK_DUP_PX) {
	const at = Number(time);
	if (!Number.isFinite(at)) return false;
	const list = Array.isArray(breaks) ? breaks : [];
	const tol = Number.isFinite(dupPx) && dupPx >= 0 ? dupPx : BREAK_DUP_PX;
	const px = typeof projectX === "function" ? projectX(at) : null;
	for (const b of list) {
		if (!Number.isFinite(b)) continue;
		if (b === at) return true;
		if (px !== null && Number.isFinite(px)) {
			const bx = projectX(b);
			if (Number.isFinite(bx) && Math.abs(bx - px) <= tol) return true;
		}
	}
	return false;
}

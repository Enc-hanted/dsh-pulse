import { useState, useEffect } from "../react.js";
import { usagePerfMark, usagePerfFrames } from "./perf.js";

/**
 * usage/turn-drill.js — 单层回合下钻状态机（纯抽取，行为零变化）。
 *
 * useTurnDrill 封装一层「选中回合 + 曲线缩放 + lastTurnKey + 按 resetKey
 * 复位」：root（本会话 scope）与 family（含子代理 scope 的 L2/L3）各实例化
 * 一次，消除原本平行的两套 useState 与 reset effect。
 *
 * 切换回合只改变同一个舞台里的视窗与下方详情，所以这里不滚动页面；滚动
 * 位置始终归用户所有（常驻骨架的硬约束）。
 *
 * 与下钻不同生命周期的状态不进 hook：family 侧的 childData / childNonce /
 * 家族活动 tick、L1 会话选择（familySessionId）仍留在 PulseUsageView。
 */

/**
 * @param {{ blocks: Array<{index: number, start: number, end: number}>, resetKey: unknown[] }} _
 *   blocks 是当前层（root 或 family）的回合块；resetKey 变化即整层复位
 *   （原 [sessionId, scope] 的 reset effect）。
 * @returns {{ turnKey: string|null, zoom: {from:number,to:number}|null,
 *   lastTurnKey: string|null, setZoom: Function, commitTurn: Function,
 *   focusTurn: Function, selectItem: Function, gotoTurn: Function,
 *   leave: Function, leaveAt: Function, reset: Function }}
 */
export function useTurnDrill({ blocks, resetKey }) {
	const [turnKey, setTurnKey] = useState(null);
	const [zoom, setZoom] = useState(null);
	// The last focused turn key survives exiting the turn page, so the
	// origin cell keeps its highlight after the shrink-back.
	const [lastTurnKey, setLastTurnKey] = useState(null);
	useEffect(() => {
		setTurnKey(null);
		setZoom(null);
		setLastTurnKey(null);
	}, resetKey);
	/** 提交一次下钻：选中该回合并把回合窗口交给同一个主舞台。原「幽灵
	 *  矩形推到下方 Step 卡」的 FLIP 已停用，改由 UsageStageCard 的
	 *  双带画框过渡承担；这里不滚动页面。 */
	const commitTurn = (block) => {
		usagePerfMark("turn:commit", `t${block.index}`);
		setTurnKey(`t${block.index}`);
		setZoom({ from: block.start, to: block.end });
		usagePerfFrames("turn:commit", `t${block.index}`);
	};
	/** 进入单轮分析（点回合格 / 曲线阈值命中）：让原点格保持高亮，
	 *  再提交；不读写滚动位置。 */
	const focusTurn = (block, sourceRect = null) => {
		if (block === null || block === undefined) return;
		void sourceRect;
		setLastTurnKey(`t${block.index}`);
		commitTurn(block);
	};
	/** 树图 / 脚注列表的选中项入口：按 turnIndex 找块再 focus。 */
	const selectItem = (r, sourceRect = null) => {
		if (r === null || r === undefined || r.turnIndex === undefined) return;
		const hitBlock = (Array.isArray(blocks) ? blocks : []).find((b) => b.index === r.turnIndex);
		if (hitBlock === undefined) return;
		focusTurn(hitBlock, sourceRect);
	};
	/** 上一回合 / 下一回合：换选中回合并替换缩放窗口（不清空、也不改
	 *  lastTurnKey——退出后高亮仍落在最初进入的回合）。 */
	const gotoTurn = (index) => {
		if (!Number.isFinite(index)) return;
		const hitBlock = (Array.isArray(blocks) ? blocks : []).find((b) => b.index === index) ?? null;
		if (hitBlock === null) return;
		commitTurn(hitBlock);
	};
	/** 一次状态变化完成时的语义出口：回到上一层，保持当前滚动位。 */
	const leave = () => {
		if (turnKey === null) return;
		usagePerfMark("turn:leave");
		setTurnKey(null);
		setZoom(null);
		usagePerfFrames("turn:leave");
	};
	/** Wheel exit handoff: leave the turn layer while keeping an overview
	 *  window (slightly wider than the turn) so the overview curve starts
	 *  zoomed there and further wheel-out keeps easing to the full session. */
	const leaveAt = (win) => {
		if (turnKey === null) return;
		usagePerfMark("turn:leaveAt");
		setTurnKey(null);
		setZoom(win ?? null);
		usagePerfFrames("turn:leaveAt");
	};
	/** 会话级导航（family L1 ↔ L2）换层时清本层下钻，不动滚动记忆。 */
	const reset = () => {
		setTurnKey(null);
		setZoom(null);
	};
	return { turnKey, zoom, lastTurnKey, setZoom, commitTurn, focusTurn, selectItem, gotoTurn, leave, leaveAt, reset };
}

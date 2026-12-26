/**
 * usage/family-snapshot.js — 「含子代理」最后完整家族快照（纯内存，LRU 上限）。
 *
 * 与 usage-fetch.js 的新鲜度 TTL 分工：TTL 只决定是否后台重新校验家族
 * payload；这里保存的「最后完整快照」（家族 payload + 全部后代已 settled
 * 的子明细条目，含失败态）决定回访时屏幕上能不能立即画出完整家族舞台。
 *
 * 快照键 = rootId|conversationActivityKey|fromDay|today：换会话、换活动
 * 签名或换时间窗口都不命中，走正常加载。绝不持久化到
 * localStorage/sessionStorage；Map 上限 FAMILY_SNAPSHOT_MAX，最旧先逐出。
 */

const FAMILY_SNAPSHOT_MAX = 8;
const snapshots = new Map();

function keyUsable(key) {
	return typeof key === "string" && key !== "";
}

/** 家族快照键：同一会话 + 同一会话活动签名 + 同一 fromDay/today 窗口。 */
export function familySnapshotKey(rootId, activityKey, fromDay, today) {
	if (typeof rootId !== "string" || rootId === "") return null;
	if (!keyUsable(activityKey)) return null;
	if (typeof fromDay !== "string" || fromDay === "" || typeof today !== "string" || today === "") return null;
	return `${rootId}|${activityKey}|${fromDay}|${today}`;
}

/** 读快照（LRU touch）。未命中返回 null。 */
export function readFamilySnapshot(key) {
	if (!keyUsable(key)) return null;
	const snapshot = snapshots.get(key);
	if (snapshot === undefined) return null;
	snapshots.delete(key);
	snapshots.set(key, snapshot);
	return snapshot;
}

/**
 * 从当前 childCache 收集「完整家族」的后代条目：每个后代都有同
 * activityKey 且已 settled（ok 或 error）的条目才算完整；任一缺失或
 * 未 settled 返回 null（绝不把部分家族冒充完整快照）。
 */
export function buildFamilySnapshot(records, childCache, activityKey) {
	const list = Array.isArray(records) ? records : [];
	if (!childCache || typeof childCache.get !== "function" || list.length === 0) return null;
	const children = new Map();
	for (const rec of list) {
		const recId = rec?.id;
		if (typeof recId !== "string" || recId === "") return null;
		const childEntry = childCache.get(recId);
		if (childEntry === undefined || childEntry.activityKey !== activityKey) return null;
		if (childEntry.status !== "ok" && childEntry.status !== "error") return null;
		children.set(recId, childEntry);
	}
	if (children.size === 0) return null;
	return { children };
}

/** 写快照（仅完整快照；LRU 上限内最旧先逐出）。 */
export function writeFamilySnapshot(key, snapshot) {
	if (!keyUsable(key) || snapshot === null || typeof snapshot !== "object") return;
	snapshots.delete(key);
	snapshots.set(key, snapshot);
	while (snapshots.size > FAMILY_SNAPSHOT_MAX) snapshots.delete(snapshots.keys().next().value);
}

/**
 * 把快照的后代条目同步种进 per-component childCache（render 期调用）：
 * 只种同 activityKey 的条目，且不覆盖已有本地条目（保留本地 error/retry
 * 语义）。返回新种入的数量（仅供调试/测试）。
 */
export function seedChildrenFromSnapshot(records, snapshot, activityKey, childCache) {
	const list = Array.isArray(records) ? records : [];
	if (!snapshot || typeof snapshot.get !== "function" || !childCache || typeof childCache.set !== "function") return 0;
	let seeded = 0;
	for (const rec of list) {
		const recId = rec?.id;
		if (typeof recId !== "string" || recId === "") continue;
		const childEntry = snapshot.get(recId);
		if (childEntry === undefined || childEntry.activityKey !== activityKey) continue;
		const localEntry = childCache.get(recId);
		if (localEntry !== undefined && localEntry.activityKey === activityKey) continue;
		childCache.set(recId, childEntry);
		seeded += 1;
	}
	return seeded;
}

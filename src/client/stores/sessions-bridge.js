/**
 * stores/sessions-bridge.js — the bridge to the host's `sessions` service
 * (injected by plugin.js): the retained-session probe behind "current main
 * session", the focus diagnostics, the one-shot ready broadcast
 * (markSessionsReady / onSessionsReady), and the host-authoritative
 * archived session ids mirrored on a snapshot bus.
 *
 * Singleton note: `sessionsSourceGetter`, the inject-fired flag, the ready
 * listeners and `archivedSessionBus` live HERE and nowhere else — plugin.js
 * writes the source, dashboard/slots read the probes through these exports.
 */
import { useSyncExternalStore } from "../react.js";
import { makeBus } from "./bus.js";

		/** 宿主会话域的取数钩子（plugin.js 用 ctx.sessions 注入）：「当前窗
		 *  口正在看的会话」的权威信号在这里——主视图以 mainView 来源保留
		 *  它正显示的会话。目录不可用（老宿主/未连接）返回 null。 */
		let sessionsSourceGetter = null;
		/** ctx.inject(["sessions"]) 是否已兑现：诊断行用它分辨「还在等服务
		 *  到达」和「服务到了但没有 retainInfo」。 */
		let sessionsInjectFired = false;
		export function markSessionsInjectFired() { sessionsInjectFired = true; }
		export function setSessionsSource(getter) {
			sessionsSourceGetter = typeof getter === "function" ? getter : null;
		}
		/** 读一份 retain 信息的三形状兼容：本构建（对照官方适配器源码）的
		 *  快照读法是 getSnapshot()，旧形态是 get()；list 快照的 byId 行也
		 *  合并了 retainedBy。按 retainInfo→getSnapshot、retainInfo→get、
		 *  list.byId 三种依次尝试。 */
		function retainedByOf(source, id) {
			try {
				const info = typeof source.retainInfo === "function" ? source.retainInfo(id) : null;
				const snapshot = info === null || info === undefined
					? null
					: typeof info.getSnapshot === "function" ? info.getSnapshot() : typeof info.get === "function" ? info.get() : null;
				if (snapshot !== null && snapshot !== undefined && snapshot.retainedBy !== null && snapshot.retainedBy !== undefined) return snapshot.retainedBy;
			} catch (error) { /* 目录半就绪，走 list 兜底 */ }
			try {
				const list = typeof source.list?.getSnapshot === "function" ? source.list.getSnapshot() : typeof source.list?.get === "function" ? source.list.get() : null;
				return list?.byId?.[id]?.retainedBy ?? null;
			} catch (error) { return null; }
		}
		/** 在候选里找正被主视图保留的会话 id；没有则 null。候选来自观测台
		 *  自己的数据（payload 会话 id 列表），不需要任何枚举接口。 */
		export function currentMainSessionId(candidateIds) {
			const source = sessionsSourceGetter?.();
			if (source === null || source === undefined || typeof source.retainInfo !== "function") return null;
			for (const id of candidateIds) {
				if (typeof id !== "string" || id === "") continue;
				const retainedBy = retainedByOf(source, id);
				if (retainedBy !== null && retainedBy !== undefined && retainedBy.mainView > 0) return id;
			}
			return null;
		}
		/** 聚焦诊断：单个候选 id 的 retain 信息原始样本（失败时落日志用）。 */
		export function sessionsRetainSample(id) {
			const source = sessionsSourceGetter?.();
			if (source === null || source === undefined || typeof source.retainInfo !== "function" || typeof id !== "string" || id === "") return "";
			try {
				const info = source.retainInfo(id);
				const probe = typeof info?.getSnapshot === "function" ? info.getSnapshot() : typeof info?.get === "function" ? info.get() : null;
				let listRow = null;
				try {
					const list = typeof source.list?.getSnapshot === "function" ? source.list.getSnapshot() : typeof source.list?.get === "function" ? source.list.get() : null;
					listRow = list?.byId?.[id] ?? null;
				} catch (error) { /* list 不可用不阻塞样本 */ }
				return JSON.stringify({ probe: probe ?? null, listRowRetainedBy: listRow?.retainedBy ?? null });
			} catch (error) { return `throw:${String(error?.message ?? error)}`; }
		}
		/** 聚焦诊断：ctx.sessions 可达性的一行报告（console.debug 用），
		 *  聚焦不生效时用它分辨「还在等服务注入 / 服务不可达 / 形状不对」。 */
		export function sessionsSourceInfo() {
			if (sessionsSourceGetter === null) return "no-source";
			let source;
			try { source = sessionsSourceGetter?.(); } catch (error) { return "getter-threw"; }
			if (source === null || source === undefined) return sessionsInjectFired ? "arrived-empty" : "waiting";
			if (typeof source.retainInfo !== "function") return "no-retainInfo";
			return "ok";
		}
		/** 会话服务就绪推送（聚焦探测的事件源）：ctx.inject(["sessions"])
		 *  兑现时由 plugin.js 调 markSessionsReady()，把还在等服务的聚焦
		 *  探测恰好推送补试一次——事件替代定时器，不赌服务到达时刻。一
		 *  次性广播：就绪之后新挂载的观测台在首份数据尝试时就能直读服
		 *  务，不需要订阅。 */
		const sessionsReadyListeners = new Set();
		export function onSessionsReady(listener) {
			sessionsReadyListeners.add(listener);
			return () => { sessionsReadyListeners.delete(listener); };
		}
		export function markSessionsReady() {
			const waiters = [...sessionsReadyListeners];
			sessionsReadyListeners.clear();
			for (const notify of waiters) {
				try { notify(); } catch (error) { /* 单个等待方出错不拖垮其他 */ }
			}
		}

		//#region archived session ids
		/** Host-authoritative archived Session ids (Workspace registry), mirrored for
		 *  the client surfaces that still list archived sessions (the observatory's
		 *  session index): those rows get a badge and stop being usage links. The
		 *  set is replaced on every host snapshot change so useSyncExternalStore
		 *  sees a new reference. */
		export const archivedSessionBus = makeBus(new Set());
		export function setArchivedSessionIds(ids) {
			const next = new Set(Array.isArray(ids) ? ids : []);
			const prev = archivedSessionBus.get();
			if (prev.size === next.size && [...next].every((id) => prev.has(id))) return;
			archivedSessionBus.set(next);
		}
		export function useArchivedSessionIds() {
			return useSyncExternalStore(archivedSessionBus.subscribe, archivedSessionBus.get, archivedSessionBus.get);
		}
		//#endregion

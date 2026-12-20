import { useState, useEffect } from "../react.js";
import { fetchSettings } from "../stores/settings.js";
import { fetchStatsPayload, useStatsProgress } from "../stores/stats.js";
import { httpError } from "../stores/endpoints.js";
import { PULSE_PROGRESS_ACCEPT, readPulseResponse } from "../../progress.js";
import { localDay } from "../../view.js";
import { usagePerfEnabled, usagePerfNow, usagePerfRecord, usagePerfMark } from "./perf.js";

/**
 * usage/usage-fetch.js — 用量页的取数 hooks（纯移动）。
 *
 * 会话 payload（useSessionPayload）、设置（useSettings）、家族 payload
 * （useFamilyPayload）、「未激活也把运行中子代理算成活跃」的子会话明细
 * 预取进 childCache（useFamilyActivity，含 familyActivityTick）与
 * 「含子代理」L2/L3 所选子会话 payload（useChildPayload，childCache 命
 * 中不发请求、root 格直接复用已加载的这份）。effect 主体与依赖数组与
 * 拆分前逐字相同，只把 state 壳挪进各自的 hook。
 */

		// Conversation-activity keyed cache, alive across usage-tab unmounts.
		// Only entries fetched with a real host activity signature are reused;
		// without the host `useConversation` prop (tests/unknown hosts) nothing
		// is cached across mounts, preserving the old always-fetch semantics.
		const SESSION_CACHE_MAX = 32;
		const sessionPayloadCache = new Map();
		const familyPayloadCache = new Map();
		function cacheUsable(key) {
			return typeof key === "string" && key !== "";
		}
		function readSessionCache(sessionId, activityKey) {
			if (!cacheUsable(activityKey)) return null;
			const entry = sessionPayloadCache.get(sessionId);
			if (entry === undefined || entry.activityKey !== activityKey) return null;
			sessionPayloadCache.delete(sessionId);
			sessionPayloadCache.set(sessionId, entry);
			return entry.data;
		}
		function writeSessionCache(sessionId, activityKey, data) {
			if (!cacheUsable(activityKey) || data === null || data === undefined) return;
			sessionPayloadCache.delete(sessionId);
			sessionPayloadCache.set(sessionId, { activityKey, data });
			while (sessionPayloadCache.size > SESSION_CACHE_MAX) sessionPayloadCache.delete(sessionPayloadCache.keys().next().value);
		}
		function readFamilyCache(key, activityKey) {
			if (!cacheUsable(activityKey)) return null;
			const entry = familyPayloadCache.get(key);
			if (entry === undefined || entry.activityKey !== activityKey) return null;
			familyPayloadCache.delete(key);
			familyPayloadCache.set(key, entry);
			return entry.data;
		}
		function writeFamilyCache(key, activityKey, data) {
			if (!cacheUsable(activityKey) || data === null || data === undefined) return;
			familyPayloadCache.delete(key);
			familyPayloadCache.set(key, { activityKey, data });
			while (familyPayloadCache.size > 8) familyPayloadCache.delete(familyPayloadCache.keys().next().value);
		}

		/** 本会话的 /pulse/session payload：loading → ready/error。 */
		export function useSessionPayload(sessionId, activityKey = null) {
			const valid = typeof sessionId === "string" && sessionId !== "";
			const [state, setState] = useState(() => {
				const cached = valid ? readSessionCache(sessionId, activityKey) : null;
				return cached !== null
					? { status: "ready", data: cached, error: null, progress: null, sessionId, refreshing: false }
					: { status: "loading", data: null, error: null, progress: null, sessionId, refreshing: false };
			});
			useEffect(() => {
				if (!valid) {
					setState({ status: "error", data: null, error: "missing session id", progress: null, sessionId, refreshing: false });
					return undefined;
				}
				const cached = readSessionCache(sessionId, activityKey);
				if (cached !== null) {
					setState({ status: "ready", data: cached, error: null, progress: null, sessionId, refreshing: false });
					return undefined;
				}
				let alive = true;
				// Stale-while-revalidate: keep the previous snapshot visible when
				// only the conversation activity key changed for the same session.
				setState((prev) => prev.data !== null && prev.sessionId === sessionId
					? { ...prev, status: "ready", error: null, progress: null, staleError: null, refreshing: true }
					: { status: "loading", data: null, error: null, progress: null, sessionId, refreshing: true });
				fetch(`/pulse/session?id=${encodeURIComponent(sessionId)}`, {
					credentials: "same-origin",
					headers: { accept: PULSE_PROGRESS_ACCEPT },
				}).then(async (res) => {
					httpError(res);
					return readPulseResponse(res, (progress) => {
						if (!alive) return;
						setState((prev) => prev.data !== null && prev.sessionId === sessionId
							? { ...prev, refreshing: true, progress }
							: { status: "loading", data: null, error: null, progress, sessionId, refreshing: true });
					});
				}).then((data) => {
					if (!alive) return;
					writeSessionCache(sessionId, activityKey, data);
					setState({ status: "ready", data, error: null, progress: null, sessionId, refreshing: false });
				}).catch((error) => {
					if (!alive) return;
					const message = String(error?.message ?? error);
					setState((prev) => prev.data !== null && prev.sessionId === sessionId
						? { ...prev, status: "ready", error: null, progress: null, refreshing: false, staleError: message }
						: { status: "error", data: null, error: message, progress: null, sessionId, refreshing: false });
				});
				return () => { alive = false; };
			}, [sessionId, valid, activityKey]);
			return [state, setState];
		}

		/** 定价 / 汇率 / 月费 / 模型配色等设置。 */
		export function useSettings() {
			const [settings, setSettings] = useState(null);
			useEffect(() => {
				let alive = true;
				fetchSettings().then((s) => { if (alive) setSettings(s); }).catch(() => {});
				return () => { alive = false; };
			}, []);
			return settings;
		}

		/** 家族 payload（会话首日活动日 → 今天），家族树图与 L1 用。
		 *  `enabled=false` 时完全不发请求——含子代理是点击后才懒加载的。 */
		export function useFamilyPayload(fromDay, enabled = true, activityKey = null) {
			const today = localDay(Date.now());
			const cacheKey = fromDay === null || fromDay === undefined ? null : `${fromDay}:${today}`;
			const [family, setFamily] = useState(() => {
				const cached = enabled !== false ? readFamilyCache(cacheKey, activityKey) : null;
				return cached !== null ? { status: "ready", data: cached, error: null } : { status: "idle", data: null, error: null };
			});
			const progressKey = enabled !== false && cacheKey !== null ? cacheKey : null;
			const progress = useStatsProgress(progressKey);
			useEffect(() => {
				if (enabled === false || fromDay === null) return undefined;
				const key = `${fromDay}:${localDay(Date.now())}`;
				const cached = readFamilyCache(key, activityKey);
				if (cached !== null) { setFamily({ status: "ready", data: cached, error: null }); return undefined; }
				let alive = true;
				const startedAt = usagePerfEnabled() ? usagePerfNow() : 0;
				setFamily((prev) => prev.data === null ? { status: "loading", data: null, error: null } : { ...prev, status: "ready", refreshing: true, staleError: null });
				fetchStatsPayload(fromDay, localDay(Date.now()))
					.then((p) => {
						if (startedAt !== 0) usagePerfRecord("family-payload:stats", usagePerfNow() - startedAt);
						if (alive) { writeFamilyCache(key, activityKey, p); setFamily({ status: "ready", data: p, error: null, refreshing: false }); }
					})
					.catch((error) => {
						if (startedAt !== 0) usagePerfRecord("family-payload:stats", usagePerfNow() - startedAt, "error");
						if (alive) {
							const message = String(error?.message ?? error);
							setFamily((prev) => prev.data !== null
								? { ...prev, status: "ready", error: null, refreshing: false, staleError: message }
								: { status: "error", data: null, error: message, refreshing: false });
						}
					});
				return () => { alive = false; };
			}, [fromDay, enabled, activityKey]);
			const cachedReady = enabled !== false ? readFamilyCache(cacheKey, activityKey) : null;
			return {
				...(cachedReady !== null ? { status: "ready", data: cachedReady, error: null } : family),
				progress,
				reset: () => setFamily({ status: "idle", data: null, error: null }),
			};
		}

		/** 「未激活」还要把运行中的子代理算成活跃：先按需（缓存）拉每个
		 *  子会话的明细，把它的 usage 事件 / step 起点并进活动点。拿不到
		 *  的子会话不会阻塞页面，只是保守地少一次「不涂灰」的机会。 */
		export function useFamilyActivity(familyRecords, sessionId, childCacheRef, activityKey = null) {
			const [familyActivityTick, setFamilyActivityTick] = useState(0);
			useEffect(() => {
				if (familyRecords.length === 0) return undefined;
				let alive = true;
				usagePerfMark("family-activity:start", String(familyRecords.length));
				// One commit per whole batch: each response used to setTick,
				// forcing a full-page recompute (familyCurve / subagentCurve /
				// familyTurnBlocks) for every one of N children. Cache writes
				// stay per-response; only the state notification is coalesced.
				const jobs = [];
				let cachedCount = 0;
				for (const rec of familyRecords) {
					const id = rec?.id;
					if (typeof id !== "string" || id === "" || id === sessionId) continue;
					const local = childCacheRef.current.get(id);
					if (local !== undefined && local.activityKey === activityKey) continue;
					const cached = readSessionCache(id, activityKey);
					if (cached !== null) {
						childCacheRef.current.set(id, { id, status: "ok", data: cached, activityKey });
						cachedCount += 1;
						continue;
					}
					const startedAt = usagePerfEnabled() ? usagePerfNow() : 0;
					const job = fetch(`/pulse/session?id=${encodeURIComponent(id)}`, { credentials: "same-origin", headers: { accept: "application/json" } })
						.then(async (res) => { httpError(res); return res.json(); })
						.then((data) => {
							childCacheRef.current.set(id, { id, status: "ok", data, activityKey });
							writeSessionCache(id, activityKey, data);
							if (startedAt !== 0) usagePerfRecord("family-activity:fetch", usagePerfNow() - startedAt, String(id).slice(-8));
							return true;
						})
						.catch(() => false);
					jobs.push(job);
				}
				if (jobs.length === 0) {
					if (cachedCount > 0) setFamilyActivityTick((v) => v + 1);
					return () => { alive = false; };
				}
				if (cachedCount > 0) setFamilyActivityTick((v) => v + 1);
				Promise.allSettled(jobs).then((results) => {
					if (!alive) return;
					if (results.some((r) => r.status === "fulfilled" && r.value === true)) setFamilyActivityTick((v) => v + 1);
				});
				return () => { alive = false; };
			}, [familyRecords, sessionId, activityKey]);
			return familyActivityTick;
		}

		/** 「含子代理」L2/L3：所选子会话自己的 payload。root 格直接用当前
		 *  已加载的这份，不发请求；其余查缓存或拉取。childData 带 id 标记
		 *  且调用方校验 id——切子代理的第一帧绝不把上一个孩子的树画到新
		 *  子代理名下。 */
		export function useChildPayload({ useFamily, familySessionId, childNonce, sessionId, sessionStatus, sessionData, childCacheRef, activityKey = null }) {
			const [childData, setChildData] = useState(null);
			useEffect(() => {
				if (useFamily === false || familySessionId === null) return undefined;
				if (familySessionId === sessionId) {
					// root 自己的格：数据就是当前已加载的这份。
					const own = sessionStatus === "ready" ? { id: sessionId, status: "ok", data: sessionData, activityKey } : null;
					if (own !== null) {
						childCacheRef.current.set(sessionId, own);
						writeSessionCache(sessionId, activityKey, sessionData);
						setChildData(own);
					}
					return undefined;
				}
				const cached = childCacheRef.current.get(familySessionId);
				if (cached !== undefined && cached.activityKey === activityKey) { setChildData(cached); return undefined; }
				const shared = readSessionCache(familySessionId, activityKey);
				if (shared !== null) {
					const c = { id: familySessionId, status: "ok", data: shared, activityKey };
					childCacheRef.current.set(familySessionId, c);
					setChildData(c);
					return undefined;
				}
				let alive = true;
				// Keep an existing same-child snapshot visible while the new
				// activity-key fetch is in flight (SWR); only a cold load shows loading.
				setChildData((prev) => prev !== null && prev.id === familySessionId && prev.status === "ok"
					? prev
					: { id: familySessionId, status: "loading" });
				const startedAt = usagePerfEnabled() ? usagePerfNow() : 0;
				fetch(`/pulse/session?id=${encodeURIComponent(familySessionId)}`, {
					credentials: "same-origin",
					headers: { accept: "application/json" },
				})
					.then(async (res) => { httpError(res); return res.json(); })
					.then((data) => {
						if (startedAt !== 0) usagePerfRecord("child-payload:fetch", usagePerfNow() - startedAt);
						const c = { id: familySessionId, status: "ok", data, activityKey };
						childCacheRef.current.set(familySessionId, c);
						writeSessionCache(familySessionId, activityKey, data);
						if (alive) setChildData(c);
					})
					.catch((error) => {
						if (!alive) return;
						const message = String(error?.message ?? error);
						setChildData((prev) => prev !== null && prev.id === familySessionId && prev.status === "ok"
							? prev
							: { id: familySessionId, status: "error", error: message });
					});
				return () => { alive = false; };
			}, [useFamily, familySessionId, childNonce, sessionId, sessionStatus, sessionData, activityKey]);
			let effectiveChild = childData;
			if (useFamily !== false && familySessionId !== null && (effectiveChild === null || effectiveChild.id !== familySessionId)) {
				const local = childCacheRef.current.get(familySessionId);
				if (local !== undefined) effectiveChild = local;
				else if (familySessionId === sessionId && sessionStatus === "ready") effectiveChild = { id: sessionId, status: "ok", data: sessionData, activityKey };
				else {
					const shared = readSessionCache(familySessionId, activityKey);
					if (shared !== null) effectiveChild = { id: familySessionId, status: "ok", data: shared, activityKey };
				}
			}
			return [effectiveChild, setChildData];
		}

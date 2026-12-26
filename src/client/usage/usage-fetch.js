import { useState, useEffect } from "../react.js";
import { fetchSettings } from "../stores/settings.js";
import { fetchStatsPayload, useStatsProgress, statsRequestKey } from "../stores/stats.js";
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
		const FAMILY_CACHE_MS = 30000;
		const FAMILY_FETCH_CONCURRENCY = 4;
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
			// Integrity + TTL: a family payload older than FAMILY_CACHE_MS is
			// dropped instead of served — a stale family view must re-read, not
			// silently pin yesterday's tree.
			if (typeof entry.at !== "number" || Date.now() - entry.at >= FAMILY_CACHE_MS) {
				familyPayloadCache.delete(key);
				return null;
			}
			familyPayloadCache.delete(key);
			familyPayloadCache.set(key, entry);
			return entry.data;
		}
		function writeFamilyCache(key, activityKey, data) {
			if (!cacheUsable(activityKey) || data === null || data === undefined) return;
			familyPayloadCache.delete(key);
			familyPayloadCache.set(key, { activityKey, data, at: Date.now() });
			while (familyPayloadCache.size > 8) familyPayloadCache.delete(familyPayloadCache.keys().next().value);
		}

		/**
		 * 交付①：把共享 sessionPayloadCache 里当前家族后代的 payload 同步
		 * 种进 per-component childCacheRef（render 期、计算 pending 之前调用）。
		 * 纯内存命中时第一帧即非 pending，不出现「重挂后先骨架再折线」；
		 * useFamilyActivity 的 effect 仍负责真正缺失项的请求与 tick 通知。
		 * 保留 error/retry 语义：本地已有同 activityKey 条目（含 error，其
		 * retryNonce 属于本地状态机）一律不覆盖。返回新种入的数量。
		 */
		export function seedChildCacheFromSession(familyRecords, sessionId, activityKey, childCacheRef) {
			if (!cacheUsable(activityKey) || !Array.isArray(familyRecords) || childCacheRef === null || typeof childCacheRef.current?.set !== "function") return 0;
			let seeded = 0;
			for (const rec of familyRecords) {
				const id = rec?.id;
				if (typeof id !== "string" || id === "" || id === sessionId) continue;
				const local = childCacheRef.current.get(id);
				if (local !== undefined && local.activityKey === activityKey) continue;
				const cached = readSessionCache(id, activityKey);
				if (cached === null) continue;
				childCacheRef.current.set(id, { id, status: "ok", data: cached, activityKey });
				seeded += 1;
			}
			return seeded;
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
		 *  默认 scope 即含子代理（enabled=true）；仅当用户打开「仅看当前
		 *  会话」开关时 enabled=false——此时完全不发请求，也不清已就绪的
		 *  state（TTL 内缓存命中直接返回，开关切回 family 时立即可用）。 */
		export function useFamilyPayload(rootId, fromDay, enabled = true, activityKey = null) {
			const today = localDay(Date.now());
			const validRoot = typeof rootId === "string" && rootId !== "";
			// The root session id is part of the cache identity: two sessions
			// starting on the same day must never reuse each other's family.
			const cacheKey = !validRoot || fromDay === null || fromDay === undefined ? null : `family:${rootId}:${fromDay}:${today}`;
			const [family, setFamily] = useState(() => {
				const cached = enabled !== false ? readFamilyCache(cacheKey, activityKey) : null;
				return cached !== null
					? { key: cacheKey, status: "ready", data: cached, error: null }
					: { key: cacheKey, status: "idle", data: null, error: null };
			});
			const [familyReloadNonce, setFamilyReloadNonce] = useState(0);
			const progressKey = enabled !== false && cacheKey !== null ? statsRequestKey(fromDay, today, rootId) : null;
			const progress = useStatsProgress(progressKey);
			useEffect(() => {
				if (enabled === false || cacheKey === null) return undefined;
				const key = cacheKey;
				const cached = readFamilyCache(key, activityKey);
				if (cached !== null) { setFamily({ key, status: "ready", data: cached, error: null }); return undefined; }
				let alive = true;
				const startedAt = usagePerfEnabled() ? usagePerfNow() : 0;
				setFamily((prev) => prev.key !== key || prev.data === null
					? { key, status: "loading", data: null, error: null }
					: { ...prev, status: "ready", refreshing: true, staleError: null });
				// Scoped family read: the host folds only this session and its
				// descendants, never the whole corpus the dashboard needs.
				fetchStatsPayload(fromDay, today, { root: rootId })
					.then((p) => {
						if (startedAt !== 0) usagePerfRecord("family-payload:stats", usagePerfNow() - startedAt);
						// Integrity gate: only a payload that still contains the
						// current root's own record may be cached or rendered.
						// Empty descendants are legal (a root without subagents),
						// but a missing root would pin a wrong family view in the
						// cache and silently fall back — treat it as an error.
						const hasRoot = p !== null && typeof p === "object" && Array.isArray(p.sessions)
							&& p.sessions.some((r) => r !== null && typeof r === "object" && String(r.id) === String(rootId));
						if (!hasRoot) throw new Error("family response is missing the current session");
						if (alive) { writeFamilyCache(key, activityKey, p); setFamily({ key, status: "ready", data: p, error: null, refreshing: false }); }
					})
					.catch((error) => {
						if (startedAt !== 0) usagePerfRecord("family-payload:stats", usagePerfNow() - startedAt, "error");
						if (alive) {
							const message = String(error?.message ?? error);
							setFamily((prev) => prev.key === key && prev.data !== null
								? { ...prev, status: "ready", error: null, refreshing: false, staleError: message }
								: { key, status: "error", data: null, error: message, refreshing: false });
						}
					});
				return () => { alive = false; };
			}, [rootId, fromDay, enabled, activityKey, today, familyReloadNonce]);
			const cachedReady = enabled !== false ? readFamilyCache(cacheKey, activityKey) : null;
			const current = family.key === cacheKey ? family : { key: cacheKey, status: "idle", data: null, error: null };
			return {
				...(cachedReady !== null ? { status: "ready", data: cachedReady, error: null } : current),
				progress,
				// 手动重试：nonce 变化重跑 effect。失败的请求不写缓存，所以
				// 重跑必然重新发起 scoped /pulse/stats；成功路径重跑只会命中
				// 缓存（TTL 与键语义不变）。调用时旧错误随 loading/refreshing
				// 状态被清掉。
				reload: () => setFamilyReloadNonce((v) => v + 1),
				reset: () => setFamily({ key: null, status: "idle", data: null, error: null }),
			};
		}

		/** 「未激活」还要把运行中的子代理算成活跃：先按需（缓存）拉每个
		 *  子会话的明细，把它的 usage 事件 / step 起点并进活动点。拿不到
		 *  的子会话不会阻塞页面，只是保守地少一次「不涂灰」的机会。 */
		export function useFamilyActivity(familyRecords, sessionId, childCacheRef, activityKey = null, enabled = true, retryNonce = 0) {
			const [familyActivityTick, setFamilyActivityTick] = useState(0);
			useEffect(() => {
				if (enabled === false || familyRecords.length === 0) return undefined;
				let alive = true;
				usagePerfMark("family-activity:start", String(familyRecords.length));
				// One commit per whole batch: each response used to setTick,
				// forcing a full-page recompute (familyCurve / subagentCurve /
				// familyTurnBlocks) for every one of N children. Cache writes
				// stay per-response; only the state notification is coalesced,
				// and the fetches run through a fixed-concurrency worker pool
				// (max FAMILY_FETCH_CONCURRENCY at once) instead of firing the
				// whole descendant set at the host simultaneously.
				const pending = [];
				let cachedCount = 0;
				for (const rec of familyRecords) {
					const id = rec?.id;
					if (typeof id !== "string" || id === "" || id === sessionId) continue;
					const local = childCacheRef.current.get(id);
					// 已成功的同 activityKey 条目始终跳过；失败条目只在失败时
					// 记录的 retryNonce 落后于当前 retryNonce（即显式重试发生
					// 过）时重新请求——依赖的其他变化（如 scope 往返）不会
					// 取消失败条目的重试门槛，也不会反复打失败的子会话。
					if (local !== undefined && local.activityKey === activityKey
						&& (local.status === "ok" || (local.status === "error" && local.retryNonce === retryNonce))) continue;
					const cached = readSessionCache(id, activityKey);
					if (cached !== null) {
						childCacheRef.current.set(id, { id, status: "ok", data: cached, activityKey });
						cachedCount += 1;
						continue;
					}
					pending.push(id);
				}
				// cachedCount>0、或本轮无需任何请求（含 enabled 重新开启后 ok
				// 条目全部跳过、失败条目 nonce 未变），都推进一次 tick：调用
				// 方的 memo 依赖 tick 而不是 ref 内容，不推进就会拿旧 memo
				// 结果冒充最新家族视图。effect deps 不含 tick，不会成环。
				if (cachedCount > 0 || pending.length === 0) setFamilyActivityTick((v) => v + 1);
				if (pending.length > 0) {
					let next = 0;
					const worker = async () => {
						while (next < pending.length) {
							const id = pending[next];
							next += 1;
							const startedAt = usagePerfEnabled() ? usagePerfNow() : 0;
							try {
								const res = await fetch(`/pulse/session?id=${encodeURIComponent(id)}`, { credentials: "same-origin", headers: { accept: "application/json" } });
								httpError(res);
								const data = await res.json();
								// Cache writes are safe even after unmount; only the
								// state notification below is gated on `alive`.
								childCacheRef.current.set(id, { id, status: "ok", data, activityKey });
								writeSessionCache(id, activityKey, data);
								if (startedAt !== 0) usagePerfRecord("family-activity:fetch", usagePerfNow() - startedAt, String(id).slice(-8));
							} catch (error) {
								// 失败条目只进本地 ref（不进共享 session cache），
								// 并带上发起本次重试的 retryNonce 令牌：调用方据
								// status:"error" 计数并给出非阻塞告警；同 nonce
								// 的失败条目被跳过，nonce 递增（显式重试）才会
								// 重新请求。
								childCacheRef.current.set(id, { id, status: "error", error: String(error?.message ?? error), data: null, activityKey, retryNonce });
								if (startedAt !== 0) usagePerfRecord("family-activity:fetch", usagePerfNow() - startedAt, "error");
							}
						}
					};
					const workers = [];
					for (let i = 0; i < Math.min(FAMILY_FETCH_CONCURRENCY, pending.length); i += 1) workers.push(worker());
					Promise.all(workers).then(() => {
						// 整批（含失败条目）结束后只通知一次：失败也写进了
						// childCacheRef（status:"error"），调用方要靠 tick 重读
						// ref 才能看到 settled / 失败计数。
						if (!alive) return;
						setFamilyActivityTick((v) => v + 1);
					});
				}
				return () => { alive = false; };
			}, [familyRecords, sessionId, activityKey, enabled, retryNonce]);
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

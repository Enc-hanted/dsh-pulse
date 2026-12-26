/**
 * stores/stats.js — the shared usage-stats store: ONE payload cache, ONE
 * landing path (landStatsPayload) for every stats reader, the store state
 * + subscription behind `usePulseStats`, and the in-flight-merged window
 * fetch (`fetchStatsPayload`) the footer rides. Also hosts the echoed
 * card's single application gate (`applyEchoedCard`, shared with the
 * settings cache) and the usage-display constants that travel with the
 * stats data (UNPRICED_HINT_TOKENS, RANGE_PRESETS).
 *
 * Singleton note: `payloadCache`, `statsState`, `statsInflight` and the
 * empty-retry timer live HERE and nowhere else — stats.js, foot.js and
 * the panels import them from this module.
 */
import { useEffect, useSyncExternalStore } from "../react.js";
import { applyDisplay } from "./../../view.js";
import { applyCard } from "./../../pricing/index.js";
import { httpError } from "./endpoints.js";
import { PULSE_PROGRESS_ACCEPT, readPulseResponse } from "../../progress.js";

		/** Unpriced-usage display floor. Below this many tokens the gap costs a
		 *  fraction of a cent (a couple of title calls, not a rate hole), so the
		 *  card says nothing rather than spending a permanent line on rounding
		 *  noise; at or above it the card states the fact and links to the
		 *  pricing page, which owns the model-by-model breakdown. A display
		 *  threshold, deliberately not a pricing rule: nothing here decides what
		 *  a model costs. */
		export const UNPRICED_HINT_TOKENS = 5000;
		/** The payload-echoed card's ONE application gate (loadStats' fresh
		 *  reply, its payload cache, and the shared settings cache all ride
		 *  it): a card applies only when its own `cardSchema` matches the
		 *  grammar this bundle was built against (3), and always inside
		 *  try/catch. The host validated the card host-side, but version skew
		 *  is not validation skew — a NEWER host may echo a card this bundle
		 *  cannot derive (reshaped/renamed sections throw inside applyCard's
		 *  derive), and letting that throw reject the very fetch that carried
		 *  good stats data would blank the dashboard over numbers we already
		 *  hold. Version-skew degradation is deliberately "ignore the card,
		 *  keep the current facts" — never a white screen. */
		export function applyEchoedCard(card, origin) {
			if (card === null || typeof card !== "object" || card.cardSchema !== 3) return;
			try { applyCard(card, typeof origin === "string" && origin !== "" ? origin : "imported"); } catch { /* skewed card: keep the current facts */ }
		}
		export const RANGE_PRESETS = { "1": 1, "7": 7, "30": 30, "90": 90, "365": 365 };

		//#region stats store
		/**
		 * One shared stats store for every mounted dashboard surface, so the
		 * settings page, the `/pulse` summary seat and the floating overlay all
		 * read one fetch instead of each triggering its own full aggregation.
		 * A request sequence number plus an AbortController make switching
		 * windows race-free: only the newest request may land state.
		 */
		export let statsState = { key: null, from: null, to: null, status: "loading", data: null, error: null, busy: false, emptyRetry: false };
		export let statsSeq = 0;
		export let statsAbort = null;
		export const statsListeners = new Set();
		/** Recently fetched windows (LRU, max 4): switching back within a
		 *  minute renders instantly while a background fetch refreshes it.
		 *  Older entries are dropped instead of being flashed as current. */
		export const PAYLOAD_CACHE_MS = 60000;
		/** How long an empty payload waits before the unasked-for retry that
		 *  covers the freshly-opened-harness race (the host folds before the
		 *  first message of a session is committed, then serves a genuinely
		 *  empty window). The FIRST retry comes fast so a cold-open overlay
		 *  never sits on "no data"; later retries back off, and after a few
		 *  misses a genuinely empty corpus keeps its empty state instead of
		 *  polling forever. */
		export const EMPTY_RETRY_FIRST_MS = 1200;
		export const EMPTY_RETRY_BACKOFF_MS = 4000;
		export const EMPTY_RETRY_MAX = 8;
		export let statsEmptyAttempts = 0;
		export const payloadCache = new Map();
		/** Stats freshness driver — the balance and quota cadence (60 s, gated on
		 *  document visibility) applied to the fold itself. Before this the stats
		 *  store had NO periodic refetch: the always-mounted footer's 「今日 X tok」
		 *  froze at the moment the sidebar mounted and only moved when the
		 *  observatory was reopened (the orange-dot comparison) or the day rolled
		 *  over. The host serves the fold through a 15 s corpus-keyed cache, so a
		 *  visible-tab poll costs one local read a minute, never an upstream call.
		 *  The floor is the fold's own discipline: a step in flight counts once its
		 *  message commits — live streamed tokens are not durable events. */
		export const STATS_POLL_MS = 60000;
		/** One in-flight GET per window across EVERY stats reader: concurrent
		 *  mounts, the gentle poll and the store's own loadStats share the same
		 *  promise instead of firing the same aggregation twice. */
		const statsInflight = new Map();
		/** Per-window in-flight progress shared by dashboard, usage family reads
		 *  and quick-display. Cleared when the flight settles; a cache hit never
		 *  emits a fake 0→100 animation. */
		export const statsProgress = new Map();
		const statsProgressListeners = new Set();
		export function getStatsProgress(key) {
			return key === null || key === undefined ? null : statsProgress.get(key) ?? null;
		}
		export function subscribeStatsProgress(listener) {
			statsProgressListeners.add(listener);
			return () => { statsProgressListeners.delete(listener); };
		}
		function publishStatsProgress(key, progress) {
			if (progress === null || progress === undefined) statsProgress.delete(key);
			else statsProgress.set(key, progress);
			for (const listener of [...statsProgressListeners]) listener();
		}
		export function useStatsProgress(key) {
			return useSyncExternalStore(subscribeStatsProgress, () => getStatsProgress(key));
		}
		/** Request/cache identity of one stats read: the dashboard's window key
		 *  (`from:to`) for a whole-corpus read, or a family-scoped key when a
		 *  root session id is given. Progress entries, in-flight dedupe and the
		 *  payload cache all key by this so a family read can never land in the
		 *  dashboard's window slot. */
		export function statsRequestKey(from, to, root = null) {
			const rootId = typeof root === "string" && root !== "" ? root : null;
			return rootId === null ? `${from}:${to}` : `family:${rootId}:${from}:${to}`;
		}
		export let statsRetry = null;
		export function setStatsState(next) {
			statsState = next;
			for (const listener of statsListeners) listener();
		}
		export function subscribeStats(listener) {
			statsListeners.add(listener);
			return () => { statsListeners.delete(listener); };
		}
		/** An empty window is never the final word: it is exactly what a
		 *  just-opened harness reports before the current session's first
		 *  message commits, so it is neither cached nor left on screen
		 *  unanswered. `corpusSessions` distinguishes the two empty cases for
		 *  the copy; the retry runs for both, because a corpus that is empty
		 *  moments before the first message arrives is equally transient. */
		export function isCachable(data) {
			return Array.isArray(data?.sessions) && data.sessions.length > 0;
		}
		/** Scheduling flips `emptyRetry` on so the empty face can say "the
		 *  first message has not landed yet — retrying" instead of a bare
		 *  empty state; every other setStatsState path writes the flag back
		 *  to false, so it tracks exactly the pending-retry window and goes
		 *  dark once the bounded attempts are spent. */
		export function scheduleEmptyRetry(from, to) {
			if (statsRetry !== null) return;
			if (statsEmptyAttempts >= EMPTY_RETRY_MAX) return;
			const delay = statsEmptyAttempts === 0 ? EMPTY_RETRY_FIRST_MS : EMPTY_RETRY_BACKOFF_MS;
			statsEmptyAttempts += 1;
			setStatsState({ ...statsState, emptyRetry: true });
			statsRetry = setTimeout(() => {
				statsRetry = null;
				if (statsState.status === "error") return;
				const data = statsState.data;
				if (data !== null && Array.isArray(data.sessions) && data.sessions.length > 0) {
					statsEmptyAttempts = 0;
					return;
				}
				loadStats(statsState.from ?? from, statsState.to ?? to);
			}, delay);
		}
		/** Validate a /pulse/stats body, apply the echoed card and the display
		 *  currency it carries, and land it in the payload cache (cachable bodies
		 *  only; the current key re-inserted newest so LRU eviction never drops
		 *  it). THE one landing path for every stats reader — loadStats and the
		 *  footer's fetchStatsPayload — so the envelope shape can never drift
		 *  between writers again (the footer once read a store-written entry as a
		 *  sessionless body and silently showed zero tokens). */
		function landStatsPayload(key, data, { cache = true } = {}) {
			// Schema 4 hosts add `corpusSessions` to the schema-3 payload;
			// schemas 3 and 2 (previous releases) stay readable so a rolling
			// upgrade never hard-fails on a version skew.
			if (data?.schema !== 4 && data?.schema !== 3 && data?.schema !== 2) throw new Error("unexpected payload schema");
			applyEchoedCard(data.card, data.cardOrigin);
			applyDisplay(data.displayCurrency, data.fx?.usdToCny);
			if (cache) {
				if (isCachable(data)) {
					statsEmptyAttempts = 0;
					payloadCache.delete(key);
					payloadCache.set(key, { at: Date.now(), payload: data });
					while (payloadCache.size > 4) payloadCache.delete(payloadCache.keys().next().value);
				} else {
					payloadCache.delete(key);
				}
			}
			return data;
		}
		/** The footer's window read: one shared in-flight GET per window that
		 *  lands through the same path as the store, without touching statsState
		 *  (the always-mounted footer must not hijack the dashboard's window).
		 *  Resolves the validated body; rejects on HTTP or schema failure. */
		export function fetchStatsPayload(from, to, options = {}) {
			const rootId = typeof options?.root === "string" && options.root !== "" ? options.root : null;
			const key = statsRequestKey(from, to, rootId);
			const existing = statsInflight.get(key);
			if (existing !== undefined) return existing;
			const onProgress = (progress) => publishStatsProgress(key, progress);
			onProgress({ phase: "connecting" });
			const scope = rootId === null ? "" : `root=${encodeURIComponent(rootId)}&`;
			const flight = fetch(`/pulse/stats?${scope}from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
				credentials: "same-origin",
				headers: { accept: PULSE_PROGRESS_ACCEPT },
			}).then(async (res) => {
				httpError(res);
				return readPulseResponse(res, onProgress);
			}).then((data) => landStatsPayload(key, data, { cache: rootId === null }))
				.finally(() => {
					statsInflight.delete(key);
					publishStatsProgress(key, null);
				});
			statsInflight.set(key, flight);
			return flight;
		}
		/** The store's window load. The GET rides fetchStatsPayload, so the
		 *  same window concurrently loaded from any surface fires exactly one
		 *  request; the reply lands through the shared landStatsPayload path
		 *  (card + display currency + cache) and only the NEWEST loadStats may
		 *  write state — a superseded window's reply is discarded by the seq
		 *  guard, so a slow stale answer can never overwrite the fresh one.
		 *  `quiet: true` is the visibility-gated poll's form: it refreshes the
		 *  data without flipping `busy` (the refresh button and the panel
		 *  slots must not blink once a minute) and defers to a load already in
		 *  flight instead of aborting it. No AbortController: same-key requests
		 *  are deduped upstream, and a key switch just lets the old request
		 *  land in the cache while the seq guard drops its state write. */
		export function loadStats(from, to, { quiet = false } = {}) {
			if (quiet && statsState.busy) return;
			const seq = ++statsSeq;
			const key = `${from}:${to}`;
			const entry = payloadCache.get(key);
			const cached = entry !== undefined && Date.now() - entry.at < PAYLOAD_CACHE_MS ? entry.payload : undefined;
			if (entry !== undefined && cached === undefined) payloadCache.delete(key);
			if (cached !== undefined) applyEchoedCard(cached.card, cached.cardOrigin);
			if (cached !== undefined) applyDisplay(cached.displayCurrency, cached.fx?.usdToCny);
			setStatsState({
				...statsState,
				key,
				from,
				to,
				status: cached !== undefined ? "ready" : statsState.data === null ? "loading" : "ready",
				data: cached !== undefined ? cached : statsState.data,
				busy: quiet ? statsState.busy : true,
				error: null,
			});
			fetchStatsPayload(from, to).then((data) => {
				if (seq !== statsSeq) return;
				setStatsState({ key, from, to, status: "ready", data, error: null, busy: false, emptyRetry: false });
				if (!isCachable(data)) scheduleEmptyRetry(from, to);
			}).catch((error) => {
				if (seq !== statsSeq) return;
				setStatsState({ ...statsState, key, from, to, status: "error", error: String(error?.message ?? error), busy: false, emptyRetry: false });
			});
		}
		/** 定价/计价卡变更后的统一收尾（settings / panels / panels-card 三
		 *  站点同文的手抄三连）：把当前窗口的 payload 缓存条目丢掉并重载
		 *  当前窗口，让新价格立即上墙。`clearAll` 是 panels-card 的形：应
		 *  用整张卡会连其他缓存窗口一起作废，清的是整份缓存而不是当前
		 *  key；重载本身三站一致——只在有当前窗口时发。 */
		export function invalidatePricingAndReload({ clearAll = false } = {}) {
			if (clearAll) payloadCache.clear();
			else if (statsState.key !== null) payloadCache.delete(statsState.key);
			if (statsState.key !== null) loadStats(statsState.from, statsState.to);
		}
		/** Read the shared store; triggers a load when this mount's window differs,
		 *  then keeps it fresh on the balance/quota cadence — a visible-tab poll
		 *  every STATS_POLL_MS plus a refetch the moment the tab is visible again
		 *  (the user comes back to find today's tokens already current). */
		export function usePulseStats(from, to) {
			const state = useSyncExternalStore(subscribeStats, () => statsState);
			const key = `${from}:${to}`;
			useEffect(() => {
				if (statsState.key !== key || statsState.status === "error") loadStats(from, to);
				const poll = () => { if (document.visibilityState === "visible" && statsState.key === key) loadStats(from, to, { quiet: true }); };
				const timer = setInterval(poll, STATS_POLL_MS);
				document.addEventListener("visibilitychange", poll);
				return () => { clearInterval(timer); document.removeEventListener("visibilitychange", poll); };
			}, [key, from, to]);
			return { ...state, reload: () => loadStats(from, to) };
		}
		//#endregion

/**
 * stores/endpoints.js — the HTTP error gates and the polled official
 * endpoints: `httpError` (read face) / `payloadError` (write face) are the
 * whole error surface shared by every fetch in the client, and
 * `usePolledEndpoint` is the ONE polling skeleton behind `useBalance` and
 * `useQuota` (60 s cadence gated on document visibility, peer fetches
 * shared through window events, manual refresh bypassing the server's
 * short cache, stale replies discarded by sequence).
 *
 * Singleton note: this module holds no caches; the BALANCE/QUOTA window
 * events are the shared channel between sibling consumers.
 */
import { useState, useEffect, useRef } from "../react.js";

		/** ONE conversion of a failed fetch Response into a thrown Error —
		 *  every read face composes it; the message ("HTTP 500") is the
		 *  whole error surface. */
		export function httpError(res) {
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
		}
		/** The write-API dialect: the payload carries `ok:true` and a server
		 *  `error` string. Takes the already-parsed body so 409-conflict
		 *  handling stays at the call site. */
		export function payloadError(res, body) {
			if (!res.ok || body?.ok !== true) throw new Error(body?.error ?? `HTTP ${res.status}`);
		}

		//#region balance endpoint
		/** Official DeepSeek balance (GET /pulse/balance): host-side query with
		 *  a short server cache, so each mount costs at most one refresh. A
		 *  sequence guard keeps a superseded reply from landing state. Pass
		 *  `enabled: false` to skip the request entirely (e.g. the sidebar
		 *  balance indicator switched off).
		 *
		 *  Freshness driver: the official total only moves when spend accrues,
		 *  so one fetch per mount froze the sidebar chip until a reload. The
		 *  hook now polls gently through the host's cache (never
		 *  `refresh=1` — an automatic poll must not force an upstream call),
		 *  refetches when the tab becomes visible again, and publishes every
		 *  real fetch on a window event that sibling consumers (sidebar chip,
		 *  dashboard panel) adopt directly, so a manual dashboard refresh
		 *  updates the footer instantly without another request. */
		export const BALANCE_EVENT = "pulse:balance";
		export function publishBalance(data) {
			try { window.dispatchEvent(new CustomEvent(BALANCE_EVENT, { detail: data })); } catch { /* publishing is best-effort */ }
		}
		/** Why 60 s and not less: the host caches each endpoint's upstream
		 *  answer for the same 60 s (one outbound call per minute per
		 *  endpoint no matter how many surfaces are mounted), the timer is
		 *  gated on document visibility (a background tab polls nothing),
		 *  and the official APIs' own rate limits sit orders of magnitude
		 *  above one call per minute. Tightening it would only multiply
		 *  identical cache hits; loosening it only delays a number the user
		 *  is actively looking at. */
		export const BALANCE_POLL_MS = 60000;
		/** ONE polling skeleton behind the balance and quota hooks: the
		 *  60 s cadence gated on document visibility, peer fetches shared
		 *  through a window event (fresher than local state, one round-trip
		 *  cheaper), manual refresh bypassing the server's short cache, stale
		 *  replies discarded by sequence. A failed poll KEEPS the last good
		 *  data — the error surface explains it; blanking a working display
		 *  over a transient hiccup was the balance hook's old drift. */
		function usePolledEndpoint({ path, event, pollMs, enabled = true }) {
			const [state, setState] = useState({ data: null, busy: false, error: null });
			const seq = useRef(0);
			const load = (refresh) => {
				const mine = ++seq.current;
				setState((s) => ({ ...s, busy: true }));
				fetch(`${path}${refresh === true ? "?refresh=1" : ""}`, {
					credentials: "same-origin",
					headers: { accept: "application/json" },
				}).then(async (res) => {
					httpError(res);
					return res.json();
				}).then((data) => {
					if (mine === seq.current) setState({ data, busy: false, error: null });
					try { window.dispatchEvent(new CustomEvent(event, { detail: data })); } catch { /* publishing is best-effort */ }
				}).catch((error) => {
					if (mine === seq.current) setState((s) => ({ ...s, busy: false, error: String(error?.message ?? error) }));
				});
			};
			useEffect(() => {
				if (!enabled) return undefined;
				load();
				const onPeer = (e) => {
					if (!e.detail) return;
					seq.current += 1;
					setState({ data: e.detail, busy: false, error: null });
				};
				const poll = () => { if (document.visibilityState === "visible") load(); };
				const timer = setInterval(poll, pollMs);
				document.addEventListener("visibilitychange", poll);
				window.addEventListener(event, onPeer);
				return () => {
					clearInterval(timer);
					document.removeEventListener("visibilitychange", poll);
					window.removeEventListener(event, onPeer);
				};
			}, [enabled]);
			return { ...state, refresh: () => load(true) };
		}

		export function useBalance(enabled = true) {
			return usePolledEndpoint({ path: "/pulse/balance", event: BALANCE_EVENT, pollMs: BALANCE_POLL_MS, enabled });
		}
		//#endregion

		//#region quota endpoint
		/** Subscription-quota endpoint state: one hook, the balance's polling
		 *  discipline — 60 s cadence gated on document visibility, peer fetches
		 *  shared through a window event, manual refresh bypassing the server's
		 *  short cache. Empty until the host answers; a deployment with no
		 *  quota-capable provider simply never renders the bar. */
		export const QUOTA_EVENT = "dsh-pulse:quota";
		/** Same cadence rationale as BALANCE_POLL_MS: one visible-tab poll
		 *  per minute against a server cache of the same length. */
		export const QUOTA_POLL_MS = 60000;
		export function publishQuota(data) {
			try { window.dispatchEvent(new CustomEvent(QUOTA_EVENT, { detail: data })); } catch { /* publishing is best-effort */ }
		}
		export function useQuota(enabled = true) {
			return usePolledEndpoint({ path: "/pulse/quota", event: QUOTA_EVENT, pollMs: QUOTA_POLL_MS, enabled });
		}
		//#endregion

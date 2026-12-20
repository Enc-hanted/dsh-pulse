/**
 * stores/settings.js — the shared `/pulse/settings` cache and the write
 * skeletons over POST /pulse/settings: `fetchSettings` (one inflight
 * request reused by every surface, short TTL), `invalidateSettings`,
 * `postSettings` (the 409-conflict dialect) and `writeSettings`
 * (per-interaction writes that re-read the live revision once and retry
 * the SAME intent on conflict).
 *
 * Singleton note: `settingsCache` lives HERE and nowhere else — stats.js
 * owns `applyEchoedCard` and this module calls into it, so the echoed
 * card gate stays one gate. `subscribeSettings` notifies consumers when a
 * save invalidates the cache or a fresh read lands.
 */
import { httpError, payloadError } from "./endpoints.js";
import { applyEchoedCard } from "./stats.js";
import { applyDisplay } from "./../../view.js";

		/** ONE write skeleton for POST /pulse/settings: the method/credentials/
		 *  headers envelope and the 409 judgment (a revisioned host answers 409
		 *  or a {conflict} body when the section moved underneath us). The
		 *  caller's onConflict performs its own refresh flow; a non-conflict
		 *  response runs payloadError's throw-on-failure gate. Resolves
		 *  {conflict, data} so each surface keeps its own conflict face. */
		export async function postSettings(body, { onConflict } = {}) {
			const res = await fetch("/pulse/settings", {
				method: "POST", credentials: "same-origin",
				headers: { "content-type": "application/json", accept: "application/json" },
				body: JSON.stringify(body),
			});
			const data = await res.json().catch(() => ({}));
			const conflict = res.status === 409 || data?.conflict !== undefined;
			if (conflict) onConflict?.();
			else payloadError(res, data);
			return { conflict, data };
		}
		/** Direct-write skeleton over postSettings for controls that save on
		 *  every interaction: the live revision is read immediately before the
		 *  write, and a 409 re-reads ONCE and retries the SAME intent — any
		 *  other writer (another panel, another window, the host settings
		 *  page) bumps the entry revision, so with per-interaction writes a
		 *  mount-time revision is stale as a rule rather than a race (「显示
		 *  币种修改无效」 was exactly this: the second flip always bounced and
		 *  the panel reloaded the old value). A second 409 is a genuine
		 *  concurrent writer — surfaced through onConflict. The patch is the
		 *  caller's intent snapshot: the retry refreshes only the revision,
		 *  never re-derives the fields. Invalidation is owned here (before
		 *  each re-read and after every outcome), so a caller refreshes by
		 *  simply calling fetchSettings again. */
		export async function writeSettings(patch, { onConflict } = {}) {
			invalidateSettings();
			const fresh = await fetchSettings();
			const body = { ...patch, revision: typeof fresh?.revision === "number" ? fresh.revision : undefined };
			let result = await postSettings(body);
			if (result.conflict) {
				invalidateSettings();
				const retried = await fetchSettings();
				body.revision = typeof retried?.revision === "number" ? retried.revision : undefined;
				result = await postSettings(body);
				if (result.conflict) {
					invalidateSettings();
					onConflict?.();
				}
			} else {
				invalidateSettings();
			}
			return result;
		}

		//#region settings store
		/** Shared `/pulse/settings` cache: one inflight request is reused by
		 *  every surface (dashboard catalog, pricing, compare, panels), and a
		 *  short TTL lets rapid tab switching render instantly from memory
		 *  while the host serves the full settings (catalog enumeration) only
		 *  once per window. A successful save invalidates it so the next read
		 *  is fresh. */
		export const SETTINGS_CACHE_MS = 30000;
		export let settingsCache = { at: 0, value: null, inflight: null };
		const settingsListeners = new Set();
		/** Live settings face: surfaces that render config-derived facts (the
		 *  footer's source selector) re-read whenever a save invalidates the
		 *  cache or a fresh read lands. */
		export function subscribeSettings(listener) {
			settingsListeners.add(listener);
			return () => settingsListeners.delete(listener);
		}
		const notifySettings = () => { for (const listener of [...settingsListeners]) listener(); };
		export function fetchSettings(force = false) {
			if (settingsCache.inflight !== null) return settingsCache.inflight;
			if (!force && settingsCache.value !== null && Date.now() - settingsCache.at < SETTINGS_CACHE_MS) {
				return Promise.resolve(settingsCache.value);
			}
			settingsCache.inflight = fetch("/pulse/settings", { credentials: "same-origin", headers: { accept: "application/json" } })
				.then((res) => { httpError(res); return res.json(); })
				.then((data) => { applyEchoedCard(data.card, data.cardOrigin); applyDisplay(data.displayCurrency, data.fx?.usdToCny); settingsCache.value = data; settingsCache.at = Date.now(); notifySettings(); return data; })
				.finally(() => { settingsCache.inflight = null; });
			return settingsCache.inflight;
		}
		export function invalidateSettings() { settingsCache.value = null; settingsCache.at = 0; notifySettings(); }
		//#endregion

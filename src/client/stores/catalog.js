/**
 * stores/catalog.js — model-catalog naming: `catalogNames` resolves
 * display labels (ambiguity-aware provider prefixes, case-insensitive
 * retry) from the `/pulse/settings` catalog, and `useCatalog`/`fetchCatalog`
 * share ONE fetched catalog per page load through the shared settings
 * cache (stores/settings.js).
 *
 * Singleton note: `catalogPromise` (the memoized fetch) lives HERE;
 * a failed read resets it so a later caller retries.
 */
import { useState, useEffect } from "../react.js";
import { modelKey, providerLabelOf, splitModelKey } from "./../../view.js";
import { fetchSettings } from "./settings.js";

		//#region model names
		/** Resolve display labels from the model catalog (`/pulse/settings`'s
		 *  `catalog`: one group per provider route). The display name comes
		 *  from the model config when known, falling back to the bare model
		 *  id; a provider prefix shows only when the same display name (or a
		 *  catalog-less model id in scope) appears under more than one
		 *  provider — otherwise the label is just the name. */
		export function catalogNames(catalog, keys = []) {
			const names = new Map(); // composite key -> display name
			const byId = new Map(); // bare model id -> first display name seen
			const byIdLower = new Map(); // lowercased bare id -> first display name seen
			const providerName = new Map(); // provider id -> display name
			for (const group of Array.isArray(catalog) ? catalog : []) {
				const pid = group.provider ?? "";
				providerName.set(pid, group.displayName || pid);
				for (const model of Array.isArray(group.models) ? group.models : []) {
					if (typeof model?.id !== "string" || model.id === "") continue;
					const name = model.name && model.name !== "" ? model.name : model.id;
					names.set(modelKey(pid, model.id), name);
					if (!byId.has(model.id)) byId.set(model.id, name);
					const idLower = model.id.toLowerCase();
					if (!byIdLower.has(idLower)) byIdLower.set(idLower, name);
				}
			}
			const nameProviders = new Map(); // display name -> provider set
			for (const [key, name] of names) {
				const { provider } = splitModelKey(key);
				if (provider === "") continue;
				let set = nameProviders.get(name);
				if (set === undefined) { set = new Set(); nameProviders.set(name, set); }
				set.add(provider);
			}
			const ambiguous = new Set();
			for (const [name, set] of nameProviders) if (set.size > 1) ambiguous.add(name);
			// Catalog-less models in scope: the same bare id under several
			// providers collides visually too, so it counts as ambiguous.
			const idProviders = new Map();
			for (const key of keys) {
				const { provider, model } = splitModelKey(key);
				if (provider === "" || names.has(key)) continue;
				let set = idProviders.get(model);
				if (set === undefined) { set = new Set(); idProviders.set(model, set); }
				set.add(provider);
				if (set.size > 1) ambiguous.add(model);
			}
			/** Display name: the exact provider+model config entry, else any
			 *  catalog entry for that model id (covers provider-less/wildcard
			 *  rules and events), else — after a case-insensitive retry, since
			 *  event logs and the catalog sometimes disagree on casing for the
			 *  same model — the bare id. */
			const displayNameOf = (provider, model) => {
				const p = typeof provider === "string" ? provider : "";
				if (p !== "") {
					const hit = names.get(modelKey(p, model));
					if (hit !== undefined) return hit;
				}
				const hit = byId.get(model);
				if (hit !== undefined) return hit;
				const lower = byIdLower.get(String(model).toLowerCase());
				if (lower !== undefined) return lower;
				return model;
			};
			const labelOf = (provider, model) => {
				const p = typeof provider === "string" ? provider : "";
				const name = displayNameOf(p, model);
				if (p === "" || !ambiguous.has(name)) return name;
				return `${providerLabelOf(p, providerName.get(p) || p)} · ${name}`;
			};
			/** Always-provider-prefixed label: the session model breakdown needs
			 *  the route visible even when no name collides (monthly-paid vs
			 *  official same-id models read at a glance). A provider family is
			 *  one route in the user's head, so it prints the family label. */
			const fullLabelOf = (provider, model) => {
				const p = typeof provider === "string" ? provider : "";
				const name = displayNameOf(p, model);
				if (p === "") return name;
				return `${providerLabelOf(p, providerName.get(p) || p)} · ${name}`;
			};
			return { displayNameOf, labelOf, fullLabelOf };
		}

		/** Model catalog shared by every surface: fetched once per page load
		 *  through the shared settings store, so dashboard, pricing and compare
		 *  all label models identically and reuse the same `/pulse/settings`
		 *  request. A failed read degrades to an empty catalog (labels fall
		 *  back to bare model ids). */
		export let catalogPromise = null;
		export function fetchCatalog() {
			if (catalogPromise === null) {
				catalogPromise = fetchSettings()
					.then((data) => (Array.isArray(data.catalog) ? data.catalog : []))
					.catch((error) => { catalogPromise = null; throw error; });
			}
			return catalogPromise;
		}
		export function useCatalog() {
			const [catalog, setCatalog] = useState(null);
			useEffect(() => {
				let alive = true;
				fetchCatalog().then((list) => { if (alive) setCatalog(list); })
					.catch(() => { if (alive) setCatalog([]); });
				return () => { alive = false; };
			}, []);
			return catalog === null ? [] : catalog;
		}
		//#endregion

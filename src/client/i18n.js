/**
 * i18n.js — the i18n placeholder helper, split out of the old stores.js
 * (R4-4): a pure function with zero imports, so copy-rendering modules
 * (slots, pickers, csv) don't have to pull the stats/settings stores.
 */

		/** Replace `{key}` placeholders in a copy string. */
		export function fill(text, vars) {
			return String(text).replace(/\{(\w+)\}/g, (_, key) => (key in vars ? String(vars[key]) : `{${key}}`));
		}

/**
 * The dual-generation settings seam bridge: classic SettingsProvider hosts
 * (a per-plugin `pulse` namespace whose user layer the provider persists)
 * and 0.1.7+ SettingsForms hosts (the loader entry's own config written
 * through describe/update/replace under revision checks). Split out of
 * src/index.js (R1-1) — pure move, no behavior change.
 *
 * Injected dependencies (the `config` and `hooks` parameters):
 * - `config` — the composition-base deployment configuration;
 * - `hooks.invalidatePayload()` — drop the served payload caches + bump the
 *   serve epoch (fired on every seam mount/dismount and document event);
 * - `hooks.onSettingsChanged()` — the afterCardChange epilogue; the inject
 *   callback runs synchronously at apply time, so it arrives as a thunk;
 * - `hooks.setResolveConfig(fn)` — swaps the authoritative-config thunk the
 *   rest of apply reads (an apply-local `let` initialized to the
 *   composition base): classic mounts re-point it through the registered
 *   scope, dismounts restore the base; `hooks.getResolveConfig()` mirrors
 *   the thunk back so callers can read it through the returned handle.
 *
 * @module
 */

import { Config, liveConfig, settingsPatchOf } from "./config-schema.js";

/**
 * Attach the settings seam to the plugin context. Returns live accessors so
 * the rest of apply never holds a stale service reference:
 * - `resolveConfig()` — the authoritative plugin configuration;
 * - `seamOf()` — the write seam `{ writable, revision, write }`, or null;
 * - `providerOf()` — the settings provider view (`get(ns)`), or null; the
 *   balance service reads the DeepSeek connection facts through it;
 * - `llmDescribeOf()` — the SettingsForms describe() rows (or null), the
 *   quota credential resolver's source for per-route `apiKeyEnv` overrides.
 *
 * @param {any} ctx - plugin context carrying the injected services.
 * @param {object} config - deployment configuration (the settings namespace's composition `base` layer).
 * @param {{invalidatePayload: () => void, onSettingsChanged: () => any, setResolveConfig: (fn: () => any) => void, getResolveConfig: () => () => any}} hooks - apply-closure epilogue + config-thunk mutator/mirror.
 */
export function attachSettingsSeam(ctx, config, hooks) {
  const { invalidatePayload, onSettingsChanged, setResolveConfig, getResolveConfig } = hooks;
  // Authoritative config. Serve-time fields stay live: `liveConfig` resolves
  // the volatile references the harness hands `apply`, so display edits take
  // effect without touching this fiber. Persistent writes ride the settings
  // seam — classic hosts register a per-plugin namespace with the
  // SettingsProvider; 0.1.7+ hosts write this entry's config through the
  // schema-driven SettingsForms under revision checks.
  let settingsSeam = null;
  let settingsProvider = null;
  /** Live view of every active entry's config (0.1.7+ describe rows), the
   *  quota credential resolver's source for per-route `apiKeyEnv` overrides.
   *  Null on classic hosts, whose provider cannot enumerate namespaces. */
  let llmDescribe = null;
  if (typeof ctx.inject === "function") {
    ctx.inject(["settings"], (sctx) => {
      const forms = sctx.settings;
      // Generation probe — structural, because method presence cannot pick
      // the seam: every classic SettingsProvider (0.1.5 through rc.7) also
      // carries describe/update, and only `register` separates the lines
      // (classic: register(ns, schema, options); SettingsForms has none).
      // The entry-row lookup stays lazy below — at inject time this entry's
      // own describe() row may not exist yet.
      if (forms !== null && typeof forms === "object" && typeof forms.register === "function" && forms.register.length >= 2) {
        // Classic SettingsProvider generation: a per-plugin namespace whose
        // user layer the provider persists (settings.yaml).
        const scope = forms.register("pulse", Config, { base: config });
        settingsProvider = forms;
        settingsSeam = {
          writable: () => settingsProvider?.writable === true,
          revision: () => undefined,
          write: (body) => body.reset === true
            ? Promise.resolve(scope.replace({}))
            : Promise.resolve(scope.update(settingsPatchOf(body))),
        };
        setResolveConfig(() => liveConfig(scope.get()));
        sctx.effect(() => () => {
          settingsProvider = null;
          settingsSeam = null;
          setResolveConfig(() => liveConfig(config));
          invalidatePayload();
          // The user layer is gone; re-derive the fold from the composition base.
          onSettingsChanged();
        }, "dsh-pulse: settings fallback");
        scope.watch(onSettingsChanged);
        // The user layer may already differ from the composition base at mount.
        onSettingsChanged();
        return;
      }
      if (forms === null || typeof forms !== "object" || typeof forms.describe !== "function" || typeof forms.update !== "function") return;
      // 0.1.7+ SettingsForms generation. The entry row is located by
      // namespace — the profile patch's entry id. describe() carries
      // serialized schemas (toJSON copies, never this module's Config
      // object), so the id is the only addressing there is and the write
      // error names it when the entry was renamed or removed. describe()
      // also carries the live revision that turns every editor save into an
      // optimistic-concurrency write against the active profile patch.
      let entryNs = null;
      const findRow = () => {
        const row = forms.describe().find((candidate) => candidate.ns === "pulse");
        if (row !== undefined) entryNs = row.ns;
        return row ?? null;
      };
      settingsSeam = {
        writable: () => forms.writable === true && findRow() !== null,
        revision: () => findRow()?.revision,
        write: (body) => {
          const row = findRow();
          if (row === null) return Promise.reject(new Error('no settings row found for entry id "pulse" — the entry may have been renamed in this profile'));
          return body.reset === true
            ? forms.replace(row.ns, {}, body.revision)
            : forms.update(row.ns, settingsPatchOf(body), body.revision);
        },
      };
      // Bridge the connection facts the classic path read through the
      // provider (`settingsProvider.get("llm-deepseek")`): describe() shows
      // every active entry's live config, redacted.
      settingsProvider = { get: (ns) => forms.describe().find((row) => row.ns === ns)?.value };
      llmDescribe = () => {
        try { return forms.describe(); } catch { return []; }
      };
      // The forms service emits one event for any entry's revision change —
      // our own writes and the host settings page's land here. Peak-hour
      // changes normally arrive through the entry restart instead, so this
      // feed mostly invalidates the payload TTL early; the peak comparison
      // stays as a same-generation belt for hosts that hot-swap configs.
      const disposeFeed = typeof sctx.on === "function"
        ? sctx.on("settings/document-updated", (ns) => {
          if (entryNs === null || ns === entryNs) onSettingsChanged();
        })
        : null;
      // Cleanup mirrors the classic branch's reset list item for item —
      // a hung seam would keep reporting writable against a stopped
      // provider, and GET would 400 with a misleading message where 503
      // is the truth.
      sctx.effect(() => () => {
        settingsSeam = null;
        settingsProvider = null;
        llmDescribe = null;
        invalidatePayload();
        if (typeof disposeFeed === "function") disposeFeed();
      }, "dsh-pulse: settings feed");
    });
  }
  return {
    resolveConfig: () => getResolveConfig()(),
    seamOf: () => settingsSeam,
    providerOf: () => settingsProvider,
    llmDescribeOf: () => (typeof llmDescribe === "function" ? llmDescribe() : null),
  };
}

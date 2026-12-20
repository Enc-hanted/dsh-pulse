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
export declare function attachSettingsSeam(ctx: any, config: object, hooks: {
    invalidatePayload: () => void;
    onSettingsChanged: () => any;
    setResolveConfig: (fn: () => any) => void;
    getResolveConfig: () => () => any;
}): {
    resolveConfig: () => any;
    seamOf: () => any;
    providerOf: () => any;
    llmDescribeOf: () => any;
};

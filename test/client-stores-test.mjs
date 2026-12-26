/**
 * client-stores-test.mjs — characterization tests for src/client/stores.js
 * before it is split (R8-01 / R4-3). The suite pins OBSERVABLE behavior that
 * must be identical across the split, not implementation details:
 *
 *   1. makeBus's dual-engine contract — with a host snapshot engine
 *      (globalThis.__dshPulseHost.createSnapshotStore) and without it, the
 *      public preference buses must expose the same get / set / subscribe /
 *      unsubscribe semantics, including the wrapped subscribe contract that
 *      always hands the listener the CURRENT snapshot (the engine's React-style
 *      invalidation callback carries no value — the width drag once read as
 *      undefined on engine hosts).
 *   2. Preference buses: theme whitelist + default + legacy fallback, width
 *      clamp / round / null reset, panels defaults merge, all writing through
 *      to localStorage.
 *   3. payloadCache envelope + isCachable + the TTL constant, through the ONE
 *      landing path (fetchStatsPayload); loadStats rides the same path, so
 *      concurrent same-window loads fire exactly one fetch (fetch stub count).
 *   4. catalogNames and the httpError / payloadError copy+shape.
 *
 * Method mirrors client-smoke-test.mjs phases 1–5: esbuild stdin bundle of a
 * narrow `export {} from "./stores.js"` entry, `Module._load` stubs react and
 * the host externals, localStorage / document / window / fetch are stubbed on
 * globalThis. src/ is never modified. No timers are started (no hooks run), so
 * the process exits on its own; fetch/document/window are restored in finally.
 *
 *   node test/client-stores-test.mjs
 */

import { strict as assert } from "node:assert";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFileSync(join(root, "package.json"), "utf8"));
const externals = manifest.dsh?.client?.external ?? [];

/** Only the names the suites need — every extra export is surface the split
 *  would have to keep alive for no reason. */
const ENTRY = `export {
	httpError, payloadError,
} from "./stores/endpoints.js";
export { fill } from "./i18n.js";
export {
	loadStats, statsState, subscribeStats,
	PAYLOAD_CACHE_MS, payloadCache, isCachable, fetchStatsPayload, statsRequestKey,
	invalidatePricingAndReload, getStatsProgress, subscribeStatsProgress,
} from "./stores/stats.js";
export { progressRatio, normalizeProgress } from "../progress.js";
export {
	PANELS_STORAGE, PANEL_DEFAULTS, loadPanels, savePanels, subscribePanels, panelsBus,
	THEME_STORAGE, THEMES, loadTheme, saveTheme, setTheme, subscribeTheme, themeBus,
	WIDTH_STORAGE, WIDTH_MIN, WIDTH_MAX, loadWidth, saveWidth, setWidth, subscribeWidth, widthBus,
	overlayBus, overlaySnapshot, openOverlay, setOverlayOpen, subscribeOverlay,
} from "./stores/preferences.js";
export { catalogNames } from "./stores/catalog.js";
`;

const reactStub = {
	useState: (init) => [typeof init === "function" ? init() : init, () => {}],
	useEffect: () => {},
	useMemo: (factory) => factory(),
	useRef: (value) => ({ current: value }),
	useSyncExternalStore: (_subscribe, getSnapshot) => {
		try { return getSnapshot(); } catch { return undefined; }
	},
	forwardRef: (fn) => fn,
};
const jsxStub = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };

/** Map-backed localStorage — the buses read it once at module eval, so it must
 *  be installed BEFORE the bundle is required. */
function makeLocalStorage(seed = new Map()) {
	const store = new Map(seed);
	return {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => { store.set(k, String(v)); },
		removeItem: (k) => { store.delete(k); },
		_map: store,
	};
}

const origLoad = Module._load;
const priorStorage = globalThis.localStorage;
const priorDocument = globalThis.document;
const priorWindow = globalThis.window;
const priorFetch = globalThis.fetch;
const priorHost = globalThis.__dshPulseHost;
const priorAlert = globalThis.alert;

/** Minimal host snapshot engine: React-style invalidation callbacks (no value
 *  on the listener), snapshot replaced on set. Same shape the wrapped
 *  subscribe in stores.js is built to normalize. */
function makeEngine(init) {
	let snapshot = init;
	const listeners = new Set();
	return {
		getSnapshot: () => snapshot,
		set: (next) => { snapshot = next; for (const l of [...listeners]) l(); },
		subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); },
	};
}

async function bundleStores() {
	const out = await esbuild.build({
		stdin: { contents: ENTRY, resolveDir: join(root, "src", "client"), sourcefile: "stores-entry.js" },
		bundle: true, format: "cjs", platform: "browser", target: "es2022",
		external: externals, write: false, logLevel: "warning",
	});
	const path = join(tmpdir(), `dsh-pulse-stores-char-${process.pid}-${Math.random().toString(36).slice(2)}.cjs`);
	writeFileSync(path, out.outputFiles[0].text);
	return path;
}

const bundlePaths = [];
let suites = 0;
let passed = 0;
const failures = [];

/** One suite = one fresh bundle evaluation, because the buses are module-level
 *  singletons seeded from localStorage at require time. */
async function suite(name, { engine = false, seed = new Map() }, fn) {
	suites += 1;
	try {
		const storage = makeLocalStorage(seed);
		globalThis.localStorage = storage;
		globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
		globalThis.window = { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} };
		globalThis.alert = () => {};
		globalThis.fetch = async () => { throw new Error("no fetch in this suite"); };
		globalThis.__dshPulseHost = engine ? { createSnapshotStore: (init) => makeEngine(init) } : undefined;

		Module._load = function (request, ...rest) {
			if (request === "react") return reactStub;
			if (request === "react/jsx-runtime") return jsxStub;
			if (externals.includes(request)) return {};
			return origLoad.call(this, request, ...rest);
		};
		const path = await bundleStores();
		bundlePaths.push(path);
		const mod = createRequire(import.meta.url)(path);
		await fn(mod, storage);
		passed += 1;
		console.log(`ok   ${name}`);
	} catch (error) {
		failures.push({ name, error });
		console.log(`FAIL ${name}`);
	} finally {
		Module._load = origLoad;
		globalThis.__dshPulseHost = priorHost;
	}
}

try {
	// ---------------------------------------------------------------
	await suite("theme bus, ENGINE path: whitelist, default, legacy fallback, wrapped subscribe contract", { engine: true }, (m, storage) => {
		// Default and legacy fallback are decided at seed time: an engine
		// host must not resurrect a removed theme name from storage.
		assert.deepEqual([...m.THEMES], ["blue", "pink", "orange", "bw"], "split constraint: the theme whitelist is exactly these four names");
		assert.equal(m.themeBus.get(), "blue", "no stored value → the blue default seeds the bus (default must survive the split)");
		assert.equal(m.loadTheme(), "blue", "loadTheme reads the same default");

		storage._map.set(m.THEME_STORAGE, "dark"); // legacy value from the removed forced-theme picker
		assert.equal(m.loadTheme(), "blue", "a legacy stored theme falls back to blue, never restored verbatim (the engine's bare persist would break this)");

		const seen = [];
		const un = m.subscribeTheme((v) => seen.push(v));
		m.setTheme("pink");
		assert.equal(m.themeBus.get(), "pink", "setTheme replaces the snapshot on the engine path too");
		assert.equal(storage.getItem(m.THEME_STORAGE), "pink", "setTheme writes through to localStorage (persistence is part of the contract)");
		assert.deepEqual(seen, ["pink"], "engine subscribe is React-style (no value) — the wrapped contract must hand the listener the CURRENT snapshot, not undefined (this is the width-drag incident)");

		un();
		m.setTheme("bw");

		m.setTheme("auto");
		assert.equal(m.themeBus.get(), "bw", "a non-whitelisted theme is ignored — bus unchanged");
		assert.equal(storage.getItem(m.THEME_STORAGE), "bw", "a non-whitelisted theme never reaches localStorage");
		m.saveTheme("garbage");
		assert.equal(storage.getItem(m.THEME_STORAGE), "garbage", "saveTheme alone writes verbatim — the whitelist lives in setTheme, not in the persistence helper (same before and after the split)");
	});

	// ---------------------------------------------------------------
	await suite("width bus, HANDWRITTEN path: clamp, round, null reset, listener gets the next value", {}, (m, storage) => {
		assert.equal(m.WIDTH_MIN, 600, "split constraint: the clamp floor stays 600");
		assert.equal(m.WIDTH_MAX, 1280, "split constraint: the clamp ceiling stays 1280");
		assert.equal(m.widthBus.get(), null, "no stored width → null (880-table default), not 0");
		assert.equal(storage.getItem(m.WIDTH_STORAGE), null, "the default is not written back to storage on load");

		const seen = [];
		const un = m.subscribeWidth((v) => seen.push(v));
		m.setWidth(800);
		assert.equal(m.widthBus.get(), 800, "an in-range width passes through");
		assert.equal(storage.getItem(m.WIDTH_STORAGE), "800", "setWidth writes through to localStorage");
		assert.deepEqual(seen, [800], "the handwritten path hands the listener the next value (the two engine paths must agree on this observable)");

		m.setWidth(500);
		assert.equal(m.widthBus.get(), 600, "below WIDTH_MIN clamps to WIDTH_MIN");
		m.setWidth(2000);
		assert.equal(m.widthBus.get(), 1280, "above WIDTH_MAX clamps to WIDTH_MAX");
		m.setWidth(777.6);
		assert.equal(m.widthBus.get(), 778, "a fractional width rounds before clamping");
		assert.equal(storage.getItem(m.WIDTH_STORAGE), "778", "the clamped value is what persists, not the raw input");
		m.setWidth(Number.NaN);
		assert.equal(m.widthBus.get(), 778, "a non-finite width is ignored, bus unchanged");
		assert.equal(storage.getItem(m.WIDTH_STORAGE), "778", "a non-finite width never reaches storage");

		m.setWidth(null);
		assert.equal(m.widthBus.get(), null, "null resets the width preference");
		assert.equal(storage.getItem(m.WIDTH_STORAGE), null, "null removes the stored value (double-click handle reset)");

		un();
		m.setWidth(900);
		assert.deepEqual(seen, [800, 600, 1280, 778, null], "unsubscribe stops notifications on the handwritten path");

		storage._map.set(m.WIDTH_STORAGE, "not-a-number");
		assert.equal(m.loadWidth(), null, "a garbage stored width falls back to null (stale-value fallback must survive the split)");
	});

	// ---------------------------------------------------------------
	await suite("panels bus, HANDWRITTEN path: defaults merge seeds the bus, save writes through and notifies", {}, (m, storage) => {
		assert.equal(storage.getItem(m.PANELS_STORAGE), null, "nothing is written at module eval — seeding only reads");
		const initial = m.panelsBus.get();
		assert.equal(initial.trend, true, "a missing key falls back to its PANEL_DEFAULTS value");
		assert.deepEqual(
			Object.keys(m.PANEL_DEFAULTS).filter((k) => !(k in initial)).sort(),
			[], "split constraint: the seeded snapshot carries every default key (no silently dropped panel)",
		);

		const seen = [];
		const un = m.subscribePanels((v) => seen.push(v));
		const next = { ...initial, trend: false };
		m.savePanels(next);
		assert.equal(m.panelsBus.get(), next, "savePanels replaces the bus snapshot");
		assert.deepEqual(JSON.parse(storage.getItem(m.PANELS_STORAGE)), next, "savePanels writes the whole object through to localStorage");
		assert.deepEqual(seen, [next], "panel toggles notify every mounted consumer without a remount");

		un();
		m.savePanels({ ...next, trend: true });
		assert.deepEqual(seen, [next], "unsubscribe stops panel notifications");
	});

	// ---------------------------------------------------------------
	await suite("panels loadPanels: stored partial merges over defaults; garbage storage falls back", {}, (m, storage) => {
		storage._map.set(m.PANELS_STORAGE, JSON.stringify({ trend: false, unknownKey: 1 }));
		const loaded = m.loadPanels();
		assert.equal(loaded.trend, false, "a stored key wins over the default");
		assert.equal(loaded.cost, true, "keys absent from storage keep their defaults (partial payloads never zero a panel)");
		assert.equal(loaded.unknownKey, 1, "unknown stored keys ride along (forward-compatible storage)");

		storage._map.set(m.PANELS_STORAGE, "{not json");
		assert.deepEqual(m.loadPanels(), { ...m.PANEL_DEFAULTS }, "unparseable storage falls back to a fresh defaults copy, never throws");
		storage._map.set(m.PANELS_STORAGE, JSON.stringify(null));
		assert.deepEqual(m.loadPanels(), { ...m.PANEL_DEFAULTS }, "a null stored value falls back to defaults");
		assert.notEqual(m.loadPanels(), m.PANEL_DEFAULTS, "the defaults come back as a copy — callers may mutate their copy freely");
	});

	// ---------------------------------------------------------------
	await suite("overlay bus: open faces, idempotent opens, close keeps face+focus, no persistence", { engine: true }, (m, storage) => {
		assert.deepEqual(m.overlaySnapshot(), { open: false, mode: "full", focus: null }, "split constraint: the overlay starts closed on the full face");
		assert.equal(storage._map.size, 0, "the overlay state is deliberately not persisted — a reload always starts closed");

		const seen = [];
		const un = m.subscribeOverlay((v) => seen.push(v));
		m.openOverlay("summary", "s1");
		assert.deepEqual(m.overlaySnapshot(), { open: true, mode: "summary", focus: "s1" }, "openOverlay opens on the requested face for the requested session");
		m.setOverlayOpen(false);
		assert.deepEqual(m.overlaySnapshot(), { open: false, mode: "summary", focus: "s1" }, "closing keeps the last face and focus for the next open");

		const mark = seen.length;
		m.setOverlayOpen(false);
		assert.equal(seen.length, mark, "closing an already-closed overlay is a no-op");
		m.openOverlay("summary", "s1");
		assert.equal(seen.length, mark + 1, "reopening from closed notifies exactly once");
		m.openOverlay("summary", "s1");
		assert.equal(seen.length, mark + 1, "re-opening the identical (open, mode, focus) state is a no-op — no spurious notification");

		m.openOverlay("full", null);
		assert.deepEqual(seen.at(-1), { open: true, mode: "full", focus: null }, "each transition notifies exactly once with the new snapshot");
		un();
		m.setOverlayOpen(false);
		assert.equal(seen.length, mark + 2, "unsubscribe stops overlay notifications");
	});

	// ---------------------------------------------------------------
	await suite("payloadCache envelope + isCachable + TTL constant, via the ONE landing path", {}, async (m) => {
		assert.equal(m.PAYLOAD_CACHE_MS, 60000, "split constraint: the payload TTL stays 60 s (the stale-while-revalidate window)");
		assert.equal(m.isCachable({ sessions: [{ id: 1 }] }), true, "a non-empty sessions list is cachable");
		assert.equal(m.isCachable({ sessions: [] }), false, "an empty fold is never cached (it is the just-opened race, not the truth)");
		assert.equal(m.isCachable(null), false, "a null body is not cachable");
		assert.equal(m.isCachable({}), false, "a body without sessions is not cachable");

		const key = "2026-09-22:2026-09-28";
		const good = { schema: 4, sessions: [{ project: "alpha" }] };
		globalThis.fetch = async () => ({ ok: true, json: async () => good });
		await m.fetchStatsPayload("2026-09-22", "2026-09-28");
		const entry = m.payloadCache.get(key);
		assert.ok(entry !== undefined, "a cachable body lands in the payload cache under the from:to key");
		assert.deepEqual(Object.keys(entry).sort(), ["at", "payload"], "the cache entry is the {at,payload} envelope — a bare body here would zero the TTL read (NaN)");
		assert.ok(Date.now() - entry.at < m.PAYLOAD_CACHE_MS, "the envelope's at stamp is fresh — a fresh read must serve from cache within the TTL");

		// Same key again: the landing path replaces the entry, newest wins.
		const firstAt = entry.at;
		const good2 = { schema: 3, sessions: [{ project: "alpha" }, { project: "beta" }] };
		globalThis.fetch = async () => ({ ok: true, json: async () => good2 });
		const second = await m.fetchStatsPayload("2026-09-22", "2026-09-28");
		const entry2 = m.payloadCache.get(key);
		assert.equal(entry2.payload, good2, "a re-read of the same key replaces the cached payload with the newest body");
		assert.equal(second, good2, "fetchStatsPayload resolves the validated body itself");
		assert.ok(entry2.at >= firstAt, "the re-landing refreshes the freshness stamp");

		// A non-cachable body must NOT sit in the cache as a fake answer.
		globalThis.fetch = async () => ({ ok: true, json: async () => ({ schema: 4, sessions: [] }) });
		await m.fetchStatsPayload("2026-09-22", "2026-09-28");
		assert.equal(m.payloadCache.get(key), undefined, "an empty fold deletes the cache key instead of caching a fake empty answer");

		globalThis.fetch = async () => ({ ok: true, json: async () => ({ sessions: [] }) });
		await assert.rejects(m.fetchStatsPayload("2026-09-22", "2026-09-28"), /unexpected payload schema/, "a schema-less body is refused by the single landing path (the old footer hook accepted anything)");

		m.payloadCache.delete(key);
	});

	// ---------------------------------------------------------------
	await suite("fetchStatsPayload reports real NDJSON progress and clears it on landing", {}, async (m) => {
		const from = "2026-10-01";
		const to = "2026-10-07";
		const key = `${from}:${to}`;
		const payload = { schema: 4, fromDay: from, toDay: to, sessions: [{ project: "alpha" }] };
		const text = [
			JSON.stringify({ type: "progress", phase: "sessions", done: 0, total: 3 }),
			JSON.stringify({ type: "progress", phase: "sessions", done: 1, total: 3 }),
			JSON.stringify({ type: "progress", phase: "sessions", done: 3, total: 3 }),
			JSON.stringify({ type: "progress", phase: "finalizing" }),
			JSON.stringify({ type: "result", payload }),
		].join("\n") + "\n";
		const bytes = new TextEncoder().encode(text);
		// Deliberately split lines at arbitrary byte boundaries, including inside
		// the result frame, so the incremental decoder is exercised for real.
		const chunks = [bytes.slice(0, 17), bytes.slice(17, 83), bytes.slice(83, 150), bytes.slice(150)];
		let next = 0;
		let seenAccept = "";
		globalThis.fetch = async (_url, init) => {
			seenAccept = String(init?.headers?.accept ?? "");
			return {
				ok: true, status: 200,
				headers: { get: (name) => name.toLowerCase() === "content-type" ? "application/x-ndjson; charset=utf-8" : null },
				body: { getReader: () => ({ read: async () => next < chunks.length ? { done: false, value: chunks[next++] } : { done: true } }) },
			};
		};
		const seen = [];
		const un = m.subscribeStatsProgress(() => seen.push(m.getStatsProgress(key)));
		const got = await m.fetchStatsPayload(from, to);
		un();
		assert.ok(seenAccept.includes("application/x-ndjson"), "new readers opt into the incremental response");
		assert.equal(got, m.payloadCache.get(key)?.payload, "the result frame lands through the one validated landing path");
		assert.equal(got.sessions[0].project, "alpha");
		assert.equal(seen[0]?.phase, "connecting", "a new flight starts with an explicit connecting state");
		assert.ok(seen.some((p) => p?.phase === "sessions" && p.done === 1 && p.total === 3), "real 1/3 is published while in flight");
		assert.equal(seen.some((p) => p?.phase === "sessions" && p.done === 2), false, "only server-sent progress reaches the store");
		assert.equal(seen.some((p) => p?.phase === "finalizing"), true, "finalizing phase is visible");
		assert.equal(m.getStatsProgress(key), null, "progress clears when the result lands");
		assert.equal(m.progressRatio({ phase: "sessions", done: 1, total: 4 }), 0.25);
		assert.equal(m.progressRatio({ phase: "finalizing" }), null, "unknown totals never become a fake percentage");
		assert.equal(m.progressRatio({ phase: "sessions", done: 9, total: 3 }), 1, "hostile overflow is clamped");
		assert.deepEqual(m.normalizeProgress({ phase: "read" }), { phase: "read" });
		m.payloadCache.delete(key);
	});

	// ---------------------------------------------------------------
	await suite("truncated NDJSON is an error, not a silently blank success; progress still clears", {}, async (m) => {
		const key = "2026-11-01:2026-11-07";
		const line = JSON.stringify({ type: "progress", phase: "sessions", done: 1, total: 3 }) + "\n";
		const bytes = new TextEncoder().encode(line);
		globalThis.fetch = async () => ({
			ok: true, status: 200,
			headers: { get: (name) => name.toLowerCase() === "content-type" ? "application/x-ndjson" : null },
			body: { getReader: () => { let sent = false; return { read: async () => sent ? { done: true } : (sent = true, { done: false, value: bytes }) }; } },
		});
		await assert.rejects(m.fetchStatsPayload("2026-11-01", "2026-11-07"), /progress stream ended before result/);
		assert.equal(m.getStatsProgress(key), null, "a failed stream clears its progress entry");
	});

	// ---------------------------------------------------------------
	await suite("family-scoped stats: root is sent, deduped and kept out of the dashboard cache", {}, async (m) => {
		const from = "2026-12-01";
		const to = "2026-12-07";
		const root = "root/session 42";
		const fullKey = `${from}:${to}`;
		const familyKey = m.statsRequestKey(from, to, root);
		assert.equal(m.statsRequestKey(from, to), fullKey, "unscoped reads keep the dashboard's from:to key");
		assert.equal(m.statsRequestKey(from, to, ""), fullKey, "an empty root never becomes a family scope");
		assert.equal(familyKey, `family:${root}:${from}:${to}`, "the root session id is part of the request identity");
		const payload = { schema: 4, fromDay: from, toDay: to, sessions: [{ project: "alpha" }] };
		const calls = [];
		globalThis.fetch = async (url) => {
			calls.push(String(url));
			return { ok: true, status: 200, json: async () => payload };
		};
		const seen = [];
		const un = m.subscribeStatsProgress(() => seen.push(m.getStatsProgress(familyKey)));
		const got = await m.fetchStatsPayload(from, to, { root });
		un();
		assert.equal(calls.length, 1);
		const requested = new URL(calls[0], "http://localhost");
		assert.equal(requested.pathname, "/pulse/stats");
		assert.equal(requested.searchParams.get("root"), root, "the root id travels verbatim in the query string");
		assert.equal(requested.searchParams.get("from"), from);
		assert.equal(requested.searchParams.get("to"), to);
		assert.equal(got, payload, "the scoped body lands through the same schema validation");
		assert.equal(m.payloadCache.get(fullKey), undefined, "a family reply never lands under the dashboard's window key");
		assert.equal(m.payloadCache.get(familyKey), undefined, "family snapshots stay in the usage view's activity-keyed cache");
		assert.equal(seen[0]?.phase, "connecting", "family progress is published under the scoped key");
		assert.equal(m.getStatsProgress(familyKey), null, "scoped progress clears when the reply lands");

		// Same root + same window: one shared in-flight request.
		let release;
		const gate = new Promise((resolve) => { release = resolve; });
		let flights = 0;
		globalThis.fetch = async () => {
			flights += 1;
			await gate;
			return { ok: true, status: 200, json: async () => payload };
		};
		const first = m.fetchStatsPayload(from, to, { root });
		const second = m.fetchStatsPayload(from, to, { root });
		assert.equal(flights, 1, "concurrent reads of the same family share one request");
		release();
		await Promise.all([first, second]);

		// The dashboard read of the same window still requests and caches the
		// full corpus under its own key.
		let fullUrl = "";
		globalThis.fetch = async (url) => {
			fullUrl = String(url);
			return { ok: true, status: 200, json: async () => payload };
		};
		await m.fetchStatsPayload(from, to);
		assert.equal(new URL(fullUrl, "http://localhost").searchParams.get("root"), null, "the dashboard read stays unscoped");
		assert.equal(m.payloadCache.get(fullKey)?.payload, payload, "the dashboard read still fills its window cache");
		m.payloadCache.delete(fullKey);
	});

	// ---------------------------------------------------------------
	await suite("httpError / payloadError / fill: the error copy and shapes are the whole error surface", {}, (m) => {
		assert.doesNotThrow(() => m.httpError({ ok: true, status: 200 }), "a ok response passes the read gate silently");
		assert.throws(() => m.httpError({ ok: false, status: 500 }), /^Error: HTTP 500$/, "a failed read throws exactly 'HTTP <status>' — this message IS the error surface");
		assert.throws(() => m.httpError({ ok: false, status: 404 }), /^Error: HTTP 404$/, "the status is carried verbatim in the message");

		assert.doesNotThrow(() => m.payloadError({ ok: true, status: 200 }, { ok: true }), "a write body with ok:true passes the write gate");
		assert.throws(() => m.payloadError({ ok: true, status: 200 }, {}), /^Error: HTTP 200$/, "a 200 body without ok:true throws the HTTP fallback (server errors ride body.error)");
		assert.throws(() => m.payloadError({ ok: false, status: 409 }, { ok: false, error: "settings changed" }), /^Error: settings changed$/, "the server's error string wins over the HTTP status — 409 copy must survive the split");
		assert.throws(() => m.payloadError({ ok: false, status: 500 }, { ok: false }), /^Error: HTTP 500$/, "no server error string → the HTTP fallback");

		assert.equal(m.fill("a {n} b", { n: 7 }), "a 7 b", "fill replaces a hit placeholder");
		assert.equal(m.fill("a {nope} b", { n: 7 }), "a {nope} b", "a miss keeps the {key} placeholder verbatim (the i18n contract)");
		assert.equal(m.fill(42, {}), "42", "fill stringifies non-string copy");
	});

	// ---------------------------------------------------------------
	await suite("catalogNames: resolution, ambiguity prefix, case-insensitive retry, full label", {}, (m) => {
		const catalog = [
			{ provider: "deepseek", displayName: "DeepSeek", models: [{ id: "deepseek-chat", name: "Chat" }] },
			{ provider: "volc", models: [{ id: "deepseek-chat", name: "Chat" }] }, // same name under two providers → ambiguous
			{ provider: "xai", models: [{ id: "grok" }] }, // no model name → the bare id IS the display name
			{ provider: "openai", models: [{ id: "GPT-X", name: "GPT X" }] },
		];
		const keys = ["deepseek:deepseek-chat", "volc:deepseek-chat", "openai:gpt-x", "xai:grok", "nobody:unknown-model"];
		const names = m.catalogNames(catalog, keys);

		assert.equal(typeof names.displayNameOf, "function", "catalogNames returns the {displayNameOf,labelOf,fullLabelOf} triple — the split must keep this shape");
		assert.equal(names.displayNameOf("deepseek", "deepseek-chat"), "Chat", "the exact provider+model entry wins");
		assert.equal(names.displayNameOf("xai", "grok"), "grok", "a nameless catalog entry falls back to the bare model id");
		assert.equal(names.displayNameOf("nobody", "unknown-model"), "unknown-model", "an out-of-catalog model shows its bare id");
		assert.equal(names.displayNameOf("openai", "gpt-x"), "GPT X", "a casing mismatch between event logs and the catalog resolves via the case-insensitive retry");
		assert.equal(names.displayNameOf("openai", "GPT-X"), "GPT X", "the exact casing still wins first");

		// "Chat" appears under two providers → ambiguous → the label shows the route.
		const a = names.labelOf("deepseek", "deepseek-chat");
		const b = names.labelOf("volc", "deepseek-chat");
		assert.notEqual(a, b, "the same display name under two providers must produce different labels (the route stays visible)");
		assert.ok(a.endsWith("Chat") && a.includes("·"), "an ambiguous label is '<provider> · <name>'");
		assert.equal(names.labelOf("openai", "gpt-x"), "GPT X", "an unambiguous name labels as the bare name — no prefix noise");

		assert.ok(names.fullLabelOf("deepseek", "deepseek-chat").includes("·"), "fullLabelOf always carries the route, even without a collision (session breakdown contract)");
		assert.equal(names.fullLabelOf("", "unknown-model"), "unknown-model", "fullLabelOf without a provider degrades to the display name");

		const empty = m.catalogNames(null, []);
		assert.equal(empty.displayNameOf("p", "m"), "m", "a null catalog degrades to bare ids, never throws");
	});

	// ---------------------------------------------------------------
	await suite("loadStats rides fetchStatsPayload: same window fired concurrently fetches ONCE", {}, async (m) => {
		const good = { schema: 4, sessions: [{ project: "alpha" }] };
		let fetches = 0;
		globalThis.fetch = async () => {
			fetches += 1;
			return { ok: true, json: async () => good };
		};
		// Two concurrent loadStats on the SAME window: the second must adopt
		// the first's in-flight GET instead of firing its own (the store used
		// to bypass the dedup with a private fetch).
		m.loadStats("2026-09-22", "2026-09-28");
		m.loadStats("2026-09-22", "2026-09-28");
		// No hooks run in this suite, so wait for the store to settle directly.
		for (let i = 0; i < 100 && m.statsState.status !== "ready"; i += 1) {
			await new Promise((r) => setTimeout(r, 1));
		}
		assert.equal(fetches, 1, "the same window loaded twice concurrently issues exactly one GET (one in-flight per window)");
		assert.equal(m.statsState.status, "ready", "the shared reply lands the store in the ready state");
		assert.equal(m.statsState.busy, false, "busy clears when the load settles");
		assert.equal(m.statsState.error, null, "no error copy on a good reply");
		assert.equal(m.statsState.data, good, "the landed payload is the validated body, via the ONE landing path");

		// A different window while the first is in flight fires its own GET,
		// and the seq guard still keeps the newest window's state authoritative.
		const other = { schema: 4, sessions: [{ project: "beta" }] };
		globalThis.fetch = async () => ({ ok: true, json: async () => other });
		m.loadStats("2026-09-01", "2026-09-30");
		for (let i = 0; i < 100 && !(m.statsState.status === "ready" && m.statsState.data === other); i += 1) {
			await new Promise((r) => setTimeout(r, 1));
		}
		assert.equal(m.statsState.data, other, "the newest window's reply wins the store (seq guard intact)");

	m.payloadCache.clear();
	});

	// ---------------------------------------------------------------
	await suite("invalidatePricingAndReload: drops the current key and reloads the window once", {}, async (m) => {
		const good = { schema: 4, sessions: [{ project: "alpha" }] };
		let fetches = 0;
		globalThis.fetch = async () => {
			fetches += 1;
			return { ok: true, json: async () => good };
		};
		m.loadStats("2026-09-22", "2026-09-28");
		for (let i = 0; i < 100 && m.statsState.status !== "ready"; i += 1) {
			await new Promise((r) => setTimeout(r, 1));
		}
		const key = m.statsState.key;
		assert.equal(key, "2026-09-22:2026-09-28", "the loaded window is the current key");
		assert.equal(fetches, 1, "the initial load fired exactly one GET");
		assert.equal(m.payloadCache.has(key), true, "the cachable body sits in the payload cache before invalidation");

		m.invalidatePricingAndReload();
		assert.equal(m.payloadCache.has(key), false, "调用后 payloadCache 的当前 key 被删除（重载落地前不复活）");
		assert.equal(fetches, 2, "调用后 fetch 计数恰好 +1（清缓存 + 当前窗口重载）");
		for (let i = 0; i < 100 && !(m.statsState.status === "ready" && m.statsState.busy === false); i += 1) {
			await new Promise((r) => setTimeout(r, 1));
		}
		assert.equal(m.statsState.key, key, "the reload keeps the same window");
		assert.equal(m.statsState.data, good, "the reload lands through the ONE landing path");

		m.payloadCache.clear();
	});
	// ---------------------------------------------------------------
} finally {
	Module._load = origLoad;
	globalThis.localStorage = priorStorage;
	globalThis.document = priorDocument;
	globalThis.window = priorWindow;
	globalThis.fetch = priorFetch;
	globalThis.alert = priorAlert;
	globalThis.__dshPulseHost = priorHost;
	for (const path of bundlePaths) {
		try { rmSync(path, { force: true }); } catch { /* tmpdir cleanup is best-effort */ }
	}
}

if (failures.length > 0) {
	console.log(`\n${failures.length}/${suites} suites failed:`);
	for (const { name, error } of failures) console.log(`  - ${name}: ${error.message}`);
	process.exit(1);
}
console.log(`\n${passed}/${suites} stores characterization suites passed.`);

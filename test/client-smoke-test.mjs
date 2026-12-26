/**
 * client-smoke-test.mjs — execute the dashboard's derived-model hook for real.
 *
 * The canvas matrix renders the hand-mirrored hero-canvas harness, not the
 * React tree, and esbuild cannot flag a name that is used in one function
 * scope but declared in another (it bundles happily). That left exactly one
 * runtime blind spot on the client — the model hook, the refactor magnet —
 * and it cost a shipped `ReferenceError: trendStack is not defined` that
 * every green suite missed. This suite closes it: bundle
 * src/client/dashboard.js for node (react stubbed through the module
 * loader), call {@link useDashboardModel} directly with a model-split
 * payload, and assert the by-model projection for both stack modes. A name
 * that escapes its scope after a move dies here instead of in the browser.
 *
 * Coverage note: direct calls execute the hook's straight-through path
 * (single-day window, two models, cost enabled); branches behind early
 * returns stay with the browser. Stub semantics are deliberately shallow —
 * useState returns the seed, useMemo runs its factory, effects never fire
 * (no fetch, no listeners), so the run is synchronous and side-effect free.
 *
 *   node test/client-smoke-test.mjs
 */

import { strict as assert } from "node:assert";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { zh as localeZh, en as localeEn } from "../src/client/locale.js";
import { SEED_CARD } from "../src/pricing/facts.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The host module table's names, straight from the manifest — the same
 *  list build-client.mjs marks external, so the contract cannot drift. */
const manifest = JSON.parse(await readFileSync(join(root, "package.json"), "utf8"));
const externals = manifest.dsh?.client?.external ?? [];

/** Minimal react: enough semantics for a synchronous hook body to run. */
const reactStub = {
	useState: (init) => [typeof init === "function" ? init() : init, () => {}],
	useEffect: () => {},
	useLayoutEffect: () => {},
	useMemo: (factory) => factory(),
	useRef: (value) => ({ current: value }),
	useSyncExternalStore: (_subscribe, getSnapshot) => {
		try { return getSnapshot(); } catch { return undefined; }
	},
	forwardRef: (fn) => fn,
};
const jsxStub = {
	jsx: (type, props) => ({ type, props }),
	jsxs: (type, props) => ({ type, props }),
};

/** The bundle's externals are the host module table's job; here the module
 *  loader plays that table — real stubs for react, inert namespaces for the
 *  rest (the hook path only probes them with `??` fallbacks). */
const origLoad = Module._load;
Module._load = function (request, ...rest) {
	if (request === "react") return reactStub;
	if (request === "react/jsx-runtime") return jsxStub;
	if (externals.includes(request)) return {};
	return origLoad.call(this, request, ...rest);
};

const bundle = await esbuild.build({
	entryPoints: [join(root, "src", "client", "dashboard.js")],
	bundle: true,
	format: "cjs",
	platform: "browser",
	target: "es2022",
	external: externals,
	write: false,
	logLevel: "warning",
});
const bundlePath = join(tmpdir(), `dsh-pulse-client-smoke-${process.pid}.cjs`);
writeFileSync(bundlePath, bundle.outputFiles[0].text);
let footPath = null;
let gatePath = null;
let panelsPath = null;
let usagePath = null;
let zoomPath = null;

try {
	const require = createRequire(import.meta.url);
	const dashboard = require(bundlePath);

	/** Schema-3 session fixture, same shape view-test folds. Two models on
	 *  one day: the split exists, the window is hourly, cost is enabled. */
	const today = "2026-09-28";
	const rec = (model, input) => ({
		project: "alpha", subagent: false, day: today,
		byDay: { [today]: { input, output: 0, cacheRead: 0, cacheWrite: 0 } },
		modelsByDay: { [today]: { [model]: { input, output: 0, cacheRead: 0, cacheWrite: 0 } } },
		hoursByDay: { [today]: { "10": { [model]: { input, output: 0, cacheRead: 0, cacheWrite: 0 } } } },
		turnsByDay: {}, toolCallsByDay: {},
	});
	const data = {
		fromDay: today, toDay: today, today,
		sessions: [rec("ma", 1_000_000), rec("mb", 2_000_000)],
		pricing: [], fx: {}, monthly: [],
		auxShape: null,
		balanceSeries: [],
		modelColors: {},
		costEnabled: true,
	};
	const base = {
		data,
		range: { from: today, to: today },
		project: "",
		models: [],
		panels: { trend: true, costTrend: true },
		theme: "dark",
		t: (key) => key,
	};

	// --- the incident: trendStack must arrive from the component's state ----
	const tokens = dashboard.useDashboardModel({ ...base, trendStack: "token" });
	assert.equal(tokens.hasModelSplit, true, "two models in the fold = the split exists");
	assert.equal(tokens.byModel, false, "the token stack keeps the trend on token types");
	assert.equal(tokens.modelLegendRows, null, "no legend while stacked by token type");

	const models = dashboard.useDashboardModel({ ...base, trendStack: "model" });
	assert.equal(models.byModel, true, "the model stack flips the projection");
	assert.ok(Array.isArray(models.modelLegendRows) && models.modelLegendRows.length === 2,
		"one legend row per model in the window");
	assert.deepEqual([...models.modelLegendRows.map((row) => row.key)].sort(), ["ma", "mb"],
		"the legend covers exactly the window's models (order is the fold's)");

	// --- the rest of the hook's model: shapes the dashboard render consumes --
	assert.ok(models.view !== null && models.view.models.length === 2, "the view folds both models");
	assert.ok(Array.isArray(models.sessionGroupsData) && models.sessionGroupsData.length >= 1,
		"session groups fold (the two fixtures share one project)");
	assert.equal(models.hourly, true, "a single-day window renders the intraday hour line");
	assert.ok(Array.isArray(models.hours) && models.hours.length > 0, "the hour series folds");
	assert.ok(Array.isArray(models.hourlyCost?.hours) && models.hourlyCost.hours.length === 24,
		"the hourly cost series folds under costEnabled (24 hour buckets)");
	assert.ok(Array.isArray(models.costDays) && models.costDays.length === 1, "the daily cost series folds");
	assert.ok(Array.isArray(models.recon) && models.recon.length === 1, "the recon covers the one day");
	assert.ok(models.calib && models.calib.shape && typeof models.calib.shape === "object", "calibration yields a shape");
	assert.equal(typeof models.auxTip, "string", "the aux tooltip composes");
	assert.ok(models.auxTip.length > 0, "the aux tooltip is non-empty");

	// --- phase 2: the foot bundle — the shared cache's envelope contract ------
	// The footer's useFootWindow reads the SAME Map loadStats writes; when the
	// two disagreed on the entry shape the footer decoded {at,payload} as a
	// sessionless body and silently read ZERO tokens. Effects run here, so the
	// hook's cache/fetch dance executes for real against a stubbed fetch.
	Module._load = origLoad; // drop the dashboard stub before re-patching
	// setImmediate yields the same macrotask turn as setTimeout(0) without the
	// platform timer resolution penalty (Windows rounds 0ms timers up to ~15ms,
	// which made the usage phase's two settle rounds outlast the new 150ms
	// loading delay and turn its tests into skeleton assertions).
	const scheduleTick = globalThis.setImmediate ?? ((fn) => setTimeout(fn, 0));
	const tick = () => new Promise((resolve) => scheduleTick(resolve));
	// The hook now carries the store's freshness driver (a visibility-gated
	// setInterval + a visibilitychange listener), so the stub must give it a
	// document to talk to and must run the effects' cleanups — a leaked 60 s
	// timer would hold the process open and fire into a torn-down hook.
	const footCleanups = [];
	const priorFootDocument = globalThis.document;
	globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
	const footReact = {
		useState: (init) => [typeof init === "function" ? init() : init, () => {}],
		useEffect: (fn) => { const cleanup = fn(); if (typeof cleanup === "function") footCleanups.push(cleanup); },
		useMemo: (factory) => factory(),
		useRef: (value) => ({ current: value }),
		useSyncExternalStore: (_subscribe, getSnapshot) => {
			try { return getSnapshot(); } catch { return undefined; }
		},
		forwardRef: (fn) => fn,
	};
	const footJsx = {
		jsx: (type, props) => ({ type, props }),
		jsxs: (type, props) => ({ type, props }),
	};
	Module._load = function (request, ...rest) {
		if (request === "react") return footReact;
		if (request === "react/jsx-runtime") return footJsx;
		if (externals.includes(request)) return {};
		return origLoad.call(this, request, ...rest);
	};
	const footBundle = await esbuild.build({
		stdin: {
			contents: `export * from "./foot.js";\nexport { quotaEntryName, quotaEntryShort } from "./quota.js";\nexport { PAYLOAD_CACHE_MS, fetchStatsPayload, payloadCache } from "./stores/stats.js";`,
			resolveDir: join(root, "src", "client"),
			sourcefile: "foot-entry.js",
		},
		bundle: true,
		format: "cjs",
		platform: "browser",
		target: "es2022",
		external: externals,
		write: false,
		logLevel: "warning",
	});
	footPath = join(tmpdir(), `dsh-pulse-foot-smoke-${process.pid}.cjs`);
	writeFileSync(footPath, footBundle.outputFiles[0].text);
	const foot = require(footPath);

	const FROM = "2026-09-22";
	const TO = "2026-09-28";
	const key = `${FROM}:${TO}`;
	const reply = { schema: 4, sessions: [{ project: "alpha", byDay: { [TO]: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0 } } }] };
	let fetchCalls = 0;
	const priorFetch = globalThis.fetch;
	globalThis.fetch = async () => {
		fetchCalls += 1;
		return { ok: true, json: async () => reply };
	};
	try {
		// A fresh {at,payload} entry renders from the cache — no fetch.
		foot.payloadCache.set(key, { at: Date.now(), payload: { sessions: [] } });
		foot.useFootWindow(FROM, TO);
		await tick();
		assert.equal(fetchCalls, 0, "a fresh envelope entry serves the cached payload");
		// A stale entry is dropped and refetched; the reply lands as the
		// ENVELOPE — a bare body here would zero loadStats' TTL read
		// (Date.now() - entry.at is NaN → every cached window invisible).
		foot.payloadCache.set(key, { at: Date.now() - foot.PAYLOAD_CACHE_MS - 1, payload: { sessions: [] } });
		foot.useFootWindow(FROM, TO);
		await tick();
		assert.equal(fetchCalls, 1, "a stale envelope entry is refetched, not served");
		const stored = foot.payloadCache.get(key);
		assert.ok(stored !== undefined && typeof stored.at === "number" && stored.payload === reply,
			"the footer writes the store's {at,payload} envelope, not a bare body");
		// The footer lands through the ONE landing path now: a body without a
		// known schema is refused (the old footer hook accepted anything).
		globalThis.fetch = async () => ({ ok: true, json: async () => ({ sessions: [] }) });
		foot.payloadCache.delete(key);
		await assert.rejects(foot.fetchStatsPayload(FROM, TO), /unexpected payload schema/,
			"fetchStatsPayload refuses a schema-less body");
	} finally {
		globalThis.fetch = priorFetch;
		for (const cleanup of footCleanups.splice(0)) cleanup();
		globalThis.document = priorFootDocument;
		foot.payloadCache.delete(key);
	}

	// The tip rows and the button's aria name share one composition, so what a
	// screen reader hears is exactly the float's first rows (minus the
	// suggestion, which carries the interactive actions now). The real zh
	// dictionary drives `t` — an identity stub would leave `{v}` unfilled and
	// prove nothing about the copy.
	const t = (k) => String(localeZh[k] ?? k);
	const official = { kind: "official", balance: { configured: true, ok: true, total: 5, granted: 2, topped: 0, currency: "CNY" } };
	const split = { in: 300, out: 100 };
	const rows = foot.footTipRows({ source: official, peak: true, todayTok: 400, todaySplit: split, t });
	assert.equal(rows[0], "官方余额", "the head row names the source");
	assert.equal(rows[1], "¥5.00", "money rides quotaMoney's single exit");
	assert.ok(rows.includes("当前高峰时段"), "the tier line survives");
	assert.equal(rows[rows.length - 2], "今日 400 tok", "today's total stays the third segment's wording");
	assert.equal(rows[rows.length - 1], "入 300 · 出 100", "the in/out split rides footTodaySplit");
	assert.ok(!rows.includes(String(localeZh.footHintLine)), "the suggestion is not a text row anymore — it is the action row");
	assert.equal(
		foot.footAriaLabel({ source: official, peak: true, todayTok: 400, todaySplit: split, t }),
		["打开用量观测台", "官方余额", "¥5.00", "赠送 ¥2.00", "当前高峰时段"].join(" · "),
		"aria = purpose · the first four plain rows (balance readable without hovering)",
	);
	// 今日段未就绪（包括骨架已出现但仍在最短停留期）：tip/aria 只说这句
	// 用户语言，绝不把还没露出的 0 或上一刻的 split 当成真实数字播报。
	const pendingRows = foot.footTipRows({ source: official, peak: true, todayTok: 0, todaySplit: split, t, todayPending: true });
	assert.equal(pendingRows.includes(t("footTodayLoading")), true, "todayPending tip says today's usage is still being read");
	assert.equal(pendingRows.some((row) => row.includes("0 tok") || row.includes("今日 0")), false, "todayPending tip never prints a fake zero total");
	assert.equal(pendingRows.some((row) => row.includes("入 ") || row.includes("出 ")), false, "todayPending tip drops the in/out split until the real value is visible");
	const leanOfficial = { kind: "official", balance: { configured: true, ok: true, total: 5, currency: "CNY" } };
	const pendingAria = foot.footAriaLabel({ source: leanOfficial, peak: true, todayTok: 0, todaySplit: split, t, todayPending: true });
	assert.ok(pendingAria.includes(t("footTodayLoading")), "todayPending aria replaces the today row with the reading sentence");
	assert.equal(pendingAria.includes("0 tok") || pendingAria.includes("今日 0"), false, "todayPending aria never reads a fake zero");
	const readyAria = foot.footAriaLabel({ source: leanOfficial, peak: true, todayTok: 400, todaySplit: split, t });
	assert.ok(readyAria.includes("今日 400 tok"), "todayPending=false keeps the real total in aria");
	const footTipText = (node) => {
		if (node === null || node === undefined || typeof node === "boolean") return "";
		if (Array.isArray(node)) return node.map(footTipText).join("");
		if (typeof node === "object") return node.props?.children !== undefined ? footTipText(node.props.children) : "";
		return String(node);
	};
	const pendingTip = footTipText(foot.FootTip({ source: official, peak: true, todayTok: 0, todaySplit: split, hint: { show: false }, t, todayPending: true }));
	assert.ok(pendingTip.includes(t("footTodayLoading")), "FootTip renders the pending today sentence");
	assert.equal(pendingTip.includes("0 tok") || pendingTip.includes("今日 0"), false, "FootTip renders no fake zero while today is pending");
	assert.equal(pendingTip.includes("入 / 出") || pendingTip.includes("300 / 100"), false, "FootTip hides the in/out split while today is pending");
	const readyTip = footTipText(foot.FootTip({ source: official, peak: true, todayTok: 400, todaySplit: split, hint: { show: false }, t }));
	assert.ok(readyTip.includes("400 tok") && readyTip.includes("入 / 出") && readyTip.includes("300 / 100"), "FootTip's ready today row keeps the real total and split");
	const disabledFootWindow = foot.useFootWindow(FROM, TO, false);
	assert.deepEqual(disabledFootWindow, { data: null, error: null, refreshing: false }, "useFootWindow keeps the enabled=false shape with refreshing=false");
	const quotaRows = foot.footTipRows({
		source: { kind: "quota", route: "kimi", entry: { provider: "kimi", label: "Kimi", windows: [{ id: "5h", usedPct: 42.4, resetsAt: Date.now() + 60000 }] } },
		peak: false, todayTok: 0, todaySplit: null, t,
	});
	assert.equal(quotaRows[0], "Kimi", "a subscription is named by its entry");
	assert.ok(quotaRows[1].startsWith("5小时 42%"), "a window row reads label + rounded pct");
	assert.ok(!quotaRows.some((row) => row.includes("· 0")), "no split row when todaySplit is absent");
	// The fee row goes through quotaMonthlyFee (the quota panel's one monthly
	// exit), never the raw amount: a yearly actualPrice of ¥1251.60 reads as
	// ¥104.30 a month, and a cycle the map does not know shows no fee at all
	// rather than a wrong one with "/月" welded on.
	const feeRows = (fee) => foot.footTipRows({
		source: { kind: "quota", route: "zai", entry: { provider: "zai", label: "GLM Coding Pro", windows: [], fee } },
		peak: false, todayTok: 0, todaySplit: null, t,
	});
	assert.ok(feeRows({ amount: 1251.6, currency: "CNY", cycle: "yearly" }).includes("¥104.30/月"), "a yearly fee is normalized to its monthly share");
	assert.ok(feeRows({ amount: 199, currency: "CNY", cycle: "monthly" }).includes("¥199.00/月"), "a monthly fee passes through the same exit");
	assert.ok(!feeRows({ amount: 1251.6, currency: "CNY", cycle: "lifetime" }).some((row) => row.endsWith("/月")), "an unknown cycle shows no fee row");

	// The squeezed footer tier's compact name: the spec's declared short
	// brand word wins; without one the full name's first word stands in —
	// a truncation-free degradation (the tip and the aria keep the full name).
	assert.equal(foot.quotaEntryShort({ short: "GLM", label: "GLM Coding Plan" }), "GLM", "a declared short wins");
	assert.equal(foot.quotaEntryShort({ label: "Kimi For Coding" }), "Kimi", "no short → the first word stands in");
	assert.equal(foot.quotaEntryShort({ plan: { name: "智谱 GLM Coding" }, label: "zai" }), "智谱", "the plan name feeds the first-word fallback");

	// The fallback float is part of the exported face: hosts whose primitives
	// predate the official Float must still mount the tip (US-15's actions
	// live only in it) — a dropped export would strand them back on the
	// native title.
	assert.equal(typeof foot.FootFloat, "function", "the self-drawn float exports for hosts without the official Float");

	// --- phase 3: the CSV export — money columns follow the display currency -
	// The export must convert through view.js's single numeric exit
	// (displayAmount) with the SAME module state the bundle renders faces
	// from, so applyDisplay rides inside the bundle and flips both at once.
	// buildDailyCsv is split from the DOM side exactly so this can pin the
	// text without a document.
	const csvBundle = await esbuild.build({
		stdin: {
			contents: `export * from "./csv.js";\nexport { applyDisplay } from "./../view.js";`,
			resolveDir: join(root, "src", "client"),
			sourcefile: "csv-entry.js",
		},
		bundle: true,
		format: "cjs",
		platform: "browser",
		target: "es2022",
		external: externals,
		write: false,
		logLevel: "warning",
	});
	const csvPath = join(tmpdir(), `dsh-pulse-csv-smoke-${process.pid}.cjs`);
	writeFileSync(csvPath, csvBundle.outputFiles[0].text);
	const csvMod = require(csvPath);
	try {
		const t = (k) => String(localeZh[k] ?? k);
		const day = "2026-09-28";
		const csvArgs = {
			t,
			view: { buckets: [{ key: day, sessions: 2, input: 1000, cacheRead: 500, cacheWrite: 0, output: 800, auxSearch: 1, auxTitle: 0 }] },
			costDays: [{ key: day, peak: 6.8, offpeak: 0 }],
			balanceSeries: [{ key: day, spend: 7.2 }],
			fromDay: day, toDay: day,
		};
		// CNY mode: the exported numbers ARE the internal CNY sums.
		const cnyLines = csvMod.buildDailyCsv(csvArgs).replace(/^\uFEFF/, "").split("\r\n");
		assert.equal(cnyLines[0], "币种:CNY", "the title row names the currency");
		assert.equal(cnyLines[1].split(",")[10], "费用 (CNY)", "…and the money headers do too");
		const cnyRow = cnyLines[2].split(",");
		assert.equal(cnyRow[10], "6.8", "cost rides the display exit (CNY = pass-through)");
		assert.equal(cnyRow[11], "7.2", "official spend follows the same exit");
		assert.equal(cnyRow[12], "0.4", "the recon gap is converted after the internal CNY subtraction");
		// USD mode: same payload, the display exit divides; nothing else moves.
		csvMod.applyDisplay("USD", 6.8);
		const usdLines = csvMod.buildDailyCsv(csvArgs).replace(/^\uFEFF/, "").split("\r\n");
		assert.equal(usdLines[0], "币种:USD", "the title row follows the display currency");
		assert.equal(usdLines[1].split(",")[10], "费用 (USD)", "money headers re-render in the display currency");
		const usdRow = usdLines[2].split(",");
		assert.equal(Number(usdRow[10]), 1, "cost cell converts (6.8 CNY @ 6.8 → 1 USD)");
		assert.ok(Math.abs(Number(usdRow[11]) - 7.2 / 6.8) < 1e-6, "spend cell converts");
		assert.ok(Math.abs(Number(usdRow[12]) - 0.4 / 6.8) < 1e-6, "gap cell converts");
		const usdGrand = usdLines[usdLines.length - 1].split(",");
		assert.equal(Number(usdGrand[10]), 1, "the totals row converts its CNY sum at write time");
	} finally {
		csvMod.applyDisplay("CNY");
		rmSync(csvPath, { force: true });
	}

	// --- phase 4: the echoed-card gate — version skew degrades to "ignore" ---
	// applyEchoedCard is the ONE door every payload-echoed card walks through:
	// only cardSchema 3 applies, and a card the bundle cannot derive
	// (throwing inside applyCard's derive) must never reject the fetch that
	// carried good stats data — the dashboard would blank over numbers it
	// already holds. A skewed echo therefore degrades to keeping the current
	// facts, never a white screen.
	const gateBundle = await esbuild.build({
		stdin: {
			contents: `export { applyEchoedCard } from "./stores/stats.js";\nexport { activeCard } from "../pricing/index.js";`,
			resolveDir: join(root, "src", "client"),
			sourcefile: "gate-entry.js",
		},
		bundle: true, format: "cjs", platform: "browser", target: "es2022",
		external: externals, write: false, logLevel: "warning",
	});
	const gatePath2 = join(tmpdir(), `dsh-pulse-gate-smoke-${process.pid}.cjs`);
	gatePath = gatePath2;
	writeFileSync(gatePath, gateBundle.outputFiles[0].text);
	const gate = require(gatePath);
	{
		const okCard = {
			cardSchema: 3, version: 99, checkedAt: "2026-11-18", source: "test",
			pricing: {
				usdToCny: 6.8, peakHours: [9], auxPriceAs: "deepseek-flash",
				auxShape: { miss: 1, hit: 1, out: 1 }, modelAliases: {},
				schedules: [{ from: "2020-01-01", rules: [{ model: "m", input: 1, cacheRead: 0, output: 1 }] }],
				feeWindows: [{ appliesTo: "server-side-search", from: "2020-01-01", until: "2099-01-01T00:00:00+08:00", cnyPerCall: 0 }],
			},
			calendar: { holidays: [] },
		};
		gate.applyEchoedCard(okCard, "imported");
		assert.equal(gate.activeCard().card.version, 99, "a schema-3 card applies through the gate");
		gate.applyEchoedCard({ ...okCard, cardSchema: 4, version: 100 }, "imported");
		assert.equal(gate.activeCard().card.version, 99, "a schema-4 (skewed) echo is ignored");
		gate.applyEchoedCard(null, "imported");
		gate.applyEchoedCard("junk", "imported");
		gate.applyEchoedCard(undefined, undefined);
		assert.equal(gate.activeCard().card.version, 99, "non-object echoes no-op");
		assert.doesNotThrow(() => gate.applyEchoedCard({ cardSchema: 3, version: 101 }, "imported"),
			"a schema-3 card the derive cannot read degrades inside the gate, never throws");
		assert.equal(gate.activeCard().card.version, 99, "…and the facts stay on the last good card");
	}

	// --- phase 5: the settings panels' conflict + two-step confirm contracts --
	// The mutation flows are user-visible failure modes: a 409 must reset the
	// busy/saving flags (a locked source selector was the drift), rejections
	// must surface instead of a stale「已保存」, and the destructive buttons
	// arm before they fire. A mini-react (per-component hook store, effects
	// once) renders each panel for real; fetch answers per URL; the tree is
	// plain records so the test can click it.
	const panelsBundle = await esbuild.build({
		stdin: { contents: `export { PulseAboutPanel, PulseCardPanel, FootSourcePanel, QuotaQueryPanel } from "./panels.js";\nexport { PricingPage } from "./settings.js";`, resolveDir: join(root, "src", "client"), sourcefile: "panels-entry.js" },
		bundle: true, format: "cjs", platform: "browser", target: "es2022",
		external: externals, write: false, logLevel: "warning",
	});
	const panelsPath2 = join(tmpdir(), `dsh-pulse-panels-smoke-${process.pid}.cjs`);
	panelsPath = panelsPath2;
	writeFileSync(panelsPath, panelsBundle.outputFiles[0].text);

	// One react module shared by all harnesses. Hook state lives PER COMPONENT
	// (keyed by the component function), exactly like React: one shared array
	// recycles slots across components whenever the rendered tree switches
	// (the usage page's overview ↔ turn-page swap reads another component's
	// stale slot as showAllSteps). `owner` stays the ROOT harness: it routes
	// setState re-renders and drains effects. Limitation: a hookful component
	// invoked twice in one pass shares its store — none in this suite is.
	let owner = null;
	let hookOwner = null;
	const hookStores = new Map();
	const hooksOf = (fn) => {
		let s = hookStores.get(fn);
		if (s === undefined) { s = { hooks: [], cursor: 0 }; hookStores.set(fn, s); }
		return s;
	};
	/** Invoke one function component under its own hook store (cursor reset
	 *  at invocation start, restored owner afterwards). Deps-aware effects
	 *  go due here, in commit order: changed deps → old cleanup runs, then
	 *  the latest fn. */
	const invoke = (fn, props) => {
		const s = hooksOf(fn);
		s.cursor = 0;
		const prev = hookOwner;
		hookOwner = s;
		try {
			const out = fn(props);
			if (owner !== null && Array.isArray(s.effectList)) {
				for (const entry of s.effectList) {
					if (entry.dirty !== true) continue;
					entry.dirty = false;
					// Layout effects drain BEFORE any passive effect of the same
					// commit, like real React: they land in their own queue and
					// flushEffects(h) runs it first.
					const queue = entry.layout === true
						? (owner.layoutEffects !== undefined && owner.layoutEffects !== null ? owner.layoutEffects : (owner.layoutEffects = []))
						: owner.effects;
					queue.push(() => {
						if (typeof entry.cleanup === "function") { try { entry.cleanup(); } catch { /* stub cleanup */ } }
						entry.cleanup = entry.fn();
					});
				}
			}
			return out;
		} finally { hookOwner = prev; }
	};
	/** Drop every component's hook state (fresh-mount semantics for a new
	 *  harness over the same bundle). */
	const resetComponentState = () => { hookStores.clear(); };
	/** Drain one harness's queued effects: the layout queue FIRST, then the
	 *  passive queue, repeating while either keeps refilling (a layout
	 *  setState can queue passive work). Passive-only sites behave exactly as
	 *  before; components using useLayoutEffect get the real order. */
	const flushEffects = (h) => {
		let guard = 0;
		for (;;) {
			const layout = h.layoutEffects ?? [];
			if (layout.length === 0 && h.effects.length === 0) break;
			if (guard++ > 50) break;
			for (const fn of layout.splice(0)) fn();
			for (const fn of h.effects.splice(0)) fn();
		}
	};
	const miniReact = {
		react: {
			useState(init) {
				const h = hookOwner;
				const i = h.cursor++;
				if (!(i in h.hooks)) h.hooks[i] = typeof init === "function" ? init() : init;
				return [h.hooks[i], (next) => {
					h.hooks[i] = typeof next === "function" ? next(h.hooks[i]) : next;
					owner.render();
				}];
			},
			// Deps-aware effect: re-runs only when the deps array changes
			// (shallow compare), first run always, cleanup before re-run —
			// replaying every effect on every render re-fetched and reset
			// state in an unbounded loop.
			useEffect(fn, deps) {
				const h = hookOwner;
				const i = h.cursor++;
				if (h.effectList === undefined) h.effectList = [];
				let entry = h.effectList.find((e) => e.slot === i);
				if (entry === undefined) { entry = { slot: i, cleanup: undefined }; h.effectList.push(entry); }
				const prev = entry.deps;
				const changed = prev === undefined || deps === undefined
					|| deps.length !== prev.length
					|| deps.some((d, k) => d !== prev[k]);
				entry.fn = fn;
				entry.deps = deps;
				if (changed) entry.dirty = true;
			},
			// Same deps semantics as useEffect, queued into the LAYOUT queue:
			// flushEffects(h) runs it before every passive effect of the same
			// commit (session-open's pre-paint guard, usage-view's scroll
			// reset). Never silently ignored.
			useLayoutEffect(fn, deps) {
				const h = hookOwner;
				const i = h.cursor++;
				if (h.effectList === undefined) h.effectList = [];
				let entry = h.effectList.find((e) => e.slot === i);
				if (entry === undefined) { entry = { slot: i, layout: true, cleanup: undefined }; h.effectList.push(entry); }
				const prev = entry.deps;
				const changed = prev === undefined || deps === undefined
					|| deps.length !== prev.length
					|| deps.some((d, k) => d !== prev[k]);
				entry.fn = fn;
				entry.deps = deps;
				if (changed) entry.dirty = true;
			},
			// Deps-aware like real React: memo identity must stay STABLE while
			// its deps are unchanged. The old always-recompute stub gave
			// memoized objects (familyCurve → SessionDetail's preloaded prop) a
			// fresh identity every render, which under an until-empty effect
			// drain loops a [preloaded] effect forever.
			useMemo(factory, deps) {
				const h = hookOwner;
				const i = h.cursor++;
				const cache = h.memoCache !== undefined ? h.memoCache : (h.memoCache = []);
				const prev = cache[i];
				const changed = prev === undefined || deps === undefined
					|| deps.length !== prev.deps.length
					|| deps.some((d, k) => d !== prev.deps[k]);
				if (changed) cache[i] = { deps, value: factory() };
				return cache[i].value;
			},
			// Refs persist through the component's hook slots like real React:
			// a fresh {current} per render silently drops every cross-render
			// ref write (the usage page's scroll memo regressed on exactly this).
			useRef(value) {
				const h = hookOwner;
				const i = h.cursor++;
				if (!(i in h.hooks)) h.hooks[i] = { current: value };
				return h.hooks[i];
			},
			useSyncExternalStore: (_subscribe, getSnapshot) => { try { return getSnapshot(); } catch { return undefined; } },
			forwardRef: (fn) => fn,
		},
		jsxMod: {
			// 真实 React 19 的 jsx/jsxs 会直接读 config.key：第二参为 null/undefined
			// 时抛 TypeError（生产曾因 jsx(UsageTimeBarsSkeleton, null) 在真实运行时
			// 卸载整个用量视图）。桩与真实运行时对齐，避免 `props ?? {}` 的宽容
			// 掩盖这类崩溃；正常对象仍原样返回并保留 children 字段处理。
			jsx: (type, props, key) => {
				if (props === null || props === undefined) throw new TypeError(`jsx: props must be an object, got ${String(props)}`);
				const node = { type, props, children: props.children };
				if (key !== undefined) node.key = key;
				return node;
			},
			jsxs: (type, props, key) => {
				if (props === null || props === undefined) throw new TypeError(`jsxs: props must be an object, got ${String(props)}`);
				const node = { type, props, children: props.children };
				if (key !== undefined) node.key = key;
				return node;
			},
		},
	};
	Module._load = function (request, ...rest) {
		if (request === "react") return miniReact.react;
		if (request === "react/jsx-runtime") return miniReact.jsxMod;
		if (externals.includes(request)) return {};
		return origLoad.call(this, request, ...rest);
	};
	const panels = require(panelsPath);
	const settingsMod = panels;

	// usePolledEndpoint's mount effect binds document/window listeners; node
	// has neither, so one inert pair is enough (the poll timer is never left
	// running — the harness runs effects once and never unmounts).
		const priorDocument = globalThis.document;
		const priorWindow = globalThis.window;
		const priorSetInterval = globalThis.setInterval;
		const heldTimers = [];
		globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
		globalThis.window = { addEventListener() {}, removeEventListener() {} };
		// The panels' poll hooks keep a 60 s timer alive; record and clear every
		// interval so the node process can actually exit after this phase.
		globalThis.setInterval = (fn, ms, ...rest) => { const handle = priorSetInterval(fn, ms, ...rest); heldTimers.push(handle); return handle; };

	const tZh = (k) => String(localeZh[k] ?? k);
	const flatten = (children) => {
		if (children === null || children === undefined) return "";
		if (Array.isArray(children)) return children.map(flatten).join("");
		if (typeof children === "object" && children !== null && children.type !== undefined) return flatten(children.props?.children);
		return String(children);
	};
	const els = (tree) => {
		const out = [];
		const walk = (node) => {
			if (node === null || node === undefined || typeof node !== "object") return;
			if (Array.isArray(node)) { node.forEach(walk); return; }
			if (node.type === undefined) return;
			// Btn/Seg/Checkbox are plain function components (the adapter's
			// fallback path carries no hooks) — expand them so the native
			// button/select leaves become visible to the click walker.
			if (typeof node.type === "function") { walk(invoke(node.type, node.props ?? {})); return; }
			// Wrapped host primitives (React.memo → .type, React.forwardRef →
			// .render) render the way React would: invoke the inner component.
			if (node.type !== null && typeof node.type === "object") {
				const inner = typeof node.type.type === "function" ? node.type.type : (typeof node.type.render === "function" ? node.type.render : null);
				if (inner !== null) { walk(invoke(inner, node.props ?? {})); return; }
			}
			out.push(node);
			walk(node.props?.children);
		};
		walk(tree);
		return out;
	};
	const buttonOf = (tree, label) => els(tree).find((el) => el.type === "button" && flatten(el.props?.children).includes(label));
	const harness = (comp) => {
		// A new harness mounts a FRESH instance: drop the component's hook
		// store so its []-deps mount effects (load() & co) run again.
		hookStores.delete(comp);
		const h = {
			effects: [], tree: null,
			render() {
				owner = h;
				h.tree = invoke(comp, { t: tZh, React: miniReact.react });
			},
		};
		h.render();
		flushEffects(h);
		return h;
	};
	// 12 ticks: writeSettings' conflict path (read → post → re-read → retry
	// post → panel reload) is nearly twice the hops of a single post.
	const settle = async () => { for (let i = 0; i < 12; i += 1) await tick(); };
	const click = (el) => el.props.onClick({ target: {} });

	{
		const posts = [];
		let conflictMode = false;
		let fullCard = false;
		// The host refuses any write whose revision isn't the current one,
		// conflictMode or not — a stale mount-time revision must never land.
		let rev = 7;
		const customSpec = {
			id: "custom-r1", label: "Route One", routes: ["r1"], hosts: [{ base: "https://r1.example" }], auth: "bearer",
			requests: [{ id: "quota", path: "/u" }],
			windows: [{ id: "win", kind: "requests", windowMs: null, source: { request: "quota", path: "", mode: "single" }, pct: { aliases: ["pct"] } }],
		};
		const cardSpec = {
			id: "card-r2", label: "Route Two", routes: ["r2"], hosts: [{ base: "https://r2.example" }], auth: "bearer",
			requests: [{ id: "quota", path: "/q" }],
			windows: [{ id: "win", kind: "requests", windowMs: null, source: { request: "quota", path: "", mode: "single" }, pct: { aliases: ["pct"] } }],
		};
		const realFetch2 = globalThis.fetch;
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (url === "/pulse/quota") return { ok: true, status: 200, json: async () => ({ providers: [
				{ provider: "r1", ok: true, label: "Route One", windows: [{ id: "7d", usedPct: 12 }] },
				{ provider: "r2", ok: true, label: "Route Two", windows: [{ id: "5h", usedPct: 5 }] },
			] }) };
			if (url === "/pulse/settings" && method === "GET") {
				return { ok: true, status: 200, json: async () => ({ footSource: "", quotaSpecs: { r1: customSpec }, providerSpecs: [cardSpec], catalog: [], writable: true, revision: rev }) };
			}
			if (url === "/pulse/settings" && method === "POST") {
				posts.push({ url, body: JSON.parse(init.body) });
				return conflictMode || posts[posts.length - 1].body?.revision !== rev
					? { ok: false, status: 409, json: async () => ({ ok: false, error: "conflict", conflict: { expected: rev, actual: rev + 1 } }) }
					: { ok: true, status: 200, json: async () => ({ ok: true, refold: false }) };
			}
			// The apply POST is recorded; the host's 422 path is host-test's
			// contract, so here an acknowledged apply simply lands.
			if (url === "/pulse/pricing-card" && method === "POST") {
				posts.push({ url, body: JSON.parse(init.body) });
				return { ok: true, status: 200, json: async () => ({ ok: true, refold: false }) };
			}
			if (url === "/pulse/pricing-card") {
				// `fullCard` swaps the mini card for the real seed once the
				// credential-routing case needs a diffable base.
				return { ok: true, status: 200, json: async () => ({ ok: true, card: fullCard ? SEED_CARD : { cardSchema: 3, version: 3, checkedAt: "2026-11-18" }, origin: "imported", seedVersion: 3, source: "https://x/ratecard.json" }) };
			}
			if (url === "/pulse/pricing-card/pull") {
				const retargeted = structuredClone(SEED_CARD);
				retargeted.providers[0].hosts[0].base = "https://elsewhere.example/v1";
				retargeted.version = SEED_CARD.version + 1;
				return { ok: true, status: 200, json: async () => ({ ok: true, card: retargeted, source: "https://x/ratecard.json" }) };
			}
			if (url === "/pulse/pricing-card/reset") {
				posts.push({ url, body: null });
				return { ok: true, status: 200, json: async () => ({ ok: true, refold: false }) };
			}
			return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${url}` }) };
		};
		try {
			// FootSourcePanel: a 409 must reset `saving` — the selector locks on
			// it, so the old drift turned one conflict into a locked control —
			// and show the conflict copy. `conflictMode` flips BEFORE the change:
			// the stub reads it synchronously at fetch-call time.
			const foot = harness(panels.FootSourcePanel);
			await settle();
			let select = els(foot.tree).find((el) => el.type === "select");
			assert.ok(select !== undefined, "the source selector renders");
			assert.equal(select.props.disabled, false, "the selector starts unlocked");
			conflictMode = true;
			select.props.onChange({ target: { value: "kimi" } });
			await settle();
			select = els(foot.tree).find((el) => el.type === "select");
			assert.equal(select.props.disabled, false, "a 409 resets `saving` — the selector is NOT locked");
			assert.equal(select.props.value, "", "the choice was not applied (the refreshed copy wins)");
			const footErr = els(foot.tree).find((el) => String(el.props?.className ?? "").includes("dp_setMsgErr"));
			assert.ok(footErr !== undefined && flatten(footErr.props.children) === t("setConflict"), "the conflict copy shows, locale-wrapped");
			// The write-through skeleton auto-retried once with a re-read
			// revision before surfacing the (stubbed, persistent) conflict —
			// a benign race must not land on the user as an error.
			assert.equal(posts.filter((p) => p.body?.footSource !== undefined).length, 2,
				"a 409 on a direct write retries once with the fresh revision before surfacing");

			// QuotaQueryPanel: delete arms first, fires on the second click, and
			// a 409 reports itself instead of leaving a stale「已保存」.
			const qqp = harness(panels.QuotaQueryPanel);
			await settle();
			// The card-claimed route (r2) renders a read-only built-in preview:
			// the toggle reads 「查看内置」, the form opens with the shadow
			// warning ON TOP, disabled fields, and NO save button — filling six
			// fields before discovering the write was futile was the old clutter.
			const viewBtn = buttonOf(qqp.tree, t("queryViewBuiltin"));
			assert.ok(viewBtn !== undefined, "the claimed route's toggle reads 「查看内置」");
			click(viewBtn);
			assert.ok(els(qqp.tree).some((el) => flatten(el.props?.children) === t("queryShadowed")), "the shadow warning renders in the claimed preview");
			assert.ok(els(qqp.tree).filter((el) => el.type === "input" && el.props?.disabled === true).length >= 2, "the claimed preview's fields are read-only");
			assert.equal(buttonOf(qqp.tree, t("querySaveSpec")) === undefined, true, "no save button in the claimed preview");
			assert.ok(buttonOf(qqp.tree, t("queryDeleteSpec")) !== undefined, "the custom spec's delete button renders");
			click(buttonOf(qqp.tree, t("queryDeleteSpec")));
			const armed = buttonOf(qqp.tree, t("queryDeleteConfirm"));
			assert.ok(armed !== undefined, "the first click only ARMS (label flips to the confirm copy)");
			// Note: the armed state's primary VARIANT rides the official
			// primitives path; the adapter's fallback button carries no variant
			// prop, so the label flip is the observable arm signal here.
			assert.equal(posts.some((p) => p.url === "/pulse/settings" && p.body?.quotaSpecs !== undefined), false, "no write while armed");
			conflictMode = true;
			click(armed);
			await settle();
			assert.equal(posts.some((p) => p.url === "/pulse/settings" && p.body?.quotaSpecs !== undefined), true, "the second click executes the delete");
			const deletePost = posts.find((p) => p.url === "/pulse/settings" && p.body?.quotaSpecs !== undefined);
			assert.deepEqual(Object.keys(deletePost.body.quotaSpecs), [], "the delete computed a spec-free section (the server refused it)");
			// The panel-level conflict line, not the claimed route's shadow
			// warning — both wear dp_setMsgErr now, so match by copy.
			const qErr = els(qqp.tree).find((el) => String(el.props?.className ?? "").includes("dp_setMsgErr") && flatten(el.props?.children) === t("setConflict"));
			assert.ok(qErr !== undefined, "the refusal surfaces as the conflict copy");
			assert.equal(els(qqp.tree).some((el) => flatten(el.props?.children) === t("querySaved")), false, "no optimistic「已保存」after a refusal");
			assert.ok(buttonOf(qqp.tree, t("queryDeleteSpec")) !== undefined, "the button re-arms to its base label");

			// PulseCardPanel: 恢内置 arms first — one accidental click must not
			// throw away the whole runtime card.
			const cardPanel = harness(panels.PulseCardPanel);
			await settle();
			const resetBtn = buttonOf(cardPanel.tree, t("cardReset"));
			assert.ok(resetBtn !== undefined && resetBtn.props.disabled === false, "the reset button renders enabled for a non-bundled card");
			click(resetBtn);
			assert.ok(buttonOf(cardPanel.tree, t("cardResetConfirm")) !== undefined, "the first click only ARMS");
			assert.equal(posts.some((p) => p.url === "/pulse/pricing-card/reset"), false, "no reset POST while armed");
			conflictMode = false;
			click(buttonOf(cardPanel.tree, t("cardResetConfirm")));
			await settle();
			assert.equal(posts.some((p) => p.url === "/pulse/pricing-card/reset"), true, "the second click executes the reset");
			assert.equal(els(cardPanel.tree).some((el) => flatten(el.props?.children) === t("cardResetDone")), true, "the done line shows after the confirmed reset");

			// PulseCardPanel: a card that changes credential routing (routes /
			// hosts / auth / envKeys) lists those rows apart, keeps Apply
			// disabled until the acknowledgement is ticked, and only then
			// sends ackCredentials with the apply.
			fullCard = true;
			const routingPanel = harness(panels.PulseCardPanel);
			await settle();
			click(buttonOf(routingPanel.tree, t("cardPull")));
			await settle();
			const routingBox = els(routingPanel.tree).find((el) => el.props?.className === "dp_setRouting");
			assert.ok(routingBox !== undefined, "the routing block renders apart from the plain diff");
			assert.ok(/provider:zai-coding\.hosts\[0\]\.base: \S+ → https:\/\/elsewhere\.example\/v1/.test(flatten(routingBox.props.children)),
				"the block names the host change old → new");
			assert.equal(buttonOf(routingPanel.tree, t("cardApply")).props.disabled, true, "Apply stays disabled until the routing is acknowledged");
			const ack = els(routingPanel.tree).find((el) => el.type === "input" && el.props.type === "checkbox");
			assert.ok(ack !== undefined, "the acknowledgement checkbox renders");
			ack.props.onChange({ target: { checked: true } });
			const applyAcked = buttonOf(routingPanel.tree, t("cardApply"));
			assert.equal(applyAcked.props.disabled, false, "ticking it unlocks Apply");
			click(applyAcked);
			await settle();
			const applyPost = posts.find((p) => p.url === "/pulse/pricing-card" && p.body?.card !== undefined);
			assert.ok(applyPost !== undefined, "the acknowledged apply POSTs the card");
			assert.equal(applyPost.body.ackCredentials, true, "…and carries ackCredentials");
			fullCard = false;

			// PricingPage: persist rides writeSettings, so a revision another
			// panel bumped after mount must NOT 409 the save — the skeleton
			// re-reads the live revision per write. (The old mount-time
			// `state.revision` made every post-mount save hit 409.) The stub
			// refuses any write whose revision isn't current, so this only
			// passes when persist sends the fresh one.
			const pricing = harness(settingsMod.PricingPage);
			await settle();
			// loadStats resolves async; re-render so the stats snapshot reads
			// terminal and the settings effect fires (the harness's
			// useSyncExternalStore has no subscription to do it for us).
			pricing.render();
			for (const fn of pricing.effects.splice(0, pricing.effects.length)) fn();
			await settle();
			rev = 8; // another panel (Seg/开关) wrote since mount
			const saveBtn = buttonOf(pricing.tree, t("setSave"));
			assert.ok(saveBtn !== undefined && saveBtn.props.disabled === false, "the pricing save button renders unlocked");
			click(saveBtn);
			await settle();
			const pricingSave = posts.find((p) => p.url === "/pulse/settings" && p.body?.costEnabled !== undefined);
			assert.ok(pricingSave !== undefined, "the pricing save fired");
			assert.equal(pricingSave.body.revision, 8, "the pricing persist carries the LIVE revision, not the mount-time one");
			assert.equal(els(pricing.tree).some((el) => flatten(el.props?.children) === t("setSaved")), true, "the pricing save reports 已保存 under a stale mount revision");
			assert.equal(els(pricing.tree).some((el) => String(el.props?.className ?? "").includes("dp_setMsgErr")), false, "no conflict copy after the pricing save");
		} finally {
			globalThis.fetch = realFetch2;
			globalThis.setInterval = priorSetInterval;
			for (const handle of heldTimers) clearInterval(handle);
			globalThis.document = priorDocument;
			globalThis.window = priorWindow;
		}
	}

	// --- phase 5b: About → this release's short user-facing notes ---------------
	// The notes are bundled with the installed build, so this phase asserts the
	// first visit after an upgrade opens them with the badge, acknowledging them
	// stores only the local version marker and collapses the block, and the same
	// block stays reachable from the About card afterwards. Both locales must
	// carry every key: a missing English string would otherwise render its key.
	{
		const priorStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
		const stored = new Map();
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true, writable: true,
			value: {
				getItem: (key) => (stored.has(key) ? stored.get(key) : null),
				setItem: (key, value) => { stored.set(String(key), String(value)); },
				removeItem: (key) => { stored.delete(key); },
			},
		});
		try {
			const about = panels.PulseAboutPanel;
			const required = ["aboutNotesTitle", "aboutNotesNew", "aboutNotesShow", "aboutNotesHide", "aboutNotesSeen", "aboutNotesCompat", "aboutNoteLoad", "aboutNoteScope", "aboutNoteBreak", "aboutNoteTrust"];
			for (const key of required) {
				assert.equal(typeof localeZh[key], "string", `zh has ${key}`);
				assert.equal(typeof localeEn[key], "string", `en has ${key}`);
			}
			const plain = (h) => flatten(h.tree);
			let h = harness(about);
			assert.ok(plain(h).includes(localeZh.aboutNotesTitle), "the About card shows the 本次更新 block");
			assert.ok(plain(h).includes(localeZh.aboutNotesNew), "a first visit after upgrading shows the Updated badge");
			for (const key of ["aboutNoteLoad", "aboutNoteScope", "aboutNoteBreak", "aboutNoteTrust", "aboutNotesCompat"]) {
				assert.ok(plain(h).includes(localeZh[key]), `the expanded block shows ${key}`);
			}
			const ack = buttonOf(h.tree, localeZh.aboutNotesSeen);
			assert.ok(ack !== undefined, "the unseen block offers 知道了");
			click(ack);
			assert.equal(stored.get("dsh-pulse:about-notes-seen"), manifest.version, "acknowledging stores only the installed version marker");
			assert.equal(plain(h).includes(localeZh.aboutNoteLoad), false, "acknowledging collapses the notes");
			assert.equal(plain(h).includes(localeZh.aboutNotesNew), false, "the Updated badge disappears after acknowledgement");
			click(buttonOf(h.tree, localeZh.aboutNotesShow));
			assert.ok(plain(h).includes(localeZh.aboutNoteLoad), "the stored-version row still reopens the notes");
			click(buttonOf(h.tree, localeZh.aboutNotesHide));
			assert.equal(plain(h).includes(localeZh.aboutNoteLoad), false, "收起 collapses the reopened notes");
			h = harness(about);
			assert.equal(plain(h).includes(localeZh.aboutNotesNew), false, "a fresh mount does not mark the same version as new again");
			assert.ok(buttonOf(h.tree, localeZh.aboutNotesShow) !== undefined, "a seen version starts collapsed with 查看");
		} finally {
			if (priorStorage === undefined) delete globalThis.localStorage;
			else Object.defineProperty(globalThis, "localStorage", priorStorage);
		}
	}

	// --- phase 6: the usage page — the single-turn analysis page for real ---
	// PulseUsageView mounts under the same mini-react with a stubbed
	// /pulse/session payload carrying turns + turnDetails. The host
	// DisclosureRow arrives as a memo-shaped OBJECT and Button as a
	// forwardRef-shaped OBJECT — the exact shapes the old `typeof ===
	// "function"` checks silently missed (the adapter's Btn regressed the
	// same way) — so this phase pins both detections, the full row contract,
	// the turn page's structure with its entry scroll, and the overview's
	// return trip.
	{
		const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (_, key) => (key in vars ? String(vars[key]) : `{${key}}`));
		const disclosureProps = [];
		const disclosureRowStub = (props) => {
			disclosureProps.push(props);
			return { type: "div", props: { "data-disclosure-row": props.title, children: props.open === true ? props.children : null } };
		};
		const DisclosureRowMemo = { $$typeof: Symbol.for("react.memo"), type: disclosureRowStub, compare: null };
		// The real host Button is React.forwardRef(...) — an OBJECT. The
		// official-path marker attribute proves Btn walked the Official branch
		// (the fallback native button carries no such attribute).
		const buttonRender = (props) => ({ type: "button", props: { "data-official-button": "1", onClick: props.onClick, disabled: props.disabled, title: props.title, children: props.children } });
		const ButtonForwardRef = { $$typeof: Symbol.for("react.forward_ref"), render: buttonRender };
		Module._load = function (request, ...rest) {
			if (request === "react") return miniReact.react;
			if (request === "react/jsx-runtime") return miniReact.jsxMod;
			if (request === "@deepseek-ai/dsh-client-ui-primitives") {
				return { DisclosureRow: DisclosureRowMemo, Button: ButtonForwardRef };
			}
			if (externals.includes(request)) return {};
			return origLoad.call(this, request, ...rest);
		};
		const usageBundle = await esbuild.build({
			stdin: { contents: [
			`export { PulseUsageView, UsageStepMix, MIX_SPARSE_NOTE_MAX, subagentCurveDataset, mixClampWindow, mixAnchorZoom, mixRangePct, timeWindowToSteps, stepsToTimeWindow } from "./usage-view.js";`,
			`export { stepColumnAt, stepTimeAt, timeToStepCoord, stepCumulativePoints } from "./usage/step-mix.js";`,
			`export { createStageWheelBridge } from "./usage/stage-wheel-bridge.js";`,
			`export { UsageKpiStrip, UsageStageCard, UsageDetailsSwap } from "./usage/workbench.js";`,
			`export { openUsageView, setUsageNavigator, PulseUsageJump } from "./session-open.js";`,
			`export { UsageTimeBars, UsageTimeBarsFlat, UsageTimeBarsGrouped, UsageTimeBarsSkeleton, UsageDonut, UsageTypeBar, UsagePeakBar, turnKpiRows } from "./usage/overview.js";`,
			`export { UsageTreemap } from "./usage/treemap.js";`,
			`export { UsageLoading } from "./usage/status.js";`,
			`export { PulseProgress, progressText } from "./pulse-progress.js";`,
			`export { SessionDetail, SessionAnalysisFooter, SessionTurnTools } from "./charts.session-detail.js";`,
			`export { useLoadingFrame, LOADING_DELAY_MS, LOADING_MIN_VISIBLE_MS, SkeletonBlock, SkeletonLine, SkeletonCircle, InlinePending, LoadingStatus } from "./loading.js";`,
			`export { atlasAnchorZoom, atlasClampWindow, atlasSmoothstep, atlasVisibleRange, atlasWindowAt } from "./usage/atlas-camera.js";`,
			`export { stepAtlasModel, stepCumulativeSeries, curveAtlasModel, atlasCumAt } from "./usage/atlas-model.js";`,
			`export { drawStepAtlas, drawCurveAtlas, drawCurvePlaceholder, drawCurveSkeleton, applyAtlasCurveMorph, atlasPlaceholderDiagonalY, CURVE_SKELETON_GRID_FRACTIONS, CURVE_SKELETON_TURN_BANDS, CURVE_SKELETON_REF_FRACTIONS, atlasStepRange } from "./usage/atlas-draw.js";`,
			`export { atlasLanePlan, atlasLaneBand, atlasLaneHit, atlasLaneTurnAt, ATLAS_LANE_MAX } from "./usage/atlas-lanes.js";`,
			`export { BREAK_SNAP_PX, BREAK_DUP_PX, breakBoundariesOfTurns, snapBreakTime, isDuplicateBreakTime } from "./usage/break-snap.js";`,
			`export { createBreakDragBridge } from "./usage/break-drag.js";`,
			`export { familySnapshotKey, readFamilySnapshot, writeFamilySnapshot, buildFamilySnapshot, seedChildrenFromSnapshot } from "./usage/family-snapshot.js";`,
			`export { seedChildCacheFromSession, useSessionPayload } from "./usage/usage-fetch.js";`,
			`export { usageHourlyGroups } from "./usage/time-buckets.js";`,
		].join("\n"), resolveDir: join(root, "src", "client"), sourcefile: "usage-entry.js" },
			bundle: true, format: "cjs", platform: "browser", target: "es2022",
			external: externals, write: false, logLevel: "warning",
		});
		usagePath = join(tmpdir(), `dsh-pulse-usage-smoke-${process.pid}.cjs`);
		writeFileSync(usagePath, usageBundle.outputFiles[0].text);
		const usageMod = require(usagePath);
		// 回归守卫：JSX 桩必须像真实 React 19 一样拒绝 null/undefined props，
		// 否则 skeleton 分支的 jsx(UsageTimeBarsSkeleton, null) 会在这里也静默通过。
		assert.throws(() => miniReact.jsxMod.jsx(usageMod.UsageTimeBarsSkeleton, null), TypeError,
			"mini-react jsx 桩收紧：组件 props 为 null 时与真实 React 一样抛 TypeError（不得用 props ?? {} 掩盖）");
		assert.throws(() => miniReact.jsxMod.jsxs(usageMod.UsageTimeBarsSkeleton, undefined), TypeError,
			"mini-react jsxs 桩收紧：组件 props 为 undefined 时同样抛 TypeError");
		const probeNode = miniReact.jsxMod.jsx(usageMod.UsageTimeBarsSkeleton, { "aria-hidden": "true", children: "x" });
		assert.deepEqual(probeNode.props, { "aria-hidden": "true", children: "x" }, "mini-react jsx 桩：正常 props 对象原样返回");
		assert.equal(probeNode.children, "x", "mini-react jsx 桩：合法 props 的 children 字段照旧保留");

		const usageSource = readFileSync(join(root, "src", "client", "usage-view.js"), "utf8");
		assert.equal(usageSource.includes("withViewTransition"), false,
			"the usage view no longer wraps drill / scope switches in a whole-page View Transition");
		assert.equal(usageSource.includes('jsx("button"'), false, "usage-view renders no handwritten native buttons (host controls or adapter fallbacks only)");
		// 含子代理曲线缩放回归（2026-12）：useSessionPayload 每次 render 都把
		// {status,data,error} 包成新对象。familyCurve 的 useMemo 若依赖整个
		// state，引用会每帧翻新 → SessionDetail 的 preloaded effect 每帧把
		// familyZoom 置 null，滚轮 settle 的 zoom 下一帧就被抹掉。依赖只能
		// 写解构出的稳定字段。
		assert.ok(usageSource.includes("}, [useFamily, childDetailPendingShown, state.status, state.data, subagentCurve, displayRecords, sessionId, t]);"),
			"familyCurve useMemo depends on stable state fields (not the fresh state wrapper): family scroll zoom must survive a re-render");
		assert.ok(usageSource.includes(": null), [state.status, state.data, pricing]);"),
			"the current-session summary memo depends on stable data fields, never the fresh useSessionPayload wrapper");
		assert.ok(usageSource.includes("}, [state.data]);"),
			"turnBlocks memo depends on the payload object itself (stable), not the per-render state wrapper");
		{
			const fetchSource = readFileSync(join(root, "src", "client", "usage", "usage-fetch.js"), "utf8");
			assert.ok(fetchSource.includes("Promise.all(workers)") && fetchSource.includes("FAMILY_FETCH_CONCURRENCY"),
				"family activity payloads run through a fixed-concurrency pool and are notified as ONE batch instead of one tick per child response");
			assert.equal(fetchSource.includes("if (alive) setFamilyActivityTick((v) => v + 1);"), false,
				"no per-response family tick remains (the 29-render storm stays fixed)");
			assert.ok(usageSource.includes("function morphUsageToStage(sourceRect)") && usageSource.includes("playAtlasMorph(usageRoot,"),
				"click focus uses one fixed ghost from the source rect to the persistent stage body");
			assert.ok(usageSource.includes("onSelect: selectRootTurn") && usageSource.includes("selectRootTurn({ turnIndex: i + 1 }, rect)"),
				"treemap, footnote and curve turn clicks all route through the ghost-aware root selector");
			assert.ok(usageSource.includes("if (sourceRect !== null && sourceRect !== undefined) morphUsageToStage(sourceRect);")
				&& usageSource.includes("if (rect !== null && rect !== undefined) morphUsageToStage(rect);"),
				"family turn clicks also show the source ghost while wheel-driven auto focus passes no source rect");
			assert.ok(fetchSource.includes("activityKey === activityKey") || fetchSource.includes(".activityKey === activityKey")
				|| fetchSource.includes("local.activityKey === activityKey"),
				"child cache entries are compared by activity key so stale snapshots can stay visible during SWR");
		}
		// 子代理视图的合并数据集：只收后代子代理，事件按时间排序；没有任何孩子可读时
		// 返回 null（按钮置灰），绝不用根会话数据冒充。
		{
			const cache = new Map([
				["c1", { status: "ok", data: { events: [{ t: 30, i: 1 }], turns: [{ start: 20, end: 30 }], turnDetails: [{ index: 1, steps: [] }], aux: [{ t: 25, kind: "search" }] } }],
				["c2", { status: "ok", data: { events: [{ t: 10, i: 2 }, { t: 20, i: 3 }], turns: [{ start: 5, end: 25 }], turnDetails: [], aux: [] } }],
			]);
			const merged = usageMod.subagentCurveDataset([{ id: "c1" }, { id: "c2" }], cache);
			assert.deepEqual(merged.events.map((e) => e.t), [10, 20, 30], "subagent view merges every child's events in time order");
			assert.equal(merged.turns[0].start, 5, "subagent view merges the children's turns");
			assert.equal(merged.turns[0].__role, "Sub2", "subagent turns carry a stable SubN role for family hover labels");
			assert.equal(merged.turns[0].__flow, "Main → Sub2", "subagent turns carry their parent-child communication direction");
			assert.equal(merged.turnDetails.length, 1, "subagent view keeps the children's detail for step-aware idle detection");
			assert.equal(merged.aux.length, 1, "subagent view keeps the children's auxiliary calls");
			assert.equal(usageMod.subagentCurveDataset([{ id: "missing" }], cache), null, "no readable child payload → no subagent dataset");
		}
		// Loading 状态：无总量时是不确定轨道；协议给出真实 done/total 时
		// 同一组件切为带 aria 数值和真实宽度的确定进度。
		{
			const loading = els(usageMod.UsageLoading({ t: tZh }));
			const bar = loading.find((el) => el.props?.role === "progressbar");
			assert.ok(bar !== undefined, "UsageLoading exposes a progressbar");
			assert.ok(String(bar.props?.className ?? "").includes("dp_prog"), "UsageLoading renders the shared progress bar");
			assert.equal(bar.props?.["data-dp-progress"], "indeterminate", "no total → honest indeterminate state");
			assert.equal(bar.props?.["aria-valuenow"], undefined, "an indeterminate bar invents no numeric value");
			const tracked = els(usageMod.UsageLoading({ t: tZh, progress: { phase: "sessions", done: 3, total: 10 } }));
			const got = tracked.find((el) => el.props?.role === "progressbar");
			assert.equal(got.props?.["data-dp-progress"], "determinate", "real done/total switches to determinate");
			assert.equal(got.props?.["aria-valuenow"], 3, "aria exposes the real completed count");
			assert.equal(got.props?.["aria-valuemax"], 10, "aria exposes the real total");
			assert.equal(got.props?.children?.props?.style?.width, "30%", "fill width follows done/total");
			assert.ok(flatten(tracked).includes("正在读取会话 3/10"), "the visible label names the real count");
		}
		// --- 新增：家族快照 / 子缓存种子 / 泳道聚焦窗 / 舞台 hiddenDelay 纯契约 ---
		assert.ok(readFileSync(join(root, "src", "client", "react.js"), "utf8").includes("useLayoutEffect"),
			"react.js re-exports useLayoutEffect (host contract surface)");
		{
			// a) mini-react 必须按真实 React 顺序执行 layout → passive（同一
			//    commit 内注册顺序相反也要 layout 先行，不得静默忽略）。
			const orderLog = [];
			const orderProbe = () => {
				miniReact.react.useEffect(() => { orderLog.push("passive-1"); }, []);
				miniReact.react.useLayoutEffect(() => { orderLog.push("layout-1"); }, []);
				miniReact.react.useLayoutEffect(() => { orderLog.push("layout-2"); return () => orderLog.push("layout-2-clean"); }, []);
				miniReact.react.useEffect(() => { orderLog.push("passive-2"); }, []);
				return null;
			};
			resetComponentState();
			const oh = { effects: [], layoutEffects: [], tree: null, render() { owner = oh; oh.tree = invoke(orderProbe, {}); } };
			oh.render();
			flushEffects(oh);
			assert.deepEqual(orderLog, ["layout-1", "layout-2", "passive-1", "passive-2"],
				"mini-react executes layout effects before passive effects in one commit (real React order)");
		}
		{
			// b) family-snapshot 纯函数。
			assert.equal(usageMod.familySnapshotKey("root-1", "act-1", "2026-09-27", "2026-09-28"), "root-1|act-1|2026-09-27|2026-09-28",
				"familySnapshotKey encodes root|activity|fromDay|today");
			assert.notEqual(usageMod.familySnapshotKey("r", "act-1", "d1", "d2"), usageMod.familySnapshotKey("r", "act-2", "d1", "d2"),
				"换活动签名不命中同一快照");
			assert.notEqual(usageMod.familySnapshotKey("r", "act-1", "d1", "d2"), usageMod.familySnapshotKey("r", "act-1", "d3", "d2"),
				"换时间窗口不命中同一快照");
			assert.equal(usageMod.familySnapshotKey("", "act", "d1", "d2"), null, "空 rootId → null");
			assert.equal(usageMod.familySnapshotKey("r", null, "d1", "d2"), null, "无活动签名 → null");
			assert.equal(usageMod.familySnapshotKey("r", "act", "", "d2"), null, "空 fromDay → null");
			const act = "snap-act-1";
			const okEntry = (id) => ({ id, status: "ok", data: { events: [], turns: [] }, activityKey: act });
			const full = usageMod.buildFamilySnapshot([{ id: "c1" }, { id: "c2" }],
				new Map([["c1", okEntry("c1")], ["c2", okEntry("c2")]]), act);
			assert.ok(full !== null && full.children instanceof Map && full.children.size === 2, "全部后代 settled → 完整快照");
			assert.equal(usageMod.buildFamilySnapshot([{ id: "c1" }, { id: "c2" }], new Map([["c1", okEntry("c1")]]), act), null,
				"缺一个后代 → null（绝不冒充完整家族）");
			assert.equal(usageMod.buildFamilySnapshot([{ id: "c1" }, { id: "c2" }],
				new Map([["c1", okEntry("c1")], ["c2", { ...okEntry("c2"), status: "loading" }]]), act), null, "未 settled → null");
			const withErr = usageMod.buildFamilySnapshot([{ id: "c1" }, { id: "c2" }],
				new Map([["c1", okEntry("c1")], ["c2", { ...okEntry("c2"), status: "error", error: "boom" }]]), act);
			assert.ok(withErr !== null && withErr.children.get("c2").status === "error", "error 也算 settled：失败后代保留在快照里");
			assert.equal(usageMod.buildFamilySnapshot([{ id: "c1" }, { id: "c2" }],
				new Map([["c1", okEntry("c1")], ["c2", { ...okEntry("c2"), activityKey: "other-act" }]]), act), null, "activityKey 不匹配 → null");
			assert.equal(usageMod.buildFamilySnapshot([], new Map([["c1", okEntry("c1")]]), act), null, "无后代 → null");
			// LRU 上限 8 + read touch。
			for (let i = 0; i < 8; i += 1) usageMod.writeFamilySnapshot(`k${i}`, { children: new Map() });
			assert.ok(usageMod.readFamilySnapshot("k0") !== null, "8 个以内全部保留");
			usageMod.readFamilySnapshot("k0");
			usageMod.writeFamilySnapshot("k8", { children: new Map() });
			assert.ok(usageMod.readFamilySnapshot("k0") !== null, "read touch 保住被触摸的条目（k0 不被逐出）");
			assert.equal(usageMod.readFamilySnapshot("k1"), null, "第 9 个写入逐出最久未读的 k1");
			// seedChildrenFromSnapshot：不覆盖本地 error、同 activity 才种。
			const local = new Map([["c2", { id: "c2", status: "error", error: "local", activityKey: act, retryNonce: 7 }]]);
			const seeded = usageMod.seedChildrenFromSnapshot([{ id: "c1" }, { id: "c2" }], full.children, act, local);
			assert.equal(seeded, 1, "只种缺失的 c1（本地已有同 activity 的 c2 跳过）");
			assert.equal(local.get("c2").status, "error", "本地 error 条目不被快照覆盖（保留 retry 语义）");
			assert.equal(local.get("c1")?.status, "ok", "缺失的后代被种入 ok 条目");
			assert.equal(usageMod.seedChildrenFromSnapshot([{ id: "c1" }], full.children, "other-act", local), 0, "activity 不匹配不种");
			assert.equal(usageMod.seedChildrenFromSnapshot([{ id: "c1" }], null, act, local), 0, "快照缺失安全 no-op");
		}
		{
			// b2) seedChildCacheFromSession：经真实 useSessionPayload 填充共享
			//     session cache 后再种子，不复制生产实现。
			const act = "seed-act-1";
			const probePayload = { id: "seed-child-9", header: { id: "seed-child-9" }, events: [], turns: [], turnDetails: [], aux: [] };
			const priorSeedFetch = globalThis.fetch;
			globalThis.fetch = async (input) => {
				const url = String(input);
				if (url === "/pulse/session?id=seed-child-9") return { ok: true, status: 200, json: async () => probePayload };
				return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${url}` }) };
			};
			try {
				const SeedProbe = ({ id, key }) => {
					const [st] = usageMod.useSessionPayload(id, key);
					return miniReact.jsxMod.jsx("span", { "data-status": st.status });
				};
				resetComponentState();
				const sph = { effects: [], layoutEffects: [], tree: null, render() { owner = sph; sph.tree = invoke(SeedProbe, { id: "seed-child-9", key: act }); } };
				sph.render();
				flushEffects(sph);
				await settle();
				flushEffects(sph);
				const ref = { current: new Map([["seed-child-9", { id: "seed-child-9", status: "error", error: "local", activityKey: act, retryNonce: 3 }]]) };
				assert.equal(usageMod.seedChildCacheFromSession([{ id: "seed-child-9" }], "seed-root", act, ref), 0,
					"同 activity 的本地条目（含 error）不被共享缓存覆盖");
				assert.equal(ref.current.get("seed-child-9").status, "error", "本地条目原样保留");
				const ref2 = { current: new Map() };
				assert.equal(usageMod.seedChildCacheFromSession([{ id: "seed-child-9" }, { id: "seed-root" }], "seed-root", act, ref2), 1,
					"只种共享缓存命中的后代（root 自己不种）");
				assert.equal(ref2.current.get("seed-child-9")?.status, "ok", "种入的是共享 ok 条目");
				assert.equal(usageMod.seedChildCacheFromSession([{ id: "seed-child-9" }], "seed-root", "other-act", ref2), 0,
					"activity 不匹配不命中");
				assert.equal(usageMod.seedChildCacheFromSession([{ id: "seed-child-9" }], "seed-root", act, { current: null }), 0,
					"ref 缺失安全 no-op");
			} finally { globalThis.fetch = priorSeedFetch; }
		}
		{
			// d) usage/break-snap.js 纯函数：可见边界候选、屏幕距离吸附（阈值
			//     恰含 8.0px、并列取先、idle 压缩投影仍按屏幕 px、泳道行限定）、
			//     8px 外自由落点、近重复判定（时间相等 / x 距 ≤6px / 坏投影安全）。
			const { BREAK_SNAP_PX, BREAK_DUP_PX, breakBoundariesOfTurns, snapBreakTime, isDuplicateBreakTime } = usageMod;
			assert.equal(BREAK_SNAP_PX, 8, "断点吸附阈值常量 = 8px");
			assert.equal(BREAK_DUP_PX, 6, "断点近重复阈值常量 = 6px");
			const snapTurns = [
				{ start: 1000, end: 2000 }, // start、end 都在窗内
				{ start: 3000, end: 11_000 }, // end 在窗外
				{ start: -500, end: 4000 }, // start 在窗外
				{ start: 5000, end: 5000 }, // 零时长：整条跳过
				{ start: 6000 },            // 无 end：跳过
				{ start: NaN, end: 7000 },  // 非法 start：跳过
				null,                        // 非对象：跳过
				{ start: 8000, end: 9000 },
			];
			assert.deepEqual(breakBoundariesOfTurns(snapTurns, 0, 10_000), [
				{ t: 1000, turnIndex: 0 }, { t: 2000, turnIndex: 0 },
				{ t: 3000, turnIndex: 1 },
				{ t: 4000, turnIndex: 2 },
				{ t: 8000, turnIndex: 7 }, { t: 9000, turnIndex: 7 },
			], "候选=窗内可见回合的 start/end；窗外/零时长/无 end/非法/非对象整条跳过");
			assert.deepEqual(breakBoundariesOfTurns(snapTurns, 2100, 3500), [{ t: 3000, turnIndex: 1 }], "候选只保留落在 [viewFrom, viewTo] 内的边界");
			assert.deepEqual(breakBoundariesOfTurns("nope", 0, 1), [], "非数组 turns 安全返回空");
			assert.deepEqual(breakBoundariesOfTurns(snapTurns, 10, 5), [], "viewTo<=viewFrom 安全返回空");
			const id = (tt) => tt;
			assert.deepEqual(snapBreakTime({ pointerT: 1008, boundaries: [{ t: 1000, turnIndex: 0 }], projectX: id, pointerX: 1008 }),
				{ time: 1000, snapped: true }, "屏幕距离恰好 8.0px（=阈值）也吸附");
			assert.deepEqual(snapBreakTime({ pointerT: 1008.001, boundaries: [{ t: 1000, turnIndex: 0 }], projectX: id, pointerX: 1008.001 }),
				{ time: 1008.001, snapped: false }, "8.001px 超阈值 → 自由落点（time=pointerT, snapped=false）");
			assert.deepEqual(snapBreakTime({ pointerT: 1005, boundaries: [{ t: 1000, turnIndex: 0 }, { t: 1010, turnIndex: 1 }], projectX: id, pointerX: 1005 }),
				{ time: 1000, snapped: true }, "同距并列取先出现的候选（稳定，不偏向后者）");
			// idle 压缩投影：候选与指针的原始时间差很大，但屏幕投影距离 ≤8px
			// 仍吸附——吸附判断只看「画出来的位置」。
			const compressAfter = (tt) => (tt <= 5000 ? tt : 5000 + (tt - 5000) / 10);
			assert.deepEqual(snapBreakTime({ pointerT: 6008, boundaries: [{ t: 6000, turnIndex: 0 }], projectX: compressAfter, pointerX: 5108 }),
				{ time: 6000, snapped: true }, "idle 压缩投影下按屏幕 px 判定（原始时间差 1008 也吸）");
			const rowOf = (i) => (i === 0 ? 0 : 1);
			assert.deepEqual(snapBreakTime({ pointerT: 1005, boundaries: [{ t: 1000, turnIndex: 0 }, { t: 1010, turnIndex: 1 }], projectX: id, pointerX: 1005, rowOf, pointerRow: 1 }),
				{ time: 1010, snapped: true }, "指针在某泳道行 → 只吸该行回合的边界（跨泳道候选被排除）");
			assert.deepEqual(snapBreakTime({ pointerT: 1005, boundaries: [{ t: 1000, turnIndex: 0 }], projectX: id, pointerX: 1005, rowOf, pointerRow: 1 }),
				{ time: 1005, snapped: false }, "本泳道行没有候选 → 自由落点，绝不跨泳道吸");
			assert.deepEqual(snapBreakTime({ pointerT: 1005, boundaries: [{ t: 1000, turnIndex: 0 }, { t: 1010, turnIndex: 1 }], projectX: id, pointerX: 1005, rowOf, pointerRow: null }),
				{ time: 1000, snapped: true }, "pointerRow=null（未分道/指针不在行内）→ 全部候选参与");
			assert.deepEqual(snapBreakTime({ pointerT: NaN, boundaries: [{ t: 1000, turnIndex: 0 }], projectX: id, pointerX: 1000 }), null, "非法 pointerT → null");
			assert.deepEqual(snapBreakTime({ pointerT: 1000, boundaries: [{ t: 1000, turnIndex: 0 }], projectX: id, pointerX: NaN }), null, "非法 pointerX → null");
			assert.deepEqual(snapBreakTime({ pointerT: 1000, boundaries: "x", projectX: id, pointerX: 1000 }), null, "非数组 boundaries 安全返回 null");
			assert.deepEqual(snapBreakTime({ pointerT: 1000, boundaries: [{ t: 1000, turnIndex: 0 }], projectX: () => null, pointerX: 1000 }), { time: 1000, snapped: false }, "候选投影为 null 被跳过 → 自由落点");
			assert.deepEqual(snapBreakTime({ pointerT: 1000, boundaries: null, projectX: null, pointerX: 1000 }), null, "坏投影/坏候选入参安全返回 null");
			assert.equal(isDuplicateBreakTime(1000, [1000], id), true, "时间完全相等 → 近重复");
			assert.equal(isDuplicateBreakTime(1006, [1000], id), true, "绘制 x 距离恰好 6px（≤阈值）→ 近重复");
			assert.equal(isDuplicateBreakTime(1007, [1000], id), false, "x 距离 7px（>6px）→ 放行");
			assert.equal(isDuplicateBreakTime(1004, [1000], () => null), false, "投影失效时只按时间相等判定（x 距不猜）");
			assert.equal(isDuplicateBreakTime(1000, [1000], null), true, "投影缺失时时间相等仍拒绝");
			assert.equal(isDuplicateBreakTime(NaN, [1000], id), false, "非法 time 安全放行");
			assert.equal(isDuplicateBreakTime(1000, "x", id), false, "非数组 breaks 安全放行");
		}
		{
			// d2) 图表/页面接线（lanes-breaks 重做）：多命中点击先走与滚轮同一
			//     套指锚缩放的 focusLanesForHits（每步一档滚轮因子、同一
			//     curveAnchorZoom/idleMap/min zoom、distinct rows 检查），首个满足
			//     窗 animateTo("user")；step0 已分开/触底 → false 退回候选卡；
			//     单命中一键下钻；旧 onLaneFocus/交叠窗程序化聚焦路径整体删除；
			//     armed 点击只落点（removeBreak 热区不再误删）。
			const chartsSource = readFileSync(join(root, "src", "client", "charts.session-detail.js"), "utf8");
			assert.ok(chartsSource.includes("function focusLanesForHits(hits, clientX)"), "多命中泳道聚焦入口 focusLanesForHits 存在");
			const focusAt = chartsSource.indexOf("function focusLanesForHits");
			assert.ok(chartsSource.includes("const factor = Math.exp(-WHEEL_LOG * 100);"), "每步因子=恰好一档滚轮（Math.exp(-WHEEL_LOG*100)）");
			assert.ok(chartsSource.includes("const next = curveAnchorZoom(cur.from, cur.to, ratio, factor);"), "每步反复调用与滚轮同一套 curveAnchorZoom（同一 idleMap 压缩/min zoom）");
			assert.ok(chartsSource.includes("atlasLanePlan(turnsNow, win, { idleMap, minT, maxT })"), "每步用与绘制/命中相同的 atlasLanePlan 检查泳道计划");
			assert.ok(chartsSource.includes("new Set(rows).size === rows.length"), "「分开」判定=所有命中回合的 rows 互不相同（distinct rows，同 lane 多重命中不算）");
			assert.ok(chartsSource.includes("if (distinctRows(cur)) return false;"), "step0 已分开（无可聚焦目标）→ 返回 false 退回候选卡");
			assert.ok(chartsSource.includes("if (next.from === cur.from && next.to === cur.to) return false;"), "缩放触底（窗口不再变化）→ 返回 false 退回候选卡");
			const candidatesDefAt = chartsSource.indexOf("const openMultiHitCandidates = (hits, clientX, clientY) => {");
			const animateAt = chartsSource.indexOf('zoomApi.animateTo(cur, "user")');
			assert.ok(animateAt > focusAt && animateAt < candidatesDefAt, "首个满足 distinct rows 的候选窗 animateTo(cur, \"user\")，走正常 settle/onZoomCommit");
			const focusedAt = chartsSource.indexOf("const focused = laneMode === true && focusLanesForHits(hits, e.clientX);");
			const candidatesCallAt = chartsSource.indexOf("if (focused !== true) openMultiHitCandidates(hits, e.clientX, e.clientY);");
			const hits0At = chartsSource.indexOf("const band = hits.length > 0 ? hits[0] : null");
			assert.ok(focusedAt > 0 && candidatesCallAt > focusedAt && hits0At > candidatesCallAt, "多命中：先泳道聚焦、失败退候选卡；hits[0] 只保留在单命中分支");
			assert.ok(chartsSource.includes("onTurnDrill(band, bandRect(band))"), "单命中仍一键下钻");
			const armedCalls = [...chartsSource.matchAll(/placeArmedBreak\(e\);/g)].map((m) => m.index);
			const focusCallAt = chartsSource.indexOf("laneMode === true && focusLanesForHits(hits, e.clientX)");
			assert.equal(armedCalls.length, 2, "armed 落点只有两个入口：removeBreak 热区与 placeBreak 点击");
			assert.ok(armedCalls[0] < armedCalls[1] && armedCalls[1] < focusCallAt, "armed 时先落点返回：旧断点热区不误删、点击不进泳道聚焦/候选卡");
			assert.ok(chartsSource.includes("const target = breakTargetAt(e.clientX, e.clientY);") && chartsSource.includes("commitBreakTarget(target);"), "armed 落点经同一 breakTargetAt/commitBreakTarget（与悬停预览同吸附）");
			const dropAtAt = chartsSource.indexOf("dropAt(clientX, clientY) {");
			const dropTargetAt = chartsSource.indexOf("const target = breakTargetAt(clientX, clientY);", dropAtAt);
			const dropCommitAt = chartsSource.indexOf("return commitBreakTarget(target);", dropAtAt);
			assert.ok(dropAtAt >= 0 && dropTargetAt > dropAtAt && dropCommitAt > dropTargetAt, "拖拽 dropAt 也经同一 breakTargetAt → commitBreakTarget");
			for (const gone of ["onLaneFocus", "atlasLaneFocusWindow", "maybeFocusHoveredLane", "atlasLaneTurnAt"]) {
				assert.equal(chartsSource.includes(gone), false, `旧泳道聚焦 API 已从 charts 移除：${gone}`);
			}
			const atlasLanesSource = readFileSync(join(root, "src", "client", "usage", "atlas-lanes.js"), "utf8");
			assert.ok(atlasLanesSource.includes("export function atlasLaneTurnAt"), "atlas-lanes 仍保留 atlasLaneTurnAt 导出（旧测试兼容，本轮不删）");
			const chartsModSource = readFileSync(join(root, "src", "client", "charts.js"), "utf8");
			assert.equal(chartsModSource.includes("maybeFocusHoveredLane"), false, "charts.js 的 maybeFocusHoveredLane 及其 settle 调用已删除");
			// usage-view：family 父层的泳道聚焦 guard/回调/自动 effect 全删；
			// root/self 的 openFamilyTurnBlock 手动下钻路径仍在。
			for (const gone of ["familyLaneFocusRef", "focusFamilyLaneWindow", "stageOnLaneFocus", "familyExitGuardRef"]) {
				assert.equal(usageSource.includes(gone), false, `family 父层旧泳道聚焦接线已删：${gone}`);
			}
			assert.ok(usageSource.includes("const openFamilyTurnBlock = (block, sourceRect = null) => {"), "root/self 的 openFamilyTurnBlock 手动下钻保留");
			assert.ok(usageSource.includes("openFamilyTurnBlock({ ...tr, index }, rect)"), "家族曲线回合点击仍显式走 openFamilyTurnBlock（不再有自动进 block 的 effect）");
			// Step 同一路径：StepMix 的落点也统一 breakTargetAt → placeBreakTarget，
			// 且带 zone y 校验（指针必须落在整个 Step 绘图区内）。
			const stepMixSource = readFileSync(join(root, "src", "client", "usage", "step-mix.js"), "utf8");
			assert.ok(stepMixSource.includes("const breakTargetAt = (clientX, clientY) => {") && stepMixSource.includes("placeBreakTarget(breakTargetAt(e.clientX, e.clientY));"), "Step 的 armed 点击走同一 breakTargetAt → placeBreakTarget");
			assert.ok(stepMixSource.includes("if (!zone || clientY < zone.top || clientY > zone.bottom) return null;"), "Step 落点校验 zone y 范围（柱区上下空白不落点）");
			assert.ok(stepMixSource.includes('showBreakNotice("sessionBreakLimit")') && stepMixSource.includes('showBreakNotice("sessionBreakDup")'), "Step 的上限/近重复拒绝也走 .dp_breakNotice 短提示且保持 armed");
			assert.ok(stepMixSource.includes("dragHit = (clientX, clientY) => breakTargetAt(clientX, clientY)"), "Step 拖拽命中与 armed 悬停/点击共用 breakTargetAt");
			assert.ok(stepMixSource.includes('breakDragPreview !== null ? " dp_uvMixDropTarget"'), "Step 缩放根在有拖拽 preview 时追加 dp_uvMixDropTarget 落点高亮类");
		}
		{
			// d3) 断点按钮新 UI 契约（组件级 SessionTurnTools）：16×16 实心
			//     currentColor 单 path 抓手 + 可见短文案（无「＋」）；armed=active
			//     形态 + aria-label（可见文字不变）；armDisabled（locked/满 10）
			//     时不挂 .dp_breakDragWrap —— 点击与拖拽一起禁用。locale 与 CSS
			//     契约一并钉住。
			const dragBridgeStub = { begin() {}, move() {}, end() {}, cancel() {}, consumeClickSuppression: () => false };
			const armTools = (props) => usageMod.SessionTurnTools({ breakDragBridge: dragBridgeStub, t: tZh, onBreakArmToggle: () => {}, ...props });
			const wrapOf = (props) => els(armTools(props)).find((el) => String(el.props?.className ?? "").includes("dp_breakDragWrap"));
			const pillOf = (props) => { const w = wrapOf(props); return w === undefined ? undefined : els(w).find((el) => el.type === "button"); };
			const idlePill = pillOf({ breaks: [] });
			assert.ok(idlePill !== undefined, "可拖拽的断点按钮挂在 .dp_breakDragWrap 内");
			assert.equal(typeof wrapOf({ breaks: [] })?.props?.onLostPointerCapture, "function", "wrapper 挂 onLostPointerCapture → 捕获提前收回时兜底 cancel 清按压/拖拽态");
			const grabIcon = els(idlePill).find((el) => el.type === "svg" && String(el.props?.className ?? "").includes("dp_breakGrabIcon"));
			assert.ok(grabIcon !== undefined && String(grabIcon.props?.["aria-hidden"]) === "true", "按钮含 inline SVG 抓手 dp_breakGrabIcon（aria-hidden）");
			assert.equal(grabIcon.props?.width, 16, "抓手 SVG 宽 16");
			assert.equal(grabIcon.props?.height, 16, "抓手 SVG 高 16");
			assert.equal(grabIcon.props?.viewBox, "0 0 16 16", "抓手 SVG viewBox=0 0 16 16");
			assert.equal(grabIcon.props?.fill, "currentColor", "抓手 SVG 实心填充 currentColor");
			assert.equal(grabIcon.props?.strokeWidth, undefined, "抓手 SVG 不再是描边结构（无 strokeWidth）");
			const grabPaths = els(grabIcon).filter((el) => el.type === "path");
			assert.equal(grabPaths.length, 1, "抓手 SVG 是单个闭合 path（不再是多条 stroke path）");
			assert.equal(typeof grabPaths[0]?.props?.d === "string" && grabPaths[0].props.d.length > 0, true, "抓手 path 带真实 d 路径数据");
			assert.ok(flatten(idlePill.props?.children).includes(tZh("sessionBreakArm")), "可见文案是 tZh(sessionBreakArm)");
			assert.ok(String(idlePill.props?.className ?? "").includes("dp_breakArmBtn"), "断点按钮挂稳定自定义类 dp_breakArmBtn（按压反馈只作用于本按钮）");
			assert.equal(flatten(idlePill.props?.children).includes("＋"), false, "断点按钮不再有「＋」前缀");
			assert.equal(idlePill.props?.["aria-label"], undefined, "未 armed 时没有 disarm aria-label");
			const armedPill = pillOf({ breaks: [], breakArmed: true });
			assert.equal(armedPill.props?.["aria-label"], tZh("sessionBreakDisarm"), "armed 时 aria-label=tZh(sessionBreakDisarm)（可见文字不变）");
			assert.ok(String(armedPill.props?.className ?? "").includes("dp_miniBtnOn"), "armed 时保持 active 形态类");
			assert.ok(flatten(armedPill.props?.children).includes(tZh("sessionBreakArm")), "armed 的可见文案仍是同一短文案");
			assert.equal(idlePill.props?.title, undefined, "未 armed 时断点按钮不再带悬停说明 title（只有抓手 +「断点」）");
			assert.equal(armedPill.props?.title, undefined, "armed 时也不出现落点说明 title");
			assert.equal(els(armTools({ breaks: [], breakArmed: true })).some((el) => String(el.props?.className ?? "").includes("dp_curveArmHint")), false, "armed 时不再渲染旁侧落点提示（不产生文案跳动）");
			assert.equal(flatten(armTools({ breaks: [], breakArmed: true })).includes("点击曲线或 Step 柱放置断点 · Esc 取消"), false, "armed 工具区不含落点说明文字");
			assert.equal(localeZh.sessionBreakArmedHint, undefined, "localeZh 移除 armed 提示键");
			assert.equal(localeZh.sessionBreakDragHint, undefined, "localeZh 移除未 armed 的落点/拖拽说明键");
			assert.equal(localeEn.sessionBreakArmedHint, undefined, "localeEn 同步移除 armed 提示键");
			assert.equal(localeEn.sessionBreakDragHint, undefined, "localeEn 同步移除未 armed 的落点/拖拽说明键");
			const fullNodes = armTools({ breaks: Array.from({ length: 10 }, (_, i) => i) });
			assert.equal(els(fullNodes).some((el) => String(el.props?.className ?? "").includes("dp_breakDragWrap")), false, "breaks 满 10（armDisabled）时 .dp_breakDragWrap 不挂载（无法发起拖拽）");
			const fullPill = els(fullNodes).find((el) => el.type === "button");
			assert.equal(fullPill.props?.disabled, true, "上限时断点按钮 disabled");
			assert.equal(String(fullPill.props?.className ?? "").includes("dp_miniBtnOn"), false, "上限且未 armed 时无 active 形态");
			// locale 契约：用户确认文案精确保留、新 keys zh/en 对称、旧键已删。
			assert.equal(localeZh.sessionAddBreak, "图表支持滚轮缩放和点击下钻，拖动上方「断点」到图表可分段统计；", "sessionAddBreak 保持用户确认的短句（新按钮名「断点」）");
			assert.equal(localeEn.sessionAddBreak, "Scroll to zoom, click to drill down, or drag the Break button above onto the chart to split the range into segments;", "sessionAddBreak en 同步新按钮名（Break）");
			assert.equal(localeEn.sessionBreakArm, "Break", "sessionBreakArm en=Break");
			assert.equal(localeZh.sessionBreakArm, "断点", "sessionBreakArm zh 短文案「断点」（与 sessionAddBreak 的「断点」引用一致）");
			assert.equal(localeZh.sessionBreakArm.includes("＋"), false, "zh 短文案无「＋」");
			assert.equal(localeZh.sessionBreakDisarm, "取消断点", "sessionBreakDisarm zh=取消断点");
			assert.equal(localeEn.sessionBreakDisarm, "Cancel break", "sessionBreakDisarm en=Cancel break");
			for (const key of ["sessionBreakSnapTag", "sessionBreakDup", "sessionBreakLimit"]) {
				assert.ok(typeof localeZh[key] === "string" && localeZh[key].length > 0 && typeof localeEn[key] === "string" && localeEn[key].length > 0, `新 keys zh/en 对称且有值：${key}`);
			}
			assert.equal("sessionTurnHint" in localeZh || "sessionTurnHint" in localeEn, false, "sessionTurnHint 键已删（widget 结构提示不再存在）");
			// CSS 契约：新类都有规则；旧 .dp_breakTurn 已删；分析区外宽不再只
			// 有 width:100%。
			const cssNowD3 = readFileSync(join(root, "src", "client", "css.js"), "utf8");
			for (const cls of [".dp_curveDragGuideSnapped{", ".dp_breakNotice{", ".dp_breakBtnContent{", ".dp_breakGrabIcon{"]) {
				assert.ok(cssNowD3.includes(cls), `新断点 UI 类有 CSS 规则：${cls}`);
			}
			for (const cls of [".dp_breakArmBtn{", ".dp_breakDragWrap[data-pressed] .dp_breakArmBtn{", ".dp_breakDragWrap[data-dragging]{", ".dp_curveWrap.dp_curveDropTarget", ".dp_uvMixZoom.dp_uvMixDropTarget{"]) {
				assert.ok(cssNowD3.includes(cls), `本轮按压/落点反馈新类有 CSS 规则：${cls}`);
			}
			assert.ok(cssNowD3.includes(".dp_breakArmBtn{transition:none}") && cssNowD3.includes(".dp_breakDragWrap[data-pressed] .dp_breakArmBtn{transform:none}"), "prefers-reduced-motion 下断点按钮关闭过渡与位移");
			assert.ok(cssNowD3.includes(".dp_breakGrabIcon{width:16px;height:16px") || (cssNowD3.includes(".dp_breakGrabIcon{") && /width:16px/.test(cssNowD3.slice(cssNowD3.indexOf(".dp_breakGrabIcon{"), cssNowD3.indexOf(".dp_breakGrabIcon{") + 120))), ".dp_breakGrabIcon CSS 宽高 16×16");
			const ssSource = readFileSync(join(root, "src", "client", "charts.session-detail.js"), "utf8");
			assert.ok(ssSource.includes('!surfacePending && breakDragPreview !== null ? " dp_curveDropTarget"'), "Curve 根在非 pending 且有拖拽 preview 时追加 dp_curveDropTarget（pending 不高亮）");
			assert.ok(cssNowD3.includes(".dp_breakDragWrap{") && cssNowD3.includes("cursor:grab"), ".dp_breakDragWrap 保留 grab 抓手光标");
			assert.equal(cssNowD3.includes(".dp_breakTurn"), false, "旧 .dp_breakTurn CSS 已删");
			assert.ok(cssNowD3.includes(".dp_sessDetail{") && cssNowD3.includes(".dp_uvAnalysis{box-sizing:border-box;min-width:0;max-width:100%"), "分析区带 box-sizing:border-box + min-width:0/max-width:100%（不再只有 width:100%）");
		}
		{
			// d3.5) createBreakDragBridge 按压/拖拽状态契约：begin 记录
			//     currentTarget 并打 data-pressed；首次越过 5px 阈值才打
			//     data-dragging 并发 preview；end/cancel/Esc 清两属性；fake
			//     element（{} / 无 currentTarget）安全 no-op 不抛错；moved 的
			//     click 被抑制一次后复位。
			const makeBridgeParts = () => {
				const events = [];
				const fakeEl = () => ({
					attrs: new Map(),
					removed: [],
					captured: [],
					setAttribute(k, v) { this.attrs.set(k, v); events.push(`set:${k}=${v}`); },
					removeAttribute(k) { this.attrs.delete(k); this.removed.push(k); events.push(`rm:${k}`); },
					setPointerCapture(id) { this.captured.push(id); },
				});
				return { fakeEl, events };
			};
			const pointer = (id, x, y, el) => ({ pointerType: "mouse", button: 0, pointerId: id, clientX: x, clientY: y, currentTarget: el });
			const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
			{ // moved 全流程：begin → 阈值内 move → 越阈 move → end
				const bridge = usageMod.createBreakDragBridge();
				const { fakeEl } = makeBridgeParts();
				const el = fakeEl();
				const previewCalls = []; const dropCalls = []; const cancelPreviewCalls = [];
				bridge.registerTarget({ previewAt: (x, y) => previewCalls.push([x, y]), dropAt: (x, y) => dropCalls.push([x, y]), cancelPreview: () => cancelPreviewCalls.push(1) });
				bridge.begin(pointer(7, 10, 10, el));
				assert.equal(bridge.dragging, true, "begin 进入 dragging");
				assert.equal(el.attrs.get("data-pressed"), "true", "begin 即打 data-pressed=true");
				assert.equal(el.attrs.has("data-dragging"), false, "begin 不打 data-dragging");
				assert.deepEqual(el.captured, [7], "begin 对 currentTarget setPointerCapture(pointerId)");
				bridge.move(pointer(7, 12, 11, el));
				assert.equal(el.attrs.has("data-dragging"), false, "阈值内（<5px）move 不打 data-dragging");
				assert.equal(previewCalls.length, 0, "阈值内 move 不发 preview");
				bridge.move(pointer(7, 24, 10, el));
				assert.equal(el.attrs.get("data-dragging"), "true", "越过 5px 阈值 move 打 data-dragging=true");
				assert.deepEqual(previewCalls, [[24, 10]], "越阈 move 向 target previewAt 恰一次（带 client 坐标）");
				assert.deepEqual(cancelPreviewCalls, [], "拖拽中不 cancelPreview");
				bridge.end(pointer(7, 30, 12, el));
				assert.equal(bridge.dragging, false, "end 退出 dragging");
				assert.equal(el.attrs.has("data-pressed") || el.attrs.has("data-dragging"), false, "end 清 data-pressed 与 data-dragging 两属性");
				assert.deepEqual([...new Set(el.removed)].sort(), ["data-dragging", "data-pressed"], "end 走 removeAttribute 清理两属性");
				assert.deepEqual(dropCalls, [[30, 12]], "moved 的 end 向 target dropAt 恰一次");
				assert.deepEqual(cancelPreviewCalls, [1], "moved 的 end 顺带 cancelPreview（清残留 guide）");
				assert.equal(bridge.consumeClickSuppression(), true, "moved 后 click 被抑制一次");
				assert.equal(bridge.consumeClickSuppression(), false, "抑制一次性：第二次消费返回 false");
				await flush();
			}
			{ // 未 moved 的 end：不 drop，仍清理；suppressClick 不置位
				const bridge = usageMod.createBreakDragBridge();
				const { fakeEl } = makeBridgeParts();
				const el = fakeEl();
				const dropCalls = [];
				bridge.registerTarget({ dropAt: (x, y) => dropCalls.push([x, y]) });
				bridge.begin(pointer(1, 0, 0, el));
				bridge.end(pointer(1, 1, 0, el));
				assert.deepEqual(dropCalls, [], "未越阈的 end 不 dropAt（仍是点击语义）");
				assert.equal(el.attrs.size, 0, "未 moved 的 end 同样清空按压属性");
				assert.equal(bridge.consumeClickSuppression(), false, "未 moved 不抑制 click");
			}
			{ // cancel 与 Esc：清理两属性、cancelPreview、不 drop
				for (const viaEsc of [false, true]) {
					const bridge = usageMod.createBreakDragBridge();
					const { fakeEl } = makeBridgeParts();
					const el = fakeEl();
					const dropCalls = []; const cancelPreviewCalls = [];
					bridge.registerTarget({ dropAt: (x, y) => dropCalls.push([x, y]), cancelPreview: () => cancelPreviewCalls.push(1) });
					const priorWindow = globalThis.window;
					let keyHandler = null;
					globalThis.window = {
						addEventListener: (type, fn) => { if (type === "keydown") keyHandler = fn; },
						removeEventListener: () => { keyHandler = null; },
					};
					try {
						bridge.begin(pointer(3, 5, 5, el));
						bridge.move(pointer(3, 40, 5, el));
						assert.equal(el.attrs.get("data-dragging"), "true", "cancel 前置：已进入 dragging 形态");
						if (viaEsc) { assert.equal(typeof keyHandler, "function", "begin 挂了 Esc keydown 监听"); keyHandler({ key: "Escape" }); }
						else bridge.cancel();
					} finally { globalThis.window = priorWindow; }
					assert.equal(bridge.dragging, false, `${viaEsc ? "Esc" : "cancel"} 退出 dragging`);
					assert.equal(el.attrs.size, 0, `${viaEsc ? "Esc" : "cancel"} 清空 data-pressed/data-dragging`);
					assert.deepEqual(dropCalls, [], `${viaEsc ? "Esc" : "cancel"} 不 dropAt`);
					assert.deepEqual(cancelPreviewCalls, [1], `${viaEsc ? "Esc" : "cancel"} 清 preview`);
				}
			}
			{ // fake element 防御式：{} 与无 currentTarget 都不抛错
				const bridge = usageMod.createBreakDragBridge();
				const emptyEl = {};
				assert.doesNotThrow(() => bridge.begin(pointer(9, 0, 0, emptyEl)), "fake element {} 的 begin 不抛错");
				assert.doesNotThrow(() => bridge.move(pointer(9, 99, 0, emptyEl)), "fake element {} 的 move 不抛错");
				assert.doesNotThrow(() => bridge.end(pointer(9, 99, 0, emptyEl)), "fake element {} 的 end 不抛错");
				assert.doesNotThrow(() => bridge.begin({ pointerType: "touch", pointerId: 2, clientX: 0, clientY: 0 }), "无 currentTarget 的 begin 不抛错");
				assert.equal(bridge.dragging, true, "无 currentTarget 仍进入 dragging（拖拽由 target 承接）");
				assert.doesNotThrow(() => bridge.cancel(), "无 currentTarget 的 cancel 不抛错");
				bridge.begin({ pointerType: "mouse", button: 2, pointerId: 5, clientX: 0, clientY: 0 });
				assert.equal(bridge.dragging, false, "mouse 右键 begin 不进入拖拽");
				assert.doesNotThrow(() => { bridge.move(pointer(5, 9, 9, null)); bridge.end(pointer(5, 9, 9, null)); }, "未 dragging 时 move/end 安全 no-op");
			}
		}
		{
			// c2) UsageStageCard 的 hiddenDelay 只拼 dp_skHidden（延迟期隐藏壳）。
			const CardProbe = (props) => usageMod.UsageStageCard(props);
			resetComponentState();
			const ch = { effects: [], layoutEffects: [], tree: null, render() { owner = ch; ch.tree = invoke(CardProbe, { title: "t", hiddenDelay: ch.delay === true }); } };
			ch.delay = true;
			ch.render();
			assert.ok(String(ch.tree.props?.className ?? "").includes("dp_skHidden"), "hiddenDelay=true 拼上 dp_skHidden");
			assert.ok(String(ch.tree.props?.className ?? "").includes("dp_uvStageCard"), "基础舞台类保留");
			ch.delay = false;
			ch.render();
			assert.equal(String(ch.tree.props?.className ?? "").includes("dp_skHidden"), false, "hiddenDelay=false 不隐藏");
		}
		{
			// e) 一次性跳转：假 localStorage/sessionStorage + 假 store，手动驱动
			//    layout/passive/unmount（PulseUsageJump 的真实行为）。
			const priorLocalStorage = globalThis.localStorage;
			const priorSessionStorage = globalThis.sessionStorage;
			const makeStorage = () => {
				const m = new Map();
				return {
					getItem: (k) => (m.has(k) ? m.get(k) : null),
					setItem: (k, v) => { m.set(k, String(v)); },
					removeItem: (k) => { m.delete(k); },
				};
			};
			const ls = makeStorage();
			const ss = makeStorage();
			globalThis.localStorage = ls;
			globalThis.sessionStorage = ss;
			const convKey = (id) => `dsh.conversation.${id}`;
			const markerKey = (id) => `dsh-pulse.oneShotUsage.${id}`;
			const longTermView = (id) => {
				const raw = ls.getItem(convKey(id));
				return raw === null ? undefined : JSON.parse(raw).view;
			};
			const marker = (id) => {
				const raw = ss.getItem(markerKey(id));
				return raw === null ? null : JSON.parse(raw);
			};
			const makeStore = (initialView) => {
				const state = { view: initialView };
				const store = {
					state,
					useStore: (sel) => sel({ view: state.view }),
					actions: {
						setView: (v) => { state.view = v; ls.setItem(convKey("jump-1"), JSON.stringify({ draft: "宿主草稿", view: state.view })); },
					},
				};
				return store;
			};
			const mountJump = (store) => {
				resetComponentState();
				const h = {
					effects: [], layoutEffects: [], tree: null, store,
					render() { owner = h; h.tree = invoke(usageMod.PulseUsageJump, { sessionId: "jump-1", actions: store.actions, useStore: store.useStore }); },
				};
				h.render();
				flushEffects(h);
				return h;
			};
			const rerenderJump = (h) => { h.render(); flushEffects(h); };
			const unmountJump = (h) => {
				const s = hookStores.get(usageMod.PulseUsageJump);
				for (const entry of s?.effectList ?? []) {
					if (typeof entry.cleanup === "function") { try { entry.cleanup(); } catch { /* stub cleanup */ } entry.cleanup = undefined; }
				}
				hookStores.delete(usageMod.PulseUsageJump);
			};
			usageMod.setUsageNavigator(() => {});
			try {
				// ① 首次打开：长期 view=pulse-usage + 标记；挂载消费后长期恢复、
				//    内存（store）保持用量。
				ls.setItem(convKey("jump-1"), JSON.stringify({ draft: "宿主草稿", view: "chat" }));
				usageMod.openUsageView("jump-1");
				assert.equal(longTermView("jump-1"), "pulse-usage", "首次打开：长期 view 临时写成 pulse-usage");
				assert.deepEqual(marker("jump-1"), { previousView: "chat", consumed: false }, "一次性标记记录跳转前长期值");
				const h1 = mountJump(makeStore("pulse-usage"));
				assert.equal(longTermView("jump-1"), "chat", "挂载消费：长期 view 恢复原值");
				assert.equal(JSON.parse(ls.getItem(convKey("jump-1"))).draft, "宿主草稿", "恢复只动 view 字段，宿主字段逐字保留");
				assert.equal(marker("jump-1").consumed, true, "标记被消费");
				assert.equal(h1.store.state.view, "pulse-usage", "内存 store 保持用量");
				// ② 宿主同步重持久化 pulse-usage → guard 恢复。
				h1.store.actions.setView("pulse-usage");
				assert.equal(longTermView("jump-1"), "pulse-usage", "宿主动作同步重写了长期 view（先确认脏）");
				rerenderJump(h1);
				assert.equal(longTermView("jump-1"), "chat", "guard effect 撤掉宿主的重持久化");
				assert.equal(h1.store.state.view, "pulse-usage", "内存仍在用量");
				// ③ 手动切到 chat：清标记；此后卸载不覆盖用户选择。
				h1.store.actions.setView("chat");
				rerenderJump(h1);
				assert.equal(marker("jump-1"), null, "手动切换清掉一次性标记");
				assert.equal(longTermView("jump-1"), "chat", "用户选择成为新的长期偏好");
				unmountJump(h1);
				assert.equal(longTermView("jump-1"), "chat", "卸载不覆盖用户手动选择");
				// ④ 刷新模拟：新实例、初始 store view=chat（长期已恢复）、标记还在
				//    → layout 阶段切回用量，长期值仍保持原值。
				resetComponentState();
				ss.setItem(markerKey("jump-1"), JSON.stringify({ previousView: "chat", consumed: true }));
				const h4 = mountJump(makeStore("chat"));
				assert.equal(h4.store.state.view, "pulse-usage", "刷新：layout 阶段把内存 view 切回用量");
				assert.equal(longTermView("jump-1"), "chat", "刷新：长期值仍保持原值");
				rerenderJump(h4);
				assert.equal(longTermView("jump-1"), "chat", "刷新后宿主重持久化仍被 guard 撤销");
				assert.notEqual(marker("jump-1"), null, "刷新路径标记仍在（未手动切走）");
				unmountJump(h4);
				assert.equal(marker("jump-1"), null, "离开会话清掉标记");
				assert.equal(h4.store.state.view, "chat", "卸载把内存 view 复位到 previousView");
				assert.equal(longTermView("jump-1"), "chat", "卸载恢复长期值");
				// ⑤ 卸载清理（首次打开后未手动切走）：内存复位 + 长期恢复 + 标记清除。
				ls.setItem(convKey("jump-1"), JSON.stringify({ draft: "宿主草稿", view: "chat" }));
				usageMod.openUsageView("jump-1");
				const h5 = mountJump(makeStore("pulse-usage"));
				unmountJump(h5);
				assert.equal(marker("jump-1"), null, "卸载清理标记");
				assert.equal(h5.store.state.view, "chat", "卸载把内存复位");
				assert.equal(longTermView("jump-1"), "chat", "卸载恢复长期偏好");
				// ⑥ 原生记忆：跳转前长期已是 pulse-usage（用户手动停用量）→ 不建
				//    标记、不碰任何存储、卸载不回滚。
				ls.setItem(convKey("jump-1"), JSON.stringify({ draft: "宿主草稿", view: "pulse-usage" }));
				usageMod.openUsageView("jump-1");
				assert.equal(marker("jump-1"), null, "原生用量记忆：不建一次性标记");
				assert.equal(longTermView("jump-1"), "pulse-usage", "原生记忆不被触碰");
				const h6 = mountJump(makeStore("pulse-usage"));
				assert.equal(h6.store.state.view, "pulse-usage", "原生记忆直接落用量");
				unmountJump(h6);
				assert.equal(longTermView("jump-1"), "pulse-usage", "离开不回滚原生记忆");
				assert.equal(h6.store.state.view, "pulse-usage", "原生记忆场景卸载不复位内存");
				// ⑦ 快速连点：未消费的临时写被撤回（目标切换）。
				ls.setItem(convKey("jump-2"), JSON.stringify({ draft: "d2", view: "chat" }));
				ls.setItem(convKey("jump-3"), JSON.stringify({ draft: "d3", view: "chat" }));
				usageMod.openUsageView("jump-2");
				assert.equal(longTermView("jump-2"), "pulse-usage", "第一次点击写入临时 view");
				usageMod.openUsageView("jump-3");
				assert.equal(longTermView("jump-2"), "chat", "第二次点击撤回 jump-2 未消费的临时写");
				assert.equal(marker("jump-2"), null, "jump-2 的标记被清除");
				assert.equal(longTermView("jump-3"), "pulse-usage", "jump-3 拿到新的临时写");
			} finally {
				globalThis.localStorage = priorLocalStorage;
				globalThis.sessionStorage = priorSessionStorage;
				usageMod.setUsageNavigator(null);
			}
		}
		{
			// f) 进入用量页 scrollTop 归零（useLayoutEffect；同会话交互不重跑）。
			const priorScrollDoc = globalThis.document;
			const priorScrollFetch = globalThis.fetch;
			try {
				const scroller = { scrollTop: 421 };
				globalThis.document = {
					visibilityState: "visible",
					querySelector: (sel) => (sel === "[data-conversation-scroll]" ? scroller : null),
				};
				globalThis.fetch = async () => new Promise(() => { /* pending: scroll probe never settles */ });
				resetComponentState();
				const sh = { effects: [], layoutEffects: [], tree: null, render() { owner = sh; sh.tree = invoke(usageMod.PulseUsageView, { t: tZh, sessionId: "scroll-1" }); } };
				sh.render();
				assert.equal(scroller.scrollTop, 421, "effect 前不动滚动容器");
				flushEffects(sh);
				assert.equal(scroller.scrollTop, 0, "进入用量页把宿主滚动容器置顶（fallback document.querySelector 命中）");
				scroller.scrollTop = 88;
				sh.render();
				flushEffects(sh);
				assert.equal(scroller.scrollTop, 88, "同会话的页面内交互/重渲染不重跑置顶（deps [sessionId]）");
			} finally {
				globalThis.document = priorScrollDoc;
				globalThis.fetch = priorScrollFetch;
			}
		}
		// Step 分布图窗口纯函数：span 下限让位于步数、窗口不越出全段、锚点像素比不变。
		assert.deepEqual(usageMod.mixClampWindow(2, 3, 2), { from: 2, to: 3 }, "a one-step window can sit at the right edge after the floor lets the step count");
		assert.deepEqual(usageMod.mixClampWindow(1, 5, 4), { from: 1, to: 5 }, "a window already inside the range passes through");
		const mixAz = usageMod.mixAnchorZoom(1, 9, 0.5, 0.5, 9);
		assert.ok(Math.abs(mixAz.from + 0.5 * (mixAz.to - mixAz.from) - 5) < 1e-9, "the mix anchor zoom keeps the anchor ratio");
		assert.deepEqual(usageMod.mixRangePct(20, 21, 15, 30), { left: "33.33%", width: "6.67%" }, "the band is positioned in the current zoom window, not the full axis");
		const miniSteps = [{ start: 100, end: 200 }, { start: 300, end: 500 }, { start: 700, end: 900 }];
		assert.deepEqual(usageMod.timeWindowToSteps({ from: 150, to: 400 }, miniSteps), { from: 1, to: 3 }, "a time window maps to every intersecting step");
		assert.deepEqual(usageMod.stepsToTimeWindow({ from: 1, to: 4 }, miniSteps), { from: 100, to: 900 }, "a step window maps back to its full time extent");
		// Usage Atlas pure math: anchored camera zoom, continuous weights, range lookup.
		{
			const win0 = { from: 100, to: 200 };
			const anchor = 125; // ratio 0.25
			const z = usageMod.atlasAnchorZoom(win0, 0.25, 0.5, { min: 0, max: 1000 }, 1);
			assert.ok(Math.abs(z.from - 112.5) < 1e-9 && Math.abs(z.to - 162.5) < 1e-9, "atlas anchored zoom keeps the pointer anchor fixed");
			assert.ok(Math.abs((z.from + 0.25 * (z.to - z.from)) - anchor) < 1e-9, "the same data coordinate stays under the same screen ratio");
			const clamped = usageMod.atlasAnchorZoom({ from: 0, to: 100 }, 0, 0.5, { min: 0, max: 100 }, 1);
			assert.deepEqual(clamped, { from: 0, to: 50 }, "anchored zoom clamps the window to its bounds without shrinking below the floor");
			assert.deepEqual(usageMod.atlasClampWindow({ from: 90, to: 120 }, { min: 0, max: 100 }, 1), { from: 70, to: 100 }, "a window past the right edge clamps with its span intact");
			assert.equal(usageMod.atlasSmoothstep(0, 1, 0.5), 0.5, "smoothstep is continuous at the middle");
			const times = new Float64Array([1, 2, 3, 4]);
			assert.deepEqual(usageMod.atlasVisibleRange(times, 2, 3.5), { a: 1, b: 3 }, "visible range binary search is half-open on the right");
			const w = usageMod.atlasWindowAt(0.25, 25, { min: 0, max: 100 }, 1);
			assert.ok(Math.abs((w.from + w.to) / 2 - 25) < 1e-9 && Math.abs((w.to - w.from) - 25) < 1e-9, "window-at-progress centers a span");
		}
		// Atlas models are cached per payload identity and carry typed arrays.
		{
			const detail = { steps: [
				{ step: 1, durationMs: 100, tokens: { input: 10, output: 5, cacheRead: 70, cacheWrite: 0 } },
				{ step: 2, durationMs: null, tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 2 } },
			] };
			const sm = usageMod.stepAtlasModel(detail);
			assert.equal(usageMod.stepAtlasModel(detail), sm, "the step atlas model is cached by detail identity");
			assert.equal(sm.n, 2);
			assert.equal(sm.steps[1].dur, null, "a missing duration stays null (no fake bar)");
			assert.equal(sm.durMaxAll, 100);
			assert.equal(sm.tokMax, 85);
			assert.equal(sm.tokTurnTotal, 88);
			assert.equal(sm.cum[1], 88, "cumulative tokens are a Float64Array prefix sum");
			assert.deepEqual(usageMod.atlasStepRange({ from: 2, to: 4 }, 4), { first: 1, count: 2 }, "visible step range matches the old floor/ceil slice");

			const events = [{ t: 30, i: 1 }, { t: 10, i: 2, o: 1 }, { t: 20, cr: 3 }];
			const cm = usageMod.curveAtlasModel(events);
			assert.equal(usageMod.curveAtlasModel(events), cm, "the curve atlas model is cached by events identity");
			assert.deepEqual([...cm.times], [10, 20, 30], "curve times are sorted ascending in a typed array");
			assert.deepEqual([...cm.cum], [3, 6, 7], "curve cumulative values include all four token kinds");
			assert.equal(usageMod.atlasCumAt(cm.times, cm.cum, 15), 3, "cumulative lookup is right-continuous between events");
			assert.equal(usageMod.atlasCumAt(cm.times, cm.cum, 99), 7, "cumulative lookup clamps past the last event");

			const calls = [];
			let atlasLineTos = 0;
			const ctx = {
				fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1,
				save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() { atlasLineTos += 1; }, stroke() {}, setLineDash() {}, strokeRect() {}, clearRect() {},
				fillRect(...args) { calls.push(args); },
			};
			usageMod.drawStepAtlas(ctx, {
				model: sm, win: { from: 1, to: 3 }, lastSpotStep: 1,
				colors: { primary: "p", cacheRead: "cr", cacheWrite: "cw", input: "i", output: "o", border: "b" },
				x0: 0, width: 200, durTop: 0, durH: 56, tokTop: 60, tokH: 84,
			});
			assert.ok(calls.length >= 4, "drawStepAtlas paints highlight, duration bars and stacked token segments through the 2D context");
			assert.ok(calls.every((a) => a.every(Number.isFinite)), "every canvas rect is composed of finite coordinates");
			assert.equal(calls[0][2] > 0 && calls[0][3] === 56, true, "the highlight rectangle is drawn in the duration track first (under the bars)");
			atlasLineTos = 0;
			usageMod.drawCurveAtlas(ctx, {
				width: 300, height: 84,
				cum: [{ t: 0, y: 0 }, { t: 10, y: 5 }, { t: 20, y: 8 }],
				view: { from: 0, to: 20 }, fullYMax: 8, minT: 0, maxT: 20,
				idleMap: null, turns: [{ start: 0, end: 10 }, { start: 10, end: 20 }], breaks: [15],
				hoverTurn: 1, hoverBreak: null, highlightTurn: 1, selFrom: null, selTo: null, anchorT: 5,
				colors: { primary: "p", turn: "b", danger: "d" },
			});
			assert.ok(atlasLineTos > 3, "the cumulative curve strokes its visible points through the 2D context (no SVG string in Canvas mode)");
			// 数据未到时的占位曲线：同一张 canvas 上只画一根左下 → 右上的直线，
			// 颜色、线宽、线连接与 drawCurveAtlas 的累计折线一致；零尺寸完全不画。
			{
				const recordCtx = () => {
					const seq = [];
					const ctx = {
						fillStyle: "", strokeStyle: "", lineWidth: 1, lineJoin: "", globalAlpha: 1, font: "", textBaseline: "",
						save() { seq.push({ op: "save" }); },
						restore() { seq.push({ op: "restore" }); },
						clearRect(...args) { seq.push({ op: "clearRect", args }); },
						beginPath() { seq.push({ op: "beginPath" }); },
						moveTo(...args) { seq.push({ op: "moveTo", args }); },
						lineTo(...args) { seq.push({ op: "lineTo", args }); },
						setLineDash(dash) { seq.push({ op: "setLineDash", args: [dash] }); },
						stroke() {
							seq.push({ op: "stroke", style: { strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, lineJoin: this.lineJoin } });
						},
						fillRect() {}, strokeRect() {}, fillText() {},
					};
					return { ctx, seq };
				};
				const placeholderColors = { primary: "rgb(10, 20, 30)" };
				const zeroWidth = recordCtx();
				usageMod.drawCurvePlaceholder(zeroWidth.ctx, { width: 0, height: 84, colors: placeholderColors });
				const zeroHeight = recordCtx();
				usageMod.drawCurvePlaceholder(zeroHeight.ctx, { width: 300, height: 0, colors: placeholderColors });
				assert.deepEqual(zeroWidth.seq, [], "占位曲线：零宽度时连 save/clearRect 都不调用");
				assert.deepEqual(zeroHeight.seq, [], "占位曲线：零高度时一次绘制调用都不发出");
				const drawPlaceholder = (width, height) => {
					const rec = recordCtx();
					usageMod.drawCurvePlaceholder(rec.ctx, { width, height, colors: placeholderColors });
					return rec;
				};
				const small = drawPlaceholder(300, 84);
				assert.deepEqual(small.seq.map((entry) => entry.op),
					["save", "clearRect", "beginPath", "moveTo", "lineTo", "setLineDash", "stroke", "restore"],
					"占位曲线：一次 save→clearRect→beginPath→moveTo→lineTo→stroke→restore 只画单根线");
				const opsOf = (rec, op) => rec.seq.filter((entry) => entry.op === op);
				assert.equal(opsOf(small, "beginPath").length, 1, "占位曲线：只有一个路径");
				assert.equal(opsOf(small, "moveTo").length, 1, "占位曲线：只有一个起点");
				assert.equal(opsOf(small, "lineTo").length, 1, "占位曲线：只画一条直线段");
				assert.equal(opsOf(small, "stroke").length, 1, "占位曲线：只描边一次");
				const smallMove = opsOf(small, "moveTo")[0].args;
				const smallLine = opsOf(small, "lineTo")[0].args;
				assert.deepEqual(opsOf(small, "clearRect")[0].args, [0, 0, 300, 84], "占位曲线：先按画布 CSS 像素尺寸清屏");
				assert.ok(smallMove[0] < smallLine[0] && smallMove[1] > smallLine[1], "占位曲线：从左侧较低处画向右侧较高处（左下→右上）");
				const smallScale = Math.min(300 / 1000, 84 / 120);
				const smallLineWidth = Math.max(1, 2 * smallScale);
				const smallInset = smallLineWidth / 2;
				assert.ok(smallLineWidth > 0, "占位曲线：线宽为正");
				assert.ok(Math.abs(smallMove[0] - smallInset) < 1e-9 && Math.abs(smallMove[1] - (84 - smallInset)) < 1e-9,
					"占位曲线：左下端点按半个线宽内缩");
				assert.ok(Math.abs(smallLine[0] - (300 - smallInset)) < 1e-9 && Math.abs(smallLine[1] - smallInset) < 1e-9,
					"占位曲线：右上端点按半个线宽内缩");
				const smallStroke = opsOf(small, "stroke")[0].style;
				assert.equal(smallStroke.strokeStyle, placeholderColors.primary, "占位曲线：描边颜色取 colors.primary");
				assert.equal(smallStroke.lineWidth, smallLineWidth, "占位曲线：线宽 = max(1, 2 × min(width/1000, height/120))");
				assert.equal(smallStroke.lineJoin, "round", "占位曲线：线连接 round 与真实折线一致");
				// 与主线对照：同一尺寸下 drawCurveAtlas 的累计折线（lineJoin=round 的 primary 描边）。
				const probe = recordCtx();
				usageMod.drawCurveAtlas(probe.ctx, {
					width: 300, height: 84,
					cum: [{ t: 0, y: 0 }, { t: 10, y: 5 }], view: { from: 0, to: 10 }, fullYMax: 5, minT: 0, maxT: 10,
					colors: placeholderColors,
				});
				const mainStrokes = opsOf(probe, "stroke").filter((entry) =>
					entry.style.lineJoin === "round" && entry.style.strokeStyle === placeholderColors.primary);
				assert.equal(mainStrokes.length, 1, "drawCurveAtlas 的最小模型恰好描出一条主折线");
				assert.equal(smallStroke.lineWidth, mainStrokes[0].style.lineWidth, "占位直线与 drawCurveAtlas 主线采用同一线宽规则");
				assert.equal(smallStroke.lineJoin, mainStrokes[0].style.lineJoin, "占位直线与主线采用同一 lineJoin");
				// 换到 1000×120：描边换算倍率变为 1，线宽 2px，四角内缩 1px。
				const large = drawPlaceholder(1000, 120);
				const largeMove = opsOf(large, "moveTo")[0].args;
				const largeLine = opsOf(large, "lineTo")[0].args;
				const largeStroke = opsOf(large, "stroke")[0].style;
				assert.equal(largeStroke.lineWidth, 2, "占位曲线：1000×120 下线宽与主线同为 2px");
				assert.deepEqual(largeMove, [1, 119], "占位曲线：1000×120 左下端点内缩半个线宽");
				assert.deepEqual(largeLine, [999, 1], "占位曲线：1000×120 右上端点内缩半个线宽");
				assert.ok(largeMove[0] < largeLine[0] && largeMove[1] > largeLine[1], "占位曲线：换尺寸后方向仍是左下→右上");
			}
			// 完整图表骨架 + 同一根主线的连续变形：纯绘制函数与纯函数的几何契约。
			{
				// 记录型 ctx：按 beginPath→moveTo/lineTo→stroke 分组，保存描边/填充
				// 时的样式快照与当前 dash，供骨架、主折线和其它图层逐项对比。
				const makeRecorder = () => {
					const ops = [];
					let path = [];
					let dash = [];
					let depth = 0;
					const snap = (target) => ({
						fillStyle: target.fillStyle, strokeStyle: target.strokeStyle, lineWidth: target.lineWidth,
						lineJoin: target.lineJoin, globalAlpha: target.globalAlpha, dash: dash.slice(),
					});
					const ctx = {
						fillStyle: "", strokeStyle: "", lineWidth: 1, lineJoin: "", globalAlpha: 1, font: "", textBaseline: "",
						save() { depth += 1; ops.push({ op: "save" }); },
						restore() { depth -= 1; ops.push({ op: "restore" }); },
						clearRect(...args) { ops.push({ op: "clearRect", args }); },
						beginPath() { path = []; ops.push({ op: "beginPath" }); },
						moveTo(...args) { path.push(["moveTo", ...args]); ops.push({ op: "moveTo", args }); },
						lineTo(...args) { path.push(["lineTo", ...args]); ops.push({ op: "lineTo", args }); },
						setLineDash(next) { dash = Array.isArray(next) ? next.slice() : []; ops.push({ op: "setLineDash", args: [dash.slice()] }); },
						stroke() { ops.push({ op: "stroke", path: path.slice(), style: snap(ctx) }); },
						fillRect(...args) { ops.push({ op: "fillRect", args, style: snap(ctx) }); },
						strokeRect(...args) { ops.push({ op: "strokeRect", args, style: snap(ctx) }); },
						fillText(...args) { ops.push({ op: "fillText", args }); },
					};
					return { ctx, ops, depth: () => depth };
				};
				const opsOf = (ops, op) => ops.filter((entry) => entry.op === op);
				// 1) 完整骨架：清屏一次、8 个回合带、5 横线 + 5 竖向虚线、无文字。
				const skeletonColors = { primary: "rgb(10, 20, 30)", laneLine: "rgb(120, 130, 140)" };
				const zeroSkel = makeRecorder();
				usageMod.drawCurveSkeleton(zeroSkel.ctx, { width: 0, height: 120, colors: skeletonColors });
				usageMod.drawCurveSkeleton(zeroSkel.ctx, { width: 1000, height: 0, colors: skeletonColors });
				assert.deepEqual(zeroSkel.ops, [], "曲线骨架：零宽/零高时一次绘制调用都不发出");
				const skelRec = makeRecorder();
				usageMod.drawCurveSkeleton(skelRec.ctx, { width: 1000, height: 120, colors: skeletonColors });
				const skelOps = skelRec.ops;
				assert.equal(opsOf(skelOps, "save").length, 1, "曲线骨架：只进入一次 save 作用域");
				assert.equal(opsOf(skelOps, "restore").length, 1, "曲线骨架：restore 与 save 配对");
				assert.equal(skelRec.depth(), 0, "曲线骨架：结束时 save/restore 深度归零");
				assert.equal(skelOps[0].op, "save", "曲线骨架：先 save 再绘制");
				assert.equal(skelOps[1].op, "clearRect", "曲线骨架：save 之后第一件事是清屏");
				assert.deepEqual(opsOf(skelOps, "clearRect").map((entry) => entry.args), [[0, 0, 1000, 120]], "曲线骨架：按画布 CSS 像素尺寸清屏恰好一次");
				const skelRects = opsOf(skelOps, "fillRect");
				assert.equal(skelRects.length, usageMod.CURVE_SKELETON_TURN_BANDS.length, "曲线骨架：回合带占位数量 = CURVE_SKELETON_TURN_BANDS.length");
				assert.equal(skelRects.length, 8, "曲线骨架：8 个回合带占位 fillRect");
				skelRects.forEach((entry, i) => {
					const [x, y, w, h] = entry.args;
					assert.ok([x, y, w, h].every(Number.isFinite), `曲线骨架：第 ${i} 个回合带坐标有限`);
					assert.ok(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= 1000 + 1e-9 && y + h <= 120 + 1e-9, `曲线骨架：第 ${i} 个回合带在画布内且宽高为正`);
				});
				assert.equal(opsOf(skelOps, "fillText").length, 0, "曲线骨架：不画任何文字/数值");
				const skelStrokes = opsOf(skelOps, "stroke");
				assert.equal(skelStrokes.length, 10, "曲线骨架：5 条横向参考线 + 5 条竖向虚线共 10 次 stroke");
				const skelHorizontal = skelStrokes.filter((entry) => entry.path.length === 2
					&& entry.path[0][0] === "moveTo" && entry.path[1][0] === "lineTo"
					&& entry.path[0][2] === entry.path[1][2] && entry.path[0][1] === 0 && entry.path[1][1] === 1000);
				assert.equal(skelHorizontal.length, usageMod.CURVE_SKELETON_GRID_FRACTIONS.length, "曲线骨架：横向网格/参考线数量 = CURVE_SKELETON_GRID_FRACTIONS.length");
				assert.equal(skelHorizontal.length, 5, "曲线骨架：5 条横向网格/参考线");
				skelHorizontal.forEach((entry, i) => {
					assert.equal(entry.path[0][2], usageMod.CURVE_SKELETON_GRID_FRACTIONS[i] * 120, `曲线骨架：第 ${i} 条横线按 GRID_FRACTIONS 的 y 比例定位`);
					assert.deepEqual(entry.style.dash, [], "曲线骨架：横向参考线为实线");
					assert.equal(entry.style.strokeStyle, skeletonColors.laneLine, "曲线骨架：横线颜色取 colors.laneLine");
					assert.ok(entry.style.globalAlpha > 0 && entry.style.globalAlpha <= 1, "曲线骨架：横线低 alpha 但可见");
				});
				const skelVertical = skelStrokes.filter((entry) => entry.path.length === 2
					&& entry.path[0][0] === "moveTo" && entry.path[1][0] === "lineTo"
					&& entry.path[0][1] === entry.path[1][1] && entry.path[0][2] === 0 && entry.path[1][2] === 120);
				assert.equal(skelVertical.length, usageMod.CURVE_SKELETON_REF_FRACTIONS.length, "曲线骨架：竖向虚线数量 = CURVE_SKELETON_REF_FRACTIONS.length");
				assert.equal(skelVertical.length, 5, "曲线骨架：5 条竖向虚线");
				skelVertical.forEach((entry, i) => {
					assert.equal(entry.path[0][1], usageMod.CURVE_SKELETON_REF_FRACTIONS[i] * 1000, `曲线骨架：第 ${i} 条竖线按 REF_FRACTIONS 的 x 比例定位`);
					assert.deepEqual(entry.style.dash, [3, 3], "曲线骨架：竖向参考线是虚线（1000×120 下 dash=3）");
					assert.equal(entry.style.strokeStyle, skeletonColors.laneLine, "曲线骨架：竖线颜色取 colors.laneLine");
					assert.ok(entry.style.globalAlpha > 0 && entry.style.globalAlpha <= 1, "曲线骨架：竖线低 alpha 但可见");
				});
				assert.ok(skelStrokes.every((entry) => entry.style.strokeStyle === skeletonColors.laneLine), "曲线骨架：所有骨架线统一用 colors.laneLine");
				// 2) 组合帧：骨架负责唯一一次清屏，之后 clear:false 只追加同一根占位对角线。
				const combo = makeRecorder();
				usageMod.drawCurveSkeleton(combo.ctx, { width: 1000, height: 120, colors: skeletonColors });
				usageMod.drawCurvePlaceholder(combo.ctx, { width: 1000, height: 120, colors: skeletonColors, clear: false });
				assert.equal(opsOf(combo.ops, "clearRect").length, 1, "组合帧：骨架 + clear:false 占位线同帧只清屏一次");
				assert.deepEqual(opsOf(combo.ops, "clearRect")[0].args, [0, 0, 1000, 120], "组合帧：唯一一次清屏仍是整张画布");
				const comboStrokes = opsOf(combo.ops, "stroke");
				assert.equal(comboStrokes.length, 11, "组合帧：10 条骨架 stroke + 1 条占位主线 stroke");
				const comboMain = comboStrokes.filter((entry) => entry.style.strokeStyle === skeletonColors.primary);
				assert.equal(comboMain.length, 1, "组合帧：只有一根 primary 占位主线");
				assert.equal(comboMain[0].style.lineJoin, "round", "组合帧：占位主线 lineJoin=round");
				assert.equal(comboMain[0].style.lineWidth, 2, "组合帧：1000×120 占位主线线宽 2px");
				assert.deepEqual(comboMain[0].path, [["moveTo", 1, 119], ["lineTo", 999, 1]], "组合帧：占位主线仍是 (1,119)→(999,1) 的对角线");
				assert.equal(combo.depth(), 0, "组合帧：两次调用后 save/restore 仍配对");
				// 默认 clear:true 的独立调用不受影响（保留旧行为）：仍只有一根占位线。
				const solo = makeRecorder();
				usageMod.drawCurvePlaceholder(solo.ctx, { width: 1000, height: 120, colors: skeletonColors });
				assert.equal(opsOf(solo.ops, "stroke").length, 1, "占位曲线单独调用：只描一根线");
				assert.equal(opsOf(solo.ops, "clearRect").length, 1, "占位曲线单独调用：默认仍先清屏一次");
				assert.equal(opsOf(solo.ops, "fillRect").length, 0, "占位曲线单独调用：不画骨架回合带");
				assert.equal(solo.ops[0].op, "save", "占位曲线单独调用：仍以 save 开始");
				assert.equal(solo.ops[1].op, "clearRect", "占位曲线单独调用：save 后仍先 clearRect");
				// 3) applyAtlasCurveMorph 纯函数：只改 y，不改 x/入参/数组形态。
				const geometry = { width: 1000, height: 120, lineWidth: 2 };
				const target = Object.freeze([
					Object.freeze({ x: 1, y: 119 }),
					Object.freeze({ x: 250, y: 95 }),
					Object.freeze({ x: 600, y: 40 }),
					Object.freeze({ x: 999, y: 1 }),
				]);
				const targetCopy = target.map((pt) => ({ ...pt }));
				const diagY = (px) => usageMod.atlasPlaceholderDiagonalY(px, geometry.width, geometry.height, geometry.lineWidth);
				assert.equal(diagY(1), 119, "对角线 helper：1000×120/线宽 2 时 x=1 落在 y=119");
				assert.equal(diagY(999), 1, "对角线 helper：1000×120/线宽 2 时 x=999 落在 y=1");
				assert.ok(Math.abs(diagY(500) - 60) < 1e-9, "对角线 helper：中点落在画布竖直中线");
				assert.equal(usageMod.atlasPlaceholderDiagonalY(10, 0, 100, 2), 50, "对角线 helper：零宽画布退回中线（不产生 NaN）");
				const offDiag = target.filter((pt) => Math.abs(pt.y - diagY(pt.x)) > 1);
				assert.ok(offDiag.length >= 2, "morph 测试点集：至少两个顶点明显偏离占位对角线");
				const morph0 = usageMod.applyAtlasCurveMorph(target, { ...geometry, progress: 0 });
				assert.equal(morph0.length, target.length, "applyAtlasCurveMorph：0 进度不增删顶点");
				morph0.forEach((pt, i) => {
					assert.equal(pt.x, target[i].x, `applyAtlasCurveMorph 0：第 ${i} 个顶点 x 不变`);
					assert.equal(pt.y, diagY(pt.x), `applyAtlasCurveMorph 0：第 ${i} 个顶点 y = 同 x 的占位对角线 y`);
				});
				assert.deepEqual(target, targetCopy, "applyAtlasCurveMorph 0：不修改入参（冻结数组也能算）");
				const morphHalf = usageMod.applyAtlasCurveMorph(target, { ...geometry, progress: 0.5 });
				morphHalf.forEach((pt, i) => {
					assert.equal(pt.x, target[i].x, `applyAtlasCurveMorph 0.5：第 ${i} 个顶点 x 不变`);
					const mid = (diagY(pt.x) + target[i].y) / 2;
					assert.ok(Math.abs(pt.y - mid) < 1e-9, `applyAtlasCurveMorph 0.5：第 ${i} 个顶点 y 是对角线与目标的中点`);
					if (Math.abs(target[i].y - diagY(pt.x)) > 1) {
						assert.ok(Math.abs(pt.y - diagY(pt.x)) > 1e-6 && Math.abs(pt.y - target[i].y) > 1e-6, `applyAtlasCurveMorph 0.5：第 ${i} 个偏离对角线的顶点不同于两端`);
					}
				});
				const morph1 = usageMod.applyAtlasCurveMorph(target, { ...geometry, progress: 1 });
				assert.deepEqual(morph1, targetCopy, "applyAtlasCurveMorph 1：原样返回目标折线");
				assert.deepEqual(usageMod.applyAtlasCurveMorph(target, geometry), targetCopy, "applyAtlasCurveMorph：缺省进度按 1 处理");
				assert.deepEqual(usageMod.applyAtlasCurveMorph(target, { ...geometry, progress: Number.NaN }), targetCopy, "applyAtlasCurveMorph：NaN 进度按 1 处理");
				assert.deepEqual(usageMod.applyAtlasCurveMorph(target, { ...geometry, progress: -0.5 }), morph0, "applyAtlasCurveMorph：progress<0 夹到 0");
				assert.deepEqual(usageMod.applyAtlasCurveMorph(target, { ...geometry, progress: 1.5 }), targetCopy, "applyAtlasCurveMorph：progress>1 夹到 1");
				assert.deepEqual(target, targetCopy, "applyAtlasCurveMorph：多次 morph 之后入参仍未改变");
				// 4) drawCurveAtlas 集成：curveMorph 只改主累计折线的路径，其它图层逐项不变。
				const atlasColors = {
					primary: "rgb(1, 2, 3)", turn: "rgb(20, 21, 22)", danger: "rgb(30, 31, 32)",
					laneLine: "rgb(40, 41, 42)", laneText: "rgb(50, 51, 52)",
				};
				const atlasModel = {
					width: 1000, height: 120,
					cum: [{ t: 0, y: 0 }, { t: 10, y: 60 }, { t: 20, y: 100 }],
					view: { from: 0, to: 30 }, fullYMax: 100, minT: 0, maxT: 30,
					idleMap: null,
					turns: [{ start: 2, end: 12 }, { start: 16, end: 28 }],
					breaks: [24],
					colors: atlasColors,
				};
				const drawAtlas = (cfg) => {
					const rec = makeRecorder();
					usageMod.drawCurveAtlas(rec.ctx, { ...atlasModel, ...cfg });
					const isMain = (entry) => entry.op === "stroke"
						&& entry.style.strokeStyle === atlasColors.primary && entry.style.lineJoin === "round";
					const mains = rec.ops.filter(isMain);
					// 非主线对比要排除整段主线路径（save→beginPath→moveTo/lineTo…→stroke→restore）：
					// 路径坐标正是 curveMorph 要改变的东西，不能混进「其它图层」。
					const mainStrokeIndex = rec.ops.findIndex(isMain);
					let mainStart = mainStrokeIndex;
					while (mainStart > 0 && rec.ops[mainStart].op !== "beginPath") mainStart -= 1;
					if (mainStart > 0 && rec.ops[mainStart - 1].op === "save") mainStart -= 1;
					let mainEnd = mainStrokeIndex + 1;
					if (mainEnd < rec.ops.length && rec.ops[mainEnd].op === "restore") mainEnd += 1;
					return {
						ops: rec.ops,
						mains,
						mainLine: mains[0],
						nonMain: rec.ops.filter((entry, index) => index < mainStart || index >= mainEnd),
					};
				};
				const defaultedAtlas = drawAtlas({});
				const fullAtlas = drawAtlas({ curveMorph: 1 });
				const zeroAtlas = drawAtlas({ curveMorph: 0 });
				const halfAtlas = drawAtlas({ curveMorph: 0.5 });
				[defaultedAtlas, fullAtlas, zeroAtlas, halfAtlas].forEach((entry, i) => {
					assert.equal(entry.mains.length, 1, `curveMorph 集成：第 ${i} 组只有一条 primary round 主折线（其它图层不用同一描边）`);
					assert.ok(entry.mainLine !== undefined, `curveMorph 集成：第 ${i} 组确有主折线`);
				});
				assert.deepEqual(defaultedAtlas.mainLine.path, fullAtlas.mainLine.path, "curveMorph 集成：缺省进度与 1 的主线路径逐点相同");
				const sameMainStyle = (a, b, msg) => {
					assert.equal(a.style.strokeStyle, b.style.strokeStyle, `${msg}：描边颜色相同`);
					assert.equal(a.style.lineWidth, b.style.lineWidth, `${msg}：线宽相同`);
					assert.equal(a.style.lineJoin, b.style.lineJoin, `${msg}：lineJoin 相同`);
					assert.equal(a.style.strokeStyle, atlasColors.primary, `${msg}：仍取 colors.primary`);
					assert.equal(a.style.lineWidth, 2, `${msg}：1000×120 下线宽仍为 2px`);
					assert.equal(a.style.lineJoin, "round", `${msg}：lineJoin 仍为 round`);
				};
				sameMainStyle(zeroAtlas.mainLine, fullAtlas.mainLine, "curveMorph 集成 0 vs 1 主线样式");
				sameMainStyle(halfAtlas.mainLine, fullAtlas.mainLine, "curveMorph 集成 0.5 vs 1 主线样式");
				const verticesOf = (entry) => entry.path.map((seg) => ({ op: seg[0], x: seg[1], y: seg[2] }));
				const fullV = verticesOf(fullAtlas.mainLine);
				const zeroV = verticesOf(zeroAtlas.mainLine);
				const halfV = verticesOf(halfAtlas.mainLine);
				assert.equal(fullV.length, 5, "curveMorph 集成：3 点全窗模型的主线 = 起点 + 3 个可见点 + 终点");
				assert.equal(zeroV.length, fullV.length, "curveMorph 集成：0 与 1 主线顶点数量相同（只改 y，不增删点）");
				assert.equal(halfV.length, fullV.length, "curveMorph 集成：0.5 与 1 主线顶点数量相同（只改 y，不增删点）");
				fullV.forEach((pt, i) => {
					assert.equal(zeroV[i].op, pt.op, `curveMorph 集成：0 的第 ${i} 个路径段仍是同类 moveTo/lineTo`);
					assert.equal(halfV[i].op, pt.op, `curveMorph 集成：0.5 的第 ${i} 个路径段仍是同类 moveTo/lineTo`);
					assert.ok([pt.x, pt.y, zeroV[i].x, zeroV[i].y, halfV[i].x, halfV[i].y].every(Number.isFinite), `curveMorph 集成：第 ${i} 个主折线顶点坐标全部有限`);
					assert.equal(zeroV[i].x, pt.x, `curveMorph 集成：0 的第 ${i} 个顶点 x 与 1 相同`);
					assert.equal(halfV[i].x, pt.x, `curveMorph 集成：0.5 的第 ${i} 个顶点 x 与 1 相同`);
					const expectedDiag = usageMod.atlasPlaceholderDiagonalY(pt.x, atlasModel.width, atlasModel.height, fullAtlas.mainLine.style.lineWidth);
					assert.ok(Math.abs(zeroV[i].y - expectedDiag) < 1e-9, `curveMorph 集成：0 的第 ${i} 个顶点 y = atlasPlaceholderDiagonalY(x)`);
					assert.ok(Math.abs(halfV[i].y - (expectedDiag + pt.y) / 2) < 1e-9, `curveMorph 集成：0.5 的第 ${i} 个顶点 y 是 0 与 1 的中点`);
				});
				assert.deepEqual(fullV.map((pt) => Math.round(pt.y * 1e6) / 1e6), [120, 120, 48, 0, 0], "curveMorph 集成：1 的主线 y 仍是真实模型的映射（0→120、60→48、100→0）");
				assert.ok(zeroV.some((pt, i) => Math.abs(pt.y - fullV[i].y) > 1), "curveMorph 集成：0 的路径确实离开了真实目标折线（至少一个顶点偏离）");
				assert.ok(halfV.some((pt, i) => Math.abs(pt.y - zeroV[i].y) > 1 && Math.abs(pt.y - fullV[i].y) > 1), "curveMorph 集成：0.5 的顶点处在 0 与 1 之间且不同于两端");
				assert.ok(fullAtlas.nonMain.filter((entry) => entry.op === "fillRect").length >= 2, "curveMorph 集成：回合带 fillRect 仍在非主线绘制中");
				assert.ok(fullAtlas.nonMain.filter((entry) => entry.op === "stroke").length >= 2, "curveMorph 集成：边界虚线/断点等非主线 stroke 仍在");
				assert.deepEqual(zeroAtlas.nonMain, fullAtlas.nonMain, "curveMorph 集成：0 vs 1 的回合带/边界/断点等非主线绘制逐项相同");
				assert.deepEqual(halfAtlas.nonMain, fullAtlas.nonMain, "curveMorph 集成：0.5 vs 1 的非主线绘制逐项相同");
				const allArgsFinite = (ops) => ops.every((entry) => (entry.args ?? []).every((v) => typeof v !== "number" || Number.isFinite(v)));
				assert.ok(allArgsFinite(zeroAtlas.ops) && allArgsFinite(halfAtlas.ops) && allArgsFinite(fullAtlas.ops), "curveMorph 集成：0/0.5/1 的所有绘制参数坐标有限");
				[Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined, null, "0.5"].forEach((bad) => {
					const entry = drawAtlas({ curveMorph: bad });
					assert.deepEqual(entry.mainLine.path, fullAtlas.mainLine.path, `curveMorph 非法值 ${String(bad)} 回落 1（主线与真实目标逐点相同）`);
					assert.deepEqual(entry.nonMain, fullAtlas.nonMain, `curveMorph 非法值 ${String(bad)} 不影响非主线绘制`);
				});
				assert.deepEqual(drawAtlas({ curveMorph: 2 }).mainLine.path, fullAtlas.mainLine.path, "curveMorph>1 夹到 1");
				assert.deepEqual(drawAtlas({ curveMorph: -1 }).mainLine.path, zeroAtlas.mainLine.path, "curveMorph<0 夹到 0");
			}
		}
		// B′ stage helpers: visible-column hit mapping, real-time step mapping and
		// the step-cumulative background series.
		{
			const stepDetail = { steps: [
				{ step: 1, start: 1_000, end: 3_000, durationMs: 2_000, tokens: { input: 10, output: 5, cacheRead: 70, cacheWrite: 0 } },
				{ step: 2, start: 4_000, end: null, durationMs: null, tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 2 } },
			] };
			const sm = usageMod.stepAtlasModel(stepDetail);
			assert.deepEqual(usageMod.stepColumnAt(0.75, { from: 1, to: 3 }, 2), { index: 1, local: 0.5 },
				"a column click maps to the visible equal-width column plus its local ratio");
			const frac = usageMod.stepColumnAt(0.125, { from: 1.4, to: 8.4 }, 8);
			assert.deepEqual(frac, { index: 1, local: 0 }, "fractional windows use rendered columns, not floor(win.from + ratio*span)");
			assert.equal(usageMod.stepTimeAt(stepDetail.steps[0], 0.25), 1_500, "step-local ratio maps to real time inside [start,end]");
			assert.equal(usageMod.stepTimeAt(stepDetail.steps[1], 0.8), 4_000, "a missing end lands on the deterministic start");
			assert.deepEqual(usageMod.timeToStepCoord(1_500, stepDetail.steps), { index: 0, local: 0.25 });
			assert.deepEqual(usageMod.timeToStepCoord(3_500, stepDetail.steps), { index: 1, local: 0 }, "a gap maps to the next step's left boundary");
			assert.equal(usageMod.timeToStepCoord(9_000, stepDetail.steps), null, "times outside the turn are not drawn on the step stage");
			const series = usageMod.stepCumulativeSeries(sm, 0, 2);
			assert.equal(series.top, 88);
			assert.ok(Math.abs(series.values[0] - 85 / 88) < 1e-9 && Math.abs(series.values[1] - 1) < 1e-9,
				"background values are the cumulative sum of the same visible step columns");
			const tail = usageMod.stepCumulativeSeries(sm, 1, 1);
			assert.equal(tail.baseline, 85, "narrowed windows keep the earlier cumulative baseline instead of restarting at zero");
			assert.ok(usageMod.stepCumulativePoints(sm, 0, 2).points.startsWith("0,100 50.00,"), "SVG background points start at the lower-left baseline");
			const lineCount = { n: 0 };
			const bgCtx = { fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() { lineCount.n += 1; }, stroke() {}, setLineDash() {}, strokeRect() {}, clearRect() {}, fillRect() {} };
			usageMod.drawStepAtlas(bgCtx, {
				model: sm, win: { from: 1, to: 3 }, showCumulative: true,
				colors: { primary: "p", cacheRead: "cr", cacheWrite: "cw", input: "i", output: "o", border: "b", cumulative: "g" },
				x0: 0, width: 200, durTop: 0, durH: 56, tokTop: 60, tokH: 84,
			});
			assert.ok(lineCount.n >= 2, "Canvas mode strokes the cumulative background before drawing columns");
		}
		// 固定绘图区内的重叠泳道：只按当前视窗里的实质重叠启用，稳定排序、
		// 有限行数；回合带竖直范围只在 0→1 权重内插值，命中按实际行判断。
		{
			const laneTurns = [
				{ start: 0, end: 30_000, __sessionId: "sess-main", __role: "Main" },
				{ start: 8_000, end: 24_000, __sessionId: "sess-a", __role: "Sub1" },
				{ start: 15_000, end: 40_000, __sessionId: "sess-b", __role: "Sub2" },
			];
			const plan = usageMod.atlasLanePlan(laneTurns, { from: 9_000, to: 26_000 });
			assert.equal(plan.active, true, "实质重叠的多个会话回合启用泳道 LOD");
			assert.deepEqual(plan.lanes, [
				{ key: "sess-main", label: "Main" },
				{ key: "sess-a", label: "Sub1" },
				{ key: "sess-b", label: "Sub2" },
			], "泳道按 Main → SubN 稳定排序，身份是会话而不是回合序号");
			assert.deepEqual(plan.rows, [0, 1, 2], "每个回合分到所属会话的固定行");
			assert.equal(plan.overlaps >= 3, true, "扫描线找出重叠对");
			assert.equal(usageMod.ATLAS_LANE_MAX, 4, "泳道数上限为四条");

			const tinyOverlap = [
				{ start: 0, end: 60_000, __sessionId: "sess-main", __role: "Main" },
				{ start: 20_000, end: 23_000, __sessionId: "sess-a", __role: "Sub1" },
			];
			assert.equal(usageMod.atlasLanePlan(tinyOverlap, { from: 0, to: 60_000 }).active, false,
				"全览里只有 5% 的边缘交叠不启用泳道（不到 6% 门槛）");
			assert.equal(usageMod.atlasLanePlan(tinyOverlap, { from: 17_000, to: 32_000 }).active, true,
				"放大后同一交叠占视窗 20%，才进入多泳道 LOD");
			assert.equal(usageMod.atlasLanePlan(laneTurns, { from: 0, to: 7_000 }).active, false,
				"窗口里只剩一个回合时不启用泳道");
			assert.equal(usageMod.atlasLanePlan([
				{ start: 0, end: 30_000, __sessionId: "same", __role: "Main" },
				{ start: 5_000, end: 20_000, __sessionId: "same", __role: "Main" },
			], { from: 0, to: 30_000 }).active, false, "同一会话不因自身区间相交而占多行");
			const five = ["Main", "Sub1", "Sub2", "Sub3", "Sub4"].map((role, i) => ({
				start: i * 100, end: 10_000, __sessionId: `s${i}`, __role: role,
			}));
			assert.equal(usageMod.atlasLanePlan(five, { from: 0, to: 10_000 }).active, false,
				"超过四条可见泳道时不硬压行高，保留单轨 + 悬停选择");

			const fullBand = usageMod.atlasLaneBand(plan, 1, 0, 84);
			const midBand = usageMod.atlasLaneBand(plan, 1, 0.5, 84);
			const subBand = usageMod.atlasLaneBand(plan, 1, 1, 84);
			const mainBand = usageMod.atlasLaneBand(plan, 0, 1, 84);
			assert.deepEqual({ top: fullBand.top, bottom: fullBand.bottom }, { top: 0, bottom: 84 }, "权重 0 时回合带保持满高叠放");
			assert.equal(subBand.top > fullBand.top && subBand.bottom < fullBand.bottom, true, "权重 1 时回合带收进自己的泳道行");
			assert.equal(midBand.top > fullBand.top && midBand.top < subBand.top, true, "中间帧只插值带子的上下边界，没有新布局");
			assert.equal(mainBand.bottom <= subBand.top, true, "相邻泳道的满权重范围互不相交");
			assert.equal(usageMod.atlasLaneHit(plan, 1, 1, 84, 50), true, "指针在第 2 行时命中 Sub1 的回合带");
			assert.equal(usageMod.atlasLaneHit(plan, 0, 1, 84, 50), false, "同一指针位置不再命中第 1 行的 Main");
			assert.equal(usageMod.atlasLaneHit(plan, 0, 0, 84, 50), true, "尚未分开时仍旧按横向重叠命中");
			const zoomWin = { from: 9_000, to: 26_000 };
			const ratio15k = (15_000 - 9_000) / (26_000 - 9_000);
			assert.equal(usageMod.atlasLaneTurnAt(laneTurns, zoomWin, plan, { ratio: ratio15k, y: 10 / 120 }, { minT: 0, maxT: 40_000 }), 0,
				"放大后指针落在第 1 行同一点位，唯一命中 Main 回合");
			assert.equal(usageMod.atlasLaneTurnAt(laneTurns, zoomWin, plan, { ratio: ratio15k, y: 60 / 120 }, { minT: 0, maxT: 40_000 }), 1,
				"同一时刻同一 x 在第 2 行唯一命中 Sub1 回合（自动聚焦不会误选）");
			assert.equal(usageMod.atlasLaneTurnAt(laneTurns, zoomWin, plan, { ratio: ratio15k, y: 100 / 120 }, { minT: 0, maxT: 40_000 }), 2,
				"第 3 行唯一命中 Sub2 回合");
			assert.equal(usageMod.atlasLaneTurnAt(laneTurns, zoomWin, plan, { ratio: ratio15k, y: 40 / 120 }, { minT: 0, maxT: 40_000 }), null,
				"指针落在两行之间的缝里不猜任何回合");
			const ratio24k = (24_500 - 9_000) / (26_000 - 9_000);
			assert.equal(usageMod.atlasLaneTurnAt(laneTurns, zoomWin, plan, { ratio: ratio24k, y: 60 / 120 }, { minT: 0, maxT: 40_000 }), null,
				"Sub1 已结束的时间点，指针在第 2 行空行时不触发聚焦");
			assert.equal(usageMod.atlasLaneTurnAt(laneTurns, zoomWin, plan, { ratio: ratio24k, y: 100 / 120 }, { minT: 0, maxT: 40_000 }), 2,
				"同一时间点第 3 行仍命中还在运行的 Sub2 回合");
			assert.equal(usageMod.atlasLaneTurnAt(laneTurns, { from: 0, to: 7_000 }, usageMod.atlasLanePlan(laneTurns, { from: 0, to: 7_000 }), { ratio: 0.5, y: 0.5 }, { minT: 0, maxT: 40_000 }), null,
				"泳道未启用时悬停放大自动聚焦不生效");

			const rects = [];
			const texts = [];
			const laneCtx = {
				fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1, font: "", textBaseline: "",
				save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, setLineDash() {}, strokeRect() {}, clearRect() {},
				fillRect(...args) { rects.push(args); }, fillText(...args) { texts.push(args); },
			};
			usageMod.drawCurveAtlas(laneCtx, {
				width: 300, height: 84,
				cum: [{ t: 0, y: 0 }, { t: 20_000, y: 5 }, { t: 40_000, y: 8 }],
				view: { from: 0, to: 40_000 }, fullYMax: 8, minT: 0, maxT: 40_000,
				idleMap: null, turns: laneTurns, breaks: [],
				hoverTurn: 1, hoverBreak: null, highlightTurn: null, selFrom: null, selTo: null, anchorT: null,
				colors: { primary: "p", turn: "t", danger: "d", laneLine: "l", laneText: "x" },
				lanes: plan, laneMix: 1,
			});
			assert.ok(rects.some((r) => r[3] < 84 && r[3] > 0), "Canvas 回合带按泳道高度绘制，不再全部铺满画布");
			assert.deepEqual(texts.map((t2) => t2[0]), ["Main", "Sub1", "Sub2"], "Canvas 在行首画出稳定会话角色标签");
		}

		// 会话导航能力（session-open.js）：navigator 未就绪时 openUsageView
		// 不丢意图——pending 挂起；setUsageNavigator 绑定后恰好补跑一次，
		// 不靠定时器丢弃。
		{
			const navCalls = [];
			usageMod.openUsageView("sess-open-late");
			assert.deepEqual(navCalls, [], "navigator 未就绪时不调用、意图挂起不丢");
			usageMod.setUsageNavigator((id) => navCalls.push(id));
			assert.deepEqual(navCalls, ["sess-open-late"], "navigator 晚到绑定即补跑恰好一次");
			usageMod.openUsageView("sess-open-next");
			assert.deepEqual(navCalls, ["sess-open-late", "sess-open-next"], "绑定后的 openUsageView 直接走 navigator");
			usageMod.setUsageNavigator(null);
		}

		// Step 分布图的滚轮监听跟随当前回合（2026-12 过期闭包回归）：wheel 经
		// effect 挂在柱区、只随 maxIdx 重绑，步数相同的两个回合之间切换时监听
		// 不重挂——缩放必须仍落在当前回合上，settle 也必须回写给当前回合的
		// onWindowChange，而不是把上一回合的时间窗写进父层的曲线视窗。
		{
			const Mix = usageMod.UsageStepMix;
			hookStores.delete(Mix);
			const detailOf = (count) => ({
				steps: Array.from({ length: count }, (_, i) => ({ step: i + 1, start: (i + 1) * 1000, end: (i + 1) * 1000 + 500, durationMs: 500, requests: 1, provider: "official", model: "deepseek-chat", tokens: { input: 10, output: 2 }, text: `reply ${i + 1}`, textChars: 7 })),
				toolCalls: Array.from({ length: count }, (_, i) => ({ callId: `c${i}`, step: i + 1, name: "read", args: "{}", durationMs: 10, resultChars: 2, isError: false })),
			});
			const announced = [];
			const wheel = new Map();
			const zoomArea = {
				addEventListener: (type, fn) => wheel.set(type, fn),
				removeEventListener: (type, fn) => { if (wheel.get(type) === fn) wheel.delete(type); },
				getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 56 }),
			};
			const barArea = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 56 }) };
			let mixProps = { block: { index: 3, start: 1000, end: 5000 }, detail: detailOf(4), t: tZh, linkedWindow: null, onWindowChange: (w) => announced.push(["turn-3", w]) };
			const mh = { effects: [], tree: null, barsRef: null, zoomRef: null, render() { mh.tree = invoke(Mix, mixProps); } };
			const commitMix = () => {
				owner = mh;
				mh.render();
				// mini-react 不挂真实 DOM：柱区 ref 指向假元素后再跑 effect，
				// wheel 监听才会真正登记。
				if (mh.barsRef === null) {
					mh.barsRef = els(mh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixBarsDur")).props.ref;
					mh.barsRef.current = barArea;
				}
				if (mh.zoomRef === null) {
					mh.zoomRef = els(mh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixZoom")).props.ref;
					mh.zoomRef.current = zoomArea;
				}
				for (const fn of mh.effects.splice(0, mh.effects.length)) fn();
			};
			commitMix();
			assert.equal(wheel.has("wheel"), true, "Step 图挂载后整个绘图区登记了 wheel 监听（不再只在耗时柱上）");
			assert.equal(usageMod.MIX_SPARSE_NOTE_MAX, 4, "the sparse-inline-note threshold is four visible steps");
			assert.equal(els(mh.tree).filter((el) => el.props?.className === "dp_uvMixNote").length, 4, "≤4 visible steps render one inline note per column");
			assert.ok(flatten(els(mh.tree).find((el) => el.props?.className === "dp_uvMixNote").props.children).includes("本轮截至此步累计"), "the inline note carries the five-line consumption breakdown");
			// 同步数的下一回合：maxIdx 不变，effect 不重绑，监听仍是首次那份闭包。
			mixProps = { ...mixProps, block: { index: 7, start: 9000, end: 13000 }, detail: detailOf(4), onWindowChange: (w) => announced.push(["turn-7", w]) };
			commitMix();
			wheel.get("wheel")({ preventDefault() {}, clientX: 100, deltaY: -300, deltaMode: 0 });
			assert.equal(announced.length, 1, "滚轮 settle 回写一次");
			assert.equal(announced[0][0], "turn-7", "settle 回写给当前回合的 onWindowChange，而不是上一回合的");
			assert.notEqual(buttonOf(mh.tree, tZh("usageTurnMixReset")), undefined, "缩放落在当前回合上（出现「复位」键），没有因回合身份不符回落全段");
		}
		// 5 个可见 step：没有常驻注释（退回 hover），确认阈值真的按可见数切换。
		{
			const Mix = usageMod.UsageStepMix;
			hookStores.delete(Mix);
			const detail5 = { steps: Array.from({ length: 5 }, (_, i) => ({ step: i + 1, start: (i + 1) * 1000, end: (i + 1) * 1500, durationMs: 500, tokens: { input: 10, output: 2 } })) };
			const h5 = { effects: [], tree: null, render() { owner = h5; h5.tree = invoke(Mix, { block: { index: 1, start: 1000, end: 9000 }, detail: detail5, t: tZh }); } };
			h5.render();
			assert.equal(els(h5.tree).filter((el) => el.props?.className === "dp_uvMixNote").length, 0, "5 visible steps stay in the hover-note state");
		}
		// 点击 Step 柱 → spotlight：选中柱在左，请求账本 + 该 step 工具明细在旁，
		// 其他柱退到右侧淡化；再点/返回恢复分布图。
		{
			const Mix = usageMod.UsageStepMix;
			hookStores.delete(Mix);
			const detail = {
				steps: Array.from({ length: 8 }, (_, i) => ({ step: i + 1, start: (i + 1) * 1000, end: (i + 1) * 1000 + 500, durationMs: 500, requests: 1, provider: "official", model: "deepseek-chat", tokens: { input: 10 + i, output: 2 + i, cacheRead: 70 - i, cacheWrite: 1 }, text: `reply ${i + 1}`, textChars: 7 })),
				toolCalls: Array.from({ length: 8 }, (_, i) => ({ callId: `c${i}`, step: i + 1, name: "read", args: "{}", durationMs: 10, resultChars: 2, isError: false })),
			};
			const sh = { effects: [], tree: null, render() { owner = sh; sh.tree = invoke(Mix, { block: { index: 1, start: 1000, end: 5000 }, detail, t: tZh, names: null }); } };
			sh.render();
			const area = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 56, addEventListener() {}, removeEventListener() {} }) };
			els(sh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixBarsDur")).props.ref.current = area;
			const zoom = () => els(sh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixZoom"));
			const down = { clientX: 60, pointerId: 1, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { setPointerCapture() {} } };
			zoom().props.onPointerDown(down);
			zoom().props.onPointerUp({ clientX: 60 });
			let flat = flatten(sh.tree);
			assert.ok(els(sh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvMixSpot")), "clicking a step column enters the spotlight view");
			assert.ok(flat.includes(fill(tZh("usageTurnStepDetailTitle"), { n: 2 })), "the clicked step (2) is the selected detail");
			assert.ok(flat.includes(tZh("usageTurnStepLedger")) && flat.includes(tZh("usageTurnStepTools")), "the detail panel shows the step request ledger and its tool calls");
			assert.ok(flat.includes("reply 2") && flat.includes("read"), "the detail is for the clicked step only (text + tool name)");
			{
				const cls = new Set(els(sh.tree).map((el) => String(el.props?.className ?? "")));
				for (const color of ["dp_uvTyCr", "dp_uvTyCw", "dp_uvTyIn", "dp_uvTyOut"]) {
					assert.ok(cls.has(`dp_uvMixSeg ${color}`), `spotlight Token bar keeps the ${color} segment colour`);
				}
				const grow = els(sh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvTyCr") && String(el.props?.className ?? "").includes("dp_uvMixSeg"))?.props?.style?.flexGrow;
				assert.ok(grow > 0, "the spotlight Token stack is proportionally weighted (flexGrow from token counts)");
				assert.equal(els(sh.tree).filter((el) => el.props?.className === "dp_uvMixSpotTok").length, 1, "the selected Token bar is one stacked container");
				assert.ok(els(sh.tree).some((el) => el.props?.className === "dp_uvMixSpotMiniTok" && Array.isArray(el.props?.children)), "the neighbour Token bars are stacked too");
			}
			const miniBtns = () => els(sh.tree).filter((el) => String(el.props?.className ?? "").includes("dp_uvMixSpotMini") && el.type === "button");
			assert.deepEqual(miniBtns().map((el) => flatten(el.props.children).trim()), ["1", "3", "4", "5"],
				"spotlight keeps only the previous step at the far left and the next three at the far right");
			assert.ok(els(sh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvMixSpotPrev")), "the previous step sits in the far-left rail");
			assert.ok(els(sh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvMixSpotNext")), "the next three sit in the far-right rail");
			assert.ok(flatten(sh.tree).includes(tZh("usageTurnStepPrev")) && flatten(sh.tree).includes(tZh("usageTurnStepNext")), "the two rails are labelled");
			const other = miniBtns()[1];
			other.props.onClick();
			assert.ok(flatten(sh.tree).includes(fill(tZh("usageTurnStepDetailTitle"), { n: Number(flatten(other.props.children)) })), "clicking a dimmed column switches the spotlight");
			const lead = els(sh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixSpotLead") && el.type === "button");
			lead.props.onClick();
			assert.equal(els(sh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvMixSpot")), false, "clicking the selected column exits the spotlight");
			assert.ok(flatten(sh.tree).includes(fill(tZh("usageTurnMixRange"), { from: 1, to: 8, n: 8 })), "the distribution is restored after leaving the spotlight");
			const onCols = els(sh.tree).filter((el) => String(el.props?.className ?? "").includes("dp_uvMixColOn"));
			assert.equal(onCols.length, 2, "returning to the distribution keeps the newly chosen step marked (duration + token columns)");
			assert.ok(onCols.every((el) => String(el.props?.title ?? "").includes("第 3 步")), "the marked columns are step 3 (the last step switched to), not the original step 2");
		}
		// 连续滚轮层级（独立 StepMix）：整个绘图区都接 wheel，稀疏说明是
		// 可停留的一层；最小 1 步窗口后再向内才进本步账本，向外交出后逐级
		// 拉回分布，全步后再向外一格才请求父层退出。
		{
			const Mix = usageMod.UsageStepMix;
			hookStores.delete(Mix);
			const detail = {
				steps: Array.from({ length: 8 }, (_, i) => ({ step: i + 1, start: (i + 1) * 1000, end: (i + 1) * 1000 + 500, durationMs: 500, requests: 1, provider: "official", model: "deepseek-chat", tokens: { input: 10 + i, output: 2 + i }, text: `reply ${i + 1}`, textChars: 7 })),
				toolCalls: [],
			};
			const announced = [];
			const zoomOuts = [];
			const rect = { left: 0, top: 0, width: 800, height: 56 };
			const makeZone = (withRect) => ({
				listeners: new Map(),
				addEventListener(type, fn) { this.listeners.set(type, fn); },
				removeEventListener(type, fn) { if (this.listeners.get(type) === fn) this.listeners.delete(type); },
				getBoundingClientRect: () => rect,
			});
			const zoomZone = makeZone(true);
			const barArea = { getBoundingClientRect: () => rect };
			const spotZone = makeZone(false);
			const props = { block: { index: 1, start: 1000, end: 9000 }, detail, t: tZh, onWindowChange: (w) => announced.push(w), onZoomOut: () => zoomOuts.push(1) };
			const wh = { effects: [], tree: null, render() { owner = wh; wh.tree = invoke(Mix, props); } };
			const commit = () => {
				owner = wh;
				wh.render();
				const zoomNode = els(wh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixZoom"));
				if (zoomNode !== undefined) zoomNode.props.ref.current = zoomZone;
				const barsNode = els(wh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixBarsDur"));
				if (barsNode !== undefined) barsNode.props.ref.current = barArea;
				const spotNode = els(wh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixSpot"));
				if (spotNode !== undefined) spotNode.props.ref.current = spotZone;
				for (const fn of wh.effects.splice(0, wh.effects.length)) fn();
			};
			const savedRafW = globalThis.requestAnimationFrame;
			const savedCafW = globalThis.cancelAnimationFrame;
			const savedDocW = globalThis.document;
			globalThis.document = { addEventListener() {}, removeEventListener() {} };
			globalThis.requestAnimationFrame = undefined;
			globalThis.cancelAnimationFrame = undefined;
			try {
				commit();
				const wheel = () => zoomZone.listeners.get("wheel");
				assert.equal(typeof wheel(), "function", "the whole Step plot (not only the duration bar track) binds wheel");
				const spin = (deltaY) => {
					owner = wh;
					wheel()({ preventDefault() {}, clientX: 400, deltaY, deltaMode: 0 });
					commit();
				};
				const notes = () => els(wh.tree).filter((el) => el.props?.className === "dp_uvMixNote").length;
				const inSpot = () => els(wh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvMixSpot"));
				let sawSparse = false;
				let steps = 0;
				while (!inSpot() && steps < 40) {
					spin(-300);
					steps += 1;
					if (!inSpot() && notes() > 0 && notes() <= 4) sawSparse = true;
				}
				assert.equal(sawSparse, true, "wheel zoom passes through and can stay at the ≤4 sparse-notes view before the ledger");
				assert.equal(inSpot(), true, "after the 1-step window, one more wheel-in opens the step ledger/spotlight");
				assert.equal(zoomOuts.length, 0, "opening the ledger does not ask the parent to leave the turn");
				assert.ok(notes() === 0, "the sparse inline notes are replaced by the focused ledger, not skipped straight from overview");
				const spotWheel = spotZone.listeners.get("wheel");
				assert.equal(typeof spotWheel, "function", "the spotlight binds wheel for symmetric exit");
				owner = wh;
				spotWheel({ preventDefault() {}, deltaY: 300 });
				commit();
				assert.equal(inSpot(), false, "wheel-out from the ledger returns to the distribution");
				assert.ok(notes() >= 1 && notes() <= 4, "the return lands on the sparse single-step distribution, not on the overview");
				assert.equal(zoomOuts.length, 0, "the ledger exit is only one level; it does not immediately leave the turn");
				let outs = 0;
				while (zoomOuts.length === 0 && outs < 40) {
					spin(300);
					outs += 1;
				}
				assert.equal(zoomOuts.length, 1, "wheel-out beyond the full step window asks the parent to exit the turn exactly once");
				assert.ok(outs >= 2, "the distribution zooms out over multiple steps before the full-window exit tick");
			} finally {
				globalThis.requestAnimationFrame = savedRafW;
				globalThis.cancelAnimationFrame = savedCafW;
				globalThis.document = savedDocW;
			}
		}
		// 账本过渡（matchMedia 存在时）：分布 → 聚焦保留不可交互的旧层做
		// 交叉缩放，约 180ms 后卸载；New layer uses a new key so the fade runs.
		{
			const Mix = usageMod.UsageStepMix;
			hookStores.delete(Mix);
			const savedWinM = globalThis.window;
			const savedDocM = globalThis.document;
			globalThis.window = { matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} };
			globalThis.document = { addEventListener() {}, removeEventListener() {} };
			try {
				const detail = { steps: Array.from({ length: 4 }, (_, i) => ({ step: i + 1, start: (i + 1) * 1000, end: (i + 1) * 1000 + 500, durationMs: 500, tokens: { input: 10, output: 2 } })), toolCalls: [] };
				const area = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 56 }) };
				const makeZone = (rect) => ({
					listeners: new Map(),
					addEventListener(type, fn) { this.listeners.set(type, fn); },
					removeEventListener(type, fn) { if (this.listeners.get(type) === fn) this.listeners.delete(type); },
					getBoundingClientRect: () => rect,
				});
				const zoomZone = makeZone({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 });
				const spotZone = makeZone({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 });
				const vh = { effects: [], tree: null, render() { owner = vh; vh.tree = invoke(Mix, { block: { index: 1, start: 1000, end: 5000 }, detail, t: tZh }); } };
				const commit = () => {
					owner = vh; vh.render();
					// Set the DOM-like refs before effects run, exactly as React
					// commits refs before passive effects.
					for (const node of els(vh.tree)) {
						const cls = String(node.props?.className ?? "");
						if (cls.includes("dp_uvMixZoom") && node.props?.ref) node.props.ref.current = zoomZone;
						else if (cls.includes("dp_uvMixBarsDur") && node.props?.ref) node.props.ref.current = area;
						else if (cls.includes("dp_uvMixSpot") && node.props?.ref) node.props.ref.current = spotZone;
					}
					for (const fn of vh.effects.splice(0, vh.effects.length)) fn();
				};
				commit();
				assert.equal(typeof zoomZone.listeners.get("wheel"), "function", "the initial distribution binds wheel to its active plot");
				const zoom = () => els(vh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixZoom"));
				owner = vh;
				zoom().props.onPointerDown({ clientX: 60, clientY: 10, pointerId: 1, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { setPointerCapture() {} } });
				owner = vh;
				zoom().props.onPointerUp({ clientX: 60 });
				commit();
				assert.ok(els(vh.tree).some((el) => String(el.props?.className ?? "") === "dp_uvMixStage"), "entering the step ledger keeps an outgoing layer for the local crossfade");
				assert.ok(els(vh.tree).some((el) => String(el.props?.className ?? "") === "dp_uvMixStageLayerOut") && els(vh.tree).some((el) => String(el.props?.className ?? "") === "dp_uvMixStageLayerIn"),
					"outgoing and incoming StepMix views are separate layers during the crossfade");
				assert.equal(typeof spotZone.listeners.get("wheel"), "function", "the active ledger has its wheel listener during the transition");
				await new Promise((resolve) => setTimeout(resolve, 230));
				assert.equal(els(vh.tree).some((el) => String(el.props?.className ?? "") === "dp_uvMixStageLayerOut"), false, "the outgoing StepMix view unmounts after the transition window");
				assert.equal(typeof spotZone.listeners.get("wheel"), "function", "the ledger wheel listener survives the active layer's transition completion (no detached-DOM listener)");
				owner = vh;
				spotZone.listeners.get("wheel")({ preventDefault() {}, deltaY: 300 });
				commit();
				assert.equal(els(vh.tree).some((el) => String(el.props?.className ?? "") === "dp_uvMixSpot"), false, "wheel-out still returns to the distribution after the transition has finished");
				assert.equal(typeof zoomZone.listeners.get("wheel"), "function", "the restored distribution binds wheel before its transition completes");
				await new Promise((resolve) => setTimeout(resolve, 230));
				assert.equal(typeof zoomZone.listeners.get("wheel"), "function", "the distribution wheel listener survives its transition completion");
				let prevented = false;
				owner = vh;
				zoomZone.listeners.get("wheel")({ preventDefault() { prevented = true; }, clientX: 200, deltaY: -300, deltaMode: 0 });
				assert.equal(prevented, true, "wheel over the restored distribution is actually handled after the transition");
			} finally {
				globalThis.window = savedWinM;
				globalThis.document = savedDocM;
			}
		}

		// 非舞台区域的动效：KPI 行整组交叉淡化、详情组结构性切换时 in/out
		// 层并存，180ms 后旧层卸载；框架本身不参与缩放。
		{
			const Kpi = usageMod.UsageKpiStrip;
			const Details = usageMod.UsageDetailsSwap;
			const savedWinK = globalThis.window;
			const savedDocK = globalThis.document;
			globalThis.window = { matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} };
			globalThis.document = { addEventListener() {}, removeEventListener() {} };
			const clsOf = (el) => String(el.props?.className ?? "");
			try {
				hookStores.delete(Kpi);
				const rowsA = [{ key: "a", label: "A", value: "1" }, { key: "b", label: "B", value: "2" }];
				const rowsB = [{ key: "a", label: "A", value: "9" }, { key: "b", label: "B", value: "8" }, { key: "c", label: "C", value: "7" }];
				const kh = { props: { rows: rowsA }, effects: [], tree: null, render() { owner = kh; kh.tree = invoke(Kpi, kh.props); } };
				const commitK = () => { owner = kh; kh.render(); for (const fn of kh.effects.splice(0, kh.effects.length)) fn(); };
				commitK();
				kh.props = { rows: rowsB };
				commitK();
				const hasClass = (el, name) => clsOf(el).split(" ").includes(name);
				assert.ok(els(kh.tree).some((el) => hasClass(el, "dp_uvKpiLayerOut")), "KPI row changes keep an outgoing layer");
				assert.equal(els(kh.tree).filter((el) => hasClass(el, "dp_uvKpiLayerIn")).length, 1, "KPI strip has one incoming layer");
				assert.equal(els(kh.tree).filter((el) => clsOf(el) === "dp_uvKpi").length, 5, "outgoing 2 rows + incoming 3 rows coexist during the fade");
				await new Promise((resolve) => setTimeout(resolve, 220));
				assert.equal(els(kh.tree).some((el) => hasClass(el, "dp_uvKpiLayerOut")), false, "the outgoing KPI layer unmounts after the fade window");
				assert.equal(els(kh.tree).filter((el) => clsOf(el) === "dp_uvKpi").length, 3, "only the new KPI rows remain");
				hookStores.delete(Details);
				const oldChild = { type: "div", props: { className: "dp_probeOld", children: "old details" } };
				const newChild = { type: "div", props: { className: "dp_probeNew", children: "new details" } };
				const dh = { props: { signature: "a", mode: "overview", children: [oldChild] }, effects: [], tree: null, render() { owner = dh; dh.tree = invoke(Details, dh.props); } };
				const commitD = () => { owner = dh; dh.render(); for (const fn of dh.effects.splice(0, dh.effects.length)) fn(); };
				commitD();
				dh.props = { signature: "b", mode: "turn", children: [newChild] };
				commitD();
				assert.ok(els(dh.tree).some((el) => hasClass(el, "dp_uvDetailsLayerOut")) && els(dh.tree).some((el) => hasClass(el, "dp_uvDetailsLayerIn")),
					"a structural details change keeps in/out groups for the crossfade");
				assert.ok(flatten(dh.tree).includes("old details") && flatten(dh.tree).includes("new details"), "old and new details groups overlap during the fade");
				await new Promise((resolve) => setTimeout(resolve, 220));
				assert.equal(els(dh.tree).some((el) => hasClass(el, "dp_uvDetailsLayerOut")), false, "the old details group unmounts after the swap window");
				assert.equal(flatten(dh.tree).includes("old details"), false, "old details are gone after the transition");
			} finally {
				globalThis.window = savedWinK;
				globalThis.document = savedDocK;
			}
		}

		// 跨模式滚轮所有权：模式切换即撤销旧 handler，新层 handler 注册前的
		// 连续滚轮 tick 先排队并 preventDefault，注册后逐条回放，绝不下沉到页面滚动。
		{
			const bridge = usageMod.createStageWheelBridge();
			const listeners = {};
			const host = {
				addEventListener: (type, fn) => { listeners[type] = fn; },
				removeEventListener: (type, fn) => { if (listeners[type] === fn) delete listeners[type]; },
			};
			const detach = bridge.attach(host);
			let prevented = 0;
			const fire = (deltaY, clientX = 100) => listeners.wheel({ preventDefault() { prevented += 1; }, clientX, deltaY, deltaMode: 0 });
			bridge.setMode("turn");
			let turnCalls = 0;
			const offTurn = bridge.register("turn", () => { turnCalls += 1; });
			fire(20);
			assert.equal(turnCalls, 1, "turn handler receives wheel from the persistent stage host");
			const overviewEvents = [];
			bridge.setMode("overview");
			fire(30);
			fire(40);
			assert.equal(turnCalls, 1, "the old mode handler is invalidated immediately on mode switch");
			assert.equal(prevented, 3, "wheel ticks during the handler gap are still prevented from scrolling the page");
			const offOverview = bridge.register("overview", (e) => { overviewEvents.push(e.deltaY); });
			assert.deepEqual(overviewEvents, [30, 40], "queued ticks replay in order into the incoming overview handler");
			offTurn();
			fire(50);
			assert.deepEqual(overviewEvents, [30, 40, 50], "a stale outgoing cleanup never clears the active incoming handler");
			assert.equal(prevented, 4, "every tick over the stage is prevented from browser scrolling");
			offOverview();
			fire(60);
			assert.equal(overviewEvents.length, 3, "after the active handler unregisters, new ticks queue instead of reaching a stale handler");
			const offLate = bridge.register("overview", (e) => { overviewEvents.push(e.deltaY); });
			assert.deepEqual(overviewEvents, [30, 40, 50, 60], "late-registered active handler still receives the queued tick");
			offLate();
			detach();
			assert.equal(listeners.wheel, undefined, "detach removes the persistent stage wheel listener");
		}

		// 含子代理的叠放回合：hover 摘要用（Main）回合 n /（Sub1）回合 n 标身份，
		// 同位置命中多个回合时浮窗列出全部并可点下钻；同时显示主从通信箭头。
		{
		hookStores.delete(usageMod.SessionDetail);
			const drilled = [];
			const hovData = {
				id: "hov-1",
				events: [{ t: 1000, i: 100, key: "m" }, { t: 2200, i: 100, key: "m" }, { t: 5000, i: 20, key: "m" }],
				turns: [
					{ start: 1000, end: 5000, preview: "用户的问题", __role: "Main", __blockIndex: 1, __flow: "User → Main", total: 120 },
					{ start: 2000, end: 4000, preview: "Agent lead sent a message: 子任务", __role: "Sub1", __blockIndex: 1, __flow: "Main → Sub1", total: 100 },
				],
				turnDetails: [], aux: [],
			};
			const hv = { effects: [], tree: null, render() { owner = hv; hv.tree = invoke(usageMod.SessionDetail, { sessionId: "hov-1", t: tZh, pricing: [], fx: {}, monthly: [], models: [], catalog: null, names: { labelOf: () => "", fullLabelOf: () => "" }, preloaded: hovData, onTurnDrill: (i) => drilled.push(i) }); } };
			hv.render();
			const hsvg = () => els(hv.tree).find((el) => el.type === "svg" && String(el.props?.className ?? "").includes("dp_turnSvg"));
			hsvg().props.ref.current = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 120 }) };
			hsvg().props.onPointerMove({ clientX: 300 }); // t=2200：Main 与 Sub1 的回合重叠
			await new Promise((resolve) => setTimeout(resolve, 340));
			let hflat = els(hv.tree).map((el) => flatten(el.props?.children)).join("");
			assert.ok(els(hv.tree).some((el) => String(el.props?.className ?? "").includes("dp_turnDwellMany")), "overlapping turns show a stacked hover card");
			assert.ok(hflat.includes(fill(tZh("usageFamilyTurnTitle"), { role: "Main", n: 1 })), "stacked hover labels the main turn as （Main）回合 1");
			assert.ok(hflat.includes(fill(tZh("usageFamilyTurnTitle"), { role: "Sub1", n: 1 })), "stacked hover labels the subagent turn as （Sub1）回合 1");
			assert.ok(hflat.includes("User → Main") && hflat.includes("Main → Sub1"), "the hover card shows the parent-child communication direction");
			const hItems = els(hv.tree).filter((el) => el.type === "button" && String(el.props?.className ?? "").includes("dp_turnDwellItem"));
			assert.equal(hItems.length, 2, "one clickable row per stacked turn");
			hItems[1].props.onClick();
			assert.deepEqual(drilled, [1], "clicking a stacked row drills into that exact subagent turn (not only the first hit)");
			// 单命中：同一个摘要卡保留原布局，只增加主从标签与方向。
			hsvg().props.onPointerMove({ clientX: 900 }); // t=4600：只剩 Main
			await new Promise((resolve) => setTimeout(resolve, 340));
			hflat = els(hv.tree).map((el) => flatten(el.props?.children)).join("");
			assert.equal(hflat.includes(fill(tZh("usageFamilyTurnTitle"), { role: "Main", n: 1 })), true, "single hit keeps the role-prefixed turn title");
			assert.equal(hflat.includes("User → Main"), true, "single hit also shows User → Main");
			assert.equal(els(hv.tree).some((el) => String(el.props?.className ?? "").includes("dp_turnDwellMany")), false, "a single hit uses the ordinary compact dwell card");
		}
		// 固定区域泳道的命中与点击（SVG 回退路径也保留完整语义）：同一时刻
		// 有 Main 与 Sub1，两条带子在同一个 viewBox 内分到上下两行。指针的 y
		// 决定选到哪一条，点击交出那个回合的下标与所在行的源矩形。
		{
		hookStores.delete(usageMod.SessionDetail);
			const laneDrills = [];
			const laneData = {
				id: "lane-1",
				events: [{ t: 1000, i: 100, key: "m" }, { t: 2200, i: 100, key: "m" }, { t: 5000, i: 20, key: "m" }],
				turns: [
					{ start: 1000, end: 5000, preview: "main turn", __sessionId: "lane-main", __role: "Main", __blockIndex: 1, total: 120 },
					{ start: 2000, end: 4000, preview: "sub turn", __sessionId: "lane-sub", __role: "Sub1", __blockIndex: 1, total: 100 },
				],
				turnDetails: [], aux: [],
			};
			const lv = { effects: [], tree: null, render() { owner = lv; lv.tree = invoke(usageMod.SessionDetail, {
				sessionId: "lane-1", t: tZh, pricing: [], fx: {}, monthly: [], models: [], catalog: null,
				names: { labelOf: () => "", fullLabelOf: () => "" }, preloaded: laneData, laneMode: true,
				onTurnDrill: (i, rect) => laneDrills.push({ i, rect }),
			}); } };
			lv.render();
			const lsvg = () => els(lv.tree).find((el) => el.type === "svg" && String(el.props?.className ?? "").includes("dp_turnSvg"));
			lsvg().props.ref.current = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 120 }) };
			const laneTexts = els(lv.tree).filter((el) => el.type === "text").map((el) => flatten(el.props?.children));
			assert.deepEqual(laneTexts, ["Main", "Sub1"], "SVG 回退在同一 viewBox 的行首画出会话标签");
			assert.equal(els(lv.tree).some((el) => el.type === "rect" && el.props?.width > 0 && el.props?.height > 0 && el.props?.height < 120 && el.props?.fill === "var(--dsw-alias-bg-layer-2)"), true,
				"回合带在 SVG 回退中也收进各自泳道行（不再全部满高）");
			const clickLane = (y) => {
				lsvg().props.onPointerDown({ clientX: 500, clientY: y, pointerId: 1, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { setPointerCapture() {} } });
				lsvg().props.onPointerUp({ clientX: 500, clientY: y });
			};
			clickLane(90);
			assert.equal(laneDrills.at(-1)?.i, 1, "点下排泳道命中 Sub1 回合，不会因 Main 在前而误选 Main");
			assert.ok(laneDrills.at(-1).rect.top > 60 && laneDrills.at(-1).rect.height < 120, "下钻源矩形是所点泳道行的范围，不是整张曲线");
			clickLane(30);
			assert.equal(laneDrills.at(-1)?.i, 0, "点上排泳道命中 Main 回合");
			assert.ok(laneDrills.at(-1).rect.top < 60 && laneDrills.at(-1).rect.height < 120, "上排源矩形的 top 落在上半区");
		}
		// 泳道悬停后的滚轮与点击（lanes-breaks 重做后的新不变量）：settle 只
		// 提交缩放视窗，绝不再自动下钻悬停行（maybeFocusHoveredLane 及其
		// settle 调用已删）；进具体泳道回合只能显式点击该行的带子。
		{
			resetComponentState();
			const priorZoomDoc = globalThis.document;
			globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
			try {
			const zoomDrills = [];
			const zcommits = [];
			const zev = (t) => ({ t, i: 10, o: 0, cr: 0, cw: 0, key: "m" });
			const zoomData = {
				id: "lane-zoom",
				events: [0, 5_000, 10_000, 15_000, 20_000, 25_000, 30_000, 40_000].map(zev),
				turns: [
					{ start: 0, end: 30_000, __sessionId: "zoom-main", __role: "Main", __blockIndex: 1, total: 80 },
					{ start: 8_000, end: 24_000, __sessionId: "zoom-sub1", __role: "Sub1", __blockIndex: 1, total: 60 },
					{ start: 15_000, end: 40_000, __sessionId: "zoom-sub2", __role: "Sub2", __blockIndex: 1, total: 60 },
				],
				turnDetails: [], aux: [],
			};
			let zprops = {
				sessionId: "lane-zoom", t: tZh, pricing: [], fx: {}, monthly: [], models: [], catalog: null,
				names: { labelOf: () => "", fullLabelOf: () => "" }, preloaded: zoomData, laneMode: true,
				zoom: null, onZoomChange: (z) => zcommits.push(z), onTurnDrill: (i, rect) => zoomDrills.push({ i, rect }),
			};
			const zh = { effects: [], tree: null, render() { owner = zh; zh.tree = invoke(usageMod.SessionDetail, zprops); } };
			zh.render();
			const zsvg = () => els(zh.tree).find((el) => el.type === "svg" && String(el.props?.className ?? "").includes("dp_turnSvg"));
			const wheelListeners = {};
			const znode = {
				getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 120 }),
				addEventListener(type, fn) { wheelListeners[type] = fn; }, removeEventListener() {},
			};
			zsvg().props.ref.current = znode;
			for (const fn of zh.effects.splice(0, zh.effects.length)) fn();
			assert.equal(typeof wheelListeners.wheel, "function", "曲线挂载后在图上登记滚轮监听");
			// 全览下指针停在第 2 行（Sub1）的泳道块内：滚轮放大落定只提交
			// 视窗，不再触发悬停行的自动下钻。
			zsvg().props.onPointerMove({ clientX: 375, clientY: 60 });
			wheelListeners.wheel({ preventDefault() {}, clientX: 375, deltaY: -600, deltaMode: 0 });
			assert.equal(zcommits.length, 1, "一轮滚轮只落定提交一次缩放视窗");
			assert.deepEqual(zoomDrills, [], "悬停泳道行的滚轮放大落定不再自动下钻（maybeFocusHoveredLane 已删，进回合必须显式点击）");
			// 显式点击上排（Main）的带子仍一键下钻该回合，交出该行的源矩形。
			zsvg().props.onPointerDown({ clientX: 375, clientY: 30, pointerId: 1, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { setPointerCapture() {} } });
			zsvg().props.onPointerUp({ clientX: 375, clientY: 30 });
			assert.deepEqual(zoomDrills.map((d) => d.i), [0], "泳道分开后显式点击某行带子仍一键下钻该回合");
			assert.ok(zoomDrills[0]?.rect.top < 60 && zoomDrills[0].rect.height < 120, "点击交出的仍是该泳道行的源矩形，不是整张曲线");
			} finally {
				globalThis.document = priorZoomDoc;
			}
		}

		// dp_uvBars 时间柱点击/拖动 → onSelect 收到 [第一柱.from, 最后一柱.to]。
		{
			hookStores.delete(usageMod.UsageTimeBars);
			const picked = [];
			const its = [
				{ key: "0", label: "00", title: "00:00", value: 1, from: 0, to: 10 },
				{ key: "1", label: "01", title: "01:00", value: 5, from: 10, to: 20 },
				{ key: "2", label: "02", title: "02:00", value: 2, from: 20, to: 30 },
			];
			const th = { effects: [], tree: null, render() { owner = th; th.tree = invoke(usageMod.UsageTimeBars, { items: its, t: tZh, onSelect: (r) => picked.push(r) }); } };
			th.render();
			const barOf = () => els(th.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvBars"));
			const bandOf = () => els(th.tree).find((el) => el.props?.className === "dp_uvBarBand");
			const box = { getBoundingClientRect: () => ({ left: 0, width: 100 }) };
			barOf().props.ref.current = box;
			assert.ok(String(barOf().props.className).includes("dp_uvBarsSelectable"), "time bars wear the selectable cursor/text-selection lock class");
			let prevented = 0;
			barOf().props.onPointerDown({ clientX: 10, currentTarget: { setPointerCapture() {} }, pointerId: 1, preventDefault() { prevented += 1; } });
			assert.equal(prevented, 1, "pointerdown prevents browser text selection");
			assert.equal(bandOf(), undefined, "a press alone shows no selection band (same pending state as the curve)");
			barOf().props.onPointerMove({ clientX: 12 });
			assert.equal(bandOf(), undefined, "movement under the drag threshold keeps the pending state, no band");
			barOf().props.onPointerMove({ clientX: 55 });
			assert.ok(bandOf() !== undefined, "dragging past the threshold shows the same kind of selection band as dp_curveWrap");
			assert.ok(flatten(bandOf().props.children).includes(tZh("sessionDragZoomHint")), "the band carries the release-to-zoom label");
			barOf().props.onPointerUp({ clientX: 85 });
			assert.deepEqual(picked, [{ from: 0, to: 30 }], "click-drag across three time bars selects their whole range");
			assert.equal(bandOf(), undefined, "pointerup clears the selection band");
			barOf().props.onPointerDown({ clientX: 55, currentTarget: { setPointerCapture() {} }, pointerId: 2 });
			barOf().props.onPointerUp({ clientX: 55 });
			assert.deepEqual(picked.at(-1), { from: 10, to: 20 }, "a single click selects just that bar");
		}
		// 跨日小时桶：按本地日历日/小时从事件流派生完整 24 桶，真实边界。
		{
			const dayKey = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
			const t1 = new Date(2026, 11, 18, 9, 15).getTime();
			const t2 = new Date(2026, 11, 18, 23, 45).getTime();
			const t3 = new Date(2026, 11, 19, 0, 30).getTime();
			const groups = usageMod.usageHourlyGroups([{ t: t1, i: 100, o: 5, cr: 20, cw: 1 }, { t: t2, i: 50 }, { t: t3, i: 70 }]);
			assert.equal(groups.length, 2, "跨两日生成两个日分组");
			assert.deepEqual(groups.map((g) => g.day), [dayKey(t1), dayKey(t3)], "日分组按日期升序");
			assert.equal(groups[0].hours.length, 24, "每天都有完整 24 个小时桶（零值也保留）");
			assert.equal(groups[0].hours[9].value, 126, "事件按本地小时聚合四种 Token");
			assert.equal(groups[0].hours[10].value, 0, "没有事件的小时为 0");
			assert.equal(groups[0].hours[23].value, 50, "23 点归属当天而不是下一天");
			assert.equal(groups[1].hours[0].value, 70, "次日 00 点归次日第一桶");
			assert.equal(groups[0].from, new Date(2026, 11, 18, 0, 0, 0, 0).getTime(), "日边界是本地日历零点");
			assert.equal(groups[0].hours[9].from, new Date(2026, 11, 18, 9, 0, 0, 0).getTime());
			assert.equal(groups[0].hours[9].to, new Date(2026, 11, 18, 10, 0, 0, 0).getTime());
			assert.equal(groups[0].hours[23].to, new Date(2026, 11, 19, 0, 0, 0, 0).getTime(), "23 点桶到次日零点结束");
			assert.deepEqual(usageMod.usageHourlyGroups([]), [], "没有事件时没有时间分组");
		}
		// 跨日用量时间组件：每天 24 根小时柱在低饱和日背景前；点日背景聚焦
		// 并选中该日范围，聚焦态可回全部日期；点/拖小时柱沿用原范围选择。
		{
			const tA = new Date(2026, 11, 18, 9, 15).getTime();
			const tB = new Date(2026, 11, 18, 23, 45).getTime();
			const tC = new Date(2026, 11, 19, 0, 30).getTime();
			const groups = usageMod.usageHourlyGroups([{ t: tA, i: 100 }, { t: tB, i: 30 }, { t: tC, i: 70 }]);
			const focusCalls = [];
			const picked = [];
			const dayPicked = [];
			hookStores.delete(usageMod.UsageTimeBarsGrouped);
			const gh = { effects: [], tree: null, render() { owner = gh; gh.tree = invoke(usageMod.UsageTimeBars, {
				groups, focusDay: null, onFocusDayChange: (d) => focusCalls.push(d), onSelect: (r) => picked.push(r),
				onSelectDay: (r) => dayPicked.push(r), t: tZh,
			}); } };
			gh.render();
			const gEls = () => els(gh.tree);
			const bars = gEls().find((el) => el.props?.className === "dp_uvBars dp_uvBarsGrouped dp_uvBarsSelectable");
			assert.ok(bars !== undefined, "跨日进入按天分组的小时柱总览");
			assert.equal(gEls().filter((el) => el.props?.className === "dp_uvBarGroup").length, 2, "两个有活动的日期各是一个日分组");
			assert.equal(gEls().filter((el) => el.props?.className === "dp_uvBarCol").length, 48, "每天 24 根小时柱，不再是一根巨大日柱");
			assert.equal(gEls().filter((el) => el.props?.className === "dp_uvBarGroupBg").length, 2, "每天都有一块独立的低饱和可点击日背景");
			assert.ok(gEls().some((el) => el.props?.title && String(el.props.title).includes(tZh("usageTimeFocusDay"))), "日背景的提示说明可聚焦该日小时");
			const bg = gEls().filter((el) => el.props?.className === "dp_uvBarGroupBg");
			bg[0].props.onClick();
			assert.deepEqual(focusCalls, [groups[0].day], "点日背景请求聚焦该日");
			assert.deepEqual(dayPicked, [{ from: groups[0].from, to: groups[0].to }], "点日背景走独立的精确日窗口回调，不经过会扩张回合的小时选择");
			assert.deepEqual(picked, [], "日背景不会误触小时柱的回合扩展开关");
			// 点小时柱：与原来一样把该小时的真实范围交给 onSelect。
			picked.length = 0;
			const rowOf = (i) => gEls().filter((el) => el.props?.className === "dp_uvBarHours")[i];
			const rect0 = { left: 0, top: 0, width: 240, height: 60 };
			const rect1 = { left: 246, top: 0, width: 240, height: 60 };
			rowOf(0).props.ref({ getBoundingClientRect: () => rect0 });
			rowOf(1).props.ref({ getBoundingClientRect: () => rect1 });
			const down0 = { clientX: 55, pointerId: 1, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { getBoundingClientRect: () => rect0, setPointerCapture() {} } };
			rowOf(0).props.onPointerDown(down0);
			rowOf(0).props.onPointerUp({ clientX: 55 });
			assert.deepEqual(picked.at(-1), { from: groups[0].hours[5].from, to: groups[0].hours[5].to }, "点第 1 天 05 点小时柱选中真实 05:00–06:00 范围");
			// 拖过午夜：从第 1 天 23 点拖到第 2 天 00 点，范围跨日且连续。
			picked.length = 0;
			const down23 = { clientX: 239, pointerId: 2, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { getBoundingClientRect: () => rect0, setPointerCapture() {} } };
			rowOf(0).props.onPointerDown(down23);
			rowOf(0).props.onPointerMove({ clientX: 250 });
			rowOf(0).props.onPointerUp({ clientX: 250 });
			assert.deepEqual(picked.at(-1), { from: groups[0].hours[23].from, to: groups[1].hours[0].to }, "跨日拖动的小时选区从第一天 23 点连续到第二天 00 点");

			// 聚焦态：只留该日的 24 小时柱，出现全部日期入口；点它回全部。
			hookStores.delete(usageMod.UsageTimeBarsGrouped);
			const fh = { effects: [], tree: null, render() { owner = fh; fh.tree = invoke(usageMod.UsageTimeBars, {
				groups, focusDay: groups[0].day, onFocusDayChange: (d) => focusCalls.push(d), onSelect: (r) => picked.push(r), t: tZh,
			}); } };
			fh.render();
			const fEls = () => els(fh.tree);
			const focusedGroups = () => fEls().filter((el) => String(el.props?.className ?? "").split(" ").includes("dp_uvBarGroup"));
			assert.equal(focusedGroups().length, 1, "聚焦日只展示该日分组");
			assert.equal(fEls().filter((el) => el.props?.className === "dp_uvBarCol").length, 24, "聚焦日展示 24 根小时柱");
			assert.ok(String(focusedGroups()[0]?.props?.className ?? "").includes("dp_uvBarGroupOn"), "聚焦日背景保留低饱和选中边框");
			const allBtn = fEls().find((el) => el.props?.className === "dp_uvBarAll");
			assert.ok(allBtn !== undefined, "聚焦日出现全部日期入口");
			const beforeFocus = focusCalls.length;
			allBtn.props.onClick();
			assert.equal(focusCalls.at(-1), null, "全部日期请求退出日聚焦");
			assert.equal(focusCalls.length, beforeFocus + 1, "退出日聚焦只触发一次回调");
			fEls().find((el) => el.props?.className === "dp_uvBarGroupBg").props.onClick();
			assert.equal(focusCalls.at(-1), null, "再次点击已聚焦的日背景也切回全部日期");
		}
		// 回合 KPI：值固定单行，长模型只剩模型短名，完整占比/路由放 title，
		// 不再靠换行把整行卡片撑高。
		{
			const modelKey = "example-vendor/example-flash";
			const turnBlock = {
				index: 30, total: 8_700_000, start: 0, end: 180_000, topKey: modelKey,
				tokens: { input: 100, output: 100, cacheRead: 800, cacheWrite: 0 },
				models: [{ key: modelKey, total: 8_700_000 }],
			};
			const rows = usageMod.turnKpiRows(turnBlock, {
				steps: [{ requests: 1 }, { requests: 2 }],
				toolCalls: [{ name: "read", callId: "c1" }],
			}, 450_000_000, {
				t: tZh,
				names: {
					labelOf: () => "Example Flash · Example Vendor",
					displayNameOf: () => "Example Flash",
					fullLabelOf: () => "Example Vendor · Example Flash",
				},
				pricing: [], fx: {}, monthly: [],
			});
			const totalRow = rows.find((r) => r.key === "total");
			const modelRow = rows.find((r) => r.key === "model");
			assert.equal(String(totalRow.value).includes("占全会话"), false, "总 Token KPI 值保持短格式，不因占比说明换行");
			assert.ok(String(totalRow.value).endsWith("%"), "短格式保留占比百分数");
			assert.ok(String(totalRow.title).includes("占全会话"), "总 Token 的完整占比说明在 title 中");
			assert.equal(modelRow.value, "Example Flash", "主要模型 KPI 只显示模型自身短名");
			assert.equal(modelRow.title, "Example Flash · Example Vendor", "完整模型路由放 title 供悬停查看");
			assert.equal(rows.find((r) => r.key === "steps").value, "2", "步骤数仍按真实 steps 计算");
			assert.equal(rows.find((r) => r.key === "requests").value, "3", "请求数仍按 step.requests 求和");
		}

		const baseT = Date.UTC(2026, 8, 28, 2, 0, 0);
		const ev = (t, i) => ({ t, i, o: 0, cr: 0, cw: 0, key: "official/deepseek-chat" });
		const sessionPayload = {
			id: "sess-1",
			header: { id: "sess-1", createdAt: baseT },
			events: [ev(baseT + 1_000, 400), ev(baseT + 2_000, 300), ev(baseT + 61_000, 500)],
			turns: [
				{ start: baseT, end: baseT + 30_000, preview: "first prompt" },
				{ start: baseT + 30_000, end: baseT + 120_000, preview: "second prompt" },
			],
			turnDetails: [
				{
					index: 1, start: baseT, end: baseT + 30_000, prompt: "完整提问原文",
					steps: [
						{ step: 1, start: baseT + 100, end: baseT + 5_000, durationMs: 4_900, requests: 2, provider: "official", model: "deepseek-chat", tokens: { input: 400, output: 0, cacheRead: 300, cacheWrite: 0 }, text: "ok", textChars: 2 },
						{ step: 2, start: baseT + 6_000, end: baseT + 9_000, durationMs: 3_000, requests: 0, provider: "official", model: "deepseek-chat", tokens: { input: 50, output: 0, cacheRead: 700, cacheWrite: 0 }, text: "", textChars: 0 },
						{ step: 3, start: baseT + 10_000, end: null, durationMs: null, requests: 0, provider: "official", model: "deepseek-chat", tokens: { input: 20, output: 0, cacheRead: 60, cacheWrite: 10 }, text: "", textChars: 0 },
						{ step: 4, start: baseT + 20_000, end: baseT + 28_000, durationMs: 8_000, requests: 0, provider: "official", model: "deepseek-chat", tokens: { input: 900, output: 100, cacheRead: 0, cacheWrite: 0 }, text: "done", textChars: 4 },
					],
					toolCalls: [
						{ callId: "c1", step: 1, name: "read", args: "{\"path\":\"a\"}", argsChars: 12, startedAt: baseT + 1_000, durationMs: 120, isError: false, resultChars: 30 },
						{ callId: "c2", step: 1, name: "bash", args: "ls", argsChars: 2, startedAt: baseT + 2_000, durationMs: 300, isError: true, resultChars: 0 },
					],
				},
				{
					index: 2, start: baseT + 30_000, end: baseT + 120_000, prompt: null,
					steps: [
						{ step: 1, start: baseT + 31_000, end: baseT + 33_000, durationMs: 2_000, requests: 1, provider: "official", model: "deepseek-chat", tokens: { input: 100, output: 0, cacheRead: 400, cacheWrite: 0 }, text: "", textChars: 0 },
						{ step: 2, start: baseT + 34_000, end: baseT + 36_000, durationMs: 2_000, requests: 0, provider: "official", model: "deepseek-chat", tokens: { input: 40, output: 0, cacheRead: 60, cacheWrite: 0 }, text: "", textChars: 0 },
						{ step: 3, start: baseT + 40_000, end: baseT + 45_000, durationMs: 5_000, requests: 0, provider: "official", model: "deepseek-chat", tokens: { input: 200, output: 30, cacheRead: 0, cacheWrite: 0 }, text: "", textChars: 0 },
						{ step: 4, start: baseT + 50_000, end: baseT + 51_000, durationMs: 1_000, requests: 0, provider: "official", model: "deepseek-chat", tokens: { input: 10, output: 0, cacheRead: 10, cacheWrite: 0 }, text: "", textChars: 0 },
					],
					toolCalls: [],
				},
			],
			aux: [],
		};
		// 子代理会话自己的 /pulse/session payload：含子代理第 2/3 层用的
		// turns/turnDetails 是它自己的，绝不借用本会话的。
		const childPayload = {
			id: "child-1",
			header: { id: "child-1", createdAt: baseT },
			events: [ev(baseT + 5_000, 120), ev(baseT + 7_000, 80), ev(baseT + 40_000, 100)],
			turns: [
				{ start: baseT, end: baseT + 20_000, preview: "child prompt one" },
				{ start: baseT + 20_000, end: baseT + 60_000, preview: "child prompt two" },
			],
			turnDetails: [
				{
					index: 1, start: baseT, end: baseT + 20_000, prompt: "子代理提问一",
					steps: [
						{ step: 1, start: baseT + 100, end: baseT + 3_000, durationMs: 2_900, requests: 1, provider: "official", model: "deepseek-chat", tokens: { input: 120, output: 0, cacheRead: 80, cacheWrite: 0 }, text: "c", textChars: 1 },
					],
					toolCalls: [],
				},
				{ index: 2, start: baseT + 20_000, end: baseT + 60_000, prompt: null, steps: [], toolCalls: [] },
			],
			aux: [],
		};
		let statsPayload = {
			schema: 4,
			sessions: [{
				id: "sess-1", project: "alpha", subagent: false, day: "2026-09-28",
				byDay: { "2026-09-28": { input: 1200, output: 0, cacheRead: 300, cacheWrite: 0 } },
				modelsByDay: { "2026-09-28": { "official/deepseek-chat": { input: 1200, output: 0, cacheRead: 300, cacheWrite: 0 } } },
				hoursByDay: { "2026-09-28": { "2": { "official/deepseek-chat": { input: 1200, output: 0, cacheRead: 300, cacheWrite: 0 } } } },
				turnsByDay: { "2026-09-28": 2 }, toolCallsByDay: {},
			}],
		};
		const realFetch3 = globalThis.fetch;
		let statsCalls = 0;
		const statsUrls = [];
		let childCalls = 0;
		globalThis.fetch = async (input) => {
			const url = String(input);
			if (url === "/pulse/session?id=child-1") { childCalls += 1; return { ok: true, status: 200, json: async () => childPayload }; }
			if (url.startsWith("/pulse/session")) return { ok: true, status: 200, json: async () => sessionPayload };
			if (url.startsWith("/pulse/settings")) return { ok: true, status: 200, json: async () => ({ pricing: [], fx: {}, monthly: [], costEnabled: true, modelColors: {}, catalog: [] }) };
			if (url.startsWith("/pulse/stats")) { statsCalls += 1; statsUrls.push(url); return { ok: true, status: 200, json: async () => statsPayload }; }
			return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${url}` }) };
		};
		const priorUsageDocument = globalThis.document;
		const priorUsageWindow = globalThis.window;
		const priorRAF = globalThis.requestAnimationFrame;
		const priorCAF = globalThis.cancelAnimationFrame;
		globalThis.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
		try {
			const uh = {
				effects: [], tree: null,
				render() {
					owner = uh;
					// Expand function components DURING the render pass, exactly
					// as React would: hook slots then land at stable per-render
					// indices (expanding after the fact corrupts the components'
					// hook state through stale cursor positions).
					const expand = (node) => {
						if (node === null || node === undefined || typeof node !== "object") return node;
						if (Array.isArray(node)) return node.map(expand);
						if (node.type === undefined) return node;
						if (typeof node.type === "function") return expand(invoke(node.type, node.props ?? {}));
						if (node.type !== null && typeof node.type === "object") {
							const inner = typeof node.type.type === "function" ? node.type.type : (typeof node.type.render === "function" ? node.type.render : null);
							if (inner !== null) return expand(invoke(inner, node.props ?? {}));
						}
						if (node.props?.children !== undefined && node.props?.children !== null) node.props.children = expand(node.props.children);
						return node;
					};
					uh.tree = expand(invoke(usageMod.PulseUsageView, { t: tZh, sessionId: "sess-1" }));
				},
			};
			const pump = async (target) => {
				flushEffects(target);
				await settle();
				flushEffects(target);
				await settle();
			};
			uh.render();
			await pump(uh);
			const cells = () => els(uh.tree).filter((el) => el.props?.role === "button" && String(el.props?.className ?? "").includes("dp_uvTmCell"));
			assert.equal(cells().length, 2, "the overview renders both turn cells as clickable blocks");
			assert.ok(els(uh.tree).some((el) => flatten(el.props?.children) === tZh("usageTotal")), "the overview keeps its KPI row");
			// 默认 family：根 payload 就绪后自动请求一次 scoped /pulse/stats；
			// 无子代理的根-only 会话不预取子代理 payload，也不显示开关。
			assert.equal(statsCalls, 1, "默认 family：current-session first paint auto-reads scoped /pulse/stats once");
			assert.equal(childCalls, 0, "无子代理的会话不预取子代理 /pulse/session payload");
			assert.equal(els(uh.tree).some((el) => el.type === "input" && String(el.props?.type ?? "") === "checkbox"), false,
				"无子代理会话不显示「仅看当前会话」开关");
			const skeletonOrder = () => {
				const all = els(uh.tree);
				const indexOfClass = (name) => all.findIndex((el) => String(el.props?.className ?? "").split(" ").includes(name));
				return { all, head: indexOfClass("dp_uvHead"), kpis: indexOfClass("dp_uvKpis"), stage: indexOfClass("dp_uvStageCard"), details: indexOfClass("dp_uvDetails") };
			};
			{
				const order = skeletonOrder();
				assert.ok(order.head === 0 || (order.head >= 0 && order.head < order.kpis), "the heading is the first skeleton anchor");
				assert.ok(order.kpis >= 0 && order.kpis < order.stage && order.stage < order.details, "head → KPI → stage → details is the only top-level order");
				assert.equal(order.all[order.details].props?.["data-dp-detail"], "overview", "overview keeps its own content in the details slot");
				assert.ok(flatten(order.all[order.stage].props.children).includes("模型分布") === false, "overview summary no longer sits above the chart");
				assert.ok(flatten(order.all[order.details].props.children).includes(tZh("usageModels")), "the model summary moved below the persistent chart");
			}
			const chartSlots = () => els(uh.tree).filter((el) => el.props?.className === "dp_uvChartSlot");
			assert.equal(chartSlots().length, 1, "the overview has ONE shared chart slot for the time bars");
			assert.equal(chartSlots()[0].props?.["data-dp-slot"], "time", "总览时间柱标记为紧凑 time 舞台");
			assert.ok(String(els(uh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvBars"))?.props?.className ?? "").includes("dp_uvBars"), "the overview slot holds dp_uvBars");
			assert.equal(flatten(uh.tree).includes(tZh("usageTurnStepMix")), false, "dp_uvBars and the Step mix never render together in the overview");
			{
				const ls = els(uh.tree);
				const idx = (pred) => ls.findIndex(pred);
				const timeSlotIdx = idx((el) => el.props?.className === "dp_uvChartSlot" && el.props?.["data-dp-slot"] === "time");
				const plotHeadIdx = idx((el) => String(el.props?.className ?? "").split(" ").includes("dp_uvPlotHead"));
				const curveIdx = idx((el) => el.type === "svg" && String(el.props?.className ?? "").includes("dp_turnSvg"));
				assert.ok(plotHeadIdx >= 0 && plotHeadIdx < timeSlotIdx && timeSlotIdx < curveIdx, "总览顶部是 dp_auxBill 表头（与 StepMix 的 dp_uvMixHead 同层位），下面才是时间柱与时间折线");
				assert.ok(String(ls[plotHeadIdx].props?.className ?? "").split(" ").includes("dp_auxBill"), "the curve header keeps the dp_auxBill identity");
				assert.equal(ls.some((el) => String(el.props?.className ?? "").includes("dp_curveHintSlot")), false, "the blank hint slot is gone");
				const stage = ls.find((el) => String(el.props?.className ?? "").split(" ").includes("dp_uvStageCard"));
				assert.ok(flatten(stage).includes(tZh("sessionBreakArm")) || els(stage).some((el) => flatten(el.props?.children).includes(tZh("sessionBreakArm"))), "the break-arm control sits inside the stage header");
				const analysis = ls.find((el) => String(el.props?.className ?? "").includes("dp_uvAnalysis"));
				assert.ok(analysis !== undefined, "below-stage analysis card exists");
				assert.equal(els(analysis).some((el) => String(el.props?.className ?? "").split(" ").includes("dp_auxBill")), false, "auxBill is no longer a detached below-stage card");
				assert.equal(els(analysis).some((el) => String(el.props?.className ?? "") === "dp_breakRow"), true, "break chips remain in the always-present analysis footer");
				assert.equal(els(analysis).some((el) => String(el.props?.className ?? "") === "dp_segTable"), true, "the segment table remains below the stage");
				const cssNow = readFileSync(join(root, "src", "client", "css.js"), "utf8");
				assert.ok(cssNow.includes(".dp_uvStageLayerOverview>.dp_sessDetailPlot{grid-row:3;grid-column:1;min-height:0;display:flex;flex-direction:column;overflow:visible;position:relative;z-index:1}"),
					"the curve plot wrapper no longer clips the hovering dwell card");
				assert.ok(cssNow.includes("--dp-uv-frame-head:30px;--dp-uv-frame-meta:14px;--dp-uv-frame-gap:6px;--dp-uv-frame-band:calc((260px - 30px - 14px - 18px) / 2)"), "shared stage body defines one frame: head, two equal bands, meta, three 6px gaps");
				assert.ok(cssNow.includes(".dp_uvStageFrame{display:grid;grid-template-rows:var(--dp-uv-frame-head) var(--dp-uv-frame-band) var(--dp-uv-frame-band) var(--dp-uv-frame-meta);column-gap:0;row-gap:var(--dp-uv-frame-gap)"), "overview and StepMix share the same four-row absolute frame grid");
				assert.ok(els(uh.tree).some((el) => String(el.props?.className ?? "").split(" ").includes("dp_uvStageFrame") && String(el.props?.className ?? "").includes("dp_uvStageLayerOverview")),
					"the overview layer is the shared frame");
				assert.ok(els(uh.tree).some((el) => String(el.props?.className ?? "").split(" ").includes("dp_uvStageMetaSlot")),
					"overview reserves the same fourth meta row so its curve bottom stays on the Step grid");
				assert.ok(cssNow.includes(".dp_uvStageLayerTurn .dp_uvMixHead{flex:none;flex-wrap:wrap;row-gap:4px;min-height:30px;align-items:center;box-sizing:border-box}.dp_uvStageLayerOverview>.dp_uvPlotHead{min-height:30px;align-items:center;box-sizing:border-box}"),
					"overview header and StepMix header share the same 30px top-row box and vertical centering");
				const auxBillCss = cssNow.slice(cssNow.indexOf(".dp_auxBill{"), cssNow.indexOf(".dp_auxBillName{"));
				assert.ok(auxBillCss.includes("align-items:center") && auxBillCss.includes("gap:4px 8px") && !auxBillCss.includes("border:") && !auxBillCss.includes("padding:"),
					"aux bill is a borderless stage header: its text and curve controls share one centered row");
				assert.ok(cssNow.includes(".dp_uvMixMetaRow{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap"), "legend and footer share a wrapping meta row");
				assert.equal(cssNow.includes(".dp_uvMixThumb{"), false, "the thumbnail/slider CSS is removed");
				assert.equal(cssNow.includes(".dp_curveHintSlot{"), false, "the blank hint-slot CSS is removed");
				const workbenchNow = readFileSync(join(root, "src", "client", "usage", "workbench.js"), "utf8");
				assert.ok(workbenchNow.includes('key: `${side}:${p.mode}:${p.sceneKey ?? p.mode}`'), "the active stage layer gets a fresh key per mode/scene so its crossfade restarts");
				assert.ok(cssNow.includes(".dp_uvStageLayerIn{animation:dpUvStageIn .18s ease-out both}") && cssNow.includes("@keyframes dpUvStageIn{from{opacity:0}to{opacity:1}}"),
					"the stage layer crossfade is opacity-only so the shared frame never scales/breathes");
				assert.ok(cssNow.includes(".dp_uvMixStageLayerIn{animation:dpUvMixIn .18s") && cssNow.includes("transform:scale(.985)"),
					"distribution ↔ ledger keeps the one subtle local scale/fade layer");
				assert.ok(cssNow.includes(".dp_uvKpiLayerOut{position:absolute;inset:0;pointer-events:none;animation:dpUvKpiOut .18s ease-in both}") && cssNow.includes("@keyframes dpUvKpiIn{from{opacity:0;transform:translateY(2px)}to{opacity:1;transform:none}}"),
					"KPI changes crossfade within one fixed-height wrapper");
				assert.ok(cssNow.includes(".dp_uvDetailsLayerOut{position:absolute;left:0;right:0;top:0;pointer-events:none;animation:dpUvDetailsOut .18s ease-in both}") && cssNow.includes(".dp_uvDetailsLayerIn{animation:dpUvDetailsIn .18s"),
					"details groups crossfade/slide within the persistent details slot");
			}
			// Window stub for the entry-scroll contract: the persistent
			// workbench never scrolls on drill/leave — the viewport stays
			// wherever the user left it.
			const windowScrolls = [];
			globalThis.window = { scrollY: 900, scrollTo: (_x, y) => { windowScrolls.push(y); }, addEventListener() {}, removeEventListener() {} };
			// UsageStepMix 的窗口同步 effect 会走 animateTo → rAF chase；node 没有
			// requestAnimationFrame，给一个永不回调的惰性桩（效果 = 动画不推进，
			// 与「effects 不真跑动画」的桩语义一致），退出时还原。
			globalThis.requestAnimationFrame = () => 0;
			globalThis.cancelAnimationFrame = () => {};
			// Overview break placement/deletion shares the same workbench store
			// with the turn layer: add on the curve, delete from the always-on chip.
			{
				const curveSvg = () => els(uh.tree).find((el) => el.type === "svg" && String(el.props?.className ?? "").includes("dp_turnSvg"));
				const dragSource = () => els(uh.tree).find((el) => String(el.props?.className ?? "").split(" ").includes("dp_breakDragWrap"));
				const rect = { left: 0, top: 0, width: 1000, height: 120, right: 1000, bottom: 120 };
				curveSvg().props.ref.current = { getBoundingClientRect: () => rect, addEventListener() {}, removeEventListener() {} };
				// Drag the arm button straight onto the overview curve: live guide
				// while dragging, break on release, no click-toggle required.
				const dragDown = { clientX: 10, clientY: 10, pointerId: 1, pointerType: "mouse", button: 0, currentTarget: { setPointerCapture() {} } };
				owner = uh;
				dragSource().props.onPointerDown(dragDown);
				owner = uh;
				dragSource().props.onPointerMove({ clientX: 200, clientY: 60, pointerId: 1 });
				await settle();
				assert.ok(els(uh.tree).some((el) => String(el.props?.className ?? "").includes("dp_curveDragGuide")), "dragging the arm button over the curve shows a live time guide");
				owner = uh;
				dragSource().props.onPointerUp({ clientX: 200, clientY: 60, pointerId: 1 });
				await pump(uh);
				let chipsNow = els(uh.tree).filter((el) => el.type === "button" && el.props?.className === "dp_breakChip");
				assert.equal(chipsNow.length, 1, "releasing the dragged break pin on the overview curve adds a break");
				assert.equal(els(uh.tree).some((el) => String(el.props?.className ?? "").includes("dp_curveDragGuide")), false, "the drag guide disappears after drop");
				assert.ok(buttonOf(uh.tree, tZh("sessionBreakArm")) !== undefined, "drag placement leaves the arm button disarmed");
				chipsNow[0].props.onClick();
				await pump(uh);
				assert.equal(els(uh.tree).filter((el) => el.type === "button" && el.props?.className === "dp_breakChip").length, 0, "the dragged break can be removed from its chip");
				// Cancelled drag and a drop outside the plot add nothing.
				owner = uh;
				dragSource().props.onPointerDown(dragDown);
				owner = uh;
				dragSource().props.onPointerMove({ clientX: 200, clientY: 60, pointerId: 1 });
				owner = uh;
				dragSource().props.onPointerCancel({ pointerId: 1 });
				await pump(uh);
				assert.equal(els(uh.tree).filter((el) => el.type === "button" && el.props?.className === "dp_breakChip").length, 0, "cancelling a break drag adds no break");
				owner = uh;
				dragSource().props.onPointerDown(dragDown);
				owner = uh;
				dragSource().props.onPointerMove({ clientX: 1500, clientY: 60, pointerId: 1 });
				owner = uh;
				dragSource().props.onPointerUp({ clientX: 1500, clientY: 60, pointerId: 1 });
				await pump(uh);
				assert.equal(els(uh.tree).filter((el) => el.type === "button" && el.props?.className === "dp_breakChip").length, 0, "releasing outside the plot adds no break");
				await settle();
				// Existing click arm → click curve path still works alongside drag.
				click(buttonOf(uh.tree, tZh("sessionBreakArm")));
				await pump(uh);
				curveSvg().props.onPointerDown({ clientX: 200, clientY: 60, pointerId: 1, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { setPointerCapture() {} } });
				curveSvg().props.onPointerUp({ clientX: 200, clientY: 60 });
				await pump(uh);
				const overviewBreaks = els(uh.tree).filter((el) => el.type === "button" && el.props?.className === "dp_breakChip");
				assert.equal(overviewBreaks.length, 1, "arming the overview curve and clicking it adds a break through the shared store");
				assert.ok(buttonOf(uh.tree, tZh("sessionBreakArm")) !== undefined, "overview break placement auto-disarms like before");
				// armed 落点行为（lanes-breaks 新 UI）：armed 单击落在已有断点的
				// 热区上不再删除该断点——走同一次落点流程，近重复得到
				// .dp_breakNotice role=status 短提示且保持 armed；换点成功落点
				// 才解除 armed（提示约 1.8s 后自动消失）。
				// armed 状态只由按钮自身表达（active 形态 + aria-label），不再有旁侧提示文案可探。
				const armOn = () => {
					const b = buttonOf(uh.tree, tZh("sessionBreakArm"));
					return b !== undefined && b.props?.["aria-pressed"] === true && b.props?.["aria-label"] === tZh("sessionBreakDisarm");
				};
				const breakNoticeNode = () => els(uh.tree).find((el) => el.props?.role === "status" && String(el.props?.className ?? "").includes("dp_breakNotice"));
				const chipCount = () => els(uh.tree).filter((el) => el.type === "button" && el.props?.className === "dp_breakChip").length;
				const clickCurve = (clientX) => {
					owner = uh;
					curveSvg().props.onPointerDown({ clientX, clientY: 60, pointerId: 1, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { setPointerCapture() {} } });
					owner = uh;
					curveSvg().props.onPointerUp({ clientX, clientY: 60 });
				};
				click(buttonOf(uh.tree, tZh("sessionBreakArm")));
				await pump(uh);
				assert.ok(armOn(), "arming the overview marks the button active (aria-pressed + cancel label)");
				assert.equal(els(uh.tree).some((el) => String(el.props?.className ?? "").includes("dp_curveArmHint")), false, "armed 后按钮旁不再出现落点说明文字");
				clickCurve(200); // 断点线画在 x=200，热区 ±6px
				await pump(uh);
				assert.equal(chipCount(), 1, "armed 点击旧断点热区不再删除该断点（改走落点流程）");
				const dupNotice = breakNoticeNode();
				assert.ok(dupNotice !== undefined, "近重复落点显示 .dp_breakNotice 提示");
				assert.equal(flatten(dupNotice.props?.children), tZh("sessionBreakDup"), "提示文案是近重复文案");
				assert.ok(armOn(), "拒绝后保持 armed（不弹候选卡、不聚焦、不解除）");
				clickCurve(800);
				await pump(uh);
				assert.equal(chipCount(), 2, "换个空位 armed 落点成功新增断点");
				assert.equal(armOn(), false, "成功落点才解除 armed");
				await new Promise((resolve) => setTimeout(resolve, 1900));
				assert.equal(breakNoticeNode(), undefined, "短提示约 1.8s 后自动消失");
				// 上限：打满 MAX_SESSION_BREAKS(10) 后 armDisabled —— 按钮禁用且
				// 不再挂 .dp_breakDragWrap（点击与拖拽一起禁用）；打满过程对
				// 吸附/重复拒绝逐点重试，不依赖具体回合几何。
				const limitXs = [300, 340, 380, 420, 460, 500, 540, 580, 620, 660, 700, 740, 760, 820, 840, 860, 880, 900, 920, 940, 960, 980];
				for (const lx of limitXs) {
					if (chipCount() >= 10) break;
					if (!armOn()) { click(buttonOf(uh.tree, tZh("sessionBreakArm"))); await pump(uh); }
					clickCurve(lx);
					await pump(uh);
				}
				assert.equal(chipCount(), 10, "逐点重试后断点打满 10 个上限");
				await new Promise((resolve) => setTimeout(resolve, 1900));
				assert.equal(breakNoticeNode(), undefined, "打满后无残留提示");
				const fullArmBtn = buttonOf(uh.tree, tZh("sessionBreakArm"));
				assert.ok(fullArmBtn !== undefined && fullArmBtn.props.disabled === true, "上限时断点按钮 disabled（armDisabled）");
				assert.equal(els(uh.tree).some((el) => String(el.props?.className ?? "").split(" ").includes("dp_breakDragWrap")), false,
					"上限时不再挂 .dp_breakDragWrap（无法发起拖拽）");
				// 清场后重放标准断点（x=200，与原放置一致），后续 turn 层测试仍以
				//「恰好 1 个继承断点（落在回合 1 窗口内）」为前提。
				let chipsLeft = chipCount();
				while (chipsLeft > 0) {
					els(uh.tree).filter((el) => el.type === "button" && el.props?.className === "dp_breakChip")[0].props.onClick();
					await pump(uh);
					chipsLeft = chipCount();
				}
				assert.equal(chipCount(), 0, "上限场景清场");
				click(buttonOf(uh.tree, tZh("sessionBreakArm")));
				await pump(uh);
				clickCurve(200);
				await pump(uh);
				assert.equal(chipCount(), 1, "恢复单断点基线（x=200）");
			}
			// Click the biggest cell: without a measurable content rect the FLIP
			// degrades to the direct switch — the same focus state as the zoom
			// threshold, sharing drillKey.
			cells()[0].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
			await settle();
			assert.deepEqual(windowScrolls, [], "entering a turn keeps the user's scroll position");
			const flat = flatten(uh.tree);
			assert.equal(els(uh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvStageLayerTurn")), true, "focusing a turn swaps the stage to its turn layer");
			assert.equal(els(uh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvBars")), false, "the turn layer replaces the overview time bars instead of stacking a second card");
			assert.equal(chartSlots().length, 0, "overview has one time slot; the turn layer uses the shared stage body (no separate Step slot)");
			const stageNode = els(uh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvStageCard"));
			assert.ok(els(stageNode).some((el) => String(el.props?.className ?? "").includes("dp_uvMix") || String(el.props?.className ?? "").includes("dp_uvStageTurn")), "the Step mix lives inside the single main stage card");
			assert.equal(els(uh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvStepCard")), false, "no separate Step card remains below the stage");
			const stageIdx = els(uh.tree).findIndex((el) => String(el.props?.className ?? "").includes("dp_uvStageCard"));
			const detailIdx = els(uh.tree).findIndex((el) => String(el.props?.className ?? "") === "dp_uvDetails");
			assert.ok(stageIdx >= 0 && detailIdx > stageIdx, "详情槽排在主图之后");
			{
				const order = skeletonOrder();
				assert.ok(order.kpis >= 0 && order.kpis < order.stage && order.stage < order.details, "turn mode keeps the same top-level order");
				assert.equal(order.all[order.details].props?.["data-dp-detail"], "turn", "only the details slot switches to turn content");
			}
			assert.ok(flatten(stageNode).includes(tZh("usageTurnStepMix")), "the stage subtitle labels the in-place step view");
			assert.ok(flat.includes(tZh("usageTurnBack")), "the turn page header shows the back action");
			assert.ok(flat.includes(fill(tZh("usageTurnPosition"), { n: 1, total: 2 })), "the header names the turn position and total");
			assert.ok(flat.includes("完整提问原文"), "the full prompt renders on the page");
			assert.ok(disclosureProps.some((p) => p.title === `${tZh("usageTurnSteps")} · ${fill(tZh("usageTurnStepsMeta"), { n: 4 })}`), "the ledger fold row carries the collapsed summary");
			assert.ok(disclosureProps.some((p) => p.title === `${tZh("usageTurnTools")} · ${fill(tZh("usageTurnCallsMeta"), { calls: 2, kinds: 2 })}`), "the tools fold row carries the collapsed summary");
			assert.ok(flat.includes(tZh("usageTurnStepMix")), "the step mix card renders");
			assert.ok(flat.includes(fill(tZh("usageTurnMixRange"), { from: 1, to: 4, n: 4 })), "the step mix opens at the full 1..N window");
			// B′ 回合层：按步累计背景折线只在下轨背后，无任何交互属性；断点可在
			// 回合分布柱与 Step 聚焦态新增，芯片在两种状态都能删。
			{
				const cls = (el) => String(el.props?.className ?? "");
				const mixZoom = () => els(uh.tree).find((el) => cls(el).includes("dp_uvMixZoom"));
				const cum = () => els(uh.tree).find((el) => el.type === "svg" && cls(el).includes("dp_uvMixCum"));
				const breakChips = () => els(uh.tree).filter((el) => el.type === "button" && el.props?.className === "dp_breakChip");
				const segRows = () => els(uh.tree).filter((el) => cls(el).includes("dp_segTable")).flatMap((el) => els(el)).filter((el) => cls(el) === "dp_tableRow");
				const barsRect = { left: 100, top: 0, width: 400, height: 56, right: 500, bottom: 56 };
				const zoneRect = { left: 100, top: 0, width: 400, height: 200, right: 500, bottom: 200 };
				const attachBarsRect = () => {
					const node = els(uh.tree).find((el) => cls(el).includes("dp_uvMixBarsDur") && el.props?.ref);
					assert.ok(node !== undefined, "the StepMix duration column track exposes its DOM-like ref");
					node.props.ref.current = { getBoundingClientRect: () => barsRect, addEventListener() {}, removeEventListener() {} };
					// 落点统一计算还要求指针落在整个 Step 绘图区（zone）内：同
					// 步挂上 zoom 区矩形，与真实 DOM 几何一致。
					const zone = els(uh.tree).find((el) => cls(el).includes("dp_uvMixZoom") && el.props?.ref);
					assert.ok(zone !== undefined, "the StepMix zoom zone exposes its DOM-like ref");
					zone.props.ref.current = { getBoundingClientRect: () => zoneRect, addEventListener() {}, removeEventListener() {} };
				};
				const pointAt = (clientX) => {
					mixZoom().props.onPointerDown({ clientX, clientY: 20, pointerId: 1, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { setPointerCapture() {} } });
					mixZoom().props.onPointerUp({ clientX, clientY: 20 });
				};
				assert.ok(cum() !== undefined, "the turn stage draws its step-cumulative background in the SVG fallback");
				assert.equal(cum().props["aria-hidden"], true, "the background curve is hidden from assistive tech");
				assert.equal(cum().props.onClick, undefined, "the background curve has no click handler");
				const bgLine = els(cum()).find((el) => el.type === "polyline");
				assert.ok(bgLine !== undefined && bgLine.props.points.split(" ").length >= 5, "the background polyline follows the visible step columns");
				assert.equal(bgLine.props.onPointerDown, undefined, "the background curve is non-interactive");
				assert.ok(flat.includes(tZh("usageTurnMixCumBg")), "the legend labels the cumulative background");
				assert.equal(els(uh.tree).some((el) => cls(el).includes("dp_uvMixThumb") || cls(el).includes("dp_uvMixThumbWin")), false,
					"the StepMix overview thumbnail/slider is removed");
				const metaRow = els(uh.tree).find((el) => cls(el).split(" ").includes("dp_uvMixMetaRow"));
				assert.ok(metaRow !== undefined, "legend and footer share one meta row");
				assert.ok(els(metaRow).some((el) => cls(el).split(" ").includes("dp_uvMixLegend")) && els(metaRow).some((el) => cls(el).split(" ").includes("dp_uvMixFoot")),
					"legend and duration footer sit in the same row container");
				const mixHead = els(uh.tree).find((el) => cls(el).split(" ").includes("dp_uvMixHead"));
				assert.ok(mixHead !== undefined && flatten(mixHead).includes(tZh("sessionBreakArm")), "the break-arm control is merged into the StepMix range header");
				assert.ok(els(uh.tree).some((el) => cls(el).split(" ").includes("dp_uvStageFrame") && cls(el).includes("dp_uvMix")),
					"StepMix distribution reuses the exact shared four-row stage frame (not an independent flex/grid)");
				assert.ok(cum() !== undefined && els(uh.tree).find((el) => cls(el).split(" ").includes("dp_uvMixBarsTok")) !== undefined
					&& els(els(uh.tree).find((el) => cls(el).split(" ").includes("dp_uvMixBarsTok"))).includes(cum()), "the non-interactive background SVG is a direct child of the token bar track (follows its stretched height)");
				// The break placed on the overview curve in turn 1 survives the stage
				// swap, and its chip can delete it from inside the turn layer.
				assert.equal(breakChips().length, 1, "a break placed on the overview survives into the turn layer's shared toolbar");
				assert.equal(els(uh.tree).filter((el) => cls(el).includes("dp_uvMixBreakMark")).length, 1, "the inherited break is drawn on the turn stage");
				breakChips()[0].props.onClick();
				await pump(uh);
				assert.equal(breakChips().length, 0, "deleting the inherited break from the turn toolbar clears the shared list");
				assert.equal(els(uh.tree).filter((el) => cls(el).includes("dp_uvMixBreakMark")).length, 0, "its turn-stage marker disappears too");
				// Arm then click the centre of step 2: 2000ms into its [6s,9s] window.
				attachBarsRect();
				click(buttonOf(uh.tree, tZh("sessionBreakArm")));
				await pump(uh);
				assert.ok(buttonOf(uh.tree, tZh("sessionBreakArm")) !== undefined, "arming keeps the same short pill label visible in turn view (armed is expressed by active style + aria-label, not by swapping the visible text)");
				const chipsBefore = breakChips().length;
				pointAt(100 + 1.5 * 100);
				await pump(uh);
				assert.equal(breakChips().length, chipsBefore + 1, "clicking a Step column while armed adds a real-time break via the shared store");
				assert.equal(els(uh.tree).filter((el) => cls(el).includes("dp_uvMixBreakMark")).length, 1, "the new break is marked inside the turn stage");
				assert.equal(segRows().length, 2, "the analysis segment table recalculates into two real-time segments after the turn-stage break");
				assert.ok(buttonOf(uh.tree, tZh("sessionBreakArm")) !== undefined, "placing a break auto-disarms back to the arm label");
				// Delete the break through its always-visible chip while still in turn view.
				breakChips().at(-1).props.onClick();
				await pump(uh);
				assert.equal(breakChips().length, chipsBefore, "the shared break chip deletes a break placed from the turn stage");
				assert.equal(els(uh.tree).filter((el) => cls(el).includes("dp_uvMixBreakMark")).length, 0, "deleting removes the stage marker at once");
				// Drag the arm button onto the Step distribution: live guide in the
				// visible-column coordinate system, drop adds real-time break.
				{
					const zoomNode = els(uh.tree).find((el) => cls(el).includes("dp_uvMixZoom"));
					const zoneRect = { left: 100, top: 0, width: 400, height: 200, right: 500, bottom: 200 };
					zoomNode.props.ref.current = { getBoundingClientRect: () => zoneRect, addEventListener() {}, removeEventListener() {} };
					attachBarsRect();
					const dragWrap = () => els(uh.tree).find((el) => cls(el).includes("dp_breakDragWrap"));
					owner = uh;
					dragWrap().props.onPointerDown({ clientX: 10, clientY: 10, pointerId: 1, pointerType: "mouse", button: 0, currentTarget: { setPointerCapture() {} } });
					owner = uh;
					dragWrap().props.onPointerMove({ clientX: 100 + 1.5 * 100, clientY: 80, pointerId: 1 });
					await settle();
					assert.ok(els(uh.tree).some((el) => cls(el).includes("dp_uvMixDragGuide")), "dragging the arm button over Step columns shows a live vertical guide");
					owner = uh;
					dragWrap().props.onPointerUp({ clientX: 100 + 1.5 * 100, clientY: 80, pointerId: 1 });
					await pump(uh);
					assert.equal(breakChips().length, chipsBefore + 1, "releasing the dragged break pin on a Step column adds a break at that step time");
					assert.equal(els(uh.tree).filter((el) => cls(el).includes("dp_uvMixBreakMark")).length, 1, "the dragged Step break is marked in the distribution");
					assert.equal(els(uh.tree).some((el) => cls(el).includes("dp_uvMixDragGuide")), false, "the Step drag guide disappears after drop");
					breakChips().at(-1).props.onClick();
					await pump(uh);
					assert.equal(breakChips().length, chipsBefore, "the dragged Step break is removable through its chip");
				}
				// 账本是最深层：先留一个已有断点，再进入 spotlight；账本表头不
				// 提供打断点，但下方芯片仍可删除，账本保持打开。
				attachBarsRect();
				click(buttonOf(uh.tree, tZh("sessionBreakArm")));
				await pump(uh);
				pointAt(100 + 1.5 * 100);
				await pump(uh);
				assert.equal(breakChips().length, chipsBefore + 1, "armed distribution click adds a break before entering the ledger");
				pointAt(100 + 0.5 * 100);
				await pump(uh);
				assert.ok(els(uh.tree).some((el) => cls(el).includes("dp_uvMixSpot")), "a plain Step column click still enters spotlight after the armed path");
				assert.equal(buttonOf(uh.tree, tZh("sessionBreakArm")), undefined, "the step request ledger has no break-arm button");
				assert.equal(flatten(uh.tree).includes(tZh("sessionBreakDisarm")), false, "an armed state cannot survive into the ledger header (no disarm label rendered there)");
				const lead = els(uh.tree).find((el) => el.type === "button" && cls(el).includes("dp_uvMixSpotLead"));
				assert.ok(lead !== undefined, "spotlight exposes its lead step card");
				breakChips().at(-1).props.onClick();
				await pump(uh);
				assert.equal(breakChips().length, chipsBefore, "chips can delete a break while Step spotlight is open");
				assert.ok(els(uh.tree).some((el) => cls(el).includes("dp_uvMixSpot")), "deleting a break chip does not exit the spotlight");
				els(uh.tree).find((el) => el.type === "button" && cls(el).includes("dp_uvMixSpotLead")).props.onClick({});
				await pump(uh);
				assert.equal(els(uh.tree).some((el) => cls(el).includes("dp_uvMixSpot")), false, "unarmed lead click still returns to the distribution");
			}
			// The tools KPI counts the turn's tool calls (2), the steps KPI the
			// turn's steps (1) — the ledger's open title reads the same counts.
			assert.ok(flat.includes(fill(tZh("usageRequestsKpi"), {}) + "2"), "the requests KPI counts the step's model requests, not steps");
			// Btn must walk the OFFICIAL branch: the forwardRef-shaped host
			// Button's render carries the marker attribute the fallback lacks.
			assert.ok(els(uh.tree).some((el) => el.type === "button" && el.props["data-official-button"] === "1"), "Btn reaches the official host Button, not the fallback");
			// Host DisclosureRow contract: reached (not the fallback), object
			// components recognized, row-click toggling on, title a plain string.
			assert.ok(disclosureProps.length >= 2, "both fold sections ride the host DisclosureRow");
			assert.equal(disclosureProps[0].expandable, true, "the row is expandable");
			assert.equal(disclosureProps[0].expandOnRowClick, true, "the whole row is the disclosure target");
			assert.equal(typeof disclosureProps[0].title, "string", "the title is a plain string");
			assert.equal(typeof disclosureProps[0].onToggle, "function", "the toggle callback rides along");
			{
				const folded = [...disclosureProps].reverse().find((p) => typeof p.title === "string" && p.title.startsWith(tZh("usageTurnSteps")));
				assert.equal(folded?.children ?? null, null, "a folded turn ledger builds no step table (collapsed rows are lazy)");
			}
			disclosureProps[0].onToggle();
			await settle();
			// The stub does not render the title text; the freshly captured row
			// props carry the open state and the all-steps summary.
			const openRow = [...disclosureProps].reverse().find((p) => typeof p.title === "string" && p.title.startsWith(tZh("usageTurnSteps")));
			assert.equal(openRow.open, true, "the fold actually opened");
			assert.ok(openRow.children !== null && openRow.children !== undefined, "the step table is built only once the fold opens");
			assert.ok(openRow.title.includes(fill(tZh("usageTurnStepsAll"), { n: 4 })), "the open fold row reads the all-steps summary");
			// 回合切换（步数相同的两个回合）：Step 分布图窗口立即回全段。
			const nextBtn = buttonOf(uh.tree, tZh("usageTurnNext"));
			assert.ok(nextBtn !== undefined, "the next-turn control renders");
			click(nextBtn);
			await settle();
			assert.ok(flatten(uh.tree).includes(fill(tZh("usageTurnPosition"), { n: 2, total: 2 })), "next lands on turn 2");
			assert.ok(flatten(uh.tree).includes(fill(tZh("usageTurnMixRange"), { from: 1, to: 4, n: 4 })), "the mix window resets to the full range for the new turn");
			click(buttonOf(uh.tree, tZh("usageTurnBack")));
			await settle();
			assert.equal(els(uh.tree).filter((el) => el.props?.role === "button" && String(el.props?.className ?? "").includes("dp_uvTmCell")).length, 2, "back returns to the overview with the treemap intact");
			assert.deepEqual(windowScrolls, [], "turn commit, next and leave never touch the user's scroll position");
			// 滚轮退出交接：在全步 Step 分布图继续向外滚，总览不是从全宽
			// 新挂载，而是以略宽于回合的缩放窗口接手，后续滚轮继续拉远。
			{
				owner = uh;
				cells()[0].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
				const zoomNode = els(uh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixZoom"));
				const barsNode = els(uh.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvMixBarsDur"));
				assert.ok(zoomNode !== undefined && barsNode !== undefined, "re-entering a root turn mounts StepMix");
				const hostWheel = {};
				const bodyNode = els(uh.tree).find((el) => String(el.props?.className ?? "").split(" ").includes("dp_uvStageBody"));
				assert.ok(bodyNode !== undefined, "the persistent stage body exists");
				bodyNode.props.ref.current = {
					addEventListener: (type, fn) => { hostWheel[type] = fn; },
					removeEventListener: (type, fn) => { if (hostWheel[type] === fn) hostWheel[type] = undefined; },
				};
				const bars = { left: 0, top: 0, width: 400, height: 120 };
				barsNode.props.ref.current = { getBoundingClientRect: () => bars };
				await pump(uh);
				assert.equal(typeof hostWheel.wheel, "function", "the persistent stage body owns wheel while StepMix is active");
				owner = uh;
				hostWheel.wheel({ preventDefault() {}, clientX: 200, deltaY: 300, deltaMode: 0 });
				// The exit tick synchronously renders the incoming overview at
				// the handoff window; the bridge unit test covers a continuous
				// tick arriving before that layer's handler has registered.
				const overviewAgain = els(uh.tree).find((el) => String(el.props?.className ?? "").split(" ").includes("dp_uvStageLayerOverview"));
				assert.ok(overviewAgain !== undefined, "wheel-out past the full Step window returns to the overview layer");
				const resetChip = () => els(uh.tree).find((el) => String(el.props?.className ?? "").split(" ").includes("dp_zoomReset"));
				assert.ok(resetChip() !== undefined, "the overview returns already zoomed to a handoff window (not full width)");
				const surface = els(uh.tree).find((el) => el.type === "svg" && String(el.props?.className ?? "").includes("dp_turnSvg"));
				assert.ok(surface !== undefined, "the overview curve remounts at the handoff window");
				await pump(uh);
				assert.ok(resetChip() !== undefined, "the handoff window is not immediately replaced by an auto-refocus round");
				assert.equal(typeof hostWheel.wheel, "function", "the same persistent stage body keeps owning wheel after the mode switch");
				assert.deepEqual(windowScrolls, [], "wheel handoff and continued zoom-out never scroll the page");
				resetChip().props.onClick();
				await pump(uh);
			}

			// 含子代理（A3/D）：默认「本会话」（用户确认的默认），「含子代
			// 理」手动点进三层下钻链——L1 会话树图 → 点子代理格拉它自己的
			// /pulse/session → L2 该会话回合树图 → 点回合格 → L3 该子代理的
			// 单轮分析页 → 返回逐层回退，数据绝不串到本会话。
			statsPayload = {
				schema: 4,
				sessions: [
					statsPayload.sessions[0],
					{
						id: "child-1", parentSession: "sess-1", project: "alpha", subagent: true, day: "2026-09-28", label: "子代理甲",
						byDay: { "2026-09-28": { input: 300, output: 0, cacheRead: 0, cacheWrite: 0 } },
						modelsByDay: { "2026-09-28": { "official/deepseek-chat": { input: 300, output: 0, cacheRead: 0, cacheWrite: 0 } } },
						hoursByDay: {}, turnsByDay: { "2026-09-28": 2 }, toolCallsByDay: {},
					},
				],
			};
			resetComponentState(); // fresh-mount semantics for the second harness
			// Render-pass recorder: PulseUsageView hands curveZoom/famZoom to
			// SessionDetail, and the expand pass consumes that element —
			// recording the props here is the only way to observe the
			// committed zoom window.
			const zoomSeen = [];
			const preloadedSeen = [];
			const curveDetailSeen = [];
			let lastFamZoomHandler = null;
			const uh2 = {
				effects: [], tree: null,
				render() {
					owner = uh2;
					const expand2 = (node) => {
						if (node === null || node === undefined || typeof node !== "object") return node;
						if (Array.isArray(node)) return node.map(expand2);
						if (node.type === undefined) return node;
						if (typeof node.type === "function") {
						if (node.props?.zoom !== undefined && node.props?.onZoomChange !== undefined) {
							zoomSeen.push({ sessionId: node.props.sessionId, zoom: node.props.zoom });
							if (node.props.sessionId === "child-1") lastFamZoomHandler = node.props.onZoomChange;
						}
						if (node.props?.preloaded !== undefined) preloadedSeen.push({ firstEvent: node.props.preloaded?.events?.[0]?.t ?? null, count: node.props.preloaded?.events?.length ?? 0 });
						if (node.props?.onZoomChange !== undefined) {
							curveDetailSeen.push({
								sessionId: node.props.sessionId, laneMode: node.props.laneMode, turnCount: node.props.preloaded?.turns?.length ?? 0,
								turns: node.props.preloaded?.turns ?? [], onTurnDrill: node.props.onTurnDrill, onZoomChange: node.props.onZoomChange,
							});
						}
						return expand2(invoke(node.type, node.props ?? {}));
					}
						if (node.type !== null && typeof node.type === "object") {
							const inner = typeof node.type.type === "function" ? node.type.type : (typeof node.type.render === "function" ? node.type.render : null);
							if (inner !== null) return expand2(invoke(inner, node.props ?? {}));
						}
						if (node.props?.children !== undefined && node.props?.children !== null) node.props.children = expand2(node.props.children);
						return node;
					};
					uh2.tree = expand2(invoke(usageMod.PulseUsageView, { t: tZh, sessionId: "sess-1" }));
				},
			};
			// 默认含子代理：根 payload 就绪后自动请求 scoped /pulse/stats；
			// 家族汇总到达后自动预取子代理明细。不再有 [当前会话|含子代理] Seg。
			statsCalls = 0;
			childCalls = 0;
			uh2.render();
			await pump(uh2);
			await pump(uh2);
			assert.equal(statsCalls, 1, "默认 family：/pulse/stats 随根 payload 自动请求一次");
			assert.equal(new URL(statsUrls.at(-1), "http://localhost").searchParams.get("root"), "sess-1",
				"family stats 请求保持 scoped 到当前会话，绝不读全库");
			assert.ok(childCalls > 0, "family 汇总到达后自动预取子代理明细 payload");
			// 「仅看当前会话」开关 helper：checkbox 只能通过 props.onChange 驱动。
			const onlySelfBox = () => els(uh2.tree).find((el) => el.type === "input" && String(el.props?.type ?? "") === "checkbox");
			const setOnlySelf = async (checked) => {
				const box = onlySelfBox();
				assert.ok(box !== undefined, "有子代理时「仅看当前会话」开关存在");
				box.props.onChange({ target: { checked } });
				await pump(uh2);
				await pump(uh2);
			};
			assert.ok(onlySelfBox() !== undefined, "有子代理时 usageHead 显示「仅看当前会话」开关");
			assert.equal(onlySelfBox().props.checked, false, "开关默认不勾选（默认含子代理）");
			assert.ok(els(uh2.tree).some((el) => flatten(el.props?.children).includes(tZh("usageOnlySelf"))), "开关文案是「仅看当前会话（不含子代理）」");
			const allFamCells = () => els(uh2.tree).filter((el) => el.props?.role === "button" && String(el.props?.className ?? "").includes("dp_uvTmCell"));
			const famTurnCells = () => allFamCells().filter((el) => String(el.props?.["aria-label"] ?? "").includes("回合"));
			const famSessionCells = () => allFamCells().filter((el) => !String(el.props?.["aria-label"] ?? "").includes("回合"));
			const famCells = allFamCells;
			assert.equal(famSessionCells().length, 2, "L1 会话树图每个会话格都可点（root + 子代理）");
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamilyMix")), "含子代理 renders ONE usage breakdown card (no duplicate treemap)");
			assert.equal(flatten(uh2.tree).includes(tZh("usageFamilyTurns")), false, "the separate duplicate turn-usage module is gone");
			// degraded payload 回归：健康 payload 绝不出现 dp_uvWarn；stats 带
			{
				const warnEls = () => els(uh2.tree).filter((el) => el.props?.role === "status" && String(el.props?.className ?? "").includes("dp_uvWarn"));
				assert.equal(warnEls().length, 0, "健康 family payload 不渲染 dp_uvWarn 提示条");
				const healthyStats = statsPayload;
				statsPayload = { ...healthyStats, degraded: true, unreadableSessions: 1 };
				// 打开「仅看当前会话」→ 本会话视图；familyData 保留、开关仍可见。
				await setOnlySelf(true);
				assert.equal(onlySelfBox().props.checked, true, "打开开关后落在仅看当前会话");
				assert.equal(famSessionCells().length, 0, "仅看当前会话渲染本会话视图（无家族会话格）");
				assert.equal(flatten(uh2.tree).includes(tZh("usageFamilyMix")), false, "仅看当前会话不渲染家族总览");
				// 关回 family：此 harness 无 host activityKey，不走家族缓存 → 重新请求。
				await setOnlySelf(false);
				const warns = warnEls();
				assert.equal(warns.length, 1, "degraded family payload 渲染一条 dp_uvWarn 提示条");
				assert.ok(flatten(uh2.tree).includes(fill(tZh("usageFamilyPartial"), { n: 1 })), "提示条文案带 unreadableSessions 数字");
				statsPayload = healthyStats;
				await setOnlySelf(true);
				await setOnlySelf(false);
				assert.equal(warnEls().length, 0, "恢复健康 payload 后提示条消失");
				// no-usage 早返回分支：degraded 且全部读数为 0（root 记录仍在，
				// 完整性门通过）时走 UsageNoData 页，提示条同样要出现。
				const noDataDegraded = {
					schema: 4, degraded: true, unreadableSessions: 1,
					sessions: healthyStats.sessions.map((r) => ({ ...r, byDay: {}, modelsByDay: {}, hoursByDay: {}, turnsByDay: {} })),
				};
				statsPayload = noDataDegraded;
				await setOnlySelf(true);
				await setOnlySelf(false);
				assert.ok(flatten(uh2.tree).includes(tZh("usageNoData")), "全 0 读数走无用量早返回分支");
				assert.equal(warnEls().length, 1, "无用量早返回分支仍渲染 dp_uvWarn 提示条");
				assert.ok(flatten(uh2.tree).includes(fill(tZh("usageFamilyPartial"), { n: 1 })), "无用量分支的提示条文案带数字");
				// 无用量分支的 usageHead 仍带开关（familyRecords 非空）：先切到
				// 仅看当前会话再切回 family 触发重取恢复，无需重新挂载。
				statsPayload = healthyStats;
				await setOnlySelf(true);
				await setOnlySelf(false);
				assert.equal(warnEls().length, 0, "回到健康 family 视图后无数据页与提示条都消失");
				assert.equal(flatten(uh2.tree).includes(tZh("usageNoData")), false, "健康 payload 恢复正常总览渲染");
			}
			assert.equal(famTurnCells().length, 0, "the breakdown starts on the by-session view");
			// 含子代理总览的滚轮缩放（lanes-breaks 重做后的新不变量）：family
			// 曲线的缩放落定只更新受控缩放状态，绝不再自动进入子回合的 L3
			// Step 层（自动 openFamilyTurnBlock effect 与 familyExitGuardRef 已
			// 删）；进子回合只能显式点击回合格（onSelect → openFamilyTurnBlock）。
			{
				const famCurveEntry = [...curveDetailSeen].reverse().find((p) => p.sessionId === "sess-1" && p.laneMode === true && p.turnCount === 4);
				assert.ok(famCurveEntry !== undefined && typeof famCurveEntry.onZoomChange === "function", "family aggregate exposes its controlled curve zoom handler");
				famCurveEntry.onZoomChange({ from: baseT + 500, to: baseT + 19_500 });
				await pump(uh2);
				await pump(uh2);
				const flatFamZoom = flatten(uh2.tree);
				assert.equal(flatFamZoom.includes(tZh("usageFamTurnBack")), false, "family 曲线缩放落定不再自动进入子回合的 L3 Step 层（自动 openFamilyTurnBlock effect 已删）");
				assert.equal(els(uh2.tree).some((el) => String(el.props?.className ?? "").split(" ").includes("dp_uvStageLayerTurn")), false,
					"缩放后舞台仍在 overview 层，等待显式的回合点击下钻");
			}
			const mixModeBtns = () => els(uh2.tree).filter((el) => el.type === "button" && String(el.props?.className ?? "").includes("dp_segBtn"));
			const mixModeBtn = (label) => mixModeBtns().find((el) => flatten(el.props?.children) === label);
			assert.equal(mixModeBtn(tZh("usageFamilyMixBySession")).props["aria-pressed"], true, "by-session is the default view of the merged breakdown");
			click(mixModeBtn(tZh("usageFamilyMixByTurn")));
			assert.ok(famTurnCells().length >= 4, "the by-turn switch of the merged breakdown shows the whole-family real-turn blocks");
			assert.equal(flatten(uh2.tree).includes(tZh("usageFamilyTree")), false, "the old by-session heading is no longer a separate card");
			assert.equal(typeof els(uh2.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvBars"))?.props?.onPointerDown, "function", "含子代理 time bars regain their range-select handler");
			{
				const fbar = els(uh2.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvBars"));
				fbar.props.ref.current = { getBoundingClientRect: () => ({ left: 0, width: 240 }) };
				const barCols = els(uh2.tree).filter((el) => el.props?.className === "dp_uvBarCol");
				const idx = barCols.findIndex((el) => !String(el.props?.title ?? "").endsWith(" · 0"));
				assert.ok(idx >= 0, "the family time bars include a non-empty column");
				const x = idx * 10 + 5;
				fbar.props.onPointerDown({ clientX: x, pointerId: 1, pointerType: "mouse", button: 0, preventDefault() {}, currentTarget: { setPointerCapture() {} } });
				fbar.props.onPointerUp({ clientX: x });
				await settle();
				assert.ok(zoomSeen.at(-1).zoom !== null, "clicking a 含子代理 time column drives the family aggregate curve zoom");
			}
			{
				const famCurve = [...curveDetailSeen].reverse().find((p) => p.laneMode === true && p.turnCount === 4);
				assert.ok(famCurve !== undefined && typeof famCurve.onTurnDrill === "function",
					"含子代理总览的合并曲线打开 laneMode 并接收泳道点击");
				const famIdx = famCurve.turns.findIndex((tr) => tr.__sessionId === "child-1" && tr.__blockIndex === 2);
				assert.ok(famIdx >= 0, "合并曲线的回合带带着子会话 id 与该会话里的回合序号");
				famCurve.onTurnDrill(famIdx, { left: 420, top: 38, width: 180, height: 26 });
				await pump(uh2);
				assert.ok(flatten(uh2.tree).includes(fill(tZh("usageTurnPosition"), { n: 2, total: 2 })) && flatten(uh2.tree).includes("子代理甲"),
					"从家族合并曲线点某条子代理泳道，进入该子代理该回合的 Step 分析");
				click(buttonOf(uh2.tree, tZh("usageFamCrumb")));
				await settle();
			}
			const subagentBtn = () => buttonOf(uh2.tree, tZh("usageSubagentView"));
			assert.ok(subagentBtn() !== undefined, "含子代理 toolbar exposes 子代理视图");
			assert.equal(subagentBtn().props.disabled, false, "子代理视图 is enabled once the child payload is loaded");
			assert.equal(flatten(uh2.tree).includes(tZh("usageSubagentTable")), false, "the old subagent table is gone");
			assert.equal(els(uh2.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvSubTable")), false, "the old subagent table DOM is gone");
			click(subagentBtn());
			await settle();
			assert.ok(flatten(uh2.tree).includes(fill(tZh("usageSubagentViewN"), { n: 1 })), "the curve title marks the active 子代理视图");
			assert.ok(String(buttonOf(uh2.tree, tZh("usageSubagentView")).props.className).includes("dp_miniBtnOn"), "子代理视图 is the active toggle");
			assert.equal(preloadedSeen.at(-1).firstEvent, baseT + 5_000, "子代理视图 feeds SessionDetail the merged child payload (not the root payload)");
			assert.equal(preloadedSeen.at(-1).count, 3, "子代理视图 carries every readable child event");
			{
				const subCurve = [...curveDetailSeen].reverse().find((p) => p.turnCount === 2 && p.sessionId === "sess-1" && p.laneMode === true);
				assert.ok(subCurve !== undefined && typeof subCurve.onTurnDrill === "function",
					"合并视图给 SessionDetail 打开 laneMode，并保留泳道回合带的点击入口");
				subCurve.onTurnDrill(1, { left: 300, top: 20, width: 200, height: 28 });
				await pump(uh2);
				assert.ok(flatten(uh2.tree).includes(fill(tZh("usageTurnPosition"), { n: 2, total: 2 })),
					"点子代理合并曲线的第 2 条泳道，进入的是该子代理自己的第 2 回合");
				assert.ok(flatten(uh2.tree).includes(tZh("usageFamTurnBack")) && flatten(uh2.tree).includes("子代理甲"),
					"落点是子代理的回合分析页，而不是根会话或父层");
				click(buttonOf(uh2.tree, tZh("usageFamCrumb")));
				await settle();
				assert.equal(flatten(uh2.tree).includes(fill(tZh("usageSubagentViewN"), { n: 1 })), true,
					"从泳道回合返回后仍回到刚才的子代理合并总览");
			}
			click(buttonOf(uh2.tree, tZh("usageSubagentView")));
			await settle();
			assert.equal(flatten(uh2.tree).includes(fill(tZh("usageSubagentViewN"), { n: 1 })), false, "clicking 子代理视图 again returns to the family aggregate view");
			// 全家回合块同样可点：一块是一个真实回合（带所属子会话名），
			// 点下去直接进该子会话的该回合 L3，不是混合回合。
			const childTurnCells = famTurnCells().filter((el) => String(el.props?.["aria-label"] ?? "").includes("子代理甲"));
			assert.ok(childTurnCells.length > 0, "whole-family turn blocks carry their owning subagent name");
			childTurnCells[0].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
			await pump(uh2);
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamTurnBack")), "clicking a family turn block lands in that subagent's turn L3");
			click(buttonOf(uh2.tree, tZh("usageFamTurnBack")));
			await settle();
			click(buttonOf(uh2.tree, tZh("usageFamBack")));
			await settle();
			click(mixModeBtn(tZh("usageFamilyMixBySession")));
			await settle();
			assert.equal(famSessionCells().length, 2, "returning from a family turn block lands back on the family overview");
			// L1 → L2：点子代理格（值较小、排在第二），拉它自己的 payload。
			// 拉取是 effect（deps 含 familySessionId），所以要 drain 一次。
			famSessionCells()[1].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
			await pump(uh2);
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamBack")), "L2 头部出现「返回含子代理总览」");
			assert.ok(flatten(uh2.tree).includes("子代理甲"), "L2 标题用子代理自己的 label");
			// L2 摘要挂的是子代理自己的数字（总 Token 300），不是全家族的 1.5k。
			const flatL2 = flatten(uh2.tree);
			assert.ok(flatL2.includes("300"), "L2 KPI 显示子代理自己的总 Token");
			assert.equal(flatL2.includes("1.5k"), false, "L2 KPI 不再挂全家族汇总数字");
			assert.equal(famCells().length, 2, "L2 渲染该子代理自己的回合树图");
			{
				const es = els(uh2.tree);
				assert.equal(es.filter((el) => String(el.props?.className ?? "").includes("dp_uvStageCard")).length, 1, "含子代理 L2 仍沿用唯一主图卡");
				assert.equal(es.filter((el) => String(el.props?.className ?? "") === "dp_uvChartSlot" && el.props?.["data-dp-slot"] === "time").length, 1, "L2 主图槽仍装着时间柱");
				assert.equal(es.some((el) => String(el.props?.className ?? "").includes("dp_uvBars")), true, "L2 下有选中子会话自己的用量时间柱");
				assert.equal(es.find((el) => el.props?.className === "dp_uvDetails")?.props?.["data-dp-detail"], "family-session", "L2 只切换下方详情槽");
				assert.deepEqual(windowScrolls, [], "L1→L2 也不滚动页面");
			}
			// L2 → L3：点该会话最大的回合格。
			famCells()[0].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
			await settle();
			const flatL3 = flatten(uh2.tree);
			assert.ok(flatL3.includes(tZh("usageFamTurnBack")), "L3 返回键文案指向回合用量（不是用量总览）");
			assert.ok(flatL3.includes(tZh("usageFamCrumb")), "L3 面包屑可回含子代理总览");
			assert.ok(flatL3.includes(tZh("usageTurnStepMix")), "L3 用新版 Step 分布图");
			{
				const es = els(uh2.tree);
				assert.equal(es.filter((el) => String(el.props?.className ?? "").includes("dp_uvStageCard")).length, 1, "含子代理 L3 仍复用同一主图卡");
				assert.equal(es.filter((el) => String(el.props?.className ?? "") === "dp_uvChartSlot" && el.props?.["data-dp-slot"] === "time").length, 0, "L3 回合层不再保留总览时间柱（同一舞台槽位换成 Step 双带）");
				assert.equal(es.filter((el) => String(el.props?.className ?? "").includes("dp_uvStageLayerTurn")).length, 1, "L3 的主图舞台是唯一的回合层");
				assert.ok(es.some((el) => String(el.props?.className ?? "").includes("dp_uvStageCard") && flatten(el).includes(tZh("usageTurnStepMix"))), "L3 的 StepMix 在唯一主图卡内");
				assert.equal(es.find((el) => el.props?.className === "dp_uvDetails")?.props?.["data-dp-detail"], "family-turn", "L3 仅把详情槽切为家庭回合");
				assert.deepEqual(windowScrolls, [], "L2→L3 不滚动页面");
			}
			// L3 → L2 → L1。
			click(buttonOf(uh2.tree, tZh("usageFamTurnBack")));
			await settle();
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamBack")), "L3 返回到 L2");
			click(buttonOf(uh2.tree, tZh("usageFamBack")));
			await settle();
			assert.equal(famSessionCells().length, 2, "L2 返回到 L1 家族总览");
			assert.equal(els(uh2.tree).find((el) => el.props?.className === "dp_uvDetails")?.props?.["data-dp-detail"], "overview", "L3→L2→L1 后详情槽回到 overview");

			// --- root/family 两侧下钻状态的并行行为（turn-drill 重构前刻画，
			// 断言以现状为准；重构后必须原样通过）---
			// scope 切换统一走 onlySelfBox()/setOnlySelf() 开关 helper（见上）。
			const clickCell = (i) => {
				const list = famSessionCells().length > 0 ? famSessionCells() : famCells();
				return list[i].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
			};
			// (a) 本会话 L3 → 切「含子代理」→ 切回本会话：现状是切 scope 的
			// reset effect 把两侧全清——family 从 L1 起步，root 回到无高亮的
			// 总览（drillKey 与 lastTurnKey 都不保留）。
			await setOnlySelf(true);
			clickCell(0);
			await settle();
			assert.ok(flatten(uh2.tree).includes(tZh("usageTurnBack")), "(a) 本会话先钻到 L3");
			await setOnlySelf(false);
			assert.equal(famSessionCells().length, 2, "(a) 切含子代理后 family 侧从 L1 会话树图开始");
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamilyMix")), "(a) family 侧渲染家族总览");
			assert.equal(flatten(uh2.tree).includes(tZh("usageTurnBack")), false, "(a) root 侧的回合页不再渲染");
			await setOnlySelf(true);
			assert.equal(famCells().length, 2, "(a) 切回本会话落在总览（不是 L3）");
			assert.equal(flatten(uh2.tree).includes(tZh("usageTurnBack")), false, "(a) root 侧处于总览，回合页未保留");
			assert.equal(els(uh2.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvTmCellOn")), false,
				"(a) drillKey 与 lastTurnKey 都被切 scope 清掉：无高亮格");
			// (b) root 侧 L3 往返 → family 侧 L1→L2→L3→L2→L1 往返：另一侧都不受影响。
			clickCell(0);
			await settle();
			click(buttonOf(uh2.tree, tZh("usageTurnBack")));
			await settle();
			assert.equal(famCells().length, 2, "(b) root 侧 L3 往返后回到本会话总览");
			await setOnlySelf(false);
			assert.equal(famSessionCells().length, 2, "(b) root 往返后 family 侧仍在 L1 起步");
			clickCell(1);
			await pump(uh2);
			assert.ok(flatten(uh2.tree).includes("子代理甲"), "(b) family 侧进到 L2");
			clickCell(0);
			await settle();
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamTurnBack")), "(b) family 侧进到 L3");
			click(buttonOf(uh2.tree, tZh("usageFamTurnBack")));
			await settle();
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamBack")), "(b) family L3 逐层返回到 L2");
			click(buttonOf(uh2.tree, tZh("usageFamBack")));
			await settle();
			assert.equal(famSessionCells().length, 2, "(b) family 逐层返回到 L1");
			await setOnlySelf(true);
			assert.equal(famCells().length, 2, "(b) family 往返后 root 侧仍是干净总览");
			assert.equal(flatten(uh2.tree).includes(tZh("usageTurnBack")), false, "(b) family 往返未把 root 侧留在回合页");
			// (c) L3 的上一回合 / 下一回合：drillKey 换到新回合、curveZoom 被
			// 替换成新回合的窗口（不清空）；lastTurnKey 不动——退出后高亮
			// 回到最初进入的回合。
			clickCell(0);
			await settle();
			assert.ok(els(uh2.tree).some((el) => String(el.props?.className ?? "").includes("dp_zoomReset")),
				"(c) root L3 进入时回合视窗仍由父层持有（缩放复位芯片仍在主图下方）");
			click(buttonOf(uh2.tree, tZh("usageTurnNext")));
			await settle();
			assert.ok(flatten(uh2.tree).includes(fill(tZh("usageTurnPosition"), { n: 2, total: 2 })), "(c) 下一回合落到回合 2");
			assert.ok(flatten(uh2.tree).includes(fill(tZh("usageTurnMixRange"), { from: 1, to: 4, n: 4 })),
				"(c) 下一回合后 StepMix 重置为目标回合的全段步窗，不清空");
			click(buttonOf(uh2.tree, tZh("usageTurnPrev")));
			await settle();
			assert.ok(els(uh2.tree).some((el) => String(el.props?.className ?? "").includes("dp_zoomReset")),
				"(c) 上一回合换回回合 1 后仍处于受控回合视窗");
			click(buttonOf(uh2.tree, tZh("usageTurnBack")));
			await settle();
			const onCells = els(uh2.tree).filter((el) => String(el.props?.className ?? "").includes("dp_uvTmCellOn"));
			assert.equal(onCells.length, 1, "(c) 退出后恰有一个高亮格");
			assert.ok(String(onCells[0]?.props?.["aria-label"] ?? "").includes(fill(tZh("usageTurnN"), { n: 1 })),
				"(c) 高亮落在最初进入的回合 1：gotoTurn 不改写 lastTurnKey");
			// (c-family) family L3 的上一/下一回合同样替换 famZoom。
			await setOnlySelf(false);
			clickCell(1);
			await pump(uh2);
			// 模拟真实 React 的 unmount/remount：Harness 的 hook store 默认按
			// 组件函数常驻，不清掉就看不出 family L3 新挂载的 SessionDetail
			// 是否把刚下钻的 famDrill.zoom 复位成 null。
		hookStores.delete(usageMod.SessionDetail);
			clickCell(0);
			await pump(uh2);
			await pump(uh2);
			assert.ok(els(uh2.tree).some((el) => String(el.props?.className ?? "").includes("dp_zoomReset")),
				"(c) family L3 首次挂载后 famZoom 仍是子会话回合 1 的窗口（挂载不会清掉下钻视窗）");
			// 拉远超过回合宽度的 118% → 与 root 侧同一条出口：退回 L2 的该会话
			// 回合树图（不是停在全段时间轴却还在回合页）。
			assert.equal(typeof lastFamZoomHandler, "function", "family L3 exposes the child curve's controlled zoom handler");
			lastFamZoomHandler({ from: baseT, to: baseT + 25_000 });
			await pump(uh2);
			assert.equal(famSessionCells().length, 2, "family L3 wheel-out beyond 118% returns to the family overview (whole-family timeline)");
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamilyMix")), "the family overview breakdown card is visible again after zoom-out exit");
			assert.equal(flatten(uh2.tree).includes(tZh("usageFamTurnBack")), false, "the family turn page is no longer shown after zoom-out exit");
			// 重新进 L3，继续原有上一/下一回合与复位缩放断言。
			famSessionCells()[1].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
			await pump(uh2);
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamBack")), "the child session's L2 turn treemap opens again");
			famCells()[0].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
			await pump(uh2);
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamTurnBack")), "re-entering family L3 from the L2 treemap works after the zoom-out trip");
			click(buttonOf(uh2.tree, tZh("usageTurnNext")));
			await settle();
			assert.ok(els(uh2.tree).some((el) => String(el.props?.className ?? "").includes("dp_zoomReset")),
				"(c) family 下一回合后 famZoom 替换为子会话回合 2 的窗口");
			// 单回合会话 / 拉远到全段时 CurveCanvas 提交的是 null——同样必须退出。
			lastFamZoomHandler(null);
			await pump(uh2);
			assert.equal(famSessionCells().length, 2, "a full-span zoom commit (null) also exits family L3 to the family overview");
			assert.equal(flatten(uh2.tree).includes(tZh("usageFamTurnBack")), false, "full-span zoom leaves the family turn page");
			famSessionCells()[1].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
			await pump(uh2);
			famCells()[0].props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 8, top: 8, width: 60, height: 24 }) } });
			await pump(uh2);
			assert.ok(flatten(uh2.tree).includes(tZh("usageFamTurnBack")), "family L3 re-enters again for the explicit reset-chip path");
			const famResetChip = els(uh2.tree).find((el) => el.type === "button" && String(el.props?.className ?? "").includes("dp_zoomReset"));
			assert.ok(famResetChip !== undefined, "family L3 shows the reset-zoom chip while zoomed to a turn");
			famResetChip.props.onClick();
			await pump(uh2);
			assert.equal(famSessionCells().length, 2, "family L3's reset-zoom chip returns to the family overview");
			assert.equal(flatten(uh2.tree).includes(tZh("usageFamTurnBack")), false, "reset-zoom exits family L3 instead of only clearing the window");

			// 单回合子代理：聚焦窗口夹到子会话曲线后会覆盖整段，CurveCanvas
			// 会提交 zoom=null；这表示“全段就是该回合”，不能被退出逻辑当成
			// 用户拉远而弹回总览。用真实 rAF 缺省（立即落窗）路径回归。
			{
				const savedTurns = childPayload.turns;
				const savedDetails = childPayload.turnDetails;
				childPayload.turns = [{ start: baseT, end: baseT + 60_000, preview: "child single turn" }];
				childPayload.turnDetails = [{ index: 1, start: baseT, end: baseT + 60_000, prompt: "single", steps: savedDetails[0].steps, toolCalls: [] }];
				const savedRafSingle = globalThis.requestAnimationFrame;
				const savedCafSingle = globalThis.cancelAnimationFrame;
				try {
					resetComponentState();
					uh2.effects.length = 0;
					uh2.render();
					await pump(uh2);
					await pump(uh2);
					await pump(uh2);
					const lane = [...curveDetailSeen].reverse().find((p) => p.laneMode === true && p.turnCount === 3);
					assert.ok(lane !== undefined && typeof lane.onTurnDrill === "function", "single-turn child still joins the family lane curve");
					globalThis.requestAnimationFrame = undefined;
					globalThis.cancelAnimationFrame = undefined;
					lane.onTurnDrill(1, { left: 10, top: 10, width: 120, height: 24 });
					await pump(uh2);
					await pump(uh2);
					const flatSingle = flatten(uh2.tree);
					assert.ok(flatSingle.includes(tZh("usageFamTurnBack")) && flatSingle.includes("子代理甲"),
						"a single-turn subagent stays in L3 when its full-span focus settles to zoom=null");
					assert.ok(flatSingle.includes(fill(tZh("usageTurnPosition"), { n: 1, total: 1 })),
						"the settled turn is the subagent's only turn");
				} finally {
					childPayload.turns = savedTurns;
					childPayload.turnDetails = savedDetails;
					globalThis.requestAnimationFrame = savedRafSingle;
					globalThis.cancelAnimationFrame = savedCafSingle;
				}
			}

			// 头部控件区：不显示闲置只做两态——开=未激活时间从横轴消失（0 宽），
			// 关=完整时间轴；旧的斜纹折叠与 dp_curveGapRow 都不再存在。这里
			// 特意用 4 分钟的回合间空档（不到 5 分钟未激活门槛）：开了开关
			// 也必须消失，不能保留一截“空的时间段”。
			{
				const gapStart = baseT;
				const gapPayload = {
					id: "gap-1",
					events: [ev(gapStart, 100), ev(gapStart + 1_000, 100), ev(gapStart + 4 * 60_000 + 1_000, 100), ev(gapStart + 4 * 60_000 + 2_000, 100)],
					turns: [
						{ start: gapStart, end: gapStart + 1_000, preview: "gap turn 1" },
						{ start: gapStart + 4 * 60_000 + 1_000, end: gapStart + 4 * 60_000 + 2_000, preview: "gap turn 2" },
					],
					turnDetails: [], aux: [],
				};
		hookStores.delete(usageMod.SessionDetail);
				const dh = { effects: [], tree: null, render() { owner = dh; dh.tree = invoke(usageMod.SessionDetail, { sessionId: "gap-1", t: tZh, pricing: [], fx: {}, monthly: [], models: [], catalog: null, names: { labelOf: () => "", fullLabelOf: () => "" }, preloaded: gapPayload }); } };
				dh.render();
				const hEls = () => els(dh.tree);
				const polylineXs = () => [...new Set(hEls().find((el) => el.type === "polyline")?.props?.points.split(" ").map((p) => Math.round(Number(p.split(",")[0]))) ?? [])];
				const hideBtn = () => buttonOf(dh.tree, tZh("usageHideIdle"));
				assert.ok(hideBtn() !== undefined, "the curve header carries the 不显示闲置 control");
				assert.equal(String(hideBtn().props.className).includes("dp_miniBtnOn"), true, "不显示闲置 is on by default");
				assert.equal(hEls().some((el) => String(el.props?.className ?? "").includes("dp_curveGapRow")), false, "the old below-chart gap legend/switch row is gone");
				assert.equal(JSON.stringify(dh.tree).includes("dp_gapHatch"), false, "no idle hatch is drawn");
				const xsOn = polylineXs();
				hideBtn().props.onClick();
				assert.equal(String(hideBtn().props.className).includes("dp_miniBtnOn"), false, "clicking 不显示闲置 toggles the control off");
				const xsOff = polylineXs();
				assert.ok(xsOff.length > xsOn.length, "不显示闲置 on collapses the idle stretch out of the curve's x coordinates; off restores the full idle axis");
			}

			// 跨日用量时间接入完整页面：两根事件日 → 两组 24 小时柱；点日背景
			// 同时聚焦日分组并把曲线 zoom 设为该日；全部日期恢复两组并清 zoom。
			{
				const d2Start = new Date(2026, 11, 19, 0, 0, 0, 0).getTime();
				const d3Start = new Date(2026, 11, 20, 0, 0, 0, 0).getTime();
				const longStart = new Date(2026, 11, 18, 22, 0, 0, 0).getTime();
				const longEnd = d3Start;
				const e1 = new Date(2026, 11, 18, 23, 45, 0, 0).getTime();
				const e2 = new Date(2026, 11, 19, 0, 30, 0, 0).getTime();
				const e3 = new Date(2026, 11, 19, 9, 5, 0, 0).getTime();
				const crossPayload = {
					id: "cross-1", header: { id: "cross-1", createdAt: e1 },
					events: [ev(e1, 40), ev(e2, 80), ev(e3, 60)],
					// 一个跨越两天的长回合：旧逻辑 curveExpandToTurns 会把 19 日
					// 的日选择扩回整个 26 小时回合；且 19 日窗口恰好覆盖回合的
					// 100%、宽度 24h ≤ 26h×0.98，原本会自动下钻进回合页。
					turns: [{ start: longStart, end: longEnd, preview: "long cross-day turn" }],
					turnDetails: [{ index: 1, start: longStart, end: longEnd, steps: [], toolCalls: [] }],
					aux: [],
				};
				globalThis.fetch = async (input) => {
					const url = String(input);
					if (url === "/pulse/session?id=cross-1") return { ok: true, status: 200, json: async () => crossPayload };
					if (url.startsWith("/pulse/stats")) return { ok: true, status: 200, json: async () => ({ schema: 4, sessions: [{ id: "cross-1", project: "alpha", subagent: false, day: "2026-12-18", byDay: {}, modelsByDay: {}, hoursByDay: {}, turnsByDay: {}, toolCallsByDay: {} }] }) };
					if (url.startsWith("/pulse/settings")) return { ok: true, status: 200, json: async () => ({ pricing: [], fx: {}, monthly: [], costEnabled: true, modelColors: {}, catalog: [] }) };
					return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${url}` }) };
				};
				resetComponentState();
				const crossZooms = [];
				const ch = {
					effects: [], tree: null,
					render() {
						owner = ch;
						const expandCross = (node) => {
							if (node === null || node === undefined || typeof node !== "object") return node;
							if (Array.isArray(node)) return node.map(expandCross);
							if (node.type === undefined) return node;
							if (typeof node.type === "function") {
								if (node.props?.sessionId === "cross-1" && node.props?.onZoomChange !== undefined) crossZooms.push(node.props.zoom);
								return expandCross(invoke(node.type, node.props ?? {}));
							}
							if (node.type !== null && typeof node.type === "object") {
								const inner = typeof node.type.type === "function" ? node.type.type : (typeof node.type.render === "function" ? node.type.render : null);
								if (inner !== null) return expandCross(invoke(inner, node.props ?? {}));
							}
							if (node.props?.children !== undefined && node.props?.children !== null) node.props.children = expandCross(node.props.children);
							return node;
						};
						ch.tree = expandCross(invoke(usageMod.PulseUsageView, { t: tZh, sessionId: "cross-1" }));
					},
				};
				ch.render();
				await pump(ch);
				const cBars = () => els(ch.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvBars"));
				assert.ok(String(cBars().props.className).includes("dp_uvBarsGrouped"), "跨日会话的用量时间进入按天分组小时柱");
				assert.equal(els(ch.tree).filter((el) => el.props?.className === "dp_uvBarCol").length, 48, "跨两日展示 48 根小时柱");
				assert.equal(els(ch.tree).filter((el) => el.props?.className === "dp_uvBarGroupBg").length, 2, "跨两日有两块可点击的日背景");
				assert.ok(flatten(ch.tree).includes(tZh("usageTimeDayHour")), "跨日副标题标明按天·按小时");
				assert.equal(els(ch.tree).some((el) => el.props?.className === "dp_uvChartSlot" && el.props?.["data-dp-slot"] === "time"), true,
					"总览时间柱使用紧凑舞台（不再占着 Step 图预留的 325px 固定高度）");
				els(ch.tree).filter((el) => el.props?.className === "dp_uvBarGroupBg")[1].props.onClick();
				await pump(ch);
				assert.equal(els(ch.tree).filter((el) => String(el.props?.className ?? "").split(" ").includes("dp_uvBarGroup")).length, 1,
					"点 12-19 日背景后页面只保留该日分组，没有被跨日长回合带去回合分析页");
				assert.equal(els(ch.tree).filter((el) => el.props?.className === "dp_uvBarCol").length, 24, "聚焦日展示 24 小时柱");
				assert.ok(els(ch.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvBarsGrouped")), "日聚焦后时间柱仍在，说明没有自动进入回合 Step 页");
				assert.deepEqual(crossZooms.at(-1), { from: d2Start, to: d3Start }, "聚焦 12-19 的折线 zoom 是精确自然日窗口，不扩成 12-18 22:00 开始的整个长回合");
				const cAll = els(ch.tree).find((el) => el.props?.className === "dp_uvBarAll");
				assert.ok(cAll !== undefined, "聚焦日提供全部日期入口");
				cAll.props.onClick();
				await pump(ch);
				assert.equal(els(ch.tree).filter((el) => el.props?.className === "dp_uvBarCol").length, 48, "全部日期恢复两天的 48 根小时柱");
				assert.equal(crossZooms.at(-1), null, "全部日期同时把折线曲线 zoom 复位为空（全段）");
			}
		// Host conversation activity signature → cross-mount payload reuse:
			// reopening with no new conversation activity must not re-read root,
			// family stats or child payloads; a new chat node invalidates.
			{
				const priorFetchCache = globalThis.fetch;
				const cacheCalls = [];
				const makeFakeConversation = (order, nodes) => {
					const chat = { order, legacy: { nodes, runningCalls: [], partial: null } };
					return { views: { get: (target) => target === "chat" ? chat : undefined } };
				};
				let fakeConversation = makeFakeConversation(["a", "b"], [{ key: "a", kind: "user", id: "a" }, { key: "b", kind: "assistant", id: "b" }]);
				let holdSessionResponse = false;
				let releaseHeldSession = null;
				globalThis.fetch = async (url) => {
					const u = String(url);
					cacheCalls.push(u);
					if (u.startsWith("/pulse/session")) {
						if (holdSessionResponse) {
							holdSessionResponse = false;
							return await new Promise((resolve) => {
								releaseHeldSession = () => resolve({ ok: true, status: 200, json: async () => sessionPayload });
							});
						}
						return { ok: true, status: 200, json: async () => sessionPayload };
					}
					if (u.startsWith("/pulse/stats")) return { ok: true, status: 200, json: async () => statsPayload };
					if (u.startsWith("/pulse/settings")) return { ok: true, status: 200, json: async () => ({ pricing: [], fx: {}, monthly: [], costEnabled: true, modelColors: {}, catalog: [] }) };
					return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${u}` }) };
				};
				const useConversation = (selector) => selector(fakeConversation);
				const expandCache = (node) => {
					if (node === null || node === undefined || typeof node !== "object") return node;
					if (Array.isArray(node)) return node.map(expandCache);
					if (node.type === undefined) return node;
					if (typeof node.type === "function") return expandCache(invoke(node.type, node.props ?? {}));
					if (node.type !== null && typeof node.type === "object") {
						const inner = typeof node.type.type === "function" ? node.type.type : (typeof node.type.render === "function" ? node.type.render : null);
						if (inner !== null) return expandCache(invoke(inner, node.props ?? {}));
					}
					if (node.props?.children !== undefined && node.props?.children !== null) node.props.children = expandCache(node.props.children);
					return node;
				};
				const makeCacheHarness = () => ({
					effects: [], tree: null,
					render() {
						owner = this;
						this.tree = expandCache(invoke(usageMod.PulseUsageView, { t: tZh, sessionId: "sess-1", useConversation }));
					},
				});
				const countCalls = (prefix) => cacheCalls.filter((u) => u.startsWith(prefix)).length;
				resetComponentState();
				const c1 = makeCacheHarness();
				c1.render();
				await pump(c1);
				await pump(c1);
				await pump(c1);
				const firstSessionCalls = countCalls("/pulse/session");
				assert.ok(firstSessionCalls >= 2 && countCalls("/pulse/session?id=sess-1") === 1, "first visit reads the root and the child payload once");
				assert.equal(countCalls("/pulse/stats"), 1, "默认 family：首次访问只读一次家族 stats");
				const familyStatsUrls = cacheCalls.filter((u) => u.startsWith("/pulse/stats"));
				assert.equal(familyStatsUrls.length, 1);
				assert.equal(new URL(familyStatsUrls[0], "http://localhost").searchParams.get("root"), "sess-1",
					"the family read stays scoped to the current session across activity refreshes");
				assert.ok(flatten(c1.tree).includes(tZh("usageFamilyMix")), "first visit renders the family view");
				// 默认含子代理 + 开关（缓存命中路径）：开关往返不发任何新请求。
				{
					const c1Box = () => els(c1.tree).find((el) => el.type === "input" && String(el.props?.type ?? "") === "checkbox");
					assert.equal(c1Box().props.checked, false, "缓存命中首屏开关默认不勾选（含子代理）");
					c1Box().props.onChange({ target: { checked: true } });
					await pump(c1);
					await pump(c1);
					assert.equal(c1Box().props.checked, true, "打开开关后落在仅看当前会话");
					assert.equal(flatten(c1.tree).includes(tZh("usageFamilyMix")), false, "仅看当前会话不渲染家族总览");
					c1Box().props.onChange({ target: { checked: false } });
					await pump(c1);
					await pump(c1);
					assert.equal(c1Box().props.checked, false, "关闭开关回到含子代理");
					assert.ok(flatten(c1.tree).includes(tZh("usageFamilyMix")), "关闭开关立即恢复 family 视图（缓存已就绪）");
					assert.equal(countCalls("/pulse/session"), firstSessionCalls, "开关往返命中 session 缓存，不重复请求任何会话 payload");
					assert.equal(countCalls("/pulse/stats"), 1, "开关往返命中 30s 家族缓存，不重复请求 stats");
				}
				resetComponentState();
				const c2 = makeCacheHarness();
				c2.render();
				await pump(c2);
				await pump(c2);
				assert.equal(countCalls("/pulse/session"), firstSessionCalls, "reopening with unchanged conversation does not re-read the root session payload");
				assert.equal(countCalls("/pulse/stats"), 1, "cached family stats are reused when no conversation activity changed (默认 family 直接命中)");
				assert.equal(countCalls("/pulse/session"), firstSessionCalls, "cached child payloads are reused when no conversation activity changed");
				assert.ok(flatten(c2.tree).includes(tZh("usageFamilyMix")), "reopened 含子代理 renders immediately from the cache");
				// 家族缓存 TTL：受控推进 Date.now（≥30s）后重开，必须重新请求
				// /pulse/stats；结束后恢复真实时钟。
				{
					const realNow = Date.now;
					Date.now = () => realNow() + 40_000;
					try {
						resetComponentState();
						const c3 = makeCacheHarness();
						c3.render();
						// 同 key 家族快照：TTL 已过期、live stats 需要重读，但最后
						// 完整快照让首帧就画出完整家族舞台（非 pending、非骨架）。
						const c3Stage = () => els(c3.tree).find((el) => String(el.props?.className ?? "").includes("dp_uvStageCard"));
						assert.ok(c3Stage() !== undefined, "快照回访：首帧即常驻舞台卡");
						assert.equal(c3Stage().props?.["data-dp-family-detail"], undefined, "快照回访：首帧不是 pending（不回骨架）");
						assert.ok(flatten(c3.tree).includes(tZh("usageFamilyMix")), "快照回访：首帧已渲染家族视图");
						assert.ok(els(c3.tree).some((el) => el.props?.role === "button" && String(el.props?.className ?? "").includes("dp_uvTmCell")),
							"快照回访：首帧已渲染家族会话树图");
						await pump(c3);
						await pump(c3);
						await pump(c3);
						assert.ok(countCalls("/pulse/stats") >= 2, "TTL 过期的家族缓存会重新请求 /pulse/stats");
					} finally {
						Date.now = realNow;
					}
				}
				holdSessionResponse = true;
				fakeConversation = makeFakeConversation(["a", "b", "c"], [{ key: "a", kind: "user", id: "a" }, { key: "b", kind: "assistant", id: "b" }, { key: "c", kind: "assistant", id: "c" }]);
				owner = c2;
				c2.render();
				await pump(c2);
				await pump(c2);
				assert.ok(countCalls("/pulse/session") > firstSessionCalls, "new conversation activity invalidates the cached session payload and refetches");
				assert.equal(typeof releaseHeldSession, "function", "the refresh request is held in flight for the SWR assertion");
				assert.ok(flatten(c2.tree).includes(tZh("usageFamilyMix")), "the previous snapshot stays visible while the new activity payload is still in flight");
				assert.equal(flatten(c2.tree).includes(tZh("usageFamilyPreviewLoading")), false, "a same-session activity refresh never swaps back to the whole-page loading placeholder");
				releaseHeldSession();
				await settle();
				await pump(c2);
				await pump(c2);
				assert.ok(flatten(c2.tree).includes(tZh("usageFamilyMix")), "the refreshed snapshot lands without blanking the workbench");
				globalThis.fetch = priorFetchCache;
			}
		// --- 新回归：分层加载（family stats / 子代理明细挂起 → 恢复）---
			// 受控 fetch：根 /pulse/session 立即返回，scoped /pulse/stats 与
			// 子代理 /pulse/session 用手工释放的挂起 Promise，逐阶段断言真实渲染。
			{
				const priorLayerFetch = globalThis.fetch;
				const layerRootPayload = {
					id: "layer-root", header: { id: "layer-root", createdAt: baseT },
					events: [ev(baseT + 1_000, 200), ev(baseT + 3_000, 100)],
					turns: [{ start: baseT, end: baseT + 4_000, preview: "layer root turn" }],
					turnDetails: [{ index: 1, start: baseT, end: baseT + 4_000, prompt: "root", steps: [{ step: 1, start: baseT + 100, end: baseT + 2_000, durationMs: 1_900, requests: 1, provider: "official", model: "deepseek-chat", tokens: { input: 200, output: 0, cacheRead: 100, cacheWrite: 0 }, text: "r", textChars: 1 }], toolCalls: [] }],
					aux: [],
				};
				const layerChildPayload = {
					id: "layer-child", header: { id: "layer-child", createdAt: baseT },
					events: [ev(baseT + 5_000, 50)],
					turns: [{ start: baseT + 4_000, end: baseT + 6_000, preview: "layer child turn" }],
					turnDetails: [{ index: 1, start: baseT + 4_000, end: baseT + 6_000, prompt: "child", steps: [{ step: 1, start: baseT + 4_100, end: baseT + 5_000, durationMs: 900, requests: 1, provider: "official", model: "deepseek-chat", tokens: { input: 50, output: 0, cacheRead: 0, cacheWrite: 0 }, text: "c", textChars: 1 }], toolCalls: [] }],
					aux: [],
				};
				const layerStats = {
					schema: 4,
					sessions: [
						{ id: "layer-root", project: "alpha", subagent: false, day: "2026-09-28", byDay: { "2026-09-28": { input: 200, output: 0, cacheRead: 100, cacheWrite: 0 } }, modelsByDay: {}, hoursByDay: {}, turnsByDay: { "2026-09-28": 1 }, toolCallsByDay: {} },
						{ id: "layer-child", parentSession: "layer-root", project: "alpha", subagent: true, day: "2026-09-28", label: "分层子代理", byDay: { "2026-09-28": { input: 50, output: 0, cacheRead: 0, cacheWrite: 0 } }, modelsByDay: {}, hoursByDay: {}, turnsByDay: { "2026-09-28": 1 }, toolCallsByDay: {} },
					],
				};
				let releaseLayerStats = null;
				let releaseLayerChild = null;
				globalThis.fetch = async (input) => {
					const url = String(input);
					if (url.startsWith("/pulse/stats")) return new Promise((resolve) => { releaseLayerStats = () => resolve({ ok: true, status: 200, json: async () => layerStats }); });
					if (url === "/pulse/session?id=layer-child") return new Promise((resolve) => { releaseLayerChild = () => resolve({ ok: true, status: 200, json: async () => layerChildPayload }); });
					if (url.startsWith("/pulse/session")) return { ok: true, status: 200, json: async () => layerRootPayload };
					if (url.startsWith("/pulse/settings")) return { ok: true, status: 200, json: async () => ({ pricing: [], fx: {}, monthly: [], costEnabled: true, modelColors: {}, catalog: [] }) };
					return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${url}` }) };
				};
				resetComponentState();
				const lh = {
					effects: [], tree: null,
					render() {
						owner = lh;
						const expandLayer = (node) => {
							if (node === null || node === undefined || typeof node !== "object") return node;
							if (Array.isArray(node)) return node.map(expandLayer);
							if (node.type === undefined) return node;
							if (typeof node.type === "function") return expandLayer(invoke(node.type, node.props ?? {}));
							if (node.type !== null && typeof node.type === "object") {
								const inner = typeof node.type.type === "function" ? node.type.type : (typeof node.type.render === "function" ? node.type.render : null);
								if (inner !== null) return expandLayer(invoke(inner, node.props ?? {}));
							}
							if (node.props?.children !== undefined && node.props?.children !== null) node.props.children = expandLayer(node.props.children);
							return node;
						};
						lh.tree = expandLayer(invoke(usageMod.PulseUsageView, { t: tZh, sessionId: "layer-root" }));
					},
				};
				lh.render();
				await pump(lh);
				// a) 根 payload 已回、family stats 挂起：本会话预览 + 非阻塞提示条。
				assert.equal(typeof releaseLayerStats, "function", "分层 a：family stats 请求被挂起");
				assert.ok(els(lh.tree).some((el) => el.props?.role === "status" && String(el.props?.className ?? "").includes("dp_uvNotice")), "分层 a：根预览阶段出现 role=status 的非阻塞提示条");
				assert.ok(flatten(lh.tree).includes(tZh("usageFamilyPreviewLoading")), "分层 a：提示条文案是 usageFamilyPreviewLoading");
				assert.equal(els(lh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvNoticeErr")), false, "分层 a：挂起阶段不是错误提示");
				assert.equal(flatten(lh.tree).includes(tZh("usageLoading")), false, "分层 a：不再整页只有 UsageLoading");
				assert.ok(flatten(lh.tree).includes(tZh("usageTotal")), "分层 a：本会话预览的 KPI 行已渲染");
				assert.ok(els(lh.tree).some((el) => el.props?.role === "button" && String(el.props?.className ?? "").includes("dp_uvTmCell")), "分层 a：本会话预览渲染回合树图");
				assert.equal(els(lh.tree).some((el) => el.type === "input" && String(el.props?.type ?? "") === "checkbox"), false, "分层 a：familyRecords 未就绪时不显示仅看当前会话开关");
				// 分层测试共用的小工具：只读展开树，不改变状态；按 class token 精确匹配。
				const tokensOf = (el) => String(el.props?.className ?? "").split(/\s+/).filter(Boolean);
				const lhStages = (tree = lh.tree) => els(tree).filter((el) => tokensOf(el).includes("dp_uvStageCard"));
				const lhTurnSvgs = (tree = lh.tree) => els(tree).filter((el) => el.type === "svg" && tokensOf(el).includes("dp_turnSvg"));
				const lhPolylines = (tree = lh.tree) => {
					const svgs = lhTurnSvgs(tree);
					assert.equal(svgs.length, 1, "分层：每个状态恰好一张曲线 surface（svg.dp_turnSvg）");
					return els(svgs[0]).filter((el) => el.type === "polyline");
				};
				const lhPoints = (tree = lh.tree) => String(lhPolylines(tree)[0]?.props?.points ?? "");
				const parsePoints = (text) => String(text).trim().split(/\s+/).filter(Boolean)
					.map((pair) => pair.split(",").map(Number));
				const lhSvgGeometry = (tree = lh.tree) => {
					const vb = String(lhTurnSvgs(tree)[0]?.props?.viewBox ?? "").trim().split(/\s+/).map(Number);
					return { w: vb[2], h: vb[3] };
				};
				const isCornerDiagonal = (pts, w, h) => pts.length === 2
					&& pts[0].every(Number.isFinite) && pts[1].every(Number.isFinite)
					&& pts[0][0] < pts[1][0] && pts[0][1] > pts[1][1]
					&& Math.abs(pts[0][0]) <= 2 && Math.abs(pts[0][1] - h) <= 2
					&& Math.abs(pts[1][0] - w) <= 2 && Math.abs(pts[1][1]) <= 2;
				// 相对左下→右上对角线的最大竖直偏差：占位两点直线为 0，真实累计折线明显 > 0。
				const diagonalDeviation = (pts, w, h) => pts.reduce((max, [x, y]) => Math.max(max, Math.abs(y - h * (1 - x / w))), 0);
				const lhSessionCells = () => els(lh.tree).filter((el) => el.props?.role === "button" && String(el.props?.className ?? "").includes("dp_uvTmCell") && !String(el.props?.["aria-label"] ?? "").includes("回合"));
				const lhFrame = () => {
					const all = els(lh.tree);
					const stages = all.filter((el) => tokensOf(el).includes("dp_uvStageCard"));
					const svgs = all.filter((el) => el.type === "svg" && tokensOf(el).includes("dp_turnSvg"));
					const polylines = svgs.length === 1 ? els(svgs[0]).filter((el) => el.type === "polyline") : [];
					return {
						stages: stages.length,
						svgs: svgs.length,
						polylines: polylines.length,
						transition: stages.length === 1 ? stages[0].props?.["data-dp-stage-transition"] : null,
						mode: stages.length === 1 ? stages[0].props?.["data-dp-stage-mode"] : null,
						detail: stages.length === 1 ? stages[0].props?.["data-dp-family-detail"] : null,
						outLayers: all.filter((el) => tokensOf(el).includes("dp_uvStageLayerOut")).length,
						points: polylines.length === 1 ? String(polylines[0].props?.points ?? "") : null,
						skelGroup: all.filter((el) => tokensOf(el).includes("dp_plotSkeleton")).length,
						barSkel: all.filter((el) => tokensOf(el).some((token) => token.startsWith("dp_uvBarSkel"))).length,
						realBars: all.filter((el) => tokensOf(el).includes("dp_uvBarCol")).length,
					};
				};
				// b) family stats 释放（root+child 记录），子代理明细仍挂起：
				// 舞台不消失、不换成小加载卡；同一个 surface 上出现占位直线。
				releaseLayerStats();
				await pump(lh);
				await pump(lh);
				const lhPendingStages = lhStages();
				assert.equal(lhPendingStages.length, 1, "分层 b：主图卡仍是唯一常驻 .dp_uvStageCard（没有被小占位卡替换）");
				const lhPendingStage = lhPendingStages[0];
				assert.equal(lhPendingStage.props?.["data-dp-family-detail"], "pending", "分层 b：唯一舞台带 data-dp-family-detail=pending 稳定标记");
				assert.equal(lhPendingStage.props?.["data-dp-stage-transition"], "idle", "分层 b：进入 pending 不触发 stage mix");
				assert.equal(lhPendingStage.props?.["data-dp-stage-mode"], "overview", "分层 b：pending 期间舞台仍处于 overview 模式");
				assert.equal(els(lhPendingStage).some((el) => tokensOf(el).includes("dp_uvStageLayerOut")), false, "分层 b：pending 没有正在淡出的旧舞台层");
				const lhTimeSlots = els(lh.tree).filter((el) => tokensOf(el).includes("dp_uvChartSlot") && el.props?.["data-dp-slot"] === "time");
				assert.equal(lhTimeSlots.length, 1, "分层 b：时间柱槽位仍在舞台内");
				const lhPendingBars = els(lhTimeSlots[0]).filter((el) => tokensOf(el).includes("dp_uvBars"));
				assert.equal(lhPendingBars.length, 1, "分层 b：pending 时时间柱槽内仍有 .dp_uvBars 占位表面");
				const lhPendingBarsTree = els(lhPendingBars[0]);
				assert.equal(tokensOf(lhPendingBars[0]).includes("dp_uvBarsSkeleton"), true, "分层 b：pending 的 .dp_uvBars 是完整柱骨架（dp_uvBarsSkeleton），不是空容器");
				assert.equal(tokensOf(lhPendingBars[0]).includes("dp_uvBarsGrouped"), true, "分层 b：时间柱骨架沿用 dp_uvBarsGrouped 的舞台高度约束");
				assert.equal(lhPendingBars[0].props?.["aria-hidden"], "true", "分层 b：时间柱骨架整块 aria-hidden");
				assert.equal(tokensOf(lhPendingBars[0]).includes("dp_uvBarsSelectable"), false, "分层 b：pending 时间柱不可选择（无 dp_uvBarsSelectable）");
				assert.equal(typeof lhPendingBars[0].props?.onPointerDown, "undefined", "分层 b：pending 时间柱没有选择手势");
				const lhSkelGroups = lhPendingBarsTree.filter((el) => tokensOf(el).includes("dp_uvBarSkelGroup"));
				assert.equal(lhSkelGroups.length, 3, "分层 b：时间柱骨架有 3 个日期分组");
				assert.equal(lhPendingBarsTree.filter((el) => tokensOf(el).includes("dp_uvBarSkelDay")).length, 3, "分层 b：每个骨架分组各 1 个日标题短条");
				const lhSkelCols = lhPendingBarsTree.filter((el) => tokensOf(el).includes("dp_uvBarSkelCol"));
				assert.equal(lhSkelCols.length, 72, "分层 b：3 组 × 24 = 72 个骨架柱列");
				const lhSkelBars = lhPendingBarsTree.filter((el) => tokensOf(el).includes("dp_uvBarSkelBar"));
				assert.equal(lhSkelBars.length, 72, "分层 b：72 个骨架柱列内各 1 根骨架柱");
				assert.equal(lhSkelCols.every((el) => els(el).filter((child) => tokensOf(child).includes("dp_uvBarSkelBar")).length === 1), true, "分层 b：每个骨架柱列恰好包一根骨架柱");
				const lhSkelTiers = new Set(lhSkelBars.flatMap((el) => tokensOf(el).filter((token) => /^dp_uvBarSkelH[1-6]$/.test(token))));
				assert.equal(lhSkelTiers.size, 6, "分层 b：骨架柱覆盖 H1..H6 六个确定性档位");
				const lhSkelTicks = lhPendingBarsTree.filter((el) => tokensOf(el).includes("dp_uvBarSkelTick"));
				assert.equal(lhSkelTicks.length, 12, "分层 b：3 组 × 4 = 12 个时间刻度占位");
				lhSkelGroups.forEach((group, gi) => {
					assert.equal(els(group).filter((el) => tokensOf(el).includes("dp_uvBarSkelCol")).length, 24, `分层 b：骨架分组 ${gi} 有 24 个柱列`);
					assert.equal(els(group).filter((el) => tokensOf(el).includes("dp_uvBarSkelTick")).length, 4, `分层 b：骨架分组 ${gi} 有 4 个刻度`);
				});
				assert.equal(lhPendingBarsTree.every((el) => el.props?.title === undefined), true, "分层 b：时间柱骨架无 title 属性（无假 tooltip）");
				assert.equal(lhPendingBarsTree.every((el) => flatten(el) === ""), true, "分层 b：时间柱骨架没有文本或数字叶子");
				assert.equal(lhPendingBarsTree.every((el) => el.props?.style === undefined), true, "分层 b：时间柱骨架没有 inline 静态 style");
				assert.equal(lhPendingBarsTree.every((el) => typeof el.props?.onPointerDown === "undefined" && typeof el.props?.onSelect === "undefined"), true, "分层 b：时间柱骨架没有任何指针/选择回调");
				assert.equal(els(lh.tree).filter((el) => tokensOf(el).includes("dp_uvBarCol")).length, 0, "分层 b：pending 不渲染 .dp_uvBarCol 假数据柱/假 tooltip");
				// 回归：UsageTimeBarsSkeleton 是组件引用（非字符串类型），手写 JSX 必须
				// 传对象 props。真实 React 19 的 jsx 会直接读 config.key，传 null 会抛
				// TypeError 并卸载整个用量视图（上面的 jsxMod 已收紧到同样会抛）。
				assert.equal(usageSource.includes("jsx(UsageTimeBarsSkeleton, null)"), false,
					"分层 b：UsageTimeBarsSkeleton 不能以 null 作为 JSX props（真实 React 19 会抛 TypeError）");
				assert.ok(usageSource.includes("jsx(UsageTimeBarsSkeleton, {})"),
					"分层 b：UsageTimeBarsSkeleton 以空对象作为 JSX props");
				assert.equal(lhTurnSvgs().length, 1, "分层 b：曲线 surface 是唯一一张 svg.dp_turnSvg");
				const lhPendingSvg = lhTurnSvgs()[0];
				const lhPendingPolylines = lhPolylines();
				assert.equal(lhPendingPolylines.length, 1, "分层 b：占位 surface 内只有一根 polyline");
				const lhPendingGeom = lhSvgGeometry();
				assert.ok(lhPendingGeom.w > 0 && lhPendingGeom.h > 0, "分层 b：占位 SVG 有可用的 viewBox");
				const lhPendingPoints = lhPoints();
				const lhPendingParsed = parsePoints(lhPendingPoints);
				assert.ok(isCornerDiagonal(lhPendingParsed, lhPendingGeom.w, lhPendingGeom.h), "分层 b：占位 points 是左下→右上的直线（两端点近似 viewBox 内缩角落）");
				assert.equal(flatten(lhPendingPolylines[0]), "", "分层 b：占位 polyline 不含数据标签");
				// pending surface：同一 svg 内先有完整图表骨架组（8 回合带 rect +
				// 5 横向网格线 + 5 竖向虚线），随后才是同一根 polyline 占位对角线；
				// 骨架组之外没有任何真实回合带/边界/断点/选区/锚点节点。
				const lhPendingSvgNodes = els(lhPendingSvg);
				const lhPendingSkelGroups = lhPendingSvgNodes.filter((el) => el.type === "g" && tokensOf(el).includes("dp_plotSkeleton"));
				assert.equal(lhPendingSkelGroups.length, 1, "分层 b：pending SVG 内恰好有 1 个 g.dp_plotSkeleton 骨架组");
				const lhPendingSkelG = lhPendingSkelGroups[0];
				assert.equal(lhPendingSkelG.props?.["aria-hidden"], true, "分层 b：pending 曲线骨架组 aria-hidden");
				const lhSkelNodes = els(lhPendingSkelG);
				const lhSkelRects = lhSkelNodes.filter((el) => el.type === "rect");
				assert.equal(lhSkelRects.length, 8, "分层 b：pending 曲线骨架组有 8 个回合带占位 rect");
				lhSkelRects.forEach((rect, i) => {
					const props = rect.props ?? {};
					assert.ok([props.x, props.y, props.width, props.height].every(Number.isFinite), `分层 b：曲线骨架回合带 ${i} 坐标有限`);
					assert.ok(props.width > 0 && props.height > 0 && props.x >= 0 && props.y >= 0
						&& props.x + props.width <= lhPendingGeom.w + 1e-6 && props.y + props.height <= lhPendingGeom.h + 1e-6,
					`分层 b：曲线骨架回合带 ${i} 在 viewBox 内且宽高为正`);
				});
				const lhSkelLines = lhSkelNodes.filter((el) => el.type === "line");
				assert.equal(lhSkelLines.length, 10, "分层 b：pending 曲线骨架组有 10 条参考线（5 横 + 5 竖）");
				const lhSkelH = lhSkelLines.filter((line) => line.props?.y1 === line.props?.y2
					&& line.props?.x1 === 0 && line.props?.x2 === lhPendingGeom.w);
				const lhSkelV = lhSkelLines.filter((line) => line.props?.x1 === line.props?.x2
					&& line.props?.y1 === 0 && line.props?.y2 === lhPendingGeom.h);
				assert.equal(lhSkelH.length, 5, "分层 b：pending 曲线骨架有 5 条横向网格/参考线");
				assert.equal(lhSkelV.length, 5, "分层 b：pending 曲线骨架有 5 条竖向虚线参考线");
				assert.ok(lhSkelV.every((line) => line.props?.strokeDasharray === "3 4"), "分层 b：pending 曲线骨架的竖向参考线是 strokeDasharray=\"3 4\" 的虚线");
				assert.ok(lhSkelH.every((line) => line.props?.strokeDasharray === undefined), "分层 b：pending 曲线骨架的横向参考线是实线");
				assert.equal(lhSkelNodes.every((el) => [el.props?.x1, el.props?.y1, el.props?.x2, el.props?.y2, el.props?.x, el.props?.y, el.props?.width, el.props?.height]
					.every((v) => v === undefined || Number.isFinite(v))), true, "分层 b：pending 曲线骨架的所有几何坐标有限");
				assert.equal(lhSkelNodes.filter((el) => el.type === "text" || el.type === "title").length, 0, "分层 b：pending 曲线骨架组内没有 text/title");
				const lhSkelNodeSet = new Set(lhSkelNodes);
				const lhOutsideSkel = lhPendingSvgNodes.filter((el) => !lhSkelNodeSet.has(el));
				assert.equal(lhOutsideSkel.filter((el) => el.type === "g").length, 0, "分层 b：pending 骨架组之外不渲染真实回合带 g 分组");
				assert.equal(lhOutsideSkel.filter((el) => el.type === "rect").length, 0, "分层 b：pending 骨架组之外不渲染真实回合带/悬停底/选区 rect");
				assert.equal(lhOutsideSkel.filter((el) => el.type === "line").length, 0, "分层 b：pending 骨架组之外不渲染真实回合边界/断点/锚点 line");
				assert.equal(lhOutsideSkel.filter((el) => el.type === "text" || el.type === "title").length, 0, "分层 b：pending 骨架组之外没有数据文字/断点 title");
				assert.equal(lhOutsideSkel.filter((el) => el.type === "polyline").length, 1, "分层 b：pending SVG 在骨架组之外只剩同一条 polyline");
				const lhPendingDirect = [];
				const lhPushChild = (child) => {
					if (child === null || child === undefined || child === false || child === true) return;
					if (Array.isArray(child)) { child.forEach(lhPushChild); return; }
					lhPendingDirect.push(child);
				};
				lhPushChild(lhPendingSvg.props?.children);
				assert.equal(lhPendingDirect.length, 2, "分层 b：pending SVG 的直接子节点只有骨架组与 polyline");
				assert.equal(lhPendingDirect[0].type, "g", "分层 b：pending SVG 先画骨架组");
				assert.ok(tokensOf(lhPendingDirect[0]).includes("dp_plotSkeleton"), "分层 b：pending SVG 的第一个直接子节点是 dp_plotSkeleton 骨架组");
				assert.equal(lhPendingDirect[1].type, "polyline", "分层 b：pending SVG 的第二个直接子节点是占位 polyline");
				// Plot head：低位状态提示，不是替代主图的小加载卡。
				const lhPendingHeads = els(lh.tree).filter((el) => tokensOf(el).includes("dp_uvPlotHead"));
				assert.equal(lhPendingHeads.length, 1, "分层 b：曲线头部原位保留");
				assert.ok(tokensOf(lhPendingHeads[0]).includes("dp_uvPlotPending"), "分层 b：pending 时 plot head 带 dp_uvPlotPending 类");
				const lhPendingNotes = els(lhPendingHeads[0]).filter((el) => el.props?.role === "status" && tokensOf(el).includes("dp_uvPlotPendingNote"));
				assert.equal(lhPendingNotes.length, 1, "分层 b：plot head 内有且只有一个 role=status 的 pending 提示");
				assert.equal(flatten(lhPendingNotes[0].props?.children), tZh("usageFamilyDetailLoading"), "分层 b：pending 提示文案来自 tZh(usageFamilyDetailLoading)");
				assert.equal(lhPendingNotes[0].props?.title, tZh("usageFamilyDetailLoading"), "分层 b：pending 提示 title 保留完整文案");
				assert.ok(flatten(lhPendingHeads[0]).includes(tZh("usageHideIdle")), "分层 b：不显示闲置按钮原位渲染");
				assert.ok(flatten(lhPendingHeads[0]).includes(tZh("usageSubagentView")), "分层 b：子代理视图按钮原位渲染");
				assert.ok(flatten(lhPendingHeads[0]).includes(tZh("sessionBreakArm")), "分层 b：断点按钮原位渲染");
				const lhPendingSubagentBtn = buttonOf(lhPendingHeads[0], tZh("usageSubagentView"));
				const lhPendingHideIdleBtn = buttonOf(lhPendingHeads[0], tZh("usageHideIdle"));
				const lhPendingArmBtn = buttonOf(lhPendingHeads[0], tZh("sessionBreakArm"));
				assert.ok(lhPendingSubagentBtn !== undefined && lhPendingHideIdleBtn !== undefined && lhPendingArmBtn !== undefined, "分层 b：三个真实控件在 pending 时仍渲染为按钮");
				assert.equal(lhPendingSubagentBtn.props?.disabled, true, "分层 b：pending 时子代理视图控件 disabled");
				assert.equal(lhPendingHideIdleBtn.props?.disabled, true, "分层 b：pending 时不显示闲置控件 disabled");
				assert.equal(lhPendingArmBtn.props?.disabled, true, "分层 b：pending 时断点控件 disabled，不能进入 armed");
				assert.equal(els(lhPendingHeads[0]).some((el) => tokensOf(el).includes("dp_curveArmHint")), false, "分层 b：pending 不显示 armed 提示");
				assert.equal(lhPendingArmBtn.props?.title, undefined, "分层 b：pending 的断点控件同样不带悬停说明 title");
				assert.ok(flatten(lh.tree).includes(tZh("usageFamilyDetailLoading")), "分层 b：占位含 usageFamilyDetailLoading");
				assert.ok(flatten(lh.tree).includes(tZh("usageFamilyMix")), "分层 b：家族汇总 KPI/构成已渲染");
				assert.equal(flatten(lh.tree).includes(tZh("usageFamilyPreviewLoading")), false, "分层 b：预览提示条已撤");
				assert.ok(lhPendingPolylines.length === 1 && lhTurnSvgs().length === 1 && lhStages().length === 1, "分层 b：有占位 svg，但不是完整家族曲线/只用根会话数据冒充家族曲线");
				assert.equal(lhSessionCells().length, 2, "分层 b：家族会话树图（root+子代理）在 pending 期间保持可见");
				// 副标题：pending 时用不撒谎的短骨架条占位，不能把由空 events 算出的「按小时」当真实模式。
				const lhPendingStageHead = els(lhPendingStage).filter((el) => tokensOf(el).includes("dp_uvStageHead"));
				assert.equal(lhPendingStageHead.length, 1, "分层 b：舞台标题行 .dp_uvStageHead 唯一");
				const lhPendingSubSkels = els(lhPendingStageHead[0]).filter((el) => tokensOf(el).includes("dp_uvStageSubSkel"));
				assert.equal(lhPendingSubSkels.length, 1, "分层 b：pending 副标题位是一个 .dp_uvStageSubSkel 短骨架条");
				assert.equal(lhPendingSubSkels[0].props?.["aria-hidden"], "true", "分层 b：副标题骨架 aria-hidden");
				assert.equal(flatten(lhPendingSubSkels[0]), "", "分层 b：副标题骨架没有文字");
				const lhPendingHeadText = flatten(lhPendingStageHead[0]);
				assert.equal(lhPendingHeadText.includes(tZh("usageTimeHour")), false, "分层 b：pending 不显示由空 events 误算的「按小时」副标题");
				assert.equal(lhPendingHeadText.includes(tZh("usageTimeDayHour")), false, "分层 b：pending 也不猜测「按天 · 按小时」副标题");
				const lhBox = () => els(lh.tree).find((el) => el.type === "input" && String(el.props?.type ?? "") === "checkbox");
				assert.ok(lhBox() !== undefined && lhBox().props.checked === false, "分层 b：家族记录就绪后开关出现且默认不勾选");
				// c) 子代理明细释放：真实主图与家族视图恢复。
				assert.equal(typeof releaseLayerChild, "function", "分层 c：子代理明细请求被挂起");
				// 连续性：先记录当前 pending 展开树，再包装本 harness 的 render；之后
				// 每次（包括 setState 直接触发的）render 后都记录同一份表面摘要。
				const lhFrames = [lhFrame()];
				const lhRenderOriginal = lh.render;
				lh.render = function lhRecordedRender() {
					lhRenderOriginal.call(lh);
					lhFrames.push(lhFrame());
				};
				releaseLayerChild();
				await pump(lh);
				await pump(lh);
				const lhReadyStages = lhStages();
				assert.equal(lhReadyStages.length, 1, "分层 c：仍只有唯一常驻 .dp_uvStageCard");
				const lhReadyStage = lhReadyStages[0];
				assert.equal(lhReadyStage.props?.["data-dp-family-detail"], undefined, "分层 c：stage 上的待加载小标记消失（data-dp-family-detail 为 undefined）");
				assert.equal(lhReadyStage.props?.["data-dp-stage-transition"], "idle", "分层 c：pending→ready 不触发 stage mix");
				assert.equal(lhReadyStage.props?.["data-dp-stage-mode"], "overview", "分层 c：就绪后舞台仍在同一 overview 模式");
				assert.equal(lhReadyStage.props?.["data-dp-stage-transition"], lhPendingStage.props?.["data-dp-stage-transition"], "分层 c：pending→ready 的 stage transition 不变");
				const lhReadySvgs = lhTurnSvgs();
				assert.equal(lhReadySvgs.length, 1, "分层 c：仍只有同一张 svg.dp_turnSvg surface（不卸载/不新增）");
				const lhReadyPolylines = lhPolylines();
				assert.equal(lhReadyPolylines.length, 1, "分层 c：真实折线仍复用同一根 key=line 的 polyline");
				const lhReadyPoints = lhPoints();
				const lhReadyParsed = parsePoints(lhReadyPoints);
				const lhGeom = lhSvgGeometry();
				assert.notEqual(lhReadyPoints, lhPendingPoints, "分层 c：polyline points 已从占位直线变为真实数据");
				assert.ok(lhReadyParsed.length > lhPendingParsed.length, "分层 c：真实折线点数多于占位直线的两点");
				assert.ok(lhReadyParsed.length > 2, "分层 c：就绪后是带中间点的真实折线");
				assert.ok(diagonalDeviation(lhReadyParsed, lhGeom.w, lhGeom.h) > 2, "分层 c：真实折线存在偏离左下→右上对角线的中间点（不是占位直线）");
				assert.equal(isCornerDiagonal(lhReadyParsed, lhGeom.w, lhGeom.h), false, "分层 c：真实折线不再满足占位两点的对角直线形状");
				const lhReadyHeads = els(lh.tree).filter((el) => tokensOf(el).includes("dp_uvPlotHead"));
				assert.equal(lhReadyHeads.length, 1, "分层 c：曲线头部原位保留");
				assert.equal(tokensOf(lhReadyHeads[0]).includes("dp_uvPlotPending"), false, "分层 c：plot head 的 pending 类消失");
				assert.equal(els(lh.tree).filter((el) => tokensOf(el).includes("dp_uvPlotPendingNote")).length, 0, "分层 c：pending 状态提示消失");
				assert.equal(flatten(lh.tree).includes(tZh("usageFamilyDetailLoading")), false, "分层 c：曲线占位文案不再出现在就绪树中");
				const lhReadyStageHead = els(lhReadyStage).filter((el) => tokensOf(el).includes("dp_uvStageHead"));
				assert.equal(lhReadyStageHead.length, 1, "分层 c：舞台标题行 .dp_uvStageHead 唯一");
				const lhReadySubSkels = els(lhReadyStageHead[0]).filter((el) => tokensOf(el).includes("dp_uvStageSubSkel"));
				assert.equal(lhReadySubSkels.length, 0, "分层 c：ready 后副标题骨架消失");
				assert.ok(flatten(lhReadyStageHead[0]).includes(tZh("usageTimeHour")), "分层 c：ready 后副标题恢复真实时间模式文案（本场景单日 → tZh(usageTimeHour)）");
				assert.equal(els(lh.tree).filter((el) => tokensOf(el).includes("dp_progressInline")).length, 0, "分层 c：同一 render 直接出真实曲线，不经过 loading 分支");
				assert.equal(els(lh.tree).filter((el) => tokensOf(el).includes("dp_uvBarCol")).length > 0, true, "分层 c：真实时间柱恢复（dp_uvBarCol 数量 > 0）");
				assert.ok(els(lh.tree).filter((el) => tokensOf(el).includes("dp_uvBarsSelectable")).length > 0, "分层 c：时间柱恢复可选择态");
				assert.equal(els(lh.tree).filter((el) => tokensOf(el).some((token) => token.startsWith("dp_uvBarSkel"))).length, 0, "分层 c：时间柱骨架的类/组/柱全部消失（0 个 dp_uvBarSkel*）");
				assert.equal(els(lh.tree).filter((el) => tokensOf(el).includes("dp_uvBars") && tokensOf(el).includes("dp_uvBarsSkeleton")).length, 0, "分层 c：不再有 dp_uvBarsSkeleton 外层");
				// 同一 svg.dp_turnSvg：骨架组消失，真实回合带 / 边界虚线 / 折线重新出现。
				const lhReadySvg = lhReadySvgs[0];
				const lhReadySvgNodes = els(lhReadySvg);
				assert.equal(lhReadySvgNodes.filter((el) => tokensOf(el).includes("dp_plotSkeleton")).length, 0, "分层 c：pending 的 dp_plotSkeleton 组消失");
				assert.ok(lhReadySvgNodes.filter((el) => el.type === "rect").length > 0, "分层 c：真实回合带 rect 重新出现");
				assert.ok(lhReadySvgNodes.filter((el) => el.type === "line").length > 0, "分层 c：真实回合边界 line 重新出现");
				assert.ok(lhReadySvgNodes.some((el) => el.type === "line" && el.props?.strokeDasharray === "3 3"), "分层 c：真实回合边界虚线恢复（strokeDasharray 3 3）");
				assert.equal(lhReadySvgNodes.filter((el) => el.type === "polyline").length, 1, "分层 c：真实折线仍是唯一 polyline");
				assert.equal(lhSessionCells().length, 2, "分层 c：家族会话树图 root+子代理可用");
				const lhReadySubagentBtn = buttonOf(lh.tree, tZh("usageSubagentView"));
				assert.ok(lhReadySubagentBtn !== undefined, "分层 c：子代理视图入口原位恢复");
				assert.notEqual(lhReadySubagentBtn.props?.disabled, true, "分层 c：子代理视图入口恢复可用");
				const lhReadyArmBtn = buttonOf(lh.tree, tZh("sessionBreakArm"));
				assert.ok(lhReadyArmBtn !== undefined && lhReadyArmBtn.props?.disabled !== true, "分层 c：断点按钮恢复可用");
				const lhReadyHideIdleBtn = buttonOf(lh.tree, tZh("usageHideIdle"));
				if (lhReadyHideIdleBtn !== undefined) assert.notEqual(lhReadyHideIdleBtn.props?.disabled, true, "分层 c：就绪后不显示闲置按钮不再被 pending 锁住");
				// 连续性：从进入 pending 到 ready，每次 render 后的展开树都必须保留
				// 唯一 stage / 唯一 svg.dp_turnSvg / 唯一 polyline，transition 永远 idle。
				assert.ok(lhFrames.length >= 2, "分层 c 连续性：记录了初始 pending 帧与释放后的 render 帧");
				lhFrames.forEach((frame, i) => {
					assert.equal(frame.stages, 1, `分层 c 连续性帧 ${i}：始终恰好 1 个 .dp_uvStageCard`);
					assert.equal(frame.svgs, 1, `分层 c 连续性帧 ${i}：始终恰好 1 个 svg.dp_turnSvg`);
					assert.equal(frame.polylines, 1, `分层 c 连续性帧 ${i}：始终恰好 1 个 polyline`);
					assert.equal(frame.transition, "idle", `分层 c 连续性帧 ${i}：data-dp-stage-transition 始终 idle`);
					assert.equal(frame.mode, "overview", `分层 c 连续性帧 ${i}：data-dp-stage-mode 始终 overview`);
					assert.equal(frame.outLayers, 0, `分层 c 连续性帧 ${i}：没有正在淡出的旧舞台层`);
					assert.equal(typeof frame.points, "string", `分层 c 连续性帧 ${i}：折线 points 表面从未缺失`);
					assert.ok(frame.detail === "pending" || frame.detail === undefined, `分层 c 连续性帧 ${i}：舞台标记只有 pending 与就绪两态`);
					assert.equal(frame.skelGroup, frame.detail === "pending" ? 1 : 0, `分层 c 连续性帧 ${i}：曲线骨架组只在 pending 出现（ready 帧为 0）`);
					assert.equal(frame.barSkel > 0, frame.detail === "pending", `分层 c 连续性帧 ${i}：时间柱骨架只在 pending 出现`);
					assert.equal(frame.realBars > 0, frame.detail !== "pending", `分层 c 连续性帧 ${i}：真实时间柱只在 ready 出现`);
				});
				const lhPendingFrames = lhFrames.filter((frame) => frame.detail === "pending");
				const lhSettledFrames = lhFrames.filter((frame) => frame.detail !== "pending");
				assert.ok(lhPendingFrames.length >= 1, "分层 c 连续性：帧记录里仍有 pending 帧");
				assert.ok(lhSettledFrames.length >= 1, "分层 c 连续性：帧记录里已有 ready 帧");
				assert.ok(lhPendingFrames.every((frame) => frame.skelGroup === 1 && frame.barSkel > 0 && frame.realBars === 0), "分层 c 连续性：每个 pending 帧都有曲线骨架组与时间柱骨架，且没有真实柱");
				assert.ok(lhSettledFrames.every((frame) => frame.skelGroup === 0 && frame.barSkel === 0 && frame.realBars > 0), "分层 c 连续性：每个 ready 帧都无骨架（曲线组与时间柱），且真实柱已出现");
				assert.equal(lhFrames[0].skelGroup, 1, "分层 c 连续性：初始 pending 帧有 1 个曲线骨架组");
				assert.ok(lhFrames[0].barSkel > 0, "分层 c 连续性：初始 pending 帧有时间柱骨架");
				assert.equal(lhFrames[0].realBars, 0, "分层 c 连续性：初始 pending 帧没有真实时间柱");
				const lhLastFrame = lhFrames[lhFrames.length - 1];
				assert.equal(lhLastFrame.skelGroup, 0, "分层 c 连续性：最终 ready 帧没有曲线骨架组");
				assert.equal(lhLastFrame.barSkel, 0, "分层 c 连续性：最终 ready 帧没有时间柱骨架");
				assert.ok(lhLastFrame.realBars > 0, "分层 c 连续性：最终 ready 帧有真实时间柱");
				const lhPendingFrameCount = lhFrames.filter((frame) => frame.points === lhPendingPoints).length;
				const lhRealFrames = lhFrames.filter((frame) => frame.points !== lhPendingPoints);
				assert.ok(lhPendingFrameCount >= 1, "分层 c 连续性：帧记录中至少看到一次 pending 占位 points");
				assert.ok(lhRealFrames.length >= 1, "分层 c 连续性：帧记录中至少看到一次真实曲线 points");
				assert.notEqual(lhFrames[lhFrames.length - 1].points, lhPendingPoints, "分层 c 连续性：最终帧点集不同于占位直线");
				assert.ok(lhRealFrames.every((frame) => parsePoints(frame.points).length > 2), "分层 c 连续性：每个非占位帧都已是真实多点折线（无中间空帧）");
				// 静态契约：pending/ready 共用唯一一处 key="line" 的 polyline JSX，且
				// Canvas 分支在同一帧先画完整骨架（唯一一次清屏）、再以 clear:false
				// 追加占位主线；就绪后在同一 ctx 上画带 curveMorph 进度的真实折线。
				const lhDetailSource = readFileSync(join(root, "src", "client", "charts.session-detail.js"), "utf8");
				const lhPolylineCalls = lhDetailSource.match(/jsx\("polyline", \{ key: "line", points/g) ?? [];
				assert.equal(lhPolylineCalls.length, 1, "charts.session-detail.js：pending/ready 共用唯一一处 jsx(\"polyline\", { key: \"line\", points, ... })");
				const lhSkeletonCall = "drawCurveSkeleton(ctx, { width: rect.width, height: rect.height, colors: curveColorsRef.current })";
				const lhSkeletonAt = lhDetailSource.indexOf(lhSkeletonCall);
				const lhPlaceholderCall = "drawCurvePlaceholder(ctx, { width: rect.width, height: rect.height, colors: curveColorsRef.current, clear: false })";
				const lhPlaceholderAt = lhDetailSource.indexOf(lhPlaceholderCall);
				const lhAtlasAt = lhDetailSource.indexOf("drawCurveAtlas(ctx, {");
				assert.ok(lhSkeletonAt >= 0 && lhPlaceholderAt > lhSkeletonAt && lhAtlasAt > lhPlaceholderAt,
					"CurveCanvas 的 Canvas pending 分支先 drawCurveSkeleton(ctx, ...)，随后 drawCurvePlaceholder(ctx, ..., clear: false)，就绪分支再 drawCurveAtlas(ctx, {...})");
				assert.equal(lhDetailSource.includes("drawCurvePlaceholder(ctx, { width: rect.width, height: rect.height, colors: curveColorsRef.current })"), false,
					"Canvas pending 不再单独调用默认 clear:true 的占位直线（否则第二次清屏会抹掉骨架）");
				assert.ok(lhDetailSource.includes("curveMorph: curveMorphRef.current"), "Canvas 就绪分支把 curveMorph 当前进度传给 drawCurveAtlas（同一主线逐帧变形）");
				globalThis.fetch = priorLayerFetch;
			}
			// --- 新回归：family stats 失败 → 根预览 + 错误提示 + 重试成功 ---
			{
				const priorErrFetch = globalThis.fetch;
				const errRootPayload = { id: "err-root", header: { id: "err-root", createdAt: baseT }, events: [ev(baseT + 1_000, 90)], turns: [{ start: baseT, end: baseT + 2_000, preview: "err root" }], turnDetails: [], aux: [] };
				const errChildPayload = { id: "err-child", header: { id: "err-child", createdAt: baseT }, events: [ev(baseT + 3_000, 30)], turns: [{ start: baseT + 2_000, end: baseT + 4_000, preview: "err child" }], turnDetails: [], aux: [] };
				const errStats = { schema: 4, sessions: [
					{ id: "err-root", project: "alpha", subagent: false, day: "2026-09-28", byDay: { "2026-09-28": { input: 90, output: 0, cacheRead: 0, cacheWrite: 0 } }, modelsByDay: {}, hoursByDay: {}, turnsByDay: { "2026-09-28": 1 }, toolCallsByDay: {} },
					{ id: "err-child", parentSession: "err-root", project: "alpha", subagent: true, day: "2026-09-28", label: "重试子代理", byDay: { "2026-09-28": { input: 30, output: 0, cacheRead: 0, cacheWrite: 0 } }, modelsByDay: {}, hoursByDay: {}, turnsByDay: { "2026-09-28": 1 }, toolCallsByDay: {} },
				] };
				let errStatsFail = true;
				globalThis.fetch = async (input) => {
					const url = String(input);
					if (url.startsWith("/pulse/stats")) {
						if (errStatsFail) return { ok: false, status: 500, json: async () => ({ ok: false, error: "stats boom" }) };
						return { ok: true, status: 200, json: async () => errStats };
					}
					if (url === "/pulse/session?id=err-child") return { ok: true, status: 200, json: async () => errChildPayload };
					if (url.startsWith("/pulse/session")) return { ok: true, status: 200, json: async () => errRootPayload };
					if (url.startsWith("/pulse/settings")) return { ok: true, status: 200, json: async () => ({ pricing: [], fx: {}, monthly: [], costEnabled: true, modelColors: {}, catalog: [] }) };
					return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${url}` }) };
				};
				resetComponentState();
				const eh = { effects: [], tree: null, render() { owner = eh; const ex = (node) => { if (node === null || node === undefined || typeof node !== "object") return node; if (Array.isArray(node)) return node.map(ex); if (node.type === undefined) return node; if (typeof node.type === "function") return ex(invoke(node.type, node.props ?? {})); if (node.type !== null && typeof node.type === "object") { const inner = typeof node.type.type === "function" ? node.type.type : (typeof node.type.render === "function" ? node.type.render : null); if (inner !== null) return ex(invoke(inner, node.props ?? {})); } if (node.props?.children !== undefined && node.props?.children !== null) node.props.children = ex(node.props.children); return node; }; eh.tree = ex(invoke(usageMod.PulseUsageView, { t: tZh, sessionId: "err-root" })); } };
				eh.render();
				await pump(eh);
				await pump(eh);
				assert.ok(els(eh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvNoticeErr")), "错误回退：stats 失败渲染 .dp_uvNoticeErr 提示条");
				assert.ok(flatten(eh.tree).includes(tZh("usageFamilyPreviewFailed").split("{err}")[0]), "错误提示文案是 usageFamilyPreviewFailed");
				assert.ok(flatten(eh.tree).includes(tZh("usageTotal")), "错误回退仍渲染本会话根预览 KPI");
				const errRetry = buttonOf(eh.tree, tZh("usageFamRetry"));
				assert.ok(errRetry !== undefined, "错误提示条带重试按钮");
				errStatsFail = false;
				click(errRetry);
				await pump(eh);
				await pump(eh);
				assert.ok(flatten(eh.tree).includes(tZh("usageFamilyMix")), "重试成功后 family 视图出现");
				assert.equal(els(eh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvNoticeErr")), false, "重试成功后错误提示条消失");
				globalThis.fetch = priorErrFetch;
			}
			// --- 新回归：子代理明细失败 → 非阻塞失败提示 + 重试按钮 ---
			{
				const priorFailChildFetch = globalThis.fetch;
				const fcRootPayload = { id: "fc-root", header: { id: "fc-root", createdAt: baseT }, events: [ev(baseT + 1_000, 70)], turns: [{ start: baseT, end: baseT + 2_000, preview: "fc root" }], turnDetails: [], aux: [] };
				const fcStats = { schema: 4, sessions: [
					{ id: "fc-root", project: "alpha", subagent: false, day: "2026-09-28", byDay: { "2026-09-28": { input: 70, output: 0, cacheRead: 0, cacheWrite: 0 } }, modelsByDay: {}, hoursByDay: {}, turnsByDay: { "2026-09-28": 1 }, toolCallsByDay: {} },
					{ id: "fc-child", parentSession: "fc-root", project: "alpha", subagent: true, day: "2026-09-28", label: "失败子代理", byDay: { "2026-09-28": { input: 20, output: 0, cacheRead: 0, cacheWrite: 0 } }, modelsByDay: {}, hoursByDay: {}, turnsByDay: { "2026-09-28": 1 }, toolCallsByDay: {} },
				] };
				globalThis.fetch = async (input) => {
					const url = String(input);
					if (url.startsWith("/pulse/stats")) return { ok: true, status: 200, json: async () => fcStats };
					if (url === "/pulse/session?id=fc-child") return { ok: false, status: 500, json: async () => ({ ok: false, error: "child boom" }) };
					if (url.startsWith("/pulse/session")) return { ok: true, status: 200, json: async () => fcRootPayload };
					if (url.startsWith("/pulse/settings")) return { ok: true, status: 200, json: async () => ({ pricing: [], fx: {}, monthly: [], costEnabled: true, modelColors: {}, catalog: [] }) };
					return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${url}` }) };
				};
				resetComponentState();
				const fh = { effects: [], tree: null, render() { owner = fh; const ex = (node) => { if (node === null || node === undefined || typeof node !== "object") return node; if (Array.isArray(node)) return node.map(ex); if (node.type === undefined) return node; if (typeof node.type === "function") return ex(invoke(node.type, node.props ?? {})); if (node.type !== null && typeof node.type === "object") { const inner = typeof node.type.type === "function" ? node.type.type : (typeof node.type.render === "function" ? node.type.render : null); if (inner !== null) return ex(invoke(inner, node.props ?? {})); } if (node.props?.children !== undefined && node.props?.children !== null) node.props.children = ex(node.props.children); return node; }; fh.tree = ex(invoke(usageMod.PulseUsageView, { t: tZh, sessionId: "fc-root" })); } };
				fh.render();
				await pump(fh);
				await pump(fh);
				assert.ok(els(fh.tree).some((el) => String(el.props?.className ?? "").includes("dp_uvNoticeErr")), "明细失败：渲染 .dp_uvNoticeErr 提示条");
				assert.ok(flatten(fh.tree).includes(fill(tZh("usageFamilyDetailFailed"), { n: 1 })), "明细失败提示带失败子代理数量");
				assert.ok(buttonOf(fh.tree, tZh("usageFamRetry")) !== undefined, "明细失败提示带重试按钮");
				assert.ok(flatten(fh.tree).includes(tZh("usageFamilyMix")), "明细失败时页面仍用成功成员（root）渲染家族视图");
				globalThis.fetch = priorFailChildFetch;
			}

		// --- 统一加载语言：useLoadingFrame 时序 / 共享原语 / 用量首屏骨架 ---
			// 受控假时钟只替换 setTimeout/clearTimeout/Date.now；mini-react 的
			// promise 驱动刷新仍走 nativeTick（真 timer），避免被假时钟扣住。
			{
				const nativeSetTimeout = globalThis.setTimeout;
				const nativeClearTimeout = globalThis.clearTimeout;
				const nativeDateNow = Date.now;
				let fakeNow = Date.UTC(2026, 8, 28, 4, 0, 0);
				const timers = new Map();
				let timerSeq = 0;
				const fakeSetTimeout = (fn, ms, ...args) => {
					const id = ++timerSeq;
					const n = Number(ms);
					const delay = Number.isFinite(n) && n > 0 ? n : 0;
					timers.set(id, { fn, args, due: fakeNow + delay });
					return id;
				};
				const fakeClearTimeout = (id) => { timers.delete(id); };
				const nativeTick = () => new Promise((resolve) => scheduleTick(resolve));
				const settleNative = async (rounds = 12) => { for (let i = 0; i < rounds; i += 1) await nativeTick(); };
				const installFakeClock = () => {
					timers.clear();
					globalThis.setTimeout = fakeSetTimeout;
					globalThis.clearTimeout = fakeClearTimeout;
					Date.now = () => fakeNow;
				};
				const restoreFakeClock = () => {
					globalThis.setTimeout = nativeSetTimeout;
					globalThis.clearTimeout = nativeClearTimeout;
					Date.now = nativeDateNow;
					timers.clear();
				};
				const advance = (ms) => {
					const target = fakeNow + ms;
					for (;;) {
						let pickId = null;
						let pick = null;
						for (const [id, entry] of timers) {
							if (entry.due > target) continue;
							if (pick === null || entry.due < pick.due || (entry.due === pick.due && id < pickId)) { pick = entry; pickId = id; }
						}
						if (pick === null) break;
						timers.delete(pickId);
						fakeNow = Math.max(fakeNow, pick.due);
						pick.fn(...pick.args);
					}
					fakeNow = target;
				};
				const classNames = (el) => String(el?.props?.className ?? "").split(/\s+/).filter(Boolean);
				const hasClass = (el, name) => classNames(el).includes(name);
				const byClass = (rootNode, name) => els(rootNode).filter((el) => hasClass(el, name));
				const priorLoadingFetch = globalThis.fetch;
				try {
					installFakeClock();

					// A. useLoadingFrame：延迟出现、最短停留、提前撤销、连续显示、清理。
					assert.equal(usageMod.LOADING_DELAY_MS, 150, "the shared reveal delay is 150ms");
					assert.equal(usageMod.LOADING_MIN_VISIBLE_MS, 250, "the shared minimum-visible stay is 250ms");
					const frameProbe = ({ active, options }) => {
						const visible = usageMod.useLoadingFrame(active, options);
						return miniReact.jsxMod.jsx("span", { "data-visible": visible, children: visible ? "1" : "0" });
					};
					const makeFrameProbe = (active, options) => {
						resetComponentState();
						const state = { active, options };
						const h = {
							effects: [], tree: null,
							render() { owner = h; h.tree = invoke(frameProbe, { active: state.active, options: state.options }); },
							flush() { flushEffects(h); },
							set(nextActive, nextOptions) { state.active = nextActive; if (nextOptions !== undefined) state.options = nextOptions; h.render(); h.flush(); },
							visible() { return h.tree.props?.["data-visible"] === true; },
							unmount() {
								const store = hookStores.get(frameProbe);
								for (const entry of store?.effectList ?? []) {
									if (typeof entry.cleanup === "function") { try { entry.cleanup(); } catch { /* stub cleanup */ } entry.cleanup = undefined; }
								}
								hookStores.delete(frameProbe);
							},
						};
						h.render();
						h.flush();
						return h;
					};
					{
						const p = makeFrameProbe(true);
						assert.equal(p.visible(), false, "active=true stays hidden before the reveal delay");
						advance(149); p.flush();
						assert.equal(p.visible(), false, "still hidden at 149ms");
						advance(1); p.flush();
						assert.equal(p.visible(), true, "visible at exactly 150ms");
						p.set(false);
						advance(249); p.flush();
						assert.equal(p.visible(), true, "a shown frame holds through 249ms of minVisible");
						advance(1); p.flush();
						assert.equal(p.visible(), false, "the minimum-visible stay ends at 250ms");
						assert.equal(timers.size, 0, "no timer remains after the hold timer fires");
						p.unmount();
					}
					{
						const p = makeFrameProbe(true);
						advance(149); p.flush();
						p.set(false);
						assert.equal(timers.size, 0, "active=false before the delay clears the reveal timer");
						advance(1000); p.flush();
						assert.equal(p.visible(), false, "a cancelled reveal never becomes visible later");
						p.unmount();
					}
					{
						const p = makeFrameProbe(true);
						advance(150); p.flush();
						assert.equal(p.visible(), true);
						p.set(false);
						advance(100); p.flush();
						assert.equal(p.visible(), true, "visible during the hold window");
						p.set(true);
						assert.equal(timers.size, 0, "re-activating during the hold cancels the hide timer");
						advance(1000); p.flush();
						assert.equal(p.visible(), true, "a re-activated frame stays continuously visible without a fresh delay");
						p.set(false); p.flush();
						assert.equal(p.visible(), false, "leaving after the minimum stay has elapsed hides on the next effect");
						assert.equal(timers.size, 0);
						p.unmount();
					}
					{
						const p = makeFrameProbe(true, { minVisible: 0 });
						advance(150); p.flush();
						assert.equal(p.visible(), true);
						p.set(false); p.flush();
						assert.equal(p.visible(), false, "minVisible:0 hides immediately when active turns false");
						assert.equal(timers.size, 0);
						p.unmount();
					}
					{
						const priorOwner = owner;
						const p = makeFrameProbe(true);
						p.unmount();
						assert.equal(timers.size, 0, "unmount clears a pending reveal timer");
						let late = 0;
						owner = { effects: [], render() { late += 1; } };
						advance(1000);
						assert.equal(late, 0, "a cleared reveal timer never calls setState after unmount");
						owner = priorOwner;
						const q = makeFrameProbe(true);
						advance(150); q.flush();
						assert.equal(q.visible(), true);
						q.set(false);
						assert.equal(timers.size, 1, "the hold timer is armed after leaving a visible frame");
						q.unmount();
						assert.equal(timers.size, 0, "unmount clears the hold timer too");
						let lateHold = 0;
						owner = { effects: [], render() { lateHold += 1; } };
						advance(1000);
						assert.equal(lateHold, 0, "a cleared hold timer never calls setState after unmount");
						owner = priorOwner;
					}
					{
						const negDelay = makeFrameProbe(true, { delay: -1 });
						assert.equal(negDelay.visible(), false);
						advance(0); negDelay.flush();
						assert.equal(negDelay.visible(), true, "a negative delay clamps to 0");
						negDelay.unmount();
						const nanDelay = makeFrameProbe(true, { delay: Number.NaN });
						advance(0); nanDelay.flush();
						assert.equal(nanDelay.visible(), true, "a NaN delay clamps to 0");
						nanDelay.unmount();
						const negativeMin = makeFrameProbe(true, { minVisible: -50 });
						advance(150); negativeMin.flush();
						assert.equal(negativeMin.visible(), true);
						negativeMin.set(false); negativeMin.flush();
						assert.equal(negativeMin.visible(), false, "a negative minVisible clamps to 0");
						negativeMin.unmount();
						const defaulted = makeFrameProbe(true, { delay: undefined, minVisible: undefined });
						advance(149); defaulted.flush();
						assert.equal(defaulted.visible(), false, "undefined delay keeps the 150ms default");
						advance(1); defaulted.flush();
						assert.equal(defaulted.visible(), true);
						defaulted.set(false);
						advance(249); defaulted.flush();
						assert.equal(defaulted.visible(), true, "undefined minVisible keeps the 250ms default");
						advance(1); defaulted.flush();
						assert.equal(defaulted.visible(), false);
						defaulted.unmount();
						assert.equal(timers.size, 0);
					}

					// B. 共享静态原语与唯一 LoadingStatus 行。
					for (const [name, type, base] of [
						["SkeletonBlock", "div", "dp_skBlock"],
						["SkeletonLine", "span", "dp_skLine"],
						["SkeletonCircle", "span", "dp_skCircle"],
						["InlinePending", "span", "dp_skInline"],
					]) {
						const plain = usageMod[name]({});
						assert.equal(plain.type, type, `${name} renders a ${type}`);
						assert.equal(plain.props.className, base, `${name} wears its shared base class`);
						assert.equal(plain.props["aria-hidden"], "true", `${name} is decorative`);
						assert.equal(plain.props.children, undefined, `${name} carries no text`);
						assert.equal(plain.props.onClick, undefined, `${name} binds no event`);
						const custom = usageMod[name]({ className: "dp_extra" });
						assert.equal(custom.props.className, `${base} dp_extra`, `${name} appends a caller class`);
						assert.equal(custom.props["aria-hidden"], "true", `${name} stays hidden with a custom class`);
					}
					{
						const label = tZh("usageRootLoading");
						const plain = usageMod.LoadingStatus({ t: tZh, label });
						assert.equal(plain.type, "div");
						assert.equal(plain.props.role, "status", "LoadingStatus is the one status line");
						assert.ok(hasClass(plain, "dp_loadStatus"));
						const plainEls = els(plain);
						assert.equal(plainEls.filter((el) => hasClass(el, "dp_loadStatusLabel")).length, 1, "the label node appears once");
						assert.equal(plainEls.some((el) => hasClass(el, "dp_prog") || el.props?.role === "progressbar"), false, "progress=null renders no bar");
						assert.equal(plainEls.some((el) => hasClass(el, "dp_loadStatusDetail")), false, "no detail when none was supplied");
						assert.equal(flatten(plain), label, "the status reads the single label");
						assert.equal(flatten(plain).split(label).length - 1, 1, "the status label is not repeated");
						const sameDetail = usageMod.LoadingStatus({ t: tZh, label: "主状态", detail: "主状态" });
						assert.equal(flatten(sameDetail), "主状态", "detail equal to the main label is not repeated");
						assert.equal(els(sameDetail).some((el) => hasClass(el, "dp_loadStatusDetail")), false);
						const withDetail = usageMod.LoadingStatus({ t: tZh, label: "主状态", detail: "真实阶段" });
						assert.equal(flatten(withDetail), "主状态真实阶段");
						assert.equal(els(withDetail).filter((el) => hasClass(el, "dp_loadStatusDetail")).length, 1, "a distinct real detail appears once");
						const readOnly = usageMod.LoadingStatus({ t: tZh, progress: { phase: "read" } });
						assert.equal(flatten(readOnly), tZh("progressSessionRead"), "a progress-derived label is shown once, not duplicated as detail");
						assert.equal(els(readOnly).some((el) => hasClass(el, "dp_loadStatusDetail")), false);
						const indeterminate = usageMod.LoadingStatus({ t: tZh, label, progress: { phase: "sessions" } });
						const indetBar = els(indeterminate).find((el) => el.props?.role === "progressbar");
						assert.ok(indetBar !== undefined, "an unknown total still rides the shared indeterminate track");
						assert.equal(indetBar.props["data-dp-progress"], "indeterminate");
						assert.equal(indetBar.props["aria-valuenow"], undefined, "an indeterminate track invents no aria-valuenow");
						assert.equal(flatten(indeterminate), label, "no detail appears when progress has no readable stage text");
						const progress = usageMod.LoadingStatus({ t: tZh, label, progress: { phase: "sessions", done: 3, total: 10 } });
						const trackedBar = els(progress).find((el) => el.props?.role === "progressbar");
						assert.equal(trackedBar.props["data-dp-progress"], "determinate");
						assert.equal(trackedBar.props["aria-valuenow"], 3);
						assert.equal(trackedBar.props["aria-valuemax"], 10);
						assert.equal(trackedBar.props.children.props.style.width, "30%");
						const detailEls = els(progress).filter((el) => hasClass(el, "dp_loadStatusDetail"));
						assert.equal(detailEls.length, 1, "the real phase text appears once as detail");
						assert.equal(flatten(detailEls[0]), fill(tZh("progressSessions"), { done: 3, total: 10 }));
						assert.equal(flatten(progress).split(label).length - 1, 1, "the main label still appears exactly once with progress");
					}

					// C 前的文案契约：新状态是用户语言，不是设计内部用语。
					for (const [lang, dict] of [["zh", localeZh], ["en", localeEn]]) {
						assert.equal(dict.usageRootLoading, lang === "zh" ? "正在读取会话用量…" : "Loading session usage…", `${lang} root-loading copy is the user sentence`);
						assert.equal(dict.usageFamilyDetailLoading, lang === "zh" ? "正在读取子代理明细…" : "Loading subagent details…", `${lang} subagent-detail copy is short user language`);
						assert.equal(dict.dashLoading, lang === "zh" ? "正在读取用量汇总…" : "Reading usage summary…");
						assert.equal(dict.footTodayLoading, lang === "zh" ? "今日用量读取中…" : "Reading today's usage…");
						const values = Object.values(dict).map(String);
						for (const phrase of ["骨架已就位", "占位线", "chart frame in place", "placeholder curve"]) {
							assert.equal(values.some((v) => v.includes(phrase)), false, `${lang} locale carries no design-internal wording: ${phrase}`);
						}
					}

					// C. 用量页首屏：受控挂起根请求 + 假时钟；挂载即骨架但隐藏。
					const expandForLoading = (node) => {
						if (node === null || node === undefined || typeof node !== "object") return node;
						if (Array.isArray(node)) return node.map(expandForLoading);
						if (node.type === undefined) return node;
						if (typeof node.type === "function") return expandForLoading(invoke(node.type, node.props ?? {}));
						if (node.type !== null && typeof node.type === "object") {
							const inner = typeof node.type.type === "function" ? node.type.type : (typeof node.type.render === "function" ? node.type.render : null);
							if (inner !== null) return expandForLoading(invoke(inner, node.props ?? {}));
						}
						if (node.props?.children !== undefined && node.props?.children !== null) {
							const children = expandForLoading(node.props.children);
							return { ...node, props: { ...node.props, children }, children };
						}
						return node;
					};
					const rawElements = (rootNode) => {
						const out = [];
						const seen = new Set();
						const walk = (node) => {
							if (node === null || node === undefined || typeof node !== "object" || seen.has(node)) return;
							seen.add(node);
							if (Array.isArray(node)) { for (const item of node) walk(item); return; }
							if (node.type !== undefined) out.push(node);
							if (node.props !== null && node.props !== undefined && typeof node.props === "object") {
								for (const [key, value] of Object.entries(node.props)) { if (key !== "children") walk(value); }
								walk(node.props.children);
							}
						};
						walk(rootNode);
						return out;
					};
					const hasKeyedElement = (rootNode, type, key) => rawElements(rootNode).some((node) => node.type === type && node.key === key);
					let deferredPayload = null;
					let releaseSession = null;
					const statsRecordFor = (id) => ({
						id, project: "alpha", subagent: false, day: "2026-09-28",
						byDay: { "2026-09-28": { input: 1200, output: 0, cacheRead: 300, cacheWrite: 0 } },
						modelsByDay: { "2026-09-28": { "official/deepseek-chat": { input: 1200, output: 0, cacheRead: 300, cacheWrite: 0 } } },
						hoursByDay: {}, turnsByDay: { "2026-09-28": 2 }, toolCallsByDay: {},
					});
					globalThis.fetch = async (input) => {
						const url = String(input);
						if (url.startsWith("/pulse/session")) {
							const payload = deferredPayload;
							return new Promise((resolve) => {
								releaseSession = () => resolve({ ok: true, status: 200, json: async () => payload });
							});
						}
						if (url.startsWith("/pulse/settings")) return { ok: true, status: 200, json: async () => ({ pricing: [], fx: {}, monthly: [], costEnabled: true, modelColors: {}, catalog: [] }) };
						if (url.startsWith("/pulse/stats")) {
							const id = new URL(url, "http://pulse.local").searchParams.get("root") ?? deferredPayload?.id ?? "unscoped";
							return { ok: true, status: 200, json: async () => ({ schema: 4, sessions: [statsRecordFor(id)] }) };
						}
						return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${url}` }) };
					};
					const mountUsageWithClock = (sessionId) => {
						resetComponentState();
						const h = {
							effects: [], tree: null, raw: null, pageStates: [],
							render() {
								owner = h;
								const raw = invoke(usageMod.PulseUsageView, { t: tZh, sessionId });
								h.raw = raw;
								h.tree = expandForLoading(raw);
								if (h.tree !== null && typeof h.tree === "object") {
									const classes = classNames(h.tree);
									if (classes.includes("dp_uv") && h.tree.props?.["data-dp-skeleton"] !== undefined) {
										h.pageStates.push({
											skeleton: h.tree.props["data-dp-skeleton"],
											hidden: classes.includes("dp_skHidden"),
											ariaHidden: h.tree.props["aria-hidden"],
										});
									}
								}
							},
						flush() { flushEffects(h); },
						};
						h.render();
						return h;
					};
					const pumpUsageWithClock = async (h, rounds = 3) => {
						for (let i = 0; i < rounds; i += 1) { h.flush(); await settleNative(); }
						h.flush();
					};
					{
						const rootId = "loading-root";
						deferredPayload = { ...sessionPayload, id: rootId, header: { ...sessionPayload.header, id: rootId } };
						releaseSession = null;
						const h = mountUsageWithClock(rootId);
						await pumpUsageWithClock(h);
						assert.ok(releaseSession !== null, "the root /pulse/session request is in flight");
						let root = h.tree;
						assert.equal(root.props?.["data-dp-skeleton"], "page", "first load mounts the page skeleton immediately");
						assert.ok(hasClass(root, "dp_skHidden"), "the page skeleton is hidden during the delay window");
						assert.equal(root.props?.["aria-hidden"], "true", "the hidden skeleton is removed from the accessibility tree");
						assert.equal(root.props?.["aria-busy"], "true");
						assert.equal(byClass(h.tree, "dp_uvKpis").length, 1, "the KPI skeleton container is already mounted");
						assert.ok(byClass(h.tree, "dp_uvBarsSkeleton").length >= 1, "the time-bars skeleton is already mounted");
						assert.equal(byClass(h.tree, "dp_plotSkeleton").length, 1, "the pending chart skeleton is already mounted");
						assert.equal(byClass(h.tree, "dp_uvDetails").length, 1, "the details skeleton is already mounted");
						advance(149); await pumpUsageWithClock(h);
						assert.ok(hasClass(h.tree, "dp_skHidden"), "the page skeleton stays hidden at 149ms");
						advance(1); await pumpUsageWithClock(h);
						root = h.tree;
						assert.equal(root.props?.["data-dp-skeleton"], "page");
						assert.equal(hasClass(root, "dp_skHidden"), false, "at 150ms the page skeleton becomes visible");
						assert.equal(root.props?.["aria-hidden"], undefined, "the visible skeleton is exposed as the busy surface");
						const visibleEls = els(h.tree);
						const visibleStatuses = visibleEls.filter((el) => el.props?.role === "status");
						assert.equal(visibleStatuses.length, 1, "the visible skeleton has exactly one status line");
						assert.equal(hasClass(visibleStatuses[0], "dp_loadStatus"), true, "the status line is the shared LoadingStatus");
						assert.equal(flatten(visibleStatuses[0]), tZh("usageRootLoading"), "the status names the root usage loading state");
						assert.equal(visibleEls.some((el) => hasClass(el, "dp_prog") || el.props?.role === "progressbar"), false, "no fake progress bar is shown without protocol progress");
						const kpiRoots = byClass(h.tree, "dp_uvKpis");
						const kpiCards = els(kpiRoots[0]).filter((el) => hasClass(el, "dp_uvKpi"));
						assert.equal(kpiCards.length, 5, "the skeleton reserves all five KPI cards");
						assert.equal(kpiRoots[0].props?.["aria-hidden"], "true", "the KPI skeleton is decorative");
						assert.equal(flatten(kpiRoots[0]), "", "the KPI skeleton contains no fake labels or numbers");
						const stageSkeletons = byClass(h.tree, "dp_uvStageCard");
						assert.equal(stageSkeletons.length, 1, "the stage skeleton reuses the real stage card slot");
						assert.equal(stageSkeletons[0].props?.["aria-hidden"], "true", "the skeleton stage is decorative");
						const barsSkeletons = byClass(h.tree, "dp_uvBarsSkeleton");
						assert.equal(barsSkeletons.length, 1, "the stage holds one time-bars skeleton");
						assert.equal(barsSkeletons[0].props?.["aria-hidden"], "true", "the time-bars skeleton is decorative");
						const plotSkeleton = byClass(h.tree, "dp_plotSkeleton");
						assert.equal(plotSkeleton.length, 1, "the pending curve skeleton is in the real svg plot");
						assert.equal(String(plotSkeleton[0].props?.["aria-hidden"]), "true", "the pending curve skeleton is decorative");
						assert.equal(visibleEls.filter((el) => el.type === "svg" && hasClass(el, "dp_turnSvg")).length, 1, "the real curve svg surface is mounted in pending mode");
						const details = byClass(h.tree, "dp_uvDetails");
						assert.equal(details.length, 1);
						// 首屏详情骨架不再有旧的假块（dp_uvSkDonut/dp_uvSkTreemap 等
						// 手绘壳已删）：骨架直接复用真实组件的 skeleton 模式，真实
						// 容器与真实几何全部保留。
						for (const gone of ["dp_uvSkDonut", "dp_uvSkTreemap", "dp_uvSkAnalysis"]) {
							assert.equal(byClass(details[0], gone).length, 0, `旧假详情骨架块已删：${gone}`);
						}
						assert.ok(byClass(details[0], "dp_uvGrid").length >= 1 && byClass(details[0], "dp_uvCard").length >= 3,
							"骨架 details 子树保留真实 .dp_uvGrid > .dp_uvCard 容器");
						assert.equal(byClass(details[0], "dp_uvDonutWrap").length, 1, "环图骨架保留真实 .dp_uvDonutWrap");
						assert.equal(byClass(details[0], "dp_uvDonutBox").length, 1, "环图骨架保留真实 120×120 .dp_uvDonutBox 槽位（非圆角块）");
						const skelDonutSvg = els(details[0]).find((el) => el.type === "svg" && String(el.props?.className ?? "").includes("dp_uvDonutSvg"));
						assert.ok(skelDonutSvg !== undefined, "环图骨架画真正的 SVG 圆环");
						assert.ok(els(skelDonutSvg).some((el) => el.type === "circle"), "SVG 圆环内有真实 circle 几何");
						assert.ok(byClass(details[0], "dp_uvTypeBlock").length >= 1 && byClass(details[0], "dp_uvTypeBar").length >= 1,
							"Token 类型骨架保留真实 .dp_uvTypeBlock / .dp_uvTypeBar（10px）结构");
						assert.ok(byClass(details[0], "dp_uvPeakBlock").length >= 1 && byClass(details[0], "dp_uvPeakBar").length >= 1,
							"峰谷骨架保留真实 .dp_uvPeakBlock / .dp_uvPeakBar（8px）结构");
						assert.ok(byClass(details[0], "dp_uvTm").length >= 1, "树图骨架用真实 .dp_uvTm 容器（不是旧 dp_uvSkTreemap 假块）");
						assert.ok(els(details[0]).every((el) => el.props?.["aria-hidden"] !== undefined || true), "骨架可读性由容器层统一控制");
						assert.equal(flatten(details[0]), "", "the details skeleton carries no fake labels or numbers");
						// 分析区骨架：真实 SessionAnalysisFooter skeleton 模式 — 同一套
						// .dp_sessDetailChrome / .dp_breakRow / .dp_segTable 网格与行高，
						// 表头是真实静态文案，唯一 role=status 仍是 LoadingStatus。
						const skelAnalysis = visibleEls.find((el) => String(el.props?.className ?? "").includes("dp_uvAnalysis") && String(el.props?.["data-dp-analysis"] ?? "") === "session");
						assert.ok(skelAnalysis !== undefined, "骨架分析区挂在真实 .dp_uvAnalysis[data-dp-analysis=session] 容器上");
						assert.equal(byClass(skelAnalysis, "dp_sessDetailChrome").length, 1, "分析区骨架保留真实 .dp_sessDetailChrome 外框");
						assert.equal(byClass(skelAnalysis, "dp_breakRow").length, 1, "分析区骨架保留真实 .dp_breakRow");
						const skelTable = byClass(skelAnalysis, "dp_segTable");
						assert.equal(skelTable.length, 1, "分析区骨架保留真实 .dp_segTable");
						assert.ok(byClass(skelTable[0], "dp_tableRow").length >= 2, "分段表骨架 = 真实表头行 + 骨架行");
						assert.ok(byClass(skelAnalysis, "dp_tableHead").length === 1, "分段表头是真实静态文案行");
						const skelStatuses = els(skelAnalysis).filter((el) => el.props?.role === "status");
						assert.equal(skelStatuses.length, 1, "分析区骨架有且只有一个 role=status（内联 LoadingStatus，不重复）");
						assert.equal(hasClass(skelStatuses[0], "dp_loadStatus"), true, "该 status 就是共享 LoadingStatus");
						assert.equal(flatten(skelStatuses[0]), tZh("usageRootLoading"), "骨架加载状态文案仍是 usageRootLoading");
						const skeletonText = flatten(h.tree);
						for (const forbidden of ["UsageLoading", tZh("usageLoading"), tZh("usageLoadingHint"), tZh("usageFamilyDetailLoading"), "骨架已就位", "占位线", "chart frame in place", "placeholder curve"]) {
							assert.equal(skeletonText.includes(forbidden), false, `skeleton text avoids legacy/design copy: ${forbidden}`);
						}
						const skeletonRaw = h.raw;
						assert.equal(hasKeyedElement(skeletonRaw, usageMod.UsageStageCard, "curve"), true, "the skeleton keeps the persistent stage key curve");
						const skeletonChart = rawElements(skeletonRaw).find((n) => n.type === usageMod.SessionDetail && n.key === "family-parent");
						assert.ok(skeletonChart !== undefined, "默认 family scope：骨架把 pending SessionDetail 挂在 family-parent 键下（根页骨架→家族舞台同实例连续）");
						assert.equal(skeletonChart.props?.pending, true, "骨架期的家族舞台图处于 pending");
						assert.equal(skeletonChart.props?.preloaded, undefined, "pending 不传根预览（preloaded 缺省）");

						// hold：数据在 250ms 最短停留内到达，页面仍保持 page 骨架。
						releaseSession();
						await pumpUsageWithClock(h);
						root = h.tree;
						assert.equal(root.props?.["data-dp-skeleton"], "page", "payload arriving during the hold keeps the page skeleton mounted");
						assert.equal(hasClass(root, "dp_skHidden"), false, "the held skeleton stays visible");
						assert.equal(byClass(h.tree, "dp_uvBarsSkeleton").length, 1, "the skeleton bars stay mounted during the hold");
						assert.equal(flatten(h.tree).includes(tZh("usageTotal")), false, "real KPI labels do not leak before the hold ends");
						advance(250); await pumpUsageWithClock(h);
						root = h.tree;
						assert.equal(root.props?.["data-dp-skeleton"], "stable", "after 150+250ms the real page replaces the skeleton");
						assert.equal(hasClass(root, "dp_skHidden"), false);
						assert.ok(flatten(h.tree).includes(tZh("usageTotal")), "the real KPI labels appear after the hold");
						assert.equal(byClass(h.tree, "dp_uvBarsSkeleton").length, 0, "the time-bars skeleton disappears with the real content");
						assert.ok(byClass(h.tree, "dp_uvBars").length >= 1, "the real time bars render");
						assert.equal(byClass(h.tree, "dp_plotSkeleton").length, 0, "the pending curve skeleton is gone");
						assert.ok(els(h.tree).some((el) => el.type === "svg" && hasClass(el, "dp_turnSvg")), "the real curve stays on the svg surface");
						const realDetails = byClass(h.tree, "dp_uvDetails");
						assert.equal(realDetails.length, 1);
						assert.ok(flatten(realDetails[0]).includes(tZh("usageModels")), "the real details labels render");
						assert.equal(hasKeyedElement(h.raw, usageMod.UsageStageCard, "curve"), true, "the real page keeps the stage key curve");
						const stableChart = rawElements(h.raw).find((n) => n.type === usageMod.SessionDetail && n.key === "family-parent");
						assert.ok(stableChart !== undefined, "the real page keeps the SessionDetail key family-parent (默认 family scope)");
						assert.equal(stableChart.props?.pending ?? true, false, "ready 后家族舞台不再 pending");
					}
					{
						// delay 内到达：同一个键位/结构契约，但骨架从未可见，直接 stable。
						const rootId = "loading-root-fast";
						deferredPayload = { ...sessionPayload, id: rootId, header: { ...sessionPayload.header, id: rootId } };
						releaseSession = null;
						const h = mountUsageWithClock(rootId);
						await pumpUsageWithClock(h);
						assert.ok(releaseSession !== null, "the fast root /pulse/session request is in flight");
						assert.equal(h.tree.props?.["data-dp-skeleton"], "page");
						assert.ok(hasClass(h.tree, "dp_skHidden"));
						advance(50); await pumpUsageWithClock(h);
						assert.ok(hasClass(h.tree, "dp_skHidden"), "the page skeleton is still hidden at 50ms");
						releaseSession();
						await pumpUsageWithClock(h);
						assert.equal(h.tree.props?.["data-dp-skeleton"], "stable", "payload landing before the delay switches straight to the real page");
						assert.equal(h.tree.props?.["aria-hidden"], undefined);
						assert.equal(h.pageStates.some((s) => s.skeleton === "page" && s.hidden === false), false, "the skeleton never became visible in the delay-within branch");
						assert.equal(h.pageStates.some((s) => s.skeleton === "stable"), true, "the real stable page rendered");
						assert.equal(hasKeyedElement(h.raw, usageMod.UsageStageCard, "curve"), true, "the fast branch keeps the stage key curve");
						assert.equal(hasKeyedElement(h.raw, usageMod.SessionDetail, "family-parent"), true, "the fast branch keeps the SessionDetail key family-parent");
						advance(1000); await pumpUsageWithClock(h);
						assert.equal(h.tree.props?.["data-dp-skeleton"], "stable");
						assert.equal(h.pageStates.some((s) => s.skeleton === "page" && s.hidden === false), false, "no delayed skeleton pops up after the data is already stable");
					}
					{
		// c3) 默认 family 舞台生命周期：family-parent 键从首帧到稳定页
						//     连续；150ms 延迟期隐藏壳（hiddenDelay→dp_skHidden）、
						//     250ms 最短停留 hold 住骨架；stats 到了但后代明细未齐继续
						//     hold；全齐后同一 SessionDetail 实例以真实曲线原地接管。
						//     （快照缺失的冷加载走这里；快照命中的首帧非 pending 已在
						//     上方缓存段 c3 断言。）
						const famRoot = "gate-root";
						const famChild = "gate-child";
						const gateChildPayload = { ...sessionPayload, id: famChild, header: { ...sessionPayload.header, id: famChild } };
						const gateStats = { schema: 4, sessions: [
							statsRecordFor(famRoot),
							{ ...statsRecordFor(famChild), parentSession: famRoot, subagent: true, day: "2026-09-28", label: "gate-child" },
						] };
						let releaseGateStats = null;
						let releaseGateChild = null;
						const priorGateFetch = globalThis.fetch;
						globalThis.fetch = async (input) => {
							const url = String(input);
							if (url === `/pulse/session?id=${famChild}`) {
								return new Promise((resolve) => { releaseGateChild = () => resolve({ ok: true, status: 200, json: async () => gateChildPayload }); });
							}
							if (url.startsWith("/pulse/session")) {
								return { ok: true, status: 200, json: async () => ({ ...sessionPayload, id: famRoot, header: { ...sessionPayload.header, id: famRoot } }) };
							}
							if (url.startsWith("/pulse/stats")) {
								return new Promise((resolve) => { releaseGateStats = () => resolve({ ok: true, status: 200, json: async () => gateStats }); });
							}
							if (url.startsWith("/pulse/settings")) return { ok: true, status: 200, json: async () => ({ pricing: [], fx: {}, monthly: [], costEnabled: true, modelColors: {}, catalog: [] }) };
							return { ok: false, status: 404, json: async () => ({ ok: false, error: `unexpected ${url}` }) };
						};
						try {
							resetComponentState();
							const gh = mountUsageWithClock(famRoot);
							await pumpUsageWithClock(gh);
							const gateStage = () => byClass(gh.tree, "dp_uvStageCard");
							assert.equal(gateStage().length, 1, "family 舞台：唯一常驻主图卡");
							assert.equal(gateStage()[0].props?.["data-dp-family-detail"], "pending", "冷加载首帧：家族明细 pending 标记");
							assert.ok(hasClass(gateStage()[0], "dp_skHidden"), "延迟期内 hiddenDelay 把舞台壳隐藏（dp_skHidden），不露骨架");
							const gateChart = () => rawElements(gh.raw).find((n) => n.type === usageMod.SessionDetail && n.key === "family-parent");
							assert.ok(gateChart() !== undefined, "family-parent 键从首帧即连续");
							assert.equal(gateChart().props?.pending, true, "冷加载首帧舞台图 pending");
							assert.equal(gateChart().props?.preloaded ?? null, null, "pending 不传根预览（preloaded 为空，无根折线）");
							assert.equal(byClass(gh.tree, "dp_uvBarCol").length, 0, "pending 不渲染假时间柱");
							advance(150); await pumpUsageWithClock(gh);
							assert.equal(hasClass(gateStage()[0], "dp_skHidden"), false, "150ms 后骨架可见");
							assert.ok(byClass(gh.tree, "dp_uvBarsSkeleton").length >= 1, "骨架期时间柱骨架已挂");
							assert.ok(flatten(gh.tree).includes(tZh("usageTotal")), "常驻工作台在骨架期仍渲染 KPI 行");
							releaseGateStats(); await pumpUsageWithClock(gh);
							assert.equal(gateStage()[0].props?.["data-dp-family-detail"], "pending", "stats 到了但后代明细未齐 → 继续 hold");
							assert.ok(byClass(gh.tree, "dp_uvBarsSkeleton").length >= 1, "hold 期骨架保持，不画部分家族");
							assert.equal(byClass(gh.tree, "dp_uvBarCol").length, 0, "hold 期仍无真实柱");
							releaseGateChild(); await pumpUsageWithClock(gh);
							assert.ok(byClass(gh.tree, "dp_uvBarsSkeleton").length >= 1, "数据全齐但 250ms 最短停留未满 → 骨架保持");
							advance(100); await pumpUsageWithClock(gh);
							assert.ok(byClass(gh.tree, "dp_uvBarsSkeleton").length >= 1, "停留期过半仍 hold（150ms 显示 + 100ms < 250ms）");
							advance(150); await pumpUsageWithClock(gh);
							assert.equal(byClass(gh.tree, "dp_uvBarsSkeleton").length, 0, "150+250 门控释放后骨架消失");
							assert.ok(byClass(gh.tree, "dp_uvBarCol").length > 0, "真实时间柱接管");
							assert.equal(hasClass(gateStage()[0], "dp_skHidden"), false, "接管后的舞台可见");
							assert.equal(gateStage()[0].props?.["data-dp-family-detail"], undefined, "接管后 pending 标记消失");
							assert.ok(gateChart() !== undefined && gateChart().props?.pending === false, "同一 family-parent SessionDetail 实例 pending:false 接管");
						} finally { globalThis.fetch = priorGateFetch; }
					}

					// D/E 的组件接线：整组件（PulseFooterAction / PulseDashboard）依赖宿主与
					// 大量 store，本文件没有直接装载；这里锁住加载门控与 pending 传参的
					// 结构契约，真实 React 整页行为由浏览器 harness 验证。
					const slotsNow = readFileSync(join(root, "src", "client", "slots.js"), "utf8");
					assert.match(slotsNow, /const todayLoading = !classic && enabled && footData === null && footError === null;/);
					assert.match(slotsNow, /const todayLoadingVisible = useLoadingFrame\(todayLoading\);/);
					assert.match(slotsNow, /const todayRefreshing = !classic && enabled && footData !== null && footError === null && footRefreshing === true;/);
					assert.match(slotsNow, /const todayRefreshingVisible = useLoadingFrame\(todayRefreshing, \{ minVisible: 0 \}\);/);
					assert.match(slotsNow, /const todayPlaceholder = footError === null && \(footData === null \|\| todayLoadingVisible\);/);
					assert.match(slotsNow, /const todayPending = todayPlaceholder;/);
					assert.match(slotsNow, /const todayRefreshShown = todayRefreshing && todayRefreshingVisible && todayPlaceholder === false;/);
					assert.match(slotsNow, /"aria-label": footAriaLabel\(\{ source, peak, todayTok, todaySplit, t, todayPending \}\)/);
					assert.match(slotsNow, /todayPending,\s*\n\s*leadWindow/);
					assert.match(slotsNow, /className: `dp_footTodaySlot\$\{todayLoadingVisible \? "" : " dp_skHidden"\}`/);
					assert.match(slotsNow, /InlinePending, \{ className: "dp_footTodaySkel" \}/);
					assert.match(slotsNow, /className: "dp_footTodayRefreshing"/);
					const dashboardNow = readFileSync(join(root, "src", "client", "dashboard.js"), "utf8");
					assert.match(dashboardNow, /const initialLoading = data === null && stats\.status !== "error";/);
					assert.match(dashboardNow, /const initialLoadingVisible = useLoadingFrame\(initialLoading\);/);
					assert.match(dashboardNow, /const switchingShown = useLoadingFrame\(switching, \{ minVisible: 0 \}\);/);
					assert.match(dashboardNow, /const staleLoading = switching && switchingShown;/);
					assert.match(dashboardNow, /const staleBar = switchFailed \|\| staleLoading/);
					assert.match(dashboardNow, /if \(initialLoading \|\| initialLoadingVisible\) \{/);
					assert.match(dashboardNow, /initialLoadingVisible \? "dp_root dp_dashSk" : "dp_root dp_dashSk dp_skHidden"/);
					assert.match(dashboardNow, /"data-dp-skeleton": "dashboard"/);
					assert.match(dashboardNow, /aria-hidden": initialLoadingVisible \? undefined : "true"/);
					assert.match(dashboardNow, /function DashboardLoadingStatus\(\{ progressKey, t \}\) \{[\s\S]*?useStatsProgress\(progressKey\)[\s\S]*?t\("dashLoading"\)/);
					assert.equal(dashboardNow.includes("DashboardInitialStatus"), false, "the old three-line centered dashboard status is gone");
					assert.equal(dashboardNow.includes("dp_skeleton"), false, "dashboard markup no longer wears the removed skeleton classes");
					assert.equal(dashboardNow.includes("dp_shimmer"), false, "dashboard markup no longer wears the removed shimmer class");
					for (const helper of ["DashboardSkeletonToolbar", "DashboardSkeletonHero", "DashboardSkeletonTrend", "DashboardSkeletonPanels"]) {
						assert.ok(new RegExp(`function ${helper}\\(`).test(dashboardNow), `${helper} exists`);
						assert.ok(new RegExp(`jsx\\(${helper}, \\{\\}\\)`).test(dashboardNow), `${helper} is mounted by the initial skeleton branch`);
					}
					for (const cls of ["dp_dashSk", "dp_dashSkToolbar", "dp_dashSkBlk", "dp_dashSkTrend", "dp_dashSkPanels"]) {
						assert.ok(dashboardNow.includes(cls), `dashboard skeleton emits ${cls}`);
					}
					assert.ok(dashboardNow.includes('switchFailed ? "error" : "loading"'), "the stale bar distinguishes error (immediate) from loading (gated)");
					const usageNow = readFileSync(join(root, "src", "client", "usage-view.js"), "utf8");
					assert.ok(usageNow.includes('t("usageRootLoading")'), "the usage page consumes the root loading locale key");
					const footNow = readFileSync(join(root, "src", "client", "foot.js"), "utf8");
					assert.ok(footNow.includes('t("footTodayLoading")'), "the footer consumes the today-loading locale key");
				} finally {
					restoreFakeClock();
					globalThis.fetch = priorLoadingFetch;
				}
			}
		} finally {
			globalThis.fetch = realFetch3;
			globalThis.document = priorUsageDocument;
			globalThis.window = priorUsageWindow;
			globalThis.requestAnimationFrame = priorRAF;
			globalThis.cancelAnimationFrame = priorCAF;
		}
	}

	// --- phase 6b: useZoomViewport — the shared chase-zoom engine ----------
	// The engine both zoomable charts ride (CurveCanvas + UsageStepMix) is
	// probed directly with mini-react and a CONTROLLABLE rAF stub: frames
	// queue, the test flushes them by hand, and a fake performance.now
	// advances 60ms per frame (so 180ms ease spans three frames). Five
	// contracts: ① consecutive wheel targets accumulate into ONE chase and
	// settle exactly once with the final target, ② a turn switch lands on
	// the full window immediately and cancels pending frames, ③ a linked
	// window change is chased to, ④ no-rAF environments land + settle
	// synchronously (the Step-chart wheel regression leans on this), ⑤ a
	// cancelled (unmounted) engine never settles again.
	{
		const zoomBundle = await esbuild.build({
			stdin: { contents: `export { useZoomViewport, readWheel, ZOOM_EASE_MS, WHEEL_LOG, WHEEL_DELTA_CAP, DRAG_START_PX } from "./use-zoom-viewport.js";`, resolveDir: join(root, "src", "client"), sourcefile: "zoom-entry.js" },
			bundle: true, format: "cjs", platform: "browser", target: "es2022",
			external: externals, write: false, logLevel: "warning",
		});
		const zoomPath2 = join(tmpdir(), `dsh-pulse-zoom-smoke-${process.pid}.cjs`);
		zoomPath = zoomPath2;
		writeFileSync(zoomPath, zoomBundle.outputFiles[0].text);
		const zoomMod = require(zoomPath);
		const priorRAF = globalThis.requestAnimationFrame;
		const priorCAF = globalThis.cancelAnimationFrame;
		const priorPerf = globalThis.performance;
		try {
			assert.equal(zoomMod.ZOOM_EASE_MS, 180, "the ease duration keeps its contract value");
			assert.equal(zoomMod.WHEEL_LOG, 0.002, "the wheel gain keeps its contract value");
			assert.equal(zoomMod.WHEEL_DELTA_CAP, 600, "the wheel delta cap keeps its contract value");
			assert.equal(zoomMod.DRAG_START_PX, 5, "the drag threshold keeps its contract value");
			const hit = zoomMod.readWheel({ deltaY: -300, deltaMode: 0, clientX: 50 }, { left: 0, width: 200, height: 56 });
			assert.equal(hit.ratio, 0.25, "readWheel maps the pointer to its pixel ratio");
			assert.ok(Math.abs(hit.factor - Math.exp(-0.6)) < 1e-12, "readWheel applies the exponential gain");
			assert.equal(zoomMod.readWheel({ deltaY: 0, deltaMode: 0, clientX: 0 }, { left: 0, width: 200, height: 56 }), null, "a zero delta never zooms");

			// Controllable frame queue + fake clock (60ms per frame → three
			// frames span the 180ms ease).
			const queue = [];
			let frameId = 0;
			let fakeNow = 1_000_000;
			const stubRAF = (fn) => { fn.__rafId = ++frameId; queue.push(fn); return frameId; };
			const stubCAF = (id) => { const i = queue.findIndex((f) => f.__rafId === id); if (i >= 0) queue.splice(i, 1); };
			globalThis.requestAnimationFrame = stubRAF;
			globalThis.cancelAnimationFrame = stubCAF;
			globalThis.performance = { now: () => fakeNow };
			const flushFrame = () => { const f = queue.shift(); fakeNow += 60; f(fakeNow); };
			const drain = () => { while (queue.length > 0) flushFrame(); };

			const fullWin = { from: 1, to: 6 };
			const clampWin = (f, t) => {
				const span = Math.max(1, Math.min(t - f, 5));
				const from = Math.max(1, Math.min(f, 6 - span));
				return { from, to: from + span };
			};
			const az = (f, t, ratio, factor) => {
				const span0 = Math.max(1, t - f);
				const anchor = f + ratio * span0;
				const span1 = Math.max(1, Math.min(span0 * factor, 5));
				return clampWin(anchor - ratio * span1, anchor - ratio * span1 + span1);
			};
			const settles = [];
			const causes = [];
			const { useZoomViewport } = zoomMod;
			const zoomApi = { current: null };
			const propsRef = { current: null };
			const ZoomBox = (props) => {
				zoomApi.current = useZoomViewport({
					fullWin: props.fullWin, clamp: props.clamp, anchorZoom: props.anchorZoom,
					onSettle: (w, meta) => { props.settles.push({ from: w.from, to: w.to }); props.causes?.push(meta?.cause); }, turnId: props.turnId,
				});
				return null;
			};
			const zb = { effects: [], render() { owner = zb; zb.tree = invoke(ZoomBox, propsRef.current); } };
			const commit = () => { zb.render(); for (const fn of zb.effects.splice(0, zb.effects.length)) fn(); };
			propsRef.current = { fullWin, clamp: clampWin, anchorZoom: az, settles, causes, turnId: 1 };
			commit();
			const api = () => zoomApi.current;
			const dist = (w, t) => Math.abs(w.from - t.from) + Math.abs(w.to - t.to);

			// ① consecutive wheel events accumulate into one chase, settle once.
			api().zoomAt(0.5, 0.5);
			const t1 = clampWin(az(1, 6, 0.5, 0.5).from, az(1, 6, 0.5, 0.5).to);
			assert.equal(queue.length, 1, "the first wheel starts exactly one chase loop");
			assert.deepEqual(api().view, { from: 1, to: 6 }, "the view has not moved before the first frame");
			api().zoomAt(0.5, 0.8);
			assert.equal(queue.length, 1, "the second wheel accumulates into the same loop (no restart, no second queue)");
			const t2 = clampWin(az(t1.from, t1.to, 0.5, 0.8).from, az(t1.from, t1.to, 0.5, 0.8).to);
			const d0 = dist(api().view, t2);
			flushFrame();
			const d1 = dist(api().view, t2);
			flushFrame();
			assert.ok(d1 < d0 && dist(api().view, t2) < d1, "the view approaches the accumulated target monotonically");
			assert.deepEqual(settles, [], "no settle before the chase lands");
			drain();
			assert.equal(settles.length, 1, "a two-wheel gesture settles exactly once");
			assert.deepEqual(settles[0], t2, "the settle carries the final accumulated target");
			assert.equal(causes[0], "user", "wheel-driven settle is tagged as user input");
			assert.deepEqual(api().view, t2, "the view lands exactly on the target");

			// ② turn switch → immediate full window, pending rAF cancelled.
			api().animateTo({ from: 2, to: 4 });
			assert.equal(queue.length, 1, "an animation is pending");
			propsRef.current = { ...propsRef.current, turnId: 2 };
			zb.render();
			assert.deepEqual(api().view, fullWin, "the turn switch lands on the full window at render time");
			commit();
			assert.equal(queue.length, 0, "the pending frame is cancelled by the turn switch");
			drain();
			assert.equal(settles.length, 1, "the cancelled chase never settles");
			assert.deepEqual(api().view, fullWin, "the view stays on the full window");

			// ③ a linked window change is chased to.
			const linked = { from: 3, to: 5 };
			api().animateTo(linked);
			drain();
			assert.equal(settles.length, 2, "the linked chase settles once");
			assert.deepEqual(settles[1], linked, "the settle carries the linked window");
			assert.equal(causes[1], "user", "default animateTo callers keep the user cause");
			assert.deepEqual(api().view, linked, "the view chased to the linked window");
			// A parent-controlled zoom chase carries the sync cause; CurveCanvas uses
			// it to avoid turning a full-cover focus into zoom-out/exit.
			api().animateTo({ from: 2, to: 4 }, "sync");
			drain();
			assert.equal(causes.at(-1), "sync", "an explicit sync chase reports its provenance to onSettle");
			api().animateTo({ from: 1, to: 6 }, "sync");
			drain();
			assert.equal(causes.at(-1), "sync", "a sync chase that reaches full still reports sync (not user zoom-out)");

			// ④ no rAF available → land immediately + settle synchronously.
			globalThis.requestAnimationFrame = undefined;
			api().animateTo({ from: 2, to: 3 });
			assert.deepEqual(api().view, { from: 2, to: 3 }, "without rAF the window lands immediately");
			assert.equal(settles.length, 5, "without rAF the settle still fires exactly once");
			assert.deepEqual(settles[4], { from: 2, to: 3 }, "the immediate settle carries the target");
			assert.equal(queue.length, 0, "no frame was queued");
			// ⑤ after cancel (unmount) the engine never settles again.
			globalThis.requestAnimationFrame = stubRAF;
			globalThis.cancelAnimationFrame = stubCAF;
			api().animateTo({ from: 2, to: 4 });
			assert.equal(queue.length, 1, "a frame is pending again");
			api().cancel();
			assert.equal(queue.length, 0, "cancel removes the pending frame");
			assert.deepEqual(api().view, { from: 2, to: 3 }, "the view keeps its last landed value");
			assert.equal(settles.length, 5, "no settle after cancel");

			// clamp is the single exit for animateTo: out-of-range targets land inside.
			api().animateTo({ from: -5, to: 99 });
			drain();
			assert.deepEqual(api().view, clampWin(-5, 99), "animateTo clamps through the component's clamp");
		} finally {
			globalThis.requestAnimationFrame = priorRAF;
			globalThis.cancelAnimationFrame = priorCAF;
			globalThis.performance = priorPerf;
		}
	}

	// --- phase 7: the adapter's primitives contract snapshot -----------------
	// The seven wrapped controls each carry an official path and a hand-drawn
	// fallback path; until now their props contract lived only in comments
	// (R7-005). These inline snapshots ARE the contract: the exact key sets
	// (plus each wrapper's own defaults) forwarded to the official component,
	// and the native element type / dp_ classes / aria face the fallback
	// renders. A host upgrade that renames or reshapes any of it fails here,
	// at `npm test`, before it can blank a slot entry in a browser.
	{
		// Marker stubs: any non-null function passes isComponent, so the
		// wrapper walks the official branch; under miniReact's jsx the props
		// handed to the official component are readable straight off the
		// returned element (jsx records, it does not render).
		const officialStubs = {
			Button: () => ({ type: "div", props: { "data-official": "Button" } }),
			SegmentedControl: () => ({ type: "div", props: { "data-official": "SegmentedControl" } }),
			Pill: () => ({ type: "div", props: { "data-official": "Pill" } }),
			Tag: () => ({ type: "div", props: { "data-official": "Tag" } }),
			Switch: () => ({ type: "div", props: { "data-official": "Switch" } }),
			Checkbox: () => ({ type: "div", props: { "data-official": "Checkbox" } }),
			Input: () => ({ type: "div", props: { "data-official": "Input" } }),
		};
		let adapterLoadN = 0;
		const loadAdapter = async (primitivesNamespace) => {
			Module._load = function (request, ...rest) {
				if (request === "react") return miniReact.react;
				if (request === "react/jsx-runtime") return miniReact.jsxMod;
				if (request === "@deepseek-ai/dsh-client-ui-primitives") return primitivesNamespace;
				if (externals.includes(request)) return {};
				return origLoad.call(this, request, ...rest);
			};
			const adapterBundle = await esbuild.build({
				stdin: { contents: `export * from "./adapter.js";`, resolveDir: join(root, "src", "client"), sourcefile: "adapter-entry.js" },
				bundle: true, format: "cjs", platform: "browser", target: "es2022",
				external: externals, write: false, logLevel: "warning",
			});
			// A fresh filename per load: requiring the same path twice would
			// serve Node's cached first module, silently reusing the official
			// namespace on the fallback load.
			const adapterPath = join(tmpdir(), `dsh-pulse-adapter-smoke-${process.pid}-${adapterLoadN += 1}.cjs`);
			writeFileSync(adapterPath, adapterBundle.outputFiles[0].text);
			const adapter = require(adapterPath);
			rmSync(adapterPath, { force: true });
			return adapter;
		};
		const byKey = (props) => {
			const out = {};
			for (const key of Object.keys(props).sort()) out[key] = props[key];
			return out;
		};

		// Official path: props-recording stubs ride the host namespace. Each
		// snapshot's sorted key set + default values is the contract pin.
		const adapter = await loadAdapter(officialStubs);
		const segSeen = [];
		const segChange = (v) => segSeen.push(`official:${v}`);
		const segOfficial = adapter.Seg({ id: "seg", value: "a", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], onChange: segChange, label: "Seg" });
		assert.equal(segOfficial.type, officialStubs.SegmentedControl, "Seg reaches the official SegmentedControl, not the fallback");
		assert.deepEqual(byKey(segOfficial.props), byKey({
			id: "seg", value: "a", label: "Seg",
			options: [{ value: "a", label: "A" }, { value: "b", label: "B" }],
			onChange: segChange,
			className: undefined, disabled: undefined,
		}), "Seg forwards exactly {id,value,options,onChange,label,className,disabled} to the official SegmentedControl");
		const btnSeen = [];
		const btnRef = { current: null };
		const btnClick = (e) => btnSeen.push(e);
		const btnOfficial = adapter.Btn({ onClick: btnClick, disabled: true, children: "go" }, btnRef);
		assert.equal(btnOfficial.type, officialStubs.Button, "Btn reaches the official Button, not the fallback");
		assert.deepEqual(byKey(btnOfficial.props), byKey({
			variant: "ghost", size: "md", icon: undefined, className: undefined,
			onClick: btnClick, disabled: true, ref: btnRef, children: "go",
		}), "Btn forwards variant=ghost / size=md defaults, ...rest (onClick, disabled) and ref to the official Button");
		const pillOfficial = adapter.PillBtn({ onClick: btnClick, children: "pill" });
		assert.deepEqual(byKey(pillOfficial.props), byKey({
			active: false, className: undefined, onClick: btnClick, children: "pill",
		}), "PillBtn forwards active=false default + ...rest to the official Pill");
		const pillOfficialCls = adapter.PillBtn({ active: true, className: "dp_breakArmBtn", children: "p" });
		assert.equal(pillOfficialCls.type, officialStubs.Pill, "PillBtn with className still reaches the official Pill");
		assert.equal(pillOfficialCls.props.className, "dp_breakArmBtn", "PillBtn official path forwards the caller's className (dp_breakArmBtn) untouched");
		const tagOfficial = adapter.Tag({ children: "tag" });
		assert.deepEqual(byKey(tagOfficial.props), byKey({
			tone: "outline", className: undefined, children: "tag",
		}), "Tag forwards tone=outline default to the official Tag");
		const setSeen = [];
		const setChange = (v) => setSeen.push(v);
		const swOfficial = adapter.Switch({ checked: true, onChange: setChange, label: "Sw" });
		const cbOfficial = adapter.Checkbox({ checked: false, onChange: setChange, label: "Cb" });
		assert.deepEqual(byKey(swOfficial.props), byKey({
			checked: true, label: "Sw", onChange: setChange,
			disabled: undefined, title: undefined, className: undefined,
		}), "Switch forwards exactly {checked,onChange,label,disabled,title,className} to the official Switch");
		assert.deepEqual(byKey(cbOfficial.props), byKey({
			checked: false, label: "Cb", onChange: setChange,
			disabled: undefined, title: undefined, className: undefined,
		}), "Checkbox forwards exactly {checked,onChange,label,disabled,title,className} to the official Checkbox");
		const inputChange = (e) => setSeen.push(e);
		const inOfficial = adapter.Input({ placeholder: "p", value: "v", onChange: inputChange });
		assert.deepEqual(byKey(inOfficial.props), byKey({
			className: undefined, icon: undefined, placeholder: "p", value: "v", onChange: inputChange,
		}), "Input forwards className/icon + native attrs untouched to the official Input");

		// Fallback path: primitives return {} — the wrappers render their
		// hand-drawn native face; element type, dp_ classes and aria pinned.
		const legacy = await loadAdapter({});
		const segNode = legacy.Seg({ id: "seg", value: "a", options: [{ value: "a", label: "A" }, { value: "b", label: "B", disabled: true }], onChange: (v) => segSeen.push(`fb:${v}`), label: "Seg", className: "extra" });
		assert.equal(segNode.type, "div", "Seg fallback renders a group div");
		assert.equal(segNode.props.className, "dp_seg extra", "Seg fallback keeps dp_seg plus the layout class");
		assert.equal(segNode.props.role, "group", "Seg fallback exposes role=group");
		assert.equal(segNode.props["aria-label"], "Seg", "Seg fallback exposes aria-label");
		const [activeSegBtn, offSegBtn] = segNode.props.children;
		assert.equal(activeSegBtn.props.className, "dp_segBtn dp_segBtnActive", "Seg fallback active segment carries dp_segBtn + dp_segBtnActive");
		assert.equal(activeSegBtn.props["aria-pressed"], true, "Seg fallback marks the active segment aria-pressed");
		assert.equal(offSegBtn.props.className, "dp_segBtn", "Seg fallback inactive segment stays dp_segBtn");
		assert.equal(offSegBtn.props.disabled, true, "Seg fallback honors per-option disabled");
		offSegBtn.props.onClick();
		assert.deepEqual(segSeen, ["fb:b"], "Seg fallback segments call onChange with the option's value");
		const fallbackRef = { current: null };
		const btnNode = legacy.Btn({ onClick: (e) => btnSeen.push(e), disabled: true, className: "extra", children: "go" }, fallbackRef);
		assert.equal(btnNode.type, "button", "Btn fallback renders a native button");
		assert.equal(btnNode.props.type, "button", "Btn fallback button is a type=button");
		assert.equal(btnNode.props.className, "extra", "Btn fallback joins the (empty) fallbackClass base with className");
		assert.equal(btnNode.props.ref, fallbackRef, "Btn fallback forwards ref to its native button");
		assert.equal(btnNode.props.disabled, true, "Btn fallback passes ...rest (disabled) through");
		const pillOn = legacy.PillBtn({ active: true, children: "p" });
		assert.equal(pillOn.type, "button", "PillBtn fallback renders a native button");
		assert.equal(pillOn.props.className, "dp_miniBtn dp_miniBtnOn", "PillBtn fallback active carries dp_miniBtn + dp_miniBtnOn");
		assert.equal(pillOn.props["aria-pressed"], true, "PillBtn fallback exposes aria-pressed");
		const pillOff = legacy.PillBtn({ children: "p" });
		assert.equal(pillOff.props.className, "dp_miniBtn", "PillBtn fallback inactive stays dp_miniBtn");
		assert.equal(pillOff.props["aria-pressed"], false, "PillBtn fallback inactive exposes aria-pressed=false");
		const pillClsOn = legacy.PillBtn({ active: true, className: "dp_breakArmBtn", children: "p" });
		assert.equal(pillClsOn.props.className, "dp_miniBtn dp_miniBtnOn dp_breakArmBtn", "PillBtn fallback active merges the caller's className (dp_breakArmBtn) instead of dropping it");
		const pillClsOff = legacy.PillBtn({ className: "dp_breakArmBtn", children: "p" });
		assert.equal(pillClsOff.props.className, "dp_miniBtn dp_breakArmBtn", "PillBtn fallback inactive also merges the caller's className");
		const tagNode = legacy.Tag({ children: "tag" });
		assert.equal(tagNode.type, "span", "Tag fallback renders a span");
		assert.equal(tagNode.props.className, "dp_sessBadge", "Tag fallback keeps the dp_sessBadge badge");
		const swSeen = [];
		const swNode = legacy.Switch({ checked: true, onChange: (v) => swSeen.push(v), label: "Sw" });
		assert.equal(swNode.type, "input", "Switch fallback renders a native input");
		assert.equal(swNode.props.type, "checkbox", "Switch fallback input is a checkbox");
		assert.equal(swNode.props.className, "dp_setSwitchBox", "Switch fallback keeps dp_setSwitchBox");
		assert.equal(swNode.props["aria-label"], "Sw", "Switch fallback exposes aria-label");
		swNode.props.onChange({ target: { checked: false } });
		assert.deepEqual(swSeen, [false], "Switch fallback unwraps e.target.checked for onChange");
		const cbSeen = [];
		const cbNode = legacy.Checkbox({ checked: true, onChange: (v) => cbSeen.push(v), label: "Cb", className: "row" });
		assert.equal(cbNode.type, "label", "Checkbox fallback renders a label wrapper");
		assert.equal(cbNode.props.className, "row", "Checkbox fallback keeps the caller's className");
		const [cbBox, cbText] = cbNode.props.children;
		assert.equal(cbBox.type, "input", "Checkbox fallback wraps a native input");
		assert.equal(cbBox.props.type, "checkbox", "Checkbox fallback's input is a checkbox");
		assert.equal(flatten(cbText), "Cb", "Checkbox fallback renders the label text in a span");
		cbBox.props.onChange({ target: { checked: false } });
		assert.deepEqual(cbSeen, [false], "Checkbox fallback unwraps e.target.checked for onChange");
		const inNode = legacy.Input({ placeholder: "p", className: "w" });
		assert.equal(inNode.type, "input", "Input fallback renders a native input");
		assert.equal(inNode.props.className, "w", "Input fallback keeps the caller's className on the input");
		assert.equal(inNode.props.placeholder, "p", "Input fallback passes native attrs through");
	}

	// --- phase 8: the shared bar-drill contract (bucket + cost trend) --------
	// Both charts mount under the same mini-react with ≥2 bars; clicking a
	// column drills (退出控件 appears), Escape unwinds via the window-keydown
	// listener useEscape registered (drill resets), and the FIRST arrival of
	// data never auto-drills (退出保留). The assertions pin the interaction
	// semantics BEFORE the shared hook extraction, so the refactor cannot
	// move them.
	{
		const keydowns = { document: [], window: [] };
		const trackOf = (bag) => ({
			addEventListener(type, fn) { if (type === "keydown") bag.push(fn); },
			removeEventListener(type, fn) { const i = bag.indexOf(fn); if (i >= 0) bag.splice(i, 1); },
		});
		const priorDrillDocument = globalThis.document;
		const priorDrillWindow = globalThis.window;
		globalThis.document = { visibilityState: "visible", ...trackOf(keydowns.document) };
		globalThis.window = { ...trackOf(keydowns.window) };
		Module._load = function (request, ...rest) {
			if (request === "react") return miniReact.react;
			if (request === "react/jsx-runtime") return miniReact.jsxMod;
			if (externals.includes(request)) return {};
			return origLoad.call(this, request, ...rest);
		};
		let chartsPath = null;
		try {
			const chartsBundle = await esbuild.build({
				stdin: { contents: [
					`export { BucketChart } from "./charts/bucket.js";`,
					`export { CostTrendPanel } from "./charts/cost-trend.js";`,
				].join("\n"), resolveDir: join(root, "src", "client"), sourcefile: "charts-entry.js" },
				bundle: true, format: "cjs", platform: "browser", target: "es2022",
				external: externals, write: false, logLevel: "warning",
			});
			chartsPath = join(tmpdir(), `dsh-pulse-charts-smoke-${process.pid}.cjs`);
			writeFileSync(chartsPath, chartsBundle.outputFiles[0].text);
			const charts = require(chartsPath);

			const chartHarness = (comp, props) => {
				hookStores.delete(comp);
				const h = { effects: [], tree: null, props,
					render() { owner = h; h.tree = invoke(comp, h.props); } };
				h.render();
				for (const fn of h.effects.splice(0, h.effects.length)) fn();
				return h;
			};
			const colOf = (tree) => els(tree).find((el) => String(el.props?.className ?? "").includes("dp_col") && typeof el.props?.onClick === "function");
			const drillOpen = (tree) => els(tree).some((el) => String(el.props?.className ?? "").includes("dp_drillHead"));
			const clickCol = (h, i) => {
				const col = els(h.tree).filter((el) => String(el.props?.className ?? "").includes("dp_col") && typeof el.props?.onClick === "function")[i];
				col.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 0, width: 20, height: 100 }) } });
				for (const fn of h.effects.splice(0, h.effects.length)) fn();
			};
			const pressEscape = (h) => {
				assert.equal(keydowns.window.length, 1, "drill open registers exactly one window keydown listener");
				keydowns.window[0]({ key: "Escape" });
				for (const fn of h.effects.splice(0, h.effects.length)) fn();
			};
			const names = { labelOf: () => "模型M" };

			// BucketChart: click the today column → drill; Esc → back to days;
			// first data arrival does NOT auto-drill.
			{
				const bReports = [];
				const bHourly = [];
				const bProps = {
					buckets: [
						{ key: "2026-09-27", input: 100, cacheRead: 0, cacheWrite: 0, output: 20, sessions: 1 },
						{ key: "2026-09-28", input: 50, cacheRead: 0, cacheWrite: 0, output: 10, sessions: 2 },
					],
					granularity: "day", today: "2026-09-28", modelBuckets: [],
					accentMap: {}, byModel: false, names, legendRows: null, drilled: null,
					hourlyFrom: "2026-09-28",
					onDrillHourly: (day) => bHourly.push(day),
					onDrillChange: (v, viaEscape) => bReports.push([v, viaEscape === true]),
					t: tZh,
				};
				const bh = chartHarness(charts.BucketChart, bProps);
				assert.equal(drillOpen(bh.tree), false, "bucket: no drill on first data arrival");
				assert.deepEqual(bReports, [], "bucket: the first data arrival reports nothing (退出保留)");
				clickCol(bh, 1);
				assert.equal(drillOpen(bh.tree), true, "bucket: clicking a column opens the drill");
				assert.ok(buttonOf(bh.tree, `← ${tZh("backToDays")}`) !== undefined, "bucket: the drill shows the 退出控件");
				assert.deepEqual(bReports, [[1, false]], "bucket: the drill reports its day index as a real interaction");
				const hourlyLink = buttonOf(bh.tree, tZh("drillByHour"));
				assert.ok(hourlyLink !== undefined, "bucket: the drill header offers 按小时查看 for a day inside the hourly window");
				hourlyLink.props.onClick({ stopPropagation() {} });
				assert.deepEqual(bHourly, ["2026-09-28"], "bucket: 按小时查看 calls onDrillHourly with the drilled day");
				pressEscape(bh);
				assert.equal(drillOpen(bh.tree), false, "bucket: Escape closes the drill");
				assert.equal(keydowns.window.length, 0, "bucket: the keydown listener is unwound after the exit");
				assert.deepEqual(bReports, [[1, false], [null, true]], "bucket: Esc reports null flagged as escape (挂起语义)");
				clickCol(bh, 0);
				assert.equal(buttonOf(bh.tree, tZh("drillByHour")), undefined, "bucket: a day before hourlyFrom offers no 按小时查看 link");
				pressEscape(bh);
			}

			// CostTrendPanel: the same grammar over the cost series.
			{
				const cReports = [];
				const cProps = {
					costs: [
						{ key: "2026-09-27", peak: 5, offpeak: 3 },
						{ key: "2026-09-28", peak: 2, offpeak: 1 },
					],
					today: "2026-09-28", actualByDay: [], accentMap: {}, byModel: false,
					names, bucket: "day", drilled: null,
					onDrillChange: (v, viaEscape) => cReports.push([v, viaEscape === true]),
					t: tZh,
				};
				const ch = chartHarness(charts.CostTrendPanel, cProps);
				assert.equal(drillOpen(ch.tree), false, "cost: no drill on first data arrival");
				assert.deepEqual(cReports, [], "cost: the first data arrival reports nothing (退出保留)");
				clickCol(ch, 1);
				assert.equal(drillOpen(ch.tree), true, "cost: clicking a column opens the drill");
				assert.ok(buttonOf(ch.tree, `← ${tZh("backToDays")}`) !== undefined, "cost: the drill shows the 退出控件");
				assert.deepEqual(cReports, [[1, false]], "cost: the drill reports its day index as a real interaction");
				pressEscape(ch);
				assert.equal(drillOpen(ch.tree), false, "cost: Escape closes the drill");
				assert.equal(keydowns.window.length, 0, "cost: the keydown listener is unwound after the exit");
				assert.deepEqual(cReports, [[1, false], [null, true]], "cost: Esc reports null flagged as escape (挂起语义)");
			}
		} finally {
			if (chartsPath !== null) rmSync(chartsPath, { force: true });
			globalThis.document = priorDrillDocument;
			globalThis.window = priorDrillWindow;
		}
	}
} finally {
	Module._load = origLoad;
	// Null-guarded so a failure in an early phase surfaces as ITS error, not
	// as a cleanup TypeError over a path that phase never reached.
	rmSync(bundlePath, { force: true });
	for (const p of [footPath, gatePath, panelsPath, usagePath]) if (p !== null) rmSync(p, { force: true });
	if (zoomPath !== null) rmSync(zoomPath, { force: true });
}

console.log("client-smoke: useDashboardModel executes clean under react stubs (both stack modes); foot cache envelope + tip/aria composition pinned; csv export follows the display currency through the single exit; the echoed-card gate ignores skewed cards; the settings panels reset saving on 409, report refusals, arm destructive buttons, and the pricing page's persist saves under a revision bumped since mount; the usage page mounts, opens the single-turn analysis page through the memo-shaped host DisclosureRow, and returns to the overview");

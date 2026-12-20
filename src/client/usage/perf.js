/**
 * usage/perf.js — 用量页的可选性能探针（默认完全关闭）。
 *
 * 打开方式（任选其一）：
 *   localStorage.setItem("dsh-pulse:perf", "1"); location.reload();
 *   或在控制台：__dshPulsePerf.enable()
 * 关闭：__dshPulsePerf.disable() / localStorage.removeItem("dsh-pulse:perf")
 *
 * 收集的是「用户操作 → 提交 → 下一帧」的帧级耗时与长任务，不含任何内容
 * 数据。用 `__dshPulsePerf.report()` 取聚合结果（按 name 分组，给
 * p50 / p95 / max / count），`__dshPulsePerf.clear()` 清空。
 *
 * 关闭时代价只有一次惰性布尔判断；所有采集点先问 enabled。
 */

const STORAGE_KEY = "dsh-pulse:perf";
const MAX_SAMPLES = 600;
const MAX_MARKS = 400;

const perfState = {
	enabled: null,
	samples: [],
	marks: [],
	observed: false,
};

function perfFlagOn() {
	try {
		if (globalThis.__dshPulsePerf === true) return true;
		if (typeof localStorage !== "undefined" && localStorage.getItem(STORAGE_KEY) === "1") return true;
		if (typeof location !== "undefined" && /[?&]pulse-perf=1(?:&|$)/.test(location.search)) return true;
	} catch { /* private mode */ }
	return false;
}

export function usagePerfEnabled() {
	if (perfState.enabled === null) perfState.enabled = perfFlagOn();
	return perfState.enabled === true;
}

export function setUsagePerfEnabled(on) {
	perfState.enabled = on === true;
	if (perfState.enabled) usagePerfObserve();
	return perfState.enabled;
}

export function usagePerfNow() {
	try {
		if (typeof performance !== "undefined" && typeof performance.now === "function") return performance.now();
	} catch { /* stub */ }
	return Date.now();
}

function perfPushBounded(list, value, cap) {
	list.push(value);
	if (list.length > cap) list.splice(0, list.length - cap);
}

/** 一条带时间戳的事件（例如「开始下钻」）。detail 为可选的短字符串。 */
export function usagePerfMark(name, detail = null) {
	if (!usagePerfEnabled()) return;
	perfPushBounded(perfState.marks, { name, t: usagePerfNow(), detail }, MAX_MARKS);
}

/** 一条毫秒耗时（例如一次 render 或一次请求）。 */
export function usagePerfRecord(name, ms, detail = null) {
	if (!usagePerfEnabled()) return;
	if (!Number.isFinite(ms)) return;
	perfState.samples.push({ name, ms: Math.max(0, ms), detail }); if (perfState.samples.length > MAX_SAMPLES) perfState.samples.splice(0, perfState.samples.length - MAX_SAMPLES);
}

/** 包住一个同步函数量耗时；关闭时零额外分配。 */
export function usagePerfTime(name, fn, detail = null) {
	if (!usagePerfEnabled()) return fn();
	const t0 = usagePerfNow();
	try { return fn(); } finally { usagePerfRecord(name, usagePerfNow() - t0, detail); }
}

/**
 * 一次操作提交后，记录「下一帧」与「再下一帧」的延迟（两次 rAF）。这是
 * 脚本成本的可测下界：真正绘制完成还取决于浏览器的合成器。
 * node 冒烟桩里的 rAF 永不回调时，不会产生任何样本。
 */
export function usagePerfFrames(name, detail = null) {
	if (!usagePerfEnabled()) return;
	const t0 = usagePerfNow();
	const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : null;
	if (raf === null) return;
	try {
		raf(() => {
			usagePerfRecord(`${name}:firstFrame`, usagePerfNow() - t0, detail);
			raf(() => usagePerfRecord(`${name}:settle`, usagePerfNow() - t0, detail));
		});
	} catch { /* stub */ }
}

/** 安装长任务观察器（只装一次；不支持的环境静默跳过）。 */
export function usagePerfObserve() {
	if (perfState.observed || !usagePerfEnabled()) return;
	perfState.observed = true;
	try {
		if (typeof PerformanceObserver !== "function") return;
		const perfObserver = new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				usagePerfRecord("longtask", entry.duration, entry.name);
			}
		});
		perfObserver.observe({ type: "longtask", buffered: true });
	} catch { /* longtask unsupported */ }
}

function perfStats(values) {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
	return {
		count: sorted.length,
		p50: Math.round(at(0.5) * 100) / 100,
		p95: Math.round(at(0.95) * 100) / 100,
		max: Math.round(sorted[sorted.length - 1] * 100) / 100,
	};
}

/** 按 name 聚合的样本报表（对象，方便 JSON.stringify / console.table）。 */
export function usagePerfReport() {
	const byName = new Map();
	for (const s of perfState.samples) {
		const perfBucket = byName.get(s.name) ?? [];
		perfBucket.push(s.ms);
		byName.set(s.name, perfBucket);
	}
	const out = {};
	for (const [name, values] of byName) out[name] = perfStats(values);
	return out;
}

export function usagePerfClear() {
	perfState.samples.length = 0;
	perfState.marks.length = 0;
}

/** 控制台入口：__dshPulsePerf.enable() / report() / clear() / samples()。 */
export function installUsagePerfGlobal() {
	if (typeof globalThis === "undefined") return;
	const api = {
		enable: () => setUsagePerfEnabled(true),
		disable: () => setUsagePerfEnabled(false),
		enabled: () => usagePerfEnabled(),
		report: () => usagePerfReport(),
		clear: () => usagePerfClear(),
		marks: () => [...perfState.marks],
		samples: () => [...perfState.samples],
	};
	try { globalThis.__dshPulsePerf = api; } catch { /* frozen global */ }
}

installUsagePerfGlobal();

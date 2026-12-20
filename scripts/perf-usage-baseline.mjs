/**
 * Usage Atlas 的离线基线：从本机 DSH 会话日志读出一个真实 payload，量
 * 「解析 → timeline → 派生模型」各段的 Node 端耗时，并打印数据形状。
 * 浏览器端的绘制/布局耗时由 src/client/usage/perf.js 的探针采集，二者
 * 互补；本脚本不依赖浏览器。
 *
 *   node scripts/perf-usage-baseline.mjs [--session <id>] [--file <path>] [--json]
 *
 * 默认取 $DSH_SESSION_ID（或最大的一份 v4 日志）。只读，不写任何会话数据。
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import Module from "node:module";
import zlib from "node:zlib";
import esbuild from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const opt = (name) => {
	const i = args.indexOf(name);
	return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const dshHome = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? ".", ".dsh");

const ZSTD_MAGIC = 0xFD2FB528;

/** DSH 的 session.v4.jsonl.zstd 是多个独立 zstd 帧的串联。 */
function decodeFrames(buffer) {
	const out = [];
	let offset = 0;
	while (offset < buffer.length) {
		const start = offset;
		if (buffer.length - offset < 4) break;
		if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error(`not a zstd frame at ${offset}`);
		offset += 4;
		const descriptor = buffer.readUInt8(offset); offset += 1;
		const contentSizeFlag = descriptor >>> 6;
		const singleSegment = (descriptor & 32) !== 0;
		const checksum = (descriptor & 4) !== 0;
		const dictionaryFlag = descriptor & 3;
		const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
		const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
		offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
		for (;;) {
			if (buffer.length - offset < 3) return out;
			const blockHeader = buffer.readUIntLE(offset, 3); offset += 3;
			const lastBlock = (blockHeader & 1) !== 0;
			const blockType = (blockHeader >>> 1) & 3;
			const blockSize = blockHeader >>> 3;
			offset += blockType === 1 ? 1 : blockSize;
			if (lastBlock) break;
		}
		if (checksum) offset += 4;
		out.push(buffer.subarray(start, offset));
	}
	return out;
}

function readJsonl(file) {
	const raw = readFileSync(file);
	const frames = decodeFrames(raw);
	const rows = [];
	for (const f of frames) {
		const text = zlib.zstdDecompressSync(f).toString("utf8");
		for (const line of text.split("\n")) {
			if (line.trim() === "") continue;
			try { rows.push(JSON.parse(line)); } catch { /* torn tail line */ }
		}
	}
	return rows;
}

function largestSessionFile() {
	let best = null;
	const sessionsDir = join(dshHome, "sessions");
	const walk = (dir) => {
		let entries;
		try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const entry of entries) {
			const p = join(dir, entry.name);
			if (entry.isDirectory()) { walk(p); continue; }
			if (!entry.name.endsWith(".jsonl.zstd")) continue;
			const size = statSync(p).size;
			if (best === null || size > best.size) best = { path: p, size };
		}
	};
	walk(sessionsDir);
	return best?.path ?? null;
}

function findSessionFile(id) {
	const sessionsDir = join(dshHome, "sessions");
	let found = null;
	const walk = (dir) => {
		if (found !== null) return;
		let entries;
		try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const entry of entries) {
			const p = join(dir, entry.name);
			if (entries !== null && entry.isDirectory() && entry.name.includes(id)) {
				const f = join(p, "session.v4.jsonl.zstd");
				try { if (statSync(f).isFile()) { found = f; return; } } catch { /* try next */ }
			}
			if (entry.isDirectory()) walk(p);
		}
	};
	walk(sessionsDir);
	return found;
}

const requested = opt("--file") ?? findSessionFile(opt("--session") ?? process.env.DSH_SESSION_ID ?? "") ?? largestSessionFile();
if (requested === null) {
	console.error("no session log found (pass --file <path> or --session <id>)");
	process.exit(2);
}

const file = requested;
const timer = (label, fn) => {
	const t0 = performance.now();
	const value = fn();
	return { label, value, ms: performance.now() - t0 };
};

const loaded = timer("read+zstd+jsonl", () => readJsonl(file));
const rows = loaded.value;
const headerRow = rows.find((r) => r.type === "session") ?? rows[0];
const header = headerRow?.type === "session" ? headerRow : null;
const events = rows.filter((r) => r !== headerRow && r.type !== "session");
const { timelineEvents, foldEvents } = await import(pathToFileURL(join(root, "src", "aggregate.js")).href);
const view = await import(pathToFileURL(join(root, "src", "view.js")).href);

const timeline = timer("timelineEvents", () => timelineEvents(events, { id: header?.id ?? null, header }));
const payload = timeline.value;
const payloadJson = JSON.stringify(payload);
const blocks = timer("usageTurnBlocks", () => view.usageTurnBlocks(payload.events, payload.turns)).value;
const detailRows = payload.turnDetails.map((d) => ({
	steps: Array.isArray(d.steps) ? d.steps.length : 0,
	calls: Array.isArray(d.toolCalls) ? d.toolCalls.length : 0,
	prompt: typeof d.prompt === "string" ? d.prompt.length : 0,
}));
const maxDetail = detailRows.reduce((best, row, i) => (best === null || row.steps > best.row.steps ? { row, i } : best), null);

// usageSummaryFromPayload lives in the browser bundle; bundle it for node.
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const externals = manifest.dsh?.client?.external ?? [];
const reactStub = {
	useState: (init) => [typeof init === "function" ? init() : init, () => {}],
	useEffect: () => {}, useMemo: (f) => f(), useRef: (v) => ({ current: v }),
	useSyncExternalStore: () => undefined, forwardRef: (f) => f,
};
const jsxStub = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
	if (request === "react") return reactStub;
	if (request === "react/jsx-runtime") return jsxStub;
	if (externals.includes(request)) return {};
	return originalLoad.call(this, request, ...rest);
};
const bundled = await esbuild.build({
	stdin: {
		contents: 'export { usageSummaryFromPayload, subagentCurveDataset } from "./usage-view.js";',
		resolveDir: join(root, "src", "client"),
		sourcefile: "perf-entry.js",
	},
	bundle: true, format: "cjs", platform: "browser", target: "es2022",
	external: externals, write: false, logLevel: "warning",
});
const bundlePath = join(tmpdir(), `dsh-pulse-perf-baseline-${process.pid}.cjs`);
const { writeFileSync } = await import("node:fs");
writeFileSync(bundlePath, bundled.outputFiles[0].text);
const usage = createRequire(import.meta.url)(bundlePath);

const bench = (label, fn, iterations = 8) => {
	for (let i = 0; i < 2; i += 1) fn();
	const times = [];
	for (let i = 0; i < iterations; i += 1) {
		const t0 = performance.now();
		fn();
		times.push(performance.now() - t0);
	}
	times.sort((a, b) => a - b);
	return { label, medianMs: Math.round(times[Math.floor(times.length / 2)] * 100) / 100, minMs: Math.round(times[0] * 100) / 100, maxMs: Math.round(times[times.length - 1] * 100) / 100 };
};

const summaries = bench("usageSummaryFromPayload", () => usage.usageSummaryFromPayload(payload, []));
const turnBlockBench = bench("usageTurnBlocks", () => view.usageTurnBlocks(payload.events, payload.turns));
const stringifyBench = bench("JSON.stringify(payload)", () => JSON.stringify(payload), 3);
const parsed = JSON.parse(payloadJson);
const parseBench = bench("JSON.parse(payload)", () => JSON.parse(payloadJson), 3);

// Subagent catalog rows in the root log identify child ids; their logs share the same workspace dir.
const catalogIds = [...new Set(rows.filter((r) => r.type === "subagent/catalog").map((r) => r.data?.childId).filter(Boolean))];
let childrenLoaded = 0; let childrenEvents = 0; let childrenTurns = 0; let childrenSteps = 0; let childrenChars = 0;
for (const id of catalogIds) {
	const f = findSessionFile(id);
	if (f === null) continue;
	try {
		const rs = readJsonl(f);
		const h = rs.find((r) => r.type === "session") ?? rs[0];
		const tl = timelineEvents(rs.filter((r) => r !== h && r.type !== "session"), { id, header: h });
		childrenLoaded += 1;
		childrenEvents += tl.events.length;
		childrenTurns += tl.turns.length;
		childrenSteps += tl.turnDetails.reduce((n, d) => n + (Array.isArray(d.steps) ? d.steps.length : 0), 0);
		childrenChars += JSON.stringify(tl).length;
	} catch { /* unreadable child: skip, but report count */ }
}

const report = {
	file,
	shape: {
		bytes: statSync(file).size,
		rows: rows.length,
		events: payload.events.length,
		turns: payload.turns.length,
		turnDetails: payload.turnDetails.length,
		aux: payload.aux.length,
		steps: detailRows.reduce((n, r) => n + r.steps, 0),
		calls: detailRows.reduce((n, r) => n + r.calls, 0),
		payloadChars: payloadJson.length,
		maxStepsInOneTurn: maxDetail?.row.steps ?? 0,
		maxStepsTurnIndex: maxDetail ? maxDetail.i + 1 : null,
		maxCallsInOneTurn: detailRows.reduce((n, r) => Math.max(n, r.calls), 0),
		stepsPerTurnTop10: [...detailRows].map((r) => r.steps).sort((a, b) => b - a).slice(0, 10),
		catalogChildren: catalogIds.length,
		childrenLoaded, childrenEvents, childrenTurns, childrenSteps, childrenChars,
	},
	phaseMs: {
		readAndDecode: Math.round(loaded.ms * 100) / 100,
		timelineEvents: Math.round(timeline.ms * 100) / 100,
	},
	pureBench: {
		usageSummaryFromPayload: summaries,
		usageTurnBlocks: turnBlockBench,
		JSONStringify: stringifyBench,
		JSONParse: parseBench,
	},
};

if (asJson) {
	console.log(JSON.stringify(report, null, 2));
} else {
	console.log("Usage Atlas baseline (Node, no browser)");
	console.log(`file: ${file}`);
	console.log("shape:", JSON.stringify(report.shape));
	console.log("phaseMs:", JSON.stringify(report.phaseMs));
	for (const row of [summaries, turnBlockBench, stringifyBench, parseBench]) {
		console.log(`${row.label}: median=${row.medianMs}ms min=${row.minMs}ms max=${row.maxMs}ms`);
	}
}

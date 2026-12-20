/**
 * Layering test — pins the dependency-direction rules the 0.6.3 review set
 * (target structure: see the review notes) so the structure cannot regress:
 *
 *   1. no import cycles among the src modules
 *   2. every cross-layer edge follows ALLOWED; the edges that still violate
 *      it sit in KNOWN_ODD_EDGES and may only SHRINK — a fixed row must be
 *      removed from the list, and any new violating edge fails
 *   3. host code does not reach through the `src/view.js` facade (same
 *      shrink-only rule via KNOWN_FACADE_IMPORTS)
 *   4. the public barrels keep the exact export surface pinned in
 *      test/fixtures/export-surface.json (update it deliberately:
 *      `node test/layering-test.mjs --update-surface`)
 *   5. report only: exports that no src file imports
 *
 * Static import parsing only (line-start `import` / `export … from`), the
 * dialect every src module uses; test files are not part of the graph.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const updateSurface = process.argv.includes("--update-surface");
const toRel = (p) => relative(root, p).split(sep).join("/");
const walk = (d, out = []) => {
	if (!existsSync(d)) return out;
	for (const e of readdirSync(d)) {
		const p = join(d, e);
		if (statSync(p).isDirectory()) walk(p, out);
		else out.push(p);
	}
	return out;
};
const srcFiles = walk(join(root, "src")).filter((p) => p.endsWith(".js"));
const srcSet = new Set(srcFiles);

/** Layers of the target structure. `shared/` is the neutral layer host,
 *  pricing and tui may depend on. */
const layerOf = (rel) => {
	if (rel.startsWith("src/shared/")) return "shared";
	if (rel.startsWith("src/client/")) return "client";
	if (rel === "src/tui.js" || rel.startsWith("src/tui/")) return "tui";
	if (rel.startsWith("src/pricing/")) return "pricing";
	if (rel === "src/index.js" || rel.startsWith("src/host/") || rel.startsWith("src/quota-adapters/")
		|| /^src\/(balance-service|quota-service)\.js$/.test(rel)) return "host";
	return "compute";
};
const ALLOWED = {
	host: ["host", "shared", "pricing", "compute"],
	pricing: ["pricing", "shared"],
	compute: ["compute", "pricing"],
	// pricing's pure domain ships in the client bundle (costOf enters via
	// view.js), so client depending on pricing is the legal direction.
	client: ["client", "compute", "pricing"],
	tui: ["tui", "compute", "shared"],
	shared: ["shared"],
};
/** No debt rows left: the 2 pricing-barrel reverse edges vanished with the
 *  pricing-domain migration and the 4 client→pricing edges became legal.
 *  Any new violating edge fails directly. */
const KNOWN_ODD_EDGES = [];
/** Host modules still importing the compute facade `src/view.js` (L-05).
 *  They should take pricing constants from `src/pricing-facts.js` directly. */
const KNOWN_FACADE_IMPORTS = ["src/index.js"];

const lineOf = (code, index) => code.slice(0, index).split("\n").length;
const parseEdges = (code) => {
	const edges = [];
	let m;
	const re = /(?:^|\n)[ \t]*(import|export)[ \t]+([{A-Za-z_$*][\w$*{},\s]*?)[ \t]+from[ \t]*["']([^"']+)["']/g;
	while ((m = re.exec(code))) {
		const clause = m[2].replace(/\s+/g, " ").trim();
		const names = [];
		const braces = clause.match(/\{([^}]*)\}/);
		if (braces) {
			for (const part of braces[1].split(",")) {
				const n = part.trim().split(/\s+as\s+/)[0].trim();
				if (n) names.push(n);
			}
		}
		if (!clause.startsWith("{")) {
			const d = clause.match(/^\* as ([A-Za-z_$][\w$]*)|^([A-Za-z_$][\w$]*)/);
			if (d) names.push(d[1] ? "*" : d[2]);
		}
		edges.push({ spec: m[3], names, kind: m[1], line: lineOf(code, m.index) });
	}
	const reSide = /(?:^|\n)[ \t]*import[ \t]*["']([^"']+)["']/g;
	while ((m = reSide.exec(code))) edges.push({ spec: m[1], names: ["*side"], kind: "import", line: lineOf(code, m.index) });
	const reDyn = /\bimport\(\s*["']([^"']+)["']\s*\)/g;
	while ((m = reDyn.exec(code))) edges.push({ spec: m[1], names: ["*dynamic"], kind: "import", line: lineOf(code, m.index) });
	return edges;
};
const parseExports = (code) => {
	const names = new Set();
	let m;
	const re1 = /(?:^|\n)[ \t]*export[ \t]+(?:async[ \t]+)?(?:function|class|const|let|var)[ \t]+([A-Za-z_$][\w$]*)/g;
	while ((m = re1.exec(code))) names.add(m[1]);
	const re2 = /(?:^|\n)[ \t]*export[ \t]*\{([^}]*)\}[ \t]*(?:from[ \t]*["']([^"']+)["'])?/g;
	while ((m = re2.exec(code))) {
		for (const part of m[1].split(",")) {
			const t = part.trim();
			if (!t) continue;
			const [local, aliased] = t.split(/\s+as\s+/);
			names.add((aliased ?? local).trim());
		}
	}
	if (/(?:^|\n)[ \t]*export[ \t]+default\b/.test(code)) names.add("default");
	return [...names].sort();
};
const resolveSpec = (fromFile, spec) => {
	if (!spec.startsWith(".")) return null;
	const base = resolve(dirname(fromFile), spec);
	for (const cand of [base, base + ".js", join(base, "index.js")]) {
		if (existsSync(cand) && statSync(cand).isFile()) return srcSet.has(cand) ? cand : null;
	}
	return null;
};

// ---- graph ----------------------------------------------------------------------------------
const mods = new Map(); // file -> { file, rel, layer, deps: Map(target -> names[]) }
for (const f of srcFiles) {
	const code = readFileSync(f, "utf8");
	const rel = toRel(f);
	const deps = new Map();
	for (const e of parseEdges(code)) {
		const target = resolveSpec(f, e.spec);
		if (target === null) continue;
		const set = deps.get(target) ?? new Set();
		for (const n of e.names) set.add(n);
		deps.set(target, set);
	}
	mods.set(f, { file: f, rel, layer: layerOf(rel), deps, exports: parseExports(code) });
}

const lines = [];
const ok = (text) => lines.push(`  ok  ${text}`);

// 4. public export surface — the pin may be rewritten deliberately, before
//    any rule asserts, so a debt-laden tree can still refresh it.
const ENTRIES = ["src/aggregate.js", "src/index.js", "src/pricing/index.js", "src/tui.js", "src/view.js"];
const surfacePath = join(root, "test", "fixtures", "export-surface.json");
const surfaceOf = () => Object.fromEntries(ENTRIES.map((rel) => [rel, mods.get(join(root, rel)).exports]));
if (updateSurface) {
	const surface = surfaceOf();
	writeFileSync(surfacePath, JSON.stringify(surface, null, 2) + "\n");
	console.log(`layering-test: export surface written to ${toRel(surfacePath)} (${Object.values(surface).reduce((s, n) => s + n.length, 0)} names)`);
	process.exit(0);
}

// 1. cycles (Tarjan SCC) — shrink-only debt list like the edge rules
const KNOWN_CYCLES = [];
const idx = new Map(), low = new Map(), onStack = new Set(), stack = [], cycles = [];
let counter = 0;
const strong = (v) => {
	idx.set(v, counter); low.set(v, counter); counter++;
	stack.push(v); onStack.add(v);
	for (const w of mods.get(v).deps.keys()) {
		if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
		else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
	}
	if (low.get(v) === idx.get(v)) {
		const comp = [];
		let w;
		do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
		if (comp.length > 1 || mods.get(v).deps.has(v)) cycles.push(comp.map(toRel).sort());
	}
};
for (const v of mods.keys()) if (!idx.has(v)) strong(v);
const cycleKeys = cycles.map((c) => c.join(" ⇄ "));
const newCycles = cycleKeys.filter((k) => !KNOWN_CYCLES.includes(k));
const fixedCycles = KNOWN_CYCLES.filter((k) => !cycleKeys.includes(k));
assert.equal(newCycles.length, 0, `import cycles (src): ${newCycles.join(" | ")}`);
assert.equal(fixedCycles.length, 0, `resolved debt — delete these rows from KNOWN_CYCLES (shrink-only):\n${fixedCycles.map((k) => "  " + k).join("\n")}`);
ok(`no import cycles beyond the known list (${KNOWN_CYCLES.length}, shrink-only)`);

// 2. layer direction, shrink-only debt list
const odd = new Map(); // "from -> to" -> names
for (const m of mods.values()) {
	for (const [t, names] of m.deps) {
		const tm = mods.get(t);
		if (ALLOWED[m.layer].includes(tm.layer)) continue;
		const key = `${m.rel} -> ${tm.rel}`;
		const set = odd.get(key) ?? new Set();
		for (const n of names) set.add(n);
		odd.set(key, set);
	}
}
const known = new Set(KNOWN_ODD_EDGES);
const fresh = [...odd.keys()].filter((k) => !known.has(k));
const fixed = KNOWN_ODD_EDGES.filter((k) => !odd.has(k));
assert.equal(fresh.length, 0, `new edges outside the allowed layer direction (fix, or add to KNOWN_ODD_EDGES with a reason):\n${fresh.map((k) => `  ${k} (${[...odd.get(k)].join(", ")})`).join("\n")}`);
assert.equal(fixed.length, 0, `resolved debt — delete these rows from KNOWN_ODD_EDGES (shrink-only):\n${fixed.map((k) => "  " + k).join("\n")}`);
ok(`every cross-layer edge follows the allowed direction (${odd.size} known debt rows, shrink-only)`);

// 2b. client must not import the pricing IO shells — routes.js (HTTP face)
//     and store.js (persistence + boot) stay host-side; the client bundle
//     consumes the pure domain (facts/engine/official/card) only.
const pricingShells = [join(root, "src", "pricing", "routes.js"), join(root, "src", "pricing", "store.js")];
const shellImporters = [...mods.values()]
	.filter((m) => m.layer === "client" && pricingShells.some((s) => m.deps.has(s)))
	.map((m) => `${m.rel} -> ${pricingShells.filter((s) => m.deps.has(s)).map((s) => toRel(s)).join(", ")}`)
	.sort();
assert.deepEqual(shellImporters, [], `client modules importing the pricing IO shells (routes.js / store.js):\n${shellImporters.map((k) => `  ${k}`).join("\n")}`);
ok("client never imports the pricing IO shells (pricing/routes.js, pricing/store.js)");

// 3. host must not import the compute facade
const facade = join(root, "src", "view.js");
const facadeHostImporters = [...mods.values()].filter((m) => m.layer === "host" && m.deps.has(facade)).map((m) => m.rel).sort();
assert.deepEqual(facadeHostImporters, [...KNOWN_FACADE_IMPORTS].sort(), `host modules importing src/view.js changed — the list may only shrink (delete resolved rows)`);
ok(`host reaches src/view.js only from the known list (${facadeHostImporters.length}, shrink-only)`);

// 4. public export surface (ENTRIES: the modules whose exports are the plugin's API)
const surface = surfaceOf();
const pinned = JSON.parse(readFileSync(surfacePath, "utf8"));
for (const rel of ENTRIES) {
	const now = surface[rel];
	const before = pinned[rel] ?? [];
	const added = now.filter((n) => !before.includes(n));
	const removed = before.filter((n) => !now.includes(n));
	assert.equal(added.length + removed.length, 0, `${rel} export surface changed — added: [${added.join(", ")}] removed: [${removed.join(", ")}] (public API: keep the names, or update the pin deliberately with --update-surface)`);
	ok(`${rel} keeps its ${now.length}-name export surface`);
}

// 5. report only: exports nobody in src imports
const used = new Map();
for (const m of mods.values()) {
	for (const [t, names] of m.deps) {
		const u = used.get(t) ?? new Set();
		for (const n of names) if (!n.startsWith("*")) u.add(n);
		used.set(t, u);
	}
}
const dead = [];
for (const m of mods.values()) {
	if (ENTRIES.includes(m.rel)) continue;
	for (const n of m.exports) if (n !== "default" && !(used.get(m.file)?.has(n))) dead.push(`${m.rel} ${n}`);
}
lines.push(`  info  exports no src module imports: ${dead.length} (candidates only — tests may pin them through stdin bundles)`);

for (const l of lines) console.log(l);
console.log(`layering-test: ${mods.size} modules, 0 cycles, ${odd.size} known debt edges, public surfaces pinned`);

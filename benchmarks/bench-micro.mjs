#!/usr/bin/env node
/**
 * benchmarks/bench-micro.mjs — 数据层微基准（Node，无浏览器）
 *
 * 用 esbuild 把「基线快照」(benchmarks/snapshot/baseline-src) 与「当前工作区源码」(src/) 各自打包成 CJS，
 * 然后在同一个 Node 进程里对纯数据函数做对照计时：
 *   - 模块冷加载：基线 require(bundle)（解析 site.json + 运行时构建检索索引）
 *                 当前 require(bundle) → loadSearch() → loadDetails()（index.json / search.json / details.json 分步）
 *   - computeLayout：全图 100 人、ego（选中 herbert-simon，34 人）、10 人子集；冷启动与缓存命中；
 *                    并校验新旧布局坐标偏差（诚实评估「逐点一致」）
 *   - relationsOf / neighbours：全部 100 人遍历
 *   - search：常见查询 × 多次；结果条数/分组与基线对照
 *   - personMatches：全部 100 人 × 10 个查询
 *   - 口径核对：neighbours 集合新旧是否一致、库内唯一人物对数 (409)
 *
 * 用法：
 *   node benchmarks/bench-micro.mjs                 # 默认 9 轮，写 benchmarks/results/bench-micro.json
 *   node benchmarks/bench-micro.mjs --runs 7 --out benchmarks/results/bench-micro.json --verbose
 *   可选：--baseline-src <dir>（默认 benchmarks/snapshot/baseline-src）、--work <dir>（默认 benchmarks/.work；
 *         临时 bundle 在结束时自动清理，除非 --keep-bundles；也可用 --keep 保留）
 *
 * 说明：基线取自 benchmarks/snapshot/baseline-src（git HEAD 快照，含旧版单文件 site.json 数据层）。
 *       当前源码（被优化的数据层）= 工作区 src/。
 *       视口固定 1000×800（全图）/1000×700（ego 34 人）/1000×600（10 人），与 ForceGraph 的高度规则一致。
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("--")) continue;
  const k = a.slice(2);
  const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
  args[k] = v;
}
const RUNS = Number(args.runs || 9);
const OUT = path.resolve(ROOT, args.out || "benchmarks/results/bench-micro.json");
const WORK_DIR = path.resolve(ROOT, args.work || "benchmarks/.work");
const MICRO_DIR = path.join(WORK_DIR, "micro");
const BASELINE_SRC = path.resolve(ROOT, args.baselineSrc || args["baseline-src"] || "benchmarks/snapshot/baseline-src");
const VERBOSE = Boolean(args.verbose);
mkdirSync(MICRO_DIR, { recursive: true });

// 自动生成两个 esbuild 入口（导入基线快照 / 当前工作区源码），无需手写 .tmp-bench/micro/entry-*.ts
if (!args.child) {
  if (!existsSync(path.join(BASELINE_SRC, "src", "data.tsx"))) {
    console.error(
      `[bench-micro] 找不到基线源码快照：${BASELINE_SRC}\n` +
        `  预期位于 benchmarks/snapshot/baseline-src（git HEAD 源码快照，含旧版 src/generated/site.json 单文件数据层）。\n` +
        `  可用 git 重建：git archive HEAD | tar -x -C benchmarks/snapshot/baseline-src`,
    );
    process.exit(2);
  }
  const relSpec = (from, to) => {
    let r = path.relative(to, from).replaceAll("\\", "/");
    if (!r.startsWith(".")) r = "./" + r;
    return JSON.stringify(r);
  };
  const writeEntry = (label, srcDir) => {
    const lines = [
      `export * as data from ${relSpec(path.join(srcDir, "data"), MICRO_DIR)};`,
      `export * as search from ${relSpec(path.join(srcDir, "lib", "search"), MICRO_DIR)};`,
      `export * as graph from ${relSpec(path.join(srcDir, "lib", "graph"), MICRO_DIR)};`,
      "",
    ];
    writeFileSync(path.join(MICRO_DIR, `entry-${label}.ts`), lines.join("\n"), "utf8");
  };
  writeEntry("baseline", path.join(BASELINE_SRC, "src"));
  writeEntry("current", path.join(ROOT, "src"));
}

/* ------------------------------------------------------------------ */
/* child mode: 冷启动加载计时（每个标签起一个全新 Node 进程）           */
/* ------------------------------------------------------------------ */
if (args.child) {
  const label = String(args.child);
  const require_ = createRequire(import.meta.url);
  const t0 = performance.now();
  const mod = require_(path.join(MICRO_DIR, `${label}.bundle.cjs`));
  const initMs = performance.now() - t0;
  const out = { initMs: +initMs.toFixed(2), searchLoadMs: null, detailsLoadMs: null };
  if (label === "current") {
    const t1 = performance.now();
    await mod.search.loadSearch();
    out.searchLoadMs = +(performance.now() - t1).toFixed(2);
    const t2 = performance.now();
    await mod.data.loadDetails();
    out.detailsLoadMs = +(performance.now() - t2).toFixed(2);
  }
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

/* ------------------------------------------------------------------ */
/* build bundles                                                       */
/* ------------------------------------------------------------------ */
function findEsbuild() {
  const pnpm = path.join(ROOT, "node_modules", ".pnpm");
  if (existsSync(pnpm)) {
    const dir = readdirSync(pnpm).find((n) => n.startsWith("@esbuild+win32-x64@"));
    if (dir) {
      const exe = path.join(pnpm, dir, "node_modules", "@esbuild", "win32-x64", "esbuild.exe");
      if (existsSync(exe)) return exe;
    }
  }
  throw new Error("esbuild.exe not found under node_modules/.pnpm/@esbuild+win32-x64@*/");
}

function buildBundle(label) {
  const esbuild = findEsbuild();
  const entry = path.join(MICRO_DIR, `entry-${label}.ts`);
  const outfile = path.join(MICRO_DIR, `${label}.bundle.cjs`);
  const t0 = performance.now();
  execFileSync(
    esbuild,
    [
      entry,
      "--bundle",
      "--format=cjs",
      "--platform=node",
      "--target=node22",
      "--jsx=automatic",
      "--external:react",
      "--external:react/jsx-runtime",
      "--define:process.env.NODE_ENV=\"production\"",
      "--log-level=warning",
      `--outfile=${outfile}`,
    ],
    { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] },
  );
  return { outfile, bundleMs: +(performance.now() - t0).toFixed(0), bytes: statSync(outfile).size };
}

const bundles = { baseline: buildBundle("baseline"), current: buildBundle("current") };
const require_ = createRequire(import.meta.url);
const base = require_(bundles.baseline.outfile);
const cur = require_(bundles.current.outfile);
await cur.search.loadSearch();
await cur.data.loadDetails();

/* ------------------------------------------------------------------ */
/* tiny stats helpers                                                  */
/* ------------------------------------------------------------------ */
const round = (v, d = 3) => +Number(v).toFixed(d);
function stats(values) {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  const med = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  return { n, median: round(med), mean: round(s.reduce((a, b) => a + b, 0) / n), min: round(s[0]), max: round(s[n - 1]), all: s.map((v) => round(v)) };
}
function timeOnce(fn) {
  const t = performance.now();
  const r = fn();
  return { ms: performance.now() - t, r };
}
/** Run `fn` `RUNS` times, collect wall times. */
function bench(fn) {
  const times = [];
  let last;
  for (let i = 0; i < RUNS; i++) {
    const { ms, r } = timeOnce(fn);
    times.push(ms);
    last = r;
  }
  return { ...stats(times), result: last };
}

/* ------------------------------------------------------------------ */
/* inputs                                                              */
/* ------------------------------------------------------------------ */
const basePeople = base.data.site.people;
const baseEdges = base.data.site.edges; // 553 条带类型记录
const baseSite = base.data.site;
const curPeople = cur.data.site.people;
const curRecords = cur.data.site.edges; // 553 条带类型记录（索引里保留）
const curPairs = cur.data.relationPairs; // 409 组唯一人物对（mergePairEdges 结果）
const SIMON = "herbert-simon";

/** 去重为唯一无向人物对（保留首次出现的边；与合并口径的端点集合一致）。 */
function uniquePairs(edges) {
  const seen = new Set();
  const out = [];
  for (const e of edges) {
    const k = e.source < e.target ? `${e.source}|${e.target}` : `${e.target}|${e.source}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
}
const basePairs = uniquePairs(baseEdges);
const basePairCount = basePairs.length;

function egoInputs(people, edges, slug) {
  const neigh = new Set([slug]);
  for (const e of edges) {
    if (e.source === slug) neigh.add(e.target);
    if (e.target === slug) neigh.add(e.source);
  }
  const nodes = people.filter((p) => neigh.has(p.slug));
  const subEdges = edges.filter((e) => neigh.has(e.source) && neigh.has(e.target));
  return { nodes, edges: subEdges, neigh };
}
function subset10(people, edges) {
  const nodes = people.slice(0, 10);
  const set = new Set(nodes.map((p) => p.slug));
  return { nodes, edges: edges.filter((e) => set.has(e.source) && set.has(e.target)) };
}
function maxDeviation(a, b) {
  let max = 0;
  let sum = 0;
  let n = 0;
  let missing = 0;
  for (const [slug, pa] of a) {
    const pb = b.get(slug);
    if (!pb) {
      missing++;
      continue;
    }
    const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
    if (d > max) max = d;
    sum += d;
    n++;
  }
  return { compared: n, missing, maxDevPx: round(max, 2), meanDevPx: round(sum / Math.max(1, n), 2) };
}

const result = {
  meta: {
    name: "bench-micro",
    startedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    runs: RUNS,
    baselineSrc: BASELINE_SRC,
    currentSrc: path.join(ROOT, "src"),
    bundles: {
      baseline: { bytes: bundles.baseline.bytes, bundleMs: bundles.baseline.bundleMs },
      current: { bytes: bundles.current.bytes, bundleMs: bundles.current.bundleMs },
    },
    counts: {
      basePeople: basePeople.length,
      baseEdges: baseEdges.length,
      basePairs,
      curPeople: curPeople.length,
      curRecords: curRecords.length,
      curPairs: curPairs.length,
    },
    layoutViewport: { full: [1000, 800], ego: [1000, 700], ten: [1000, 600] },
  },
  coldLoad: {},
  layout: {},
  relationsOf: {},
  neighbours: {},
  search: {},
  personMatches: {},
  consistency: {},
};

const log = (s) => console.log(s);

/* ------------------------------------------------------------------ */
/* 1. cold module load (fresh Node process each, 5 runs)               */
/* ------------------------------------------------------------------ */
log("\n== 1. module cold load (fresh Node process, includes parsing/executing the data) ==");
const CHILD_RUNS = Math.max(5, Math.min(RUNS, 7));
for (const label of ["baseline", "current"]) {
  const runs = [];
  for (let i = 0; i < CHILD_RUNS; i++) {
    const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--child", label], { cwd: ROOT, encoding: "utf8" });
    runs.push(JSON.parse(out));
  }
  if (label === "baseline") {
    result.coldLoad.baseline = { initMs: stats(runs.map((r) => r.initMs)) };
    log(`  baseline: init=${result.coldLoad.baseline.initMs.median}ms  (data.tsx module: parse site.json + build searchEntries)`);
  } else {
    const total = runs.map((r) => r.initMs + r.searchLoadMs + r.detailsLoadMs);
    result.coldLoad.current = {
      initMs: stats(runs.map((r) => r.initMs)),
      searchLoadMs: stats(runs.map((r) => r.searchLoadMs)),
      detailsLoadMs: stats(runs.map((r) => r.detailsLoadMs)),
      totalMs: stats(total),
    };
    log(`  current : init(index)=${result.coldLoad.current.initMs.median}ms + loadSearch=${result.coldLoad.current.searchLoadMs.median}ms + loadDetails=${result.coldLoad.current.detailsLoadMs.median}ms = ${result.coldLoad.current.totalMs.median}ms`);
  }
}

/* ------------------------------------------------------------------ */
/* 2. computeLayout                                                    */
/* ------------------------------------------------------------------ */
log("\n== 2. computeLayout ==");
{
  const W = 1000;
  // baseline: full with 553 typed records, and with 409 unique pairs (same input as current)
  const baseFull = bench(() => base.graph.computeLayout(basePeople, baseEdges, W, 800));
  const baseFullPairs = bench(() => base.graph.computeLayout(basePeople, basePairs, W, 800));
  // current: cold = cache cleared before each call; warm = cached hit
  const curFullCold = bench(() => {
    cur.graph.clearLayoutCache();
    return cur.graph.computeLayout(curPeople, curPairs, W, 800);
  });
  const curFullWarmTimes = [];
  let curFullMap;
  for (let i = 0; i < 2000; i++) {
    const t = performance.now();
    curFullMap = cur.graph.computeLayout(curPeople, curPairs, W, 800);
    curFullWarmTimes.push(performance.now() - t);
  }
  result.layout.full = {
    baseline_553records: { ms: baseFull.median, mean: baseFull.mean, min: baseFull.min, max: baseFull.max, all: baseFull.all },
    baseline_409pairs: { ms: baseFullPairs.median, mean: baseFullPairs.mean, min: baseFullPairs.min, max: baseFullPairs.max },
    current_cold: { ms: curFullCold.median, mean: curFullCold.mean, min: curFullCold.min, max: curFullCold.max, all: curFullCold.all },
    current_warm_perCallMs: stats(curFullWarmTimes),
    speedup_cold_vs_553: round(baseFull.median / curFullCold.median, 2),
    speedup_cold_vs_pairs: round(baseFullPairs.median / curFullCold.median, 2),
    speedup_warm_vs_553: round(baseFull.median / stats(curFullWarmTimes).median, 1),
    deviation_vs_baseline_553: maxDeviation(baseFull.result, curFullMap),
    deviation_vs_baseline_409pairs: maxDeviation(baseFullPairs.result, curFullMap),
  };
  log(`  full(100p): baseline 553rec=${baseFull.median}ms | baseline 409pairs=${baseFullPairs.median}ms | current cold=${curFullCold.median}ms (x${round(baseFull.median / curFullCold.median, 2)} vs 553rec, x${round(baseFullPairs.median / curFullCold.median, 2)} vs 409pairs) | current warm=${round(stats(curFullWarmTimes).median * 1000, 2)}µs/call`);
  log(`  deviation: vs baseline(553rec) max=${result.layout.full.deviation_vs_baseline_553.maxDevPx}px mean=${result.layout.full.deviation_vs_baseline_553.meanDevPx}px ; vs baseline(409pairs) max=${result.layout.full.deviation_vs_baseline_409pairs.maxDevPx}px mean=${result.layout.full.deviation_vs_baseline_409pairs.meanDevPx}px`);

  // ego: select herbert-simon
  const be = egoInputs(basePeople, baseEdges, SIMON);
  const bePairs = uniquePairs(be.edges);
  const ce = egoInputs(curPeople, curPairs, SIMON);
  const baseEgo = bench(() => base.graph.computeLayout(be.nodes, be.edges, W, 700, SIMON));
  const baseEgoPairs = bench(() => base.graph.computeLayout(be.nodes, bePairs, W, 700, SIMON));
  const curEgoCold = bench(() => {
    cur.graph.clearLayoutCache();
    return cur.graph.computeLayout(ce.nodes, ce.edges, W, 700, SIMON);
  });
  const curEgoWarm = [];
  for (let i = 0; i < 2000; i++) {
    const t = performance.now();
    cur.graph.computeLayout(ce.nodes, ce.edges, W, 700, SIMON);
    curEgoWarm.push(performance.now() - t);
  }
  result.layout.ego = {
    counts: {
      baselineNodes: be.nodes.length,
      baselineEdges: be.edges.length,
      baselinePairs: bePairs.length,
      currentNodes: ce.nodes.length,
      currentEdges: ce.edges.length,
    },
    baseline: { ms: baseEgo.median, mean: baseEgo.mean, min: baseEgo.min, max: baseEgo.max, all: baseEgo.all },
    baseline_pairs: { ms: baseEgoPairs.median, mean: baseEgoPairs.mean, min: baseEgoPairs.min, max: baseEgoPairs.max },
    current_cold: { ms: curEgoCold.median, mean: curEgoCold.mean, min: curEgoCold.min, max: curEgoCold.max, all: curEgoCold.all },
    current_warm_perCallMs: stats(curEgoWarm),
    speedup_cold_vs_baseline: round(baseEgo.median / curEgoCold.median, 2),
    speedup_cold_vs_baseline_pairs: round(baseEgoPairs.median / curEgoCold.median, 2),
    speedup_warm_vs_baseline: round(baseEgo.median / stats(curEgoWarm).median, 1),
    deviation_vs_baseline: maxDeviation(baseEgo.result, curEgoCold.result),
    deviation_vs_baseline_pairs: maxDeviation(baseEgoPairs.result, curEgoCold.result),
  };
  log(`  ego(${ce.nodes.length}p, sel=${SIMON}): baseline ${be.edges.length}rec=${baseEgo.median}ms | baseline ${bePairs.length}pairs=${baseEgoPairs.median}ms | current cold(${ce.edges.length}edges)=${curEgoCold.median}ms (x${round(baseEgo.median / curEgoCold.median, 2)} vs baseline) | warm=${round(stats(curEgoWarm).median * 1000, 2)}µs/call | dev max=${result.layout.ego.deviation_vs_baseline.maxDevPx}px`);

  // 10-node subset
  const b10 = subset10(basePeople, baseEdges);
  const c10 = subset10(curPeople, curPairs);
  const base10 = bench(() => base.graph.computeLayout(b10.nodes, b10.edges, W, 600));
  const cur10Cold = bench(() => {
    cur.graph.clearLayoutCache();
    return cur.graph.computeLayout(c10.nodes, c10.edges, W, 600);
  });
  const cur10Warm = [];
  for (let i = 0; i < 5000; i++) {
    const t = performance.now();
    cur.graph.computeLayout(c10.nodes, c10.edges, W, 600);
    cur10Warm.push(performance.now() - t);
  }
  result.layout.ten = {
    counts: { baselineEdges: b10.edges.length, currentEdges: c10.edges.length },
    baseline: { ms: base10.median, mean: base10.mean, min: base10.min, max: base10.max, all: base10.all },
    current_cold: { ms: cur10Cold.median, mean: cur10Cold.mean, min: cur10Cold.min, max: cur10Cold.max, all: cur10Cold.all },
    current_warm_perCallMs: stats(cur10Warm),
    speedup_cold: round(base10.median / cur10Cold.median, 2),
    deviation_vs_baseline: maxDeviation(base10.result, cur10Cold.result),
  };
  log(`  10-node: baseline=${base10.median}ms (${b10.edges.length}rec) | current cold=${cur10Cold.median}ms (${c10.edges.length}edges) x${round(base10.median / cur10Cold.median, 2)} | warm=${round(stats(cur10Warm).median * 1000, 1)}µs/call | dev max=${result.layout.ten.deviation_vs_baseline.maxDevPx}px`);
}

/* ------------------------------------------------------------------ */
/* 3. relationsOf / neighbours                                         */
/* ------------------------------------------------------------------ */
log("\n== 3. relationsOf / neighbours (all 100 people) ==");
{
  const slugs = basePeople.map((p) => p.slug);
  // warm up JIT
  for (let i = 0; i < 3; i++) for (const s of slugs) base.data.relationsOf(s);
  for (let i = 0; i < 3; i++) for (const s of slugs) cur.data.relationsOf(s);
  const PASSES = 100;
  const tBase = timeOnce(() => {
    let n = 0;
    for (let p = 0; p < PASSES; p++) for (const s of slugs) n += base.data.relationsOf(s).origins.length + base.data.relationsOf(s).influences.length;
    return n;
  }).ms;
  const tCur = timeOnce(() => {
    let n = 0;
    for (let p = 0; p < PASSES; p++) for (const s of slugs) n += cur.data.relationsOf(s).origins.length + cur.data.relationsOf(s).influences.length;
    return n;
  }).ms;
  result.relationsOf = {
    calls: slugs.length * PASSES,
    baselineTotalMs: round(tBase),
    baselinePerCallMs: round(tBase / (slugs.length * PASSES), 5),
    currentTotalMs: round(tCur),
    currentPerCallMs: round(tCur / (slugs.length * PASSES), 5),
    speedup: round(tBase / Math.max(tCur, 1e-6), 1),
  };
  log(`  relationsOf x${slugs.length * PASSES}: baseline=${round(tBase)}ms (${round(tBase / (slugs.length * PASSES) * 1000, 2)}µs/call) | current=${round(tCur)}ms (${round(tCur / (slugs.length * PASSES) * 1000, 3)}µs/call) | x${round(tBase / Math.max(tCur, 1e-6), 1)}`);

  for (let i = 0; i < 3; i++) for (const s of slugs) base.data.neighbours(s);
  for (let i = 0; i < 3; i++) for (const s of slugs) cur.data.neighbours(s);
  const nBase = timeOnce(() => {
    let n = 0;
    for (let p = 0; p < PASSES; p++) for (const s of slugs) n += base.data.neighbours(s).size;
    return n;
  }).ms;
  const nCur = timeOnce(() => {
    let n = 0;
    for (let p = 0; p < PASSES; p++) for (const s of slugs) n += cur.data.neighbours(s).size;
    return n;
  }).ms;
  result.neighbours = {
    calls: slugs.length * PASSES,
    baselineTotalMs: round(nBase),
    baselinePerCallMs: round(nBase / (slugs.length * PASSES), 5),
    currentTotalMs: round(nCur),
    currentPerCallMs: round(nCur / (slugs.length * PASSES), 5),
    speedup: round(nBase / Math.max(nCur, 1e-6), 1),
  };
  log(`  neighbours x${slugs.length * PASSES}: baseline=${round(nBase)}ms (${round(nBase / (slugs.length * PASSES) * 1000, 2)}µs/call) | current=${round(nCur)}ms (${round(nCur / (slugs.length * PASSES) * 1000, 3)}µs/call) | x${round(nBase / Math.max(nCur, 1e-6), 1)}`);
}

/* ------------------------------------------------------------------ */
/* 4. search                                                           */
/* ------------------------------------------------------------------ */
log("\n== 4. search(query) ==");
{
  const queries = ["", "西", "西蒙", "simon", "有限", "有限理性", "决策", "组织", "p", "xyz", "马基雅维利"];
  const ITERS = 60;
  const rows = {};
  for (const q of queries) {
    for (let i = 0; i < 3; i++) base.search.search(q);
    for (let i = 0; i < 3; i++) cur.search.search(q);
    const tb = [];
    let rb;
    for (let i = 0; i < ITERS; i++) {
      const r = timeOnce(() => base.search.search(q));
      tb.push(r.ms);
      rb = r.r;
    }
    const tc = [];
    let rc;
    for (let i = 0; i < ITERS; i++) {
      const r = timeOnce(() => cur.search.search(q));
      tc.push(r.ms);
      rc = r.r;
    }
    const gb = rb.length;
    const gc = rc.length;
    const eb = rb.reduce((n, g) => n + g.entries.length, 0);
    const ec = rc.reduce((n, g) => n + g.entries.length, 0);
    const tbSorted = stats(tb);
    const tcSorted = stats(tc);
    rows[q] = {
      baselineMs: tbSorted.median,
      currentMs: tcSorted.median,
      speedup: round(tbSorted.median / Math.max(tcSorted.median, 1e-4), 1),
      baselineGroups: gb,
      currentGroups: gc,
      baselineRows: eb,
      currentRows: ec,
      parity: gb === gc && eb === ec,
      topBaseline: rb.slice(0, 3).map((g) => g.person.slug),
      topCurrent: rc.slice(0, 3).map((g) => g.person.slug),
      topParity: JSON.stringify(rb.slice(0, 3).map((g) => g.person.slug)) === JSON.stringify(rc.slice(0, 3).map((g) => g.person.slug)),
    };
    log(`  ${JSON.stringify(q).padEnd(14)} baseline=${tbSorted.median.toFixed(3)}ms current=${tcSorted.median.toFixed(3)}ms x${rows[q].speedup} | groups ${gb}->${gc} rows ${eb}->${ec} parity=${rows[q].parity} top=${rows[q].topParity}`);
  }
  // one full pass over all queries (like a user trying several searches)
  const tbAll = timeOnce(() => {
    for (let i = 0; i < 20; i++) for (const q of queries) base.search.search(q);
  }).ms;
  const tcAll = timeOnce(() => {
    for (let i = 0; i < 20; i++) for (const q of queries) cur.search.search(q);
  }).ms;
  const nonEmpty = queries.filter((q) => q);
  const tbSlow = rows["p"].baselineMs;
  const tcSlow = rows["p"].currentMs;
  result.search = {
    iters: ITERS,
    queries: rows,
    pass20xAllQueries: { baselineMs: round(tbAll), currentMs: round(tcAll), speedup: round(tbAll / Math.max(tcAll, 1e-6), 1) },
    worstQuery: { q: "p", baselineMs: tbSlow, currentMs: tcSlow, speedup: round(tbSlow / Math.max(tcSlow, 1e-4), 1) },
    parityAll: queries.every((q) => rows[q].parity && rows[q].topParity),
    nonEmpty: nonEmpty.length,
  };
  log(`  20 passes over all queries: baseline=${round(tbAll)}ms current=${round(tcAll)}ms x${round(tbAll / Math.max(tcAll, 1e-6), 1)} | parityAll=${result.search.parityAll}`);
}

/* ------------------------------------------------------------------ */
/* 5. personMatches                                                    */
/* ------------------------------------------------------------------ */
log("\n== 5. personMatches(person, query) over all people ==");
{
  const queries = ["西", "西蒙", "simon", "有限", "有限理性", "决策", "组织", "p", "xyz", "马基雅维利"];
  const ITERS = 40;
  const detail = {};
  for (const q of queries) {
    for (let i = 0; i < 3; i++) for (const p of basePeople) base.search.personMatches(p, q);
    for (let i = 0; i < 3; i++) for (const p of curPeople) cur.search.personMatches(p, q);
    const tb = [];
    let cb = 0;
    for (let i = 0; i < ITERS; i++) {
      let c = 0;
      const r = timeOnce(() => {
        for (const p of basePeople) if (base.search.personMatches(p, q)) c++;
      });
      tb.push(r.ms);
      cb = c;
    }
    const tc = [];
    let cc = 0;
    for (let i = 0; i < ITERS; i++) {
      let c = 0;
      const r = timeOnce(() => {
        for (const p of curPeople) if (cur.search.personMatches(p, q)) c++;
      });
      tc.push(r.ms);
      cc = c;
    }
    const sb = stats(tb);
    const sc = stats(tc);
    detail[q] = { baselineMs: sb.median, currentMs: sc.median, speedup: round(sb.median / Math.max(sc.median, 1e-5), 1), baselineMatches: cb, currentMatches: cc, parity: cb === cc };
    log(`  ${JSON.stringify(q).padEnd(14)} baseline=${sb.median.toFixed(3)}ms current=${sc.median.toFixed(3)}ms x${detail[q].speedup} | matches ${cb}->${cc} parity=${detail[q].parity}`);
  }
  const tbAll = timeOnce(() => {
    for (let r = 0; r < 20; r++) for (const q of queries) for (const p of basePeople) base.search.personMatches(p, q);
  }).ms;
  const tcAll = timeOnce(() => {
    for (let r = 0; r < 20; r++) for (const q of queries) for (const p of curPeople) cur.search.personMatches(p, q);
  }).ms;
  result.personMatches = {
    iters: ITERS,
    queries: detail,
    pass20xAllQueries: { baselineMs: round(tbAll), currentMs: round(tcAll), speedup: round(tbAll / Math.max(tcAll, 1e-6), 1) },
    parityAll: queries.every((q) => detail[q].parity),
  };
  log(`  20 passes over 10 queries × 100 people: baseline=${round(tbAll)}ms current=${round(tcAll)}ms x${round(tbAll / Math.max(tcAll, 1e-6), 1)} | parityAll=${result.personMatches.parityAll}`);
}

/* ------------------------------------------------------------------ */
/* 6. consistency between old and new data layer                       */
/* ------------------------------------------------------------------ */
log("\n== 6. consistency checks (old vs new) ==");
{
  // stats
  const baseStats = base.data.site.stats;
  const curStats = cur.data.site.stats;
  result.consistency.stats = {
    baseline: { edges: baseStats.edges, pairs: baseStats.pairs, externalRelations: baseStats.externalRelations, persons: baseStats.persons, groups: baseStats.groups },
    current: { relations: curStats.relations, relationRecords: curStats.relationRecords, externalRelations: curStats.externalRelations, persons: curStats.persons, groups: curStats.groups },
    recordsParity: baseStats.edges === curStats.relationRecords,
    pairsParity: baseStats.pairs === curStats.relations,
  };
  // neighbours sets equal for all slugs
  let neighMismatch = 0;
  let totalNeighbourEdges = 0;
  for (const p of basePeople) {
    const a = base.data.neighbours(p.slug);
    const b = cur.data.neighbours(p.slug);
    totalNeighbourEdges += a.size;
    if (a.size !== b.size || [...a].some((s) => !b.has(s))) neighMismatch++;
  }
  // relationsOf total entries equal?
  let relEntriesBase = 0;
  let relEntriesCur = 0;
  for (const p of basePeople) {
    for (const k of ["origins", "influences", "collaborations", "competitions"]) {
      relEntriesBase += base.data.relationsOf(p.slug)[k].length;
      relEntriesCur += cur.data.relationsOf(p.slug)[k].length;
    }
  }
  result.consistency.neighbours = { slugs: basePeople.length, totalNeighbourEdges, mismatch: neighMismatch };
  result.consistency.relationsOfEntries = { baseline: relEntriesBase, current: relEntriesCur };
  log(`  stats: baseline edges=${baseStats.edges}/pairs=${baseStats.pairs}; current relations=${curStats.relations}/relationRecords=${curStats.relationRecords}; parity records=${result.consistency.stats.recordsParity} pairs=${result.consistency.stats.pairsParity}`);
  log(`  neighbours sets: mismatch=${neighMismatch}/${basePeople.length} (total entries ${totalNeighbourEdges}) | relationsOf total entries baseline=${relEntriesBase} (typed, pre-dedupe) current=${relEntriesCur} (merged pairs, per-person split)`);
}

result.meta.finishedAt = new Date().toISOString();
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 2), "utf8");
log(`\n[bench-micro] done -> ${OUT}`);

// 清理临时 bundle（两个 CJS 合计 ~18MB）：run-all 会整体删除 --work，这里保证单独运行也不在仓库里留垃圾。
// --keep-bundles / --keep 可保留；若 --work 目录里还有其他产物（非空）则只删 micro/ 子目录。
if (!args["keep-bundles"] && !args.keep) {
  rmSync(MICRO_DIR, { recursive: true, force: true });
  try {
    rmdirSync(WORK_DIR);
  } catch {
    /* 目录非空或已不存在：保留 */
  }
}

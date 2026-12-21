#!/usr/bin/env node
/**
 * benchmarks/bench-build.mjs — 构建分阶段耗时 + dist 体积（raw / gzip-9）
 *
 * 对照：
 *   baseline = benchmarks/snapshot/baseline-src（git HEAD 源码快照：全量 site.json 单文件数据层）
 *   current  = 当前工作区源码（数据层拆分 + 性能优化后的代码）
 *
 * 为不污染工作区，两边都复制到 `benchmarks/.work/build-<label>-src/` 后**在副本里**执行：
 *   ① node scripts/build-content.mjs     （内容解析 / 校验 / 生成索引）
 *   ② node scripts/check-content.mjs     （内容一致性检查）
 *   ③ node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
 *   ④ node node_modules/vite/bin/vite.js build
 * 每个 label 重复 --runs 次，**交替执行**（baseline, current, baseline, current…）以平衡文件缓存冷热。
 * 每轮开始前清空副本的 dist/ 与 src/generated/，确保是真正的冷构建。
 *
 * 用法：
 *   node benchmarks/bench-build.mjs [--runs 3] [--out .tmp-bench/bench-build.json]
 *   node benchmarks/bench-build.mjs --labels baseline      # 只测基线
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import zlib from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("--")) continue;
  const k = a.slice(2);
  args[k] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
}
const RUNS = Number(args.runs || 3);
const OUT = path.resolve(ROOT, args.out || "benchmarks/results/bench-build.json");
const WORK_DIR = path.resolve(ROOT, args.work || "benchmarks/.work");
const LABELS = args.labels ? String(args.labels).split(",") : ["baseline", "current"];
const KEEP = args.keep !== "false"; // 保留副本（用于检查/复核）

const NODE = process.execPath;
const TSC = path.join(ROOT, "node_modules", "typescript", "bin", "tsc");
const VITE = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
const SRC_MAP = {
  baseline: path.resolve(ROOT, args.baselineSrc || args["baseline-src"] || "benchmarks/snapshot/baseline-src"),
  current: ROOT,
};
const COPY_ENTRIES = ["content", "public", "scripts", "src", "index.html", "package.json", "pnpm-workspace.yaml", "tsconfig.json", "vite.config.ts", "README.md"];
const BUILD_DIR = (label) => path.join(WORK_DIR, `build-${label}-src`);

const round = (v, d = 2) => +Number(v).toFixed(d);
const kb = (bytes) => round(bytes / 1024, 2);
const mb = (bytes) => round(bytes / 1024 / 1024, 3);
const log = (s) => console.log(s);
function stats(values) {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  const med = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  return { n, median: round(med), mean: round(s.reduce((a, b) => a + b, 0) / n), min: round(s[0]), max: round(s[n - 1]), all: s.map((v) => round(v)) };
}

/* ------------------------------------------------------------------ */
/* prepare build copies                                                */
/* ------------------------------------------------------------------ */
/** 手写递归复制：Node v25.6.1 的 fs.cpSync 在本机复制含中文文件名的 content/ 时会原生崩溃（0xC0000409）。 */
function copyTree(src, dest) {
  const st = statSync(src);
  if (st.isDirectory()) {
    mkdirSync(dest, { recursive: true });
    for (const name of readdirSync(src)) copyTree(path.join(src, name), path.join(dest, name));
  } else if (st.isFile()) {
    copyFileSync(src, dest);
  }
}

function prepare(label) {
  const from = SRC_MAP[label];
  const to = BUILD_DIR(label);
  if (!existsSync(from)) {
    const hint = label === "baseline" ? "\n  （基线源码快照缺失；可用 git 重建：git archive HEAD | tar -x -C benchmarks/snapshot/baseline-src）" : "";
    throw new Error(`source not found for ${label}: ${from}${hint}`);
  }
  if (existsSync(to)) rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const entry of COPY_ENTRIES) {
    const s = path.join(from, entry);
    if (!existsSync(s)) continue;
    copyTree(s, path.join(to, entry));
  }
  // node_modules 用 junction 指回工作区（不复制几百 MB）
  const nm = path.join(to, "node_modules");
  if (!existsSync(nm)) symlinkSync(path.join(ROOT, "node_modules"), nm, "junction");
  return to;
}

function runNode(cwd, scriptArgs, timeout = 300000) {
  const t = performance.now();
  const r = spawnSync(NODE, scriptArgs, { cwd, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const ms = performance.now() - t;
  return {
    ms: round(ms, 1),
    exit: r.status,
    signal: r.signal || null,
    error: r.error ? String(r.error.message || r.error) : null,
    outTail: ((r.stdout || "") + (r.stderr || "")).trim().split(/\r?\n/).slice(-6).join("\n"),
  };
}

/* ------------------------------------------------------------------ */
/* dist analysis                                                       */
/* ------------------------------------------------------------------ */
function analyzeDist(distDir) {
  const indexHtml = readFileSync(path.join(distDir, "index.html"), "utf8");
  const direct = new Set();
  for (const m of indexHtml.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)="\.?\/?(assets\/[^"]+\.(?:js|css))"/g)) direct.add(m[1]);
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else files.push({ rel: path.relative(distDir, full).replaceAll("\\", "/"), full, raw: st.size });
    }
  };
  walk(distDir);
  const out = { files: [], js: { raw: 0, gzip: 0 }, css: { raw: 0, gzip: 0 }, other: { raw: 0, gzip: 0 } };
  for (const f of files) {
    const buf = readFileSync(f.full);
    const gz = zlib.gzipSync(buf, { level: 9 });
    const row = { rel: f.rel, raw: f.raw, gzip: gz.length, kb: kb(f.raw), gzipKb: kb(gz.length) };
    let kind = "other";
    if (f.rel.startsWith("assets/") && f.rel.endsWith(".js")) {
      kind = direct.has(f.rel) ? (f.rel.includes("index") ? "entry-js" : "preload-js") : "async-js";
      row.kind = kind;
    } else if (f.rel.endsWith(".css")) {
      kind = "css";
      row.kind = kind;
    }
    row.direct = direct.has(f.rel);
    out.files.push(row);
    out[kind === "entry-js" || kind === "preload-js" || kind === "async-js" ? "js" : kind === "css" ? "css" : "other"].raw += f.raw;
    out[kind === "entry-js" || kind === "preload-js" || kind === "async-js" ? "js" : kind === "css" ? "css" : "other"].gzip += gz.length;
  }
  out.files.sort((a, b) => b.raw - a.raw);
  out.entryJs = out.files.filter((f) => f.kind === "entry-js");
  out.preloadJs = out.files.filter((f) => f.kind === "preload-js");
  out.asyncJs = out.files.filter((f) => f.kind === "async-js");
  out.cssFiles = out.files.filter((f) => f.kind === "css");
  out.criticalJs = { raw: out.entryJs.reduce((n, f) => n + f.raw, 0) + out.preloadJs.reduce((n, f) => n + f.raw, 0), gzip: out.entryJs.reduce((n, f) => n + f.gzip, 0) + out.preloadJs.reduce((n, f) => n + f.gzip, 0) };
  out.criticalTotal = { raw: out.criticalJs.raw + out.cssFiles.reduce((n, f) => n + f.raw, 0), gzip: out.criticalJs.gzip + out.cssFiles.reduce((n, f) => n + f.gzip, 0) };
  out.total = { raw: out.files.reduce((n, f) => n + f.raw, 0), gzip: out.files.reduce((n, f) => n + f.gzip, 0) };
  out.fileCount = out.files.length;
  out.indexHtmlBytes = Buffer.byteLength(indexHtml, "utf8");
  return out;
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */
const result = {
  meta: {
    name: "bench-build",
    startedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    runs: RUNS,
    order: [],
    commands: {
      contentBuild: "node scripts/build-content.mjs",
      checkContent: "node scripts/check-content.mjs",
      tsc: "node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json",
      viteBuild: "node node_modules/vite/bin/vite.js build",
    },
    gzip: "zlib.gzipSync(level=9)",
    sources: { baseline: "benchmarks/snapshot/baseline-src（git HEAD 快照）", current: "工作区源码（复制到 benchmarks/.work/build-current-src 后构建）" },
    note: "每轮清空副本 dist/ 与 src/generated/；baseline/current 交替执行；时间含 Node 进程启动开销（各阶段相同，约几十 ms）。",
  },
  labels: {},
};

const buildDirs = {};
for (const label of LABELS) {
  buildDirs[label] = prepare(label);
  result.labels[label] = { runs: [], phases: {}, dist: null };
  log(`[prepare] ${label}: ${buildDirs[label]}`);
}

for (let run = 0; run < RUNS; run++) {
  for (const label of LABELS) {
    const dir = buildDirs[label];
    result.meta.order.push(`${run + 1}:${label}`);
    // cold: clear dist + generated outputs
    rmSync(path.join(dir, "dist"), { recursive: true, force: true });
    rmSync(path.join(dir, "src", "generated"), { recursive: true, force: true });
    rmSync(path.join(dir, ".vite-temp"), { recursive: true, force: true });
    const phases = {};
    phases.contentBuild = runNode(dir, ["scripts/build-content.mjs"]);
    phases.checkContent = runNode(dir, ["scripts/check-content.mjs"]);
    phases.tsc = runNode(dir, [TSC, "--noEmit", "-p", "tsconfig.json"]);
    phases.viteBuild = runNode(dir, [VITE, "build"]);
    const ok = ["contentBuild", "checkContent", "tsc", "viteBuild"].every((k) => phases[k].exit === 0);
    const totalMs = round(["contentBuild", "checkContent", "tsc", "viteBuild"].reduce((n, k) => n + phases[k].ms, 0), 1);
    const distDir = path.join(dir, "dist");
    let dist = null;
    if (ok && existsSync(distDir)) {
      dist = analyzeDist(distDir);
      result.labels[label].dist = dist;
    }
    const row = { run: run + 1, ok, phases, totalMs, dist: dist ? { entryJs: dist.entryJs.map((f) => [f.rel, f.raw, f.gzip]), asyncJs: dist.asyncJs.map((f) => [f.rel, f.raw, f.gzip]), css: dist.cssFiles.map((f) => [f.rel, f.raw, f.gzip]), totalRaw: dist.total.raw, totalGzip: dist.total.gzip } : null };
    result.labels[label].runs.push(row);
    log(`\n[${label} run ${run + 1}/${RUNS}] ok=${ok} total=${totalMs}ms`);
    log(`  content-build=${phases.contentBuild.ms}ms  check-content=${phases.checkContent.ms}ms  tsc=${phases.tsc.ms}ms  vite-build=${phases.viteBuild.ms}ms`);
    if (!ok) {
      for (const k of ["contentBuild", "checkContent", "tsc", "viteBuild"]) {
        if (phases[k].exit !== 0) log(`  !! ${k} exit=${phases[k].exit} ${phases[k].error || ""}\n${phases[k].outTail}`);
      }
    }
    if (dist) {
      log(`  dist: entryJs=${dist.entryJs.map((f) => `${f.rel} ${f.raw}B gz ${f.gzipKb}KB`).join(", ") || "—"}`);
      log(`        asyncJs=${dist.asyncJs.map((f) => `${f.rel} ${f.raw}B gz ${f.gzipKb}KB`).join(", ") || "—"}`);
      log(`        css=${dist.cssFiles.map((f) => `${f.rel} ${f.raw}B gz ${f.gzipKb}KB`).join(", ") || "—"}`);
      log(`        total raw=${dist.total.raw}B gzip=${dist.total.gzip}B | criticalJs raw=${dist.criticalJs.raw}B gzip=${dist.criticalJs.gzip}B`);
    }
  }
}

for (const label of LABELS) {
  const L = result.labels[label];
  if (!L.runs.length) continue;
  for (const k of ["contentBuild", "checkContent", "tsc", "viteBuild"]) L.phases[k] = stats(L.runs.map((r) => r.phases[k].ms));
  L.totalMs = stats(L.runs.map((r) => r.totalMs));
}

log("\n==================== BUILD SUMMARY ====================");
const pad = (s, n) => String(s).padEnd(n);
log(pad("phase (median ms)", 22) + LABELS.map((l) => pad(l, 12)).join(""));
for (const k of ["contentBuild", "checkContent", "tsc", "viteBuild", "totalMs"]) {
  const key = k === "totalMs" ? "totalMs" : null;
  log(pad(k, 22) + LABELS.map((l) => pad(key ? (result.labels[l].totalMs?.median ?? "—") : (result.labels[l].phases[k]?.median ?? "—"), 12)).join(""));
}
for (const label of LABELS) {
  const d = result.labels[label].dist;
  if (!d) continue;
  log(`\n[dist ${label}] files=${d.fileCount} total raw=${d.total.raw}B (${mb(d.total.raw)}MB) gzip=${d.total.gzip}B (${kb(d.total.gzip)}KB)`);
  for (const f of d.files) log(`  ${pad(f.kind || "other", 10)} ${pad(f.rel, 44)} raw=${pad(f.raw, 9)} gzip=${pad(f.gzip, 9)} (${f.gzipKb}KB)`);
  log(`  criticalJs raw=${d.criticalJs.raw}B gzip=${d.criticalJs.gzip}B | criticalJs+css raw=${d.criticalTotal.raw}B gzip=${d.criticalTotal.gzip}B`);
}
result.meta.finishedAt = new Date().toISOString();
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 2), "utf8");
log(`\n[bench-build] done -> ${OUT}`);

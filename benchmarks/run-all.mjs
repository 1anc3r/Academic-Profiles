#!/usr/bin/env node
/**
 * benchmarks/run-all.mjs — 一条命令复跑全部基准（微基准 → 构建 → 端到端 → 冒烟 → 空闲预取观测 → 对比表）
 *
 * 前提：
 *   - 工作区根目录有 node_modules（pnpm install 已执行）与系统 Chrome；
 *   - 待测的最终构建在 dist/（先 `npm run build`；run-all 不会重建/覆盖 dist）；
 *   - 基线快照已随仓库提供：
 *       benchmarks/snapshot/baseline-src/   git HEAD 源码快照（旧数据层；微基准与构建对照用）
 *       benchmarks/snapshot/baseline-dist/  基线构建产物（端到端对照用）
 *     若快照缺失，可用 git 重建 baseline-src：git archive HEAD | tar -x -C benchmarks/snapshot/baseline-src
 *     然后构建 baseline-dist：把 baseline-src 复制到临时目录、junction node_modules 后 `node node_modules/vite/bin/vite.js build`
 *     （或直接运行本脚本 --with-baseline，若 baseline-dist 已有）。
 *
 * 用法（在项目根目录）：
 *   node benchmarks/run-all.mjs                 # 默认步骤：micro, build, e2e, smoke, idle, summarize（约 9–11 分钟）
 *   node benchmarks/run-all.mjs --skip build    # 跳过构建计时（约省 2 分钟）
 *   node benchmarks/run-all.mjs --steps smoke   # 只跑某一个步骤
 *   node benchmarks/run-all.mjs --with-baseline # 另用基线快照重跑一遍基线端到端（约 +4 分钟），覆盖 results/bench-e2e-baseline.json
 *
 * 参数：
 *   --dist <dir>         最终构建目录（默认 dist）
 *   --results <dir>      结果输出目录（默认 benchmarks/results）
 *   --work <dir>         临时工作目录（默认 benchmarks/.work；结束时删除，--keep 保留）
 *   --steps <list>       micro,build,e2e,smoke,idle,summarize（默认全部；summarize 依赖 e2e 的 baseline+final JSON）
 *   --skip <list>        要跳过的步骤
 *   --runs <n>           端到端冷启动每路由轮数（默认 7）
 *   --inter-runs <n>     端到端交互轮数（默认 5，与基线一致）
 *   --micro-runs <n>     微基准轮数（默认 9）
 *   --build-runs <n>     构建计时轮数（默认 3；baseline/current 交替）
 *   --port/--cdp-port    端到端静态服务/CDP 端口（默认 4173 / 9333）
 *   --smoke-port/--smoke-cdp-port  冒烟端口（默认 4180 / 9340）
 *   --with-baseline      先用 benchmarks/snapshot/baseline-dist 重跑基线端到端
 *   --keep               保留 benchmarks/.work（构建副本、Chrome profile、micro bundle）
 *   --only-final         相当于 --skip 里去掉 micro/build/smoke，仅 e2e+summarize（内部用）
 *
 * 输出（benchmarks/results/）：
 *   bench-micro.json     微基准（baseline 快照 vs 当前源码，同进程对照；含 coldLoad / 布局偏差 / 口径核对）
 *   bench-build.json     构建分阶段耗时 + 产物分析（baseline vs current，各 N 轮交替）
 *   bench-e2e-final.json 最终端到端（7 runs + 5 交互轮）
 *   bench-e2e-baseline.json 基线端到端（已随仓库提供；--with-baseline 时重跑覆盖）
 *   smoke.json           功能回归冒烟结果
 *   bench-idle.json      首页/关于页空闲预取观测（首屏 JS vs 稳定后累计 JS 的时间轴，baseline vs final）
 *   tables.md            由 summarize.mjs 生成的 baseline vs final 对比表
 *   run-all.json         本次运行的环境、步骤耗时、退出码
 *
 * 退出码：0 = 所有步骤成功（smoke 全部通过）；1 = 有步骤失败（失败详情见输出）。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const NODE = process.execPath;

/* ------------------------------ args ------------------------------ */
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("--")) continue;
  const k = a.slice(2);
  const camel = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) {
    args[k] = true;
    args[camel] = true;
  } else {
    args[k] = argv[++i];
    args[camel] = args[k];
  }
}
const DIST = path.resolve(ROOT, args.dist || "dist");
const RESULTS = path.resolve(ROOT, args.results || "benchmarks/results");
const WORK = path.resolve(ROOT, args.work || "benchmarks/.work");
const SNAP_DIST = path.join(HERE, "snapshot", "baseline-dist");
const SNAP_SRC = path.join(HERE, "snapshot", "baseline-src");
const RUNS = String(args.runs || 7);
const INTER_RUNS = String(args["inter-runs"] || args.interRuns || 5);
const MICRO_RUNS = String(args["micro-runs"] || args.microRuns || 9);
const BUILD_RUNS = String(args["build-runs"] || args.buildRuns || 3);
const PORT = String(args.port || 4173);
const CDP_PORT = String(args["cdp-port"] || args.cdpPort || 9333);
const SMOKE_PORT = String(args["smoke-port"] || args.smokePort || 4180);
const SMOKE_CDP_PORT = String(args["smoke-cdp-port"] || args.smokeCdpPort || 9340);
const KEEP = Boolean(args.keep);
const WITH_BASELINE = Boolean(args.withBaseline);
const ALL_STEPS = ["micro", "build", "e2e", "smoke", "idle", "summarize"];
let steps = args.steps ? String(args.steps).split(",").map((s) => s.trim()).filter(Boolean) : ALL_STEPS.slice();
if (args.onlyFinal || args["only-final"]) steps = ["e2e", "summarize"];
if (args.skip) {
  const skip = new Set(String(args.skip).split(",").map((s) => s.trim()));
  steps = steps.filter((s) => !skip.has(s));
}
for (const s of steps) {
  if (!ALL_STEPS.includes(s)) {
    console.error(`[run-all] 未知步骤：${s}（可选：${ALL_STEPS.join(", ")}）`);
    process.exit(2);
  }
}

/* ------------------------------ helpers ------------------------------ */
const t0all = Date.now();
const pad = (s, n) => String(s).padEnd(n);
function fmtMs(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}
function log(s = "") {
  console.log(s);
}
function banner(title) {
  log(`\n${"=".repeat(72)}\n== ${title}\n${"=".repeat(72)}`);
}
const runLog = { startedAt: new Date().toISOString(), node: process.version, platform: `${process.platform} ${process.arch}`, cpus: os.cpus()?.[0]?.model || "?", cores: os.cpus()?.length || 0, dist: DIST, results: RESULTS, steps: [], withBaseline: WITH_BASELINE, args: { runs: RUNS, interRuns: INTER_RUNS, microRuns: MICRO_RUNS, buildRuns: BUILD_RUNS } };

/** 运行一个子步骤：直接继承 stdio（实时看到子进程输出），返回 {exit, ms} */
function run(name, script, scriptArgs, { timeoutMs = 30 * 60 * 1000, optional = false } = {}) {
  const started = Date.now();
  log(`\n[run-all] ▶ ${name}: node benchmarks/${script} ${scriptArgs.join(" ")}`);
  const r = spawnSync(NODE, [path.join(HERE, script), ...scriptArgs], { cwd: ROOT, stdio: "inherit", timeout: timeoutMs, windowsHide: true });
  const ms = Date.now() - started;
  const exit = r.status === null ? (r.error ? 1 : 1) : r.status;
  const ok = exit === 0;
  log(`[run-all] ${ok ? "✔" : "✘"} ${name}: exit=${exit}，用时 ${fmtMs(ms)}${r.error ? `（${r.error.message}）` : ""}`);
  runLog.steps.push({ name, script, args: scriptArgs, exit, ok, ms, optional });
  return { ok, exit, ms, optional };
}
function requireFile(p, hint) {
  if (!existsSync(p)) {
    console.error(`[run-all] 缺少 ${path.relative(ROOT, p)}${hint ? ` — ${hint}` : ""}`);
    process.exit(2);
  }
}

/* ------------------------------ preflight ------------------------------ */
log(`[run-all] 工作区：${ROOT}`);
log(`[run-all] 待测构建：${DIST}`);
log(`[run-all] 结果目录：${RESULTS}`);
log(`[run-all] 临时目录：${WORK}${KEEP ? "（--keep 保留）" : "（结束删除）"}`);
log(`[run-all] 步骤：${steps.join(" → ")}${WITH_BASELINE ? "（含 --with-baseline 重跑基线 e2e）" : ""}`);

const wants = (s) => steps.includes(s);
if (wants("e2e") || wants("smoke")) {
  requireFile(path.join(DIST, "index.html"), "先构建最终产物（npm run build），或用 --dist 指向已有构建");
}
if (wants("micro") || wants("build")) requireFile(path.join(SNAP_SRC, "src", "data.tsx"), "基线源码快照缺失（git archive HEAD 重建，见文件头注释）");
if (wants("e2e") || wants("summarize")) requireFile(path.join(SNAP_DIST, "index.html"), "基线构建快照缺失（benchmarks/snapshot/baseline-dist）");
mkdirSync(RESULTS, { recursive: true });
mkdirSync(WORK, { recursive: true });

const RESULTS_DIR = RESULTS; // alias
const stepOut = {
  micro: path.join(RESULTS_DIR, "bench-micro.json"),
  build: path.join(RESULTS_DIR, "bench-build.json"),
  e2eFinal: path.join(RESULTS_DIR, "bench-e2e-final.json"),
  e2eBaseline: path.join(RESULTS_DIR, "bench-e2e-baseline.json"),
  smoke: path.join(RESULTS_DIR, "smoke.json"),
  idle: path.join(RESULTS_DIR, "bench-idle.json"),
  tables: path.join(RESULTS_DIR, "tables.md"),
};

const failures = [];
let aborted = false;

/* ------------------------------ 1. micro ------------------------------ */
if (wants("micro") && !aborted) {
  banner("① 数据层微基准（bench-micro.mjs）：baseline 快照 vs 当前源码，同一 Node 进程对照");
  const r = run("micro", "bench-micro.mjs", ["--runs", MICRO_RUNS, "--out", stepOut.micro, "--work", WORK]);
  if (!r.ok) failures.push("micro");
}

/* ------------------------------ 2. build ------------------------------ */
if (wants("build") && !aborted) {
  banner("② 构建耗时与产物体积（bench-build.mjs）：baseline 快照 vs 当前源码，交替各 N 轮（不改动工作区 dist）");
  const r = run("build", "bench-build.mjs", ["--runs", BUILD_RUNS, "--labels", "baseline,current", "--out", stepOut.build, "--work", WORK]);
  if (!r.ok) failures.push("build");
}

/* ------------------------------ 3. e2e ------------------------------ */
if (wants("e2e") && !aborted) {
  banner("③ 端到端浏览器基准（bench-e2e.mjs）：冷启动 7 路由 / SPA / 搜索 / 关系网 / 时间轴 / 人物 / 对照 / 内存");
  if (WITH_BASELINE) {
    log("\n[run-all] --with-baseline：先用快照重跑基线端到端（约 4 分钟）…");
    const rb = run("e2e-baseline", "bench-e2e.mjs", ["--dist", SNAP_DIST, "--out", stepOut.e2eBaseline, "--label", "baseline", "--runs", RUNS, "--inter-runs", INTER_RUNS, "--port", PORT, "--cdp-port", CDP_PORT, "--work", WORK]);
    if (!rb.ok) failures.push("e2e-baseline");
  } else {
    log("[run-all] 复用 benchmarks/results/bench-e2e-baseline.json 作为基线对照（如需重跑基线：加 --with-baseline）");
  }
  const r = run("e2e-final", "bench-e2e.mjs", ["--dist", DIST, "--out", stepOut.e2eFinal, "--label", "final", "--runs", RUNS, "--inter-runs", INTER_RUNS, "--port", PORT, "--cdp-port", CDP_PORT, "--work", WORK]);
  if (!r.ok) failures.push("e2e");
}

/* ------------------------------ 4. smoke ------------------------------ */
if (wants("smoke") && !aborted) {
  banner("④ 功能回归冒烟（smoke.mjs）：数据口径 / 7 路由渲染 / 搜索 / 关系网 / 时间轴 / 人物页 / 对比页 / SPA");
  const r = run("smoke", "smoke.mjs", ["--dist", DIST, "--out", stepOut.smoke, "--port", SMOKE_PORT, "--cdp-port", SMOKE_CDP_PORT, "--chrome-dir", path.join(WORK, `chrome-smoke-${SMOKE_CDP_PORT}`), "--data", path.join(ROOT, "src", "generated")]);
  if (!r.ok) failures.push("smoke");
}

/* ------------------------------ 5. idle ------------------------------ */
if (wants("idle") && !aborted) {
  banner("⑤ 首页/关于页空闲预取观测（bench-idle.mjs）：首屏关键 JS vs 稳定后累计 JS 的时间轴（约 70 秒）");
  const r = run("idle", "bench-idle.mjs", ["--dist", DIST, "--baseline-dist", SNAP_DIST, "--out", stepOut.idle, "--runs", "3", "--seconds", "7", "--port", "4175", "--cdp-port", "9335", "--work", WORK], { timeoutMs: 8 * 60 * 1000 });
  if (!r.ok) failures.push("idle");
}

/* ------------------------------ 6. summarize ------------------------------ */
if (wants("summarize") && !aborted) {
  banner("⑥ 生成对照表（summarize.mjs）：bench-e2e-baseline.json vs bench-e2e-final.json (+ bench-micro.json)");
  if (!existsSync(stepOut.e2eBaseline) || !existsSync(stepOut.e2eFinal)) {
    log(`[run-all] 跳过 summarize：缺少 ${!existsSync(stepOut.e2eBaseline) ? "bench-e2e-baseline.json" : "bench-e2e-final.json"}`);
    failures.push("summarize");
  } else {
    const sumArgs = ["--baseline", stepOut.e2eBaseline, "--final", stepOut.e2eFinal, "--out", stepOut.tables];
    if (existsSync(stepOut.micro)) sumArgs.push("--micro", stepOut.micro);
    const r = run("summarize", "summarize.mjs", sumArgs);
    if (!r.ok) failures.push("summarize");
  }
}

/* ------------------------------ cleanup ------------------------------ */
if (!KEEP) {
  try {
    rmSync(WORK, { recursive: true, force: true });
    log(`\n[run-all] 已清理临时目录 ${path.relative(ROOT, WORK)}`);
  } catch (e) {
    log(`\n[run-all] 清理临时目录失败（可手动删除 ${path.relative(ROOT, WORK)}）：${e.message}`);
  }
}

const totalMs = Date.now() - t0all;
runLog.finishedAt = new Date().toISOString();
runLog.totalMs = totalMs;
runLog.failures = failures;
runLog.ok = failures.length === 0;
try {
  writeFileSync(path.join(RESULTS, "run-all.json"), JSON.stringify(runLog, null, 2), "utf8");
} catch {}

banner(`run-all 完成：${failures.length ? `有 ${failures.length} 项失败（${failures.join(", ")}）` : "全部成功"}，总用时 ${fmtMs(totalMs)}`);
for (const s of runLog.steps) log(`  ${s.ok ? "✔" : "✘"} ${pad(s.name, 13)} exit=${s.exit}  ${fmtMs(s.ms)}`);
log(`\n结果文件（${path.relative(ROOT, RESULTS)}/）：`);
for (const [k, p] of Object.entries(stepOut)) {
  if (existsSync(p)) log(`  ${pad(k, 13)} ${path.relative(ROOT, p)}  (${(statSync(p).size / 1024).toFixed(1)} KB)`);
}
log(`\n对照表与结论说明：benchmarks/RESULTS.md（方法/历史基线：benchmarks/BASELINE.md）`);
process.exitCode = failures.length ? 1 : 0;

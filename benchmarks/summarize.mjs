#!/usr/bin/env node
/**
 * benchmarks/summarize.mjs — 从 bench-e2e 的 JSON 生成对比表（Markdown）
 *
 * 用法：
 *   node benchmarks/summarize.mjs --baseline .tmp-bench/bench-baseline.json
 *   node benchmarks/summarize.mjs --baseline .tmp-bench/bench-baseline.json --final .tmp-bench/bench-final.json --out .tmp-bench/tables.md
 *   node benchmarks/summarize.mjs --baseline ... --final ... --micro .tmp-bench/bench-micro.json
 *
 * 只读 JSON，不再跑浏览器；中位数为主（e2e 每项 n 见 JSON），倍数 = baseline / final。
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
const A = args.baseline ? JSON.parse(readFileSync(path.resolve(ROOT, args.baseline), "utf8")) : null;
const B = args.final ? JSON.parse(readFileSync(path.resolve(ROOT, args.final), "utf8")) : null;
const MICRO = args.micro ? JSON.parse(readFileSync(path.resolve(ROOT, args.micro), "utf8")) : null;
if (!A) {
  console.error("need --baseline <bench-baseline.json>");
  process.exit(1);
}
const OUT = args.out ? path.resolve(ROOT, args.out) : null;
const lines = [];
const P = (...a) => lines.push(...a.map(String));

/* ------------------------------- helpers ------------------------------- */
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
function median(values) {
  const s = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}
const r1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);
const r0 = (v) => (v === null || v === undefined ? null : Math.round(v));
/** format a number for a cell; `kind`: ms | int | x1 (one decimal) | kb */
function f(v, kind = "ms") {
  if (v === null || v === undefined || v === "" || Number.isNaN(v)) return "—";
  if (typeof v === "string") return v;
  if (kind === "int") return String(Math.round(v));
  if (kind === "x") return `${r2(v)}×`;
  if (kind === "kb") return `${r1(v / 1024)} KB`;
  if (kind === "mb") return `${r2(v)} MB`;
  return `${r1(v)}`;
}
/** cell: base → final (×) ; `pct` adds ±% (positive = final faster) */
function cmp(base, fin, kind = "ms", { factor = true } = {}) {
  const b = num(base);
  const c = num(fin);
  if (b === null && c === null) return "—";
  if (c === null) return f(b, kind);
  if (b === null) return f(c, kind);
  let s = `${f(b, kind)} → ${f(c, kind)}`;
  if (factor && b > 0) {
    const x = b / c;
    const xf = x >= 100 ? `${r0(x)}×` : x >= 10 ? `${r1(x)}×` : `${r2(x)}×`;
    const pct = Math.round((b / c - 1) * 100);
    s += ` (**${xf}**, ${pct >= 0 ? "+" : ""}${pct}%)`;
  }
  return s;
}
function mdTable(headers, rows) {
  P(`| ${headers.join(" | ")} |`);
  P(`| ${headers.map(() => "---").join(" | ")} |`);
  for (const row of rows) P(`| ${row.join(" | ")} |`);
  P("");
}
function medOf(arr, pick) {
  if (!Array.isArray(arr)) return null;
  return r1(median(arr.map(pick).filter((v) => typeof v === "number")));
}
function sumOf(arr, pick) {
  if (!Array.isArray(arr)) return null;
  return r1(arr.reduce((n, x) => n + (Number(pick(x)) || 0), 0));
}
const has = (o, k) => o && typeof o === "object" && k in o;
const get = (o, pathStr) => pathStr.split(".").reduce((a, k) => (a === null || a === undefined ? undefined : a[k]), o);
const AorB = (a, b) => (a === undefined || a === null ? b : a);

/* ====================================================================== */
/* 1. cold routes                                                          */
/* ====================================================================== */
const coldRoutes = ["home", "timeline", "relations", "compare", "person", "person-hit", "about"];
P("## 1. 冷启动路由（新开标签页 / 独立浏览器上下文，`#/...` 直达，localStorage 清空）");
P("");
P("> 指标均为 `runs` 次样本的中位数；`readyAt` = 路由主选择器出现后 2 次 rAF 的 `performance.now()`（相对 navigationStart），即用户看到内容的时间。`FCP` 来自 PerformancePaintTiming。`jsEarly` = 内容就绪瞬间已加载的 JS encodedBodySize 之和；`jsStable` = 再等 650ms 后的累计 JS（含空闲预取 chunk）。单位 ms，除 JS 为字节。");
P("");
{
  const headers = ["路由", "n", "readyAt (baseline → final)", "readyAt p95", "FCP", "load", "长任务个数", "长任务总时长", "首屏 JS jsEarly", "稳定后累计 JS jsStable"];
  const rows = [];
  for (const r of coldRoutes) {
    const ra = A.routes.summary[r];
    if (!ra) continue;
    const rb = B?.routes?.summary?.[r];
    const pk = (s, k) => (s && s[k] ? s[k].median : null);
    const pk95 = (s, k) => (s && s[k] ? s[k].p95 : null);
    rows.push([
      `\`${r}\``,
      AorB(ra.readyAt?.n, rb?.readyAt?.n),
      cmp(pk(ra, "readyAt"), pk(rb, "readyAt")),
      cmp(pk95(ra, "readyAt"), pk95(rb, "readyAt")),
      cmp(pk(ra, "fcp"), pk(rb, "fcp")),
      cmp(pk(ra, "load"), pk(rb, "load")),
      cmp(pk(ra, "longtaskCount"), pk(rb, "longtaskCount"), "int"),
      cmp(pk(ra, "longtaskSum"), pk(rb, "longtaskSum")),
      cmp(pk(ra, "jsEarlyEncoded"), pk(rb, "jsEarlyEncoded"), "kb"),
      cmp(pk(ra, "jsEncoded"), pk(rb, "jsEncoded"), "kb"),
    ]);
  }
  mdTable(headers, rows);
  // warm home
  const wa = A.routes.warmHome?.summary;
  const wb = B?.routes?.warmHome?.summary;
  if (wa) {
    P("**warm home**（同标签页 `#/about` 之后回 `#/`，JS 已缓存/已解析）：");
    P("");
    mdTable(["指标", "baseline", "final"], [
      ["readyAt", cmp(wa.readyAt?.median, wb?.readyAt?.median)],
      ["load", cmp(wa.load?.median, wb?.load?.median)],
    ]);
  }
  // raw readyAt samples
  P("**readyAt 原始样本（ms）**：");
  P("");
  for (const r of coldRoutes) {
    const sa = (A.routes.samples[r] || []).map((s) => r1(s.readyAt));
    const sb = (B?.routes?.samples?.[r] || []).map((s) => r1(s.readyAt));
    P(`- \`${r}\` baseline: ${sa.join(", ")}${sb.length ? `\n- \`${r}\` final: ${sb.join(", ")}` : ""}`);
  }
  P("");
  // resource breakdown if present
  if (B?.routes?.samples?.home?.[0]?.res) {
    P("**首页资源瀑布（最后一次样本，`res`）**：");
    P("");
    const rows = [];
    for (const s of B.routes.samples.home) {
      for (const x of s.res || []) rows.push([`final home`, `\`${x.name}\``, f(x.encodedBodySize, "kb"), f(x.start), f(x.end), f(x.duration)]);
    }
    for (const s of (A.routes.samples.home || []).slice(-1)) {
      for (const x of s.res || []) rows.push([`baseline home`, `\`${x.name}\``, f(x.encodedBodySize, "kb"), f(x.start), f(x.end), f(x.duration)]);
    }
    mdTable(["样本", "资源", "encoded", "start (ms)", "end (ms)", "duration"], rows);
  }
}

/* ====================================================================== */
/* 2. SPA navigation                                                       */
/* ====================================================================== */
P("## 2. SPA 导航（已加载首页后点击顶栏链接；`toDom` = hash 变更到目标路由主节点出现，`toFrame` = 再等 1 次 rAF）");
P("");
{
  const hashes = ["#/", "#/timeline", "#/relations", "#/compare", "#/about"];
  const rows = [];
  for (const h of hashes) {
    const a = A.spa.byHash[h];
    const b = B?.spa?.byHash?.[h];
    if (!a && !b) continue;
    rows.push([
      `\`${h}\``,
      AorB(a?.n ?? "—", b?.n ?? "—"),
      cmp(a?.toDom?.median, b?.toDom?.median),
      cmp(a?.toFrame?.median, b?.toFrame?.median),
      cmp(a?.longtaskCount, b?.longtaskCount, "int"),
      cmp(a?.longtaskSum, b?.longtaskSum),
    ]);
  }
  mdTable(["路由", "n", "toDom", "toFrame", "长任务个数（合计）", "长任务总时长（合计）"], rows);
  if (B?.spa?.byHash) {
    P("**基线 ↔ 最终 SPA 导航中，跨路由时新增的异步 chunk**：final 中从 home 首次进入需 details+search 的路由时，`toDom` 可能包含 chunk 加载+解析等待；若目标 chunk 已被意图预取/兜底预取则接近纯渲染。详见正文归因。");
    P("");
  }
}

/* ====================================================================== */
/* 3. search overlay                                                       */
/* ====================================================================== */
P("## 3. 搜索（首页顶部搜索按钮 `/` 或点击；`handler` = 点击事件处理函数同步耗时，`afterFrame` = 处理完后到下一帧绘制）");
P("");
{
  const oa = A.search.openClose;
  const ob = B?.search?.openClose;
  const rows = [
    ["打开弹层 handler", cmp(medOf(oa, (x) => x.open.handler), medOf(ob, (x) => x.open.handler))],
    ["打开弹层 afterFrame", cmp(medOf(oa, (x) => x.open.afterFrame), medOf(ob, (x) => x.open.afterFrame))],
    ["关闭（Esc）handler", cmp(medOf(oa, (x) => x.close.handler), medOf(ob, (x) => x.close.handler))],
    ["关闭（Esc）afterFrame", cmp(medOf(oa, (x) => x.close.afterFrame), medOf(ob, (x) => x.close.afterFrame))],
  ];
  mdTable(["搜索弹层（n=5）", "baseline → final"], rows);
  if (ob) P("> final 中首次悬停/点击搜索按钮可能触发 `search.json`(491KB) chunk 的按需加载；`open#1` 与 `open#2+` 的差异见原始样本与正文。\n");

  // queries
  const qa = Object.fromEntries(A.search.queries.map((q) => [q.query, q]));
  const qb = Object.fromEntries((B?.search?.queries || []).map((q) => [q.query, q]));
  const qs = Object.keys(qa);
  const rows2 = [];
  for (const q of qs) {
    const a = qa[q];
    const b = qb[q];
    rows2.push([`\`${q || "(空)"}\``, `${a.groups} 组 / ${a.rows} 行`, b ? `${b.groups} 组 / ${b.rows} 行` : "—", cmp(a.handler, b?.handler), cmp(a.afterFrame, b?.afterFrame), a.empty === b?.empty && a.groups === b?.groups && a.rows === b?.rows ? "一致" : "—"]);
  }
  mdTable(["查询（单次插入）", "baseline 结果", "final 结果", "handler", "afterFrame", "结果一致性"], rows2);

  // typing
  const ta = A.search.typing || [];
  const tb = B?.search?.typing || [];
  const rows3 = [];
  for (let i = 0; i < ta.length; i++) {
    const wa = ta[i];
    const wb = tb[i];
    for (let k = 0; k < wa.steps.length; k++) {
      const sa = wa.steps[k];
      const sb = wb?.steps?.[k];
      rows3.push([`${wa.word} → 第 ${k + 1} 键 \`${sa.ch}\``, `${sa.rows} 行`, sb ? `${sb.rows} 行` : "—", cmp(sa.handler, sb?.handler), cmp(sa.afterFrame, sb?.afterFrame)]);
    }
  }
  mdTable(["逐字输入", "baseline 结果", "final 结果", "handler", "afterFrame"], rows3);
  if (A.search.shortcuts || B?.search?.shortcuts) {
    P("**快捷键 `/`**：" + (A.search.shortcuts || []).map((s) => `baseline handler=${s.arm?.handler ?? s.handler}ms afterFrame=${s.arm?.afterFrame ?? s.afterFrame}ms`).join("；") + (B?.search?.shortcuts ? "；final " + B.search.shortcuts.map((s) => `handler=${s.arm?.handler ?? s.handler}ms afterFrame=${s.arm?.afterFrame ?? s.afterFrame}ms opened=${s.opened}`).join("；") : ""));
    P("");
  }
  if (A.search.clearBackspace || B?.search?.clearBackspace) {
    P("**Backspace 清空**：baseline " + JSON.stringify(A.search.clearBackspace || null) + "；final " + JSON.stringify(B?.search?.clearBackspace || null));
    P("");
  }
}

/* ====================================================================== */
/* 4. Relations / ForceGraph                                               */
/* ====================================================================== */
P("## 4. Relations 关系网（100 人 / 409 组唯一关系；选中西蒙进入 ego：34 人 / 113 条合并后边）");
P("");
{
  const a = A.relations;
  const b = B?.relations;
  if (a?.initial || b?.initial) {
    P("**初始**：" + ["home", "initial"].slice(0, 0).join("") + `baseline \`nodes=${a.initial.nodes} edges=${a.initial.edges} count="${a.initial.count}"\`；final \`nodes=${b?.initial?.nodes ?? "—"} edges=${b?.initial?.edges ?? "—"} count="${b?.initial?.count ?? "—"}"\``);
    P("");
  }
  // select phases
  const phases = ["select", "select-other", "deselect-button"];
  const rows = [];
  for (const ph of phases) {
    const sa = (a?.select || []).filter((x) => x.phase === ph);
    const sb = (b?.select || []).filter((x) => x.phase === ph);
    if (!sa.length) continue;
    rows.push([
      ph === "select" ? "点选西蒙（100→34 节点）" : ph === "select-other" ? "改选其他 ego（34→9 节点）" : "取消选中（34→100 节点）",
      cmp(medOf(sa, (x) => x.handler), medOf(sb, (x) => x.handler)),
      cmp(medOf(sa, (x) => x.afterTask), medOf(sb, (x) => x.afterTask)),
      cmp(medOf(sa, (x) => x.afterFrame), medOf(sb, (x) => x.afterFrame)),
      sa.map((x) => `${x.longtaskCount ?? 0}/${r1(x.longtaskSum ?? 0)}ms`).join("、") + (sb ? ` → ` + sb.map((x) => `${x.longtaskCount ?? 0}/${r1(x.longtaskSum ?? 0)}ms`).join("、") : ""),
    ]);
  }
  mdTable(["关系网 · 选中", "handler（同步 JS）", "afterTask", "afterFrame（可见）", "本轮长任务（各样本 个数/时长）"], rows);

  // type toggles
  const tt = (a?.typeToggle || []).map((x, i) => ({ i, x, y: b?.typeToggle?.[i] }));
  const rowsT = [];
  for (const { i, x, y } of tt) {
    rowsT.push([`${i + 1}. \`${x.chip}\``, `edges ${x.edges}`, y ? `edges ${y.edges}` : "—", cmp(x.handler, y?.handler), cmp(x.afterTask, y?.afterTask), cmp(x.afterFrame, y?.afterFrame), `${x.longtaskCount ?? 0}/${r1(x.longtaskSum ?? 0)}ms`, y ? `${y.longtaskCount ?? 0}/${r1(y.longtaskSum ?? 0)}ms` : "—"]);
  }
  mdTable(["关系网 · 类型筛选（渊源/竞争/全部）", "baseline 图", "final 图", "handler", "afterTask", "afterFrame", "baseline 长任务", "final 长任务"], rowsT);

  // group toggle
  const rowsG = [];
  for (const ph of ["on", "off"]) {
    const sa = (a?.groupToggle || []).filter((x) => x.phase === ph);
    const sb = (b?.groupToggle || []).filter((x) => x.phase === ph);
    if (!sa.length) continue;
    rowsG.push([ph === "on" ? "流派筛选：行为科学公共行政学（100→8 人）" : "流派筛选：全部（8→100 人，保持竞争筛选）", cmp(medOf(sa, (x) => x.handler), medOf(sb, (x) => x.handler)), cmp(medOf(sa, (x) => x.afterTask), medOf(sb, (x) => x.afterTask)), cmp(medOf(sa, (x) => x.afterFrame), medOf(sb, (x) => x.afterFrame)), `${sa[0].nodes} 人/${sa[0].edges} 边`]);
  }
  mdTable(["关系网 · 流派筛选", "handler", "afterTask", "afterFrame", "图规模"], rowsG);

  // search in relations
  const rowsS = [];
  for (const ph of ["type", "clear"]) {
    const sa = (a?.search || []).filter((x) => x.phase === ph);
    const sb = (b?.search || []).filter((x) => x.phase === ph);
    if (!sa.length) continue;
    rowsS.push([ph === "type" ? "搜索「西蒙」（聚焦已有选中 ego）" : "清空搜索（恢复 ego）", `${sa[0].count} / ${sa[0].nodes} 人 / ${sa[0].edges} 边`, `${sb?.[0]?.count ?? "—"} / ${sb?.[0]?.nodes ?? "—"} 人 / ${sb?.[0]?.edges ?? "—"} 边`, cmp(medOf(sa, (x) => x.handler), medOf(sb, (x) => x.handler)), cmp(medOf(sa, (x) => x.afterTask), medOf(sb, (x) => x.afterTask)), cmp(medOf(sa, (x) => x.afterFrame), medOf(sb, (x) => x.afterFrame))]);
  }
  mdTable(["关系网 · 搜索框", "baseline 结果", "final 结果", "handler", "afterTask", "afterFrame"], rowsS);

  // gestures
  const rowsD = [];
  const gestures = [
    ["dragPan", "拖拽平移"],
    ["wheelZoom", "滚轮缩放"],
  ];
  for (const [key, label] of gestures) {
    const sa = a?.[key] || [];
    const sb = b?.[key] || [];
    const stat = (arr) => {
      if (!arr.length) return "—";
      return `frames ${arr.map((x) => x.frames).join("/")}；maxGap ${arr.map((x) => r1(x.maxGap)).join("/")}ms；dropped>50ms ${arr.map((x) => x.dropped50).join("/")}；长任务 ${arr.map((x) => `${x.longtaskCount ?? 0}/${r1(x.longtaskSum ?? 0)}ms`).join("、")}`;
    };
    rowsD.push([label, stat(sa), stat(sb)]);
  }
  mdTable(["关系网 · 连续手势（每项 2 次）", "baseline", "final"], rowsD);
  {
    const ra = a?.reset?.[0];
    const rb = b?.reset?.[0];
    if (ra || rb) {
      P(`**复位**：baseline handler=${ra?.handler}ms afterFrame=${ra?.afterFrame}ms transform=\`${ra?.transform}\`；final handler=${rb?.handler ?? "—"}ms afterFrame=${rb?.afterFrame ?? "—"}ms`);
      P("");
    }
  }
  // raw select values
  if (b) {
    P("**关系网选中 afterFrame 原始样本（ms）**：");
    P("");
    for (const ph of phases) {
      P(`- \`${ph}\` baseline: ${(a?.select || []).filter((x) => x.phase === ph).map((x) => r1(x.afterFrame)).join(", ")}\n- \`${ph}\` final: ${(b?.select || []).filter((x) => x.phase === ph).map((x) => r1(x.afterFrame)).join(", ")}`);
    }
    P("");
  }
}

/* ====================================================================== */
/* 5. Timeline                                                             */
/* ====================================================================== */
P("## 5. Timeline 时间轴（拖动/缩放滚动窗、刷选、行选中、搜索）");
P("");
{
  const a = A.timeline;
  const b = B?.timeline;
  // zoom buttons
  const rowsZ = [];
  for (const btn of ["zoom-in", "zoom-out", "reset"]) {
    const sa = (a?.zoomButtons || []).filter((x) => x.btn === btn);
    const sb = (b?.zoomButtons || []).filter((x) => x.btn === btn);
    if (!sa.length) continue;
    rowsZ.push([btn === "zoom-in" ? "＋ 放大（×3）" : btn === "zoom-out" ? "－ 缩小（×2）" : "复位（×1）", cmp(medOf(sa, (x) => x.handler), medOf(sb, (x) => x.handler)), cmp(medOf(sa, (x) => x.afterFrame), medOf(sb, (x) => x.afterFrame)), `scrubWidth ${sa.map((x) => x.scrubWidth).join("→")}`, sb ? `scrubWidth ${sb.map((x) => x.scrubWidth).join("→")}` : "—"]);
  }
  mdTable(["时间轴 · 缩放按钮", "handler", "afterFrame", "baseline scrubWidth 变化", "final scrubWidth 变化"], rowsZ);

  // row click
  for (const ph of ["select", "deselect"]) {
    const sa = (a?.rowClick || []).filter((x) => x.phase === ph);
    const sb = (b?.rowClick || []).filter((x) => x.phase === ph);
    if (!sa.length) continue;
  }
  const rowsR = [];
  for (const ph of ["select", "deselect"]) {
    const sa = (a?.rowClick || []).filter((x) => x.phase === ph);
    const sb = (b?.rowClick || []).filter((x) => x.phase === ph);
    if (!sa.length) continue;
    rowsR.push([ph === "select" ? "点选行（托马斯·孟）" : "再点取消选中", cmp(medOf(sa, (x) => x.handler), medOf(sb, (x) => x.handler)), cmp(medOf(sa, (x) => x.afterFrame), medOf(sb, (x) => x.afterFrame)), sa.map((x) => x.panelName ?? "null").join("/")]);
  }
  mdTable(["时间轴 · 行选中", "handler", "afterFrame", "baseline panelName"], rowsR);

  // gestures
  const rowsG = [];
  for (const [key, label] of [["scrubPan", "拖动滚动窗（pan）"], ["gripDrag", "拖左右把手（resize）"], ["railDrag", "拖右侧全局缩略轨道（rail）"], ["wheelZoom", "滚轮缩放"]]) {
    const sa = a?.[key] || [];
    const sb = b?.[key] || [];
    if (!sa.length && !sb.length) continue;
    const stat = (arr) =>
      !arr.length
        ? "—"
        : `frames ${arr.map((x) => x.frames).join("/")}；maxGap ${arr.map((x) => r1(x.maxGap)).join("/")}ms；avgGap ${arr.map((x) => r1(x.avgGap)).join("/")}ms；dropped>50ms ${arr.map((x) => x.dropped50).join("/")}；longtasks ${arr.map((x) => `${x.longtaskCount ?? 0}/${r1(x.longtaskSum ?? 0)}ms`).join("、")}`;
    rowsG.push([label, stat(sa), stat(sb)]);
  }
  mdTable(["时间轴 · 连续手势（每项 2 次）", "baseline", "final"], rowsG);
  if (a?.search || b?.search) {
    const sa = (a?.search || [])[0];
    const sb = (b?.search || [])[0];
    P(`**时间轴内搜索「西蒙」**：baseline handler=${sa?.handler}ms afterFrame=${sa?.afterFrame}ms rows=${sa?.rows}；final handler=${sb?.handler ?? "—"}ms afterFrame=${sb?.afterFrame ?? "—"}ms rows=${sb?.rows ?? "—"}`);
    P("");
  }
}

/* ====================================================================== */
/* 6. Person + Compare                                                     */
/* ====================================================================== */
P("## 6. 人物页与对比页");
P("");
{
  const a = A.person;
  const b = B?.person;
  if (a?.initial || b?.initial) {
    P(`**人物页初始（赫伯特·A·西蒙）**：baseline sections=${a?.initial?.sections} docHeight=${a?.initial?.docHeight} longtasks=${(a?.initial?.longtasks || []).map((t) => `${r0(t.start)}:${r0(t.dur)}ms`).join(",") || "无"}；final sections=${b?.initial?.sections ?? "—"} docHeight=${b?.initial?.docHeight ?? "—"} longtasks=${(b?.initial?.longtasks || []).map((t) => `${r0(t.start)}:${r0(t.dur)}ms`).join(",") || "无"}`);
    P("");
  }
  const rows = [];
  for (const idx of [0, 1, 2, 3]) {
    const sa = a?.tocNav?.[idx];
    const sb = b?.tocNav?.[idx];
    if (!sa) continue;
    const click = (x) => {
      if (!x) return {};
      if (typeof x.clickArm === "object") return x.clickArm;
      try { return JSON.parse(x.clickArm); } catch { return {}; }
    };
    const ca = click(sa.clickArm);
    const cb = click(sb?.clickArm);
    rows.push([`目录 → ${sa.target ?? sa.activeToc}${idx === 3 ? "（定位）" : ""}`, cmp(ca.handler, cb.handler), cmp(sa.scrollSettleWallMs, sb?.scrollSettleWallMs), `${sa.frames} / 最大帧间隔 ${r1(sa.maxGap)}ms / 掉帧${sa.dropped50} / LT ${sa.longtaskCount ?? 0}`, sb ? `${sb.frames} / ${r1(sb.maxGap)}ms / 掉帧${sb.dropped50} / LT ${sb.longtaskCount ?? 0}` : "—", "平滑滚动时长主要受滚动距离支配"]);
  }
  mdTable(["人物页 · 目录跳转", "click handler", "滚动稳定耗时", "baseline 帧", "final 帧", "备注"], rows);
  const rt = (arr, kind, phase) => (arr || []).filter((x) => x.kind === kind && x.phase === phase);
  const rows2 = [];
  for (const [kind, phase, label] of [["competitions", "expand", "「竞争」展开（19 项）"], ["competitions", "collapse", "「竞争」收起"], ["origins", "expand", "「渊源」展开（7 项）"], ["origins", "collapse", "「渊源」收起"]]) {
    const sa = rt(a?.rtToggle, kind, phase);
    const sb = rt(b?.rtToggle, kind, phase);
    if (!sa.length) continue;
    rows2.push([label, cmp(medOf(sa, (x) => x.handler), medOf(sb, (x) => x.handler)), cmp(medOf(sa, (x) => x.afterFrame), medOf(sb, (x) => x.afterFrame)), `${sa[0].items} 项`]);
  }
  mdTable(["人物页 · 关系树折叠", "handler", "afterFrame", "展开条目"], rows2);
  if (a?.manualScroll) {
    const sa = a.manualScroll;
    const sb = b?.manualScroll;
    P(`**人物页手动滚动**：baseline frames=${sa.frames} wall=${r0(sa.wallMs)}ms maxGap=${r1(sa.maxGap)}ms dropped>50=${sa.dropped50} longtasks=${sa.longtaskCount ?? 0}/${r1(sa.longtaskSum ?? 0)}ms；final ${sb ? `frames=${sb.frames} wall=${r0(sb.wallMs)}ms maxGap=${r1(sb.maxGap)}ms dropped>50=${sb.dropped50} longtasks=${sb.longtaskCount ?? 0}/${r1(sb.longtaskSum ?? 0)}ms` : "—"}`);
    P("");
  }
  if (a?.pager || b?.pager) {
    P(`**人物页「下一位」翻页**：baseline ${a?.pager?.error ? `测量失败（harness 局限：${a.pager.error}）` : `toDom=${a.pager.toDomWallMs}ms changed=${a.pager.changed} LT=${a.pager.longtaskCount}/${a.pager.longtaskSum}ms`}；final ${b?.pager ? (b.pager.error ? `失败（${b.pager.error}）` : `toDom=${b.pager.toDomWallMs}ms changed=${b.pager.changed} LT=${b.pager.longtaskCount}/${b.pager.longtaskSum}ms`) : "未测"}`);
    P("");
  }

  // compare
  const ca = A.compare;
  const cb = B?.compare;
  if (ca?.initial || cb?.initial) {
    P(`**对比页初始**：baseline cards=${ca?.initial?.cards} selected=${(ca?.initial?.selected || []).length} 人 tbodyRows=${ca?.initial?.tbodyRows} cols=${ca?.initial?.cols}；final cards=${cb?.initial?.cards ?? "—"} selected=${(cb?.initial?.selected || []).length} 人 tbodyRows=${cb?.initial?.tbodyRows ?? "—"} cols=${cb?.initial?.cols ?? "—"}`);
    P("");
  }
  const rows3 = [];
  for (const ph of ["type", "clear"]) {
    const sa = (ca?.pickerSearch || []).filter((x) => x.phase === ph);
    const sb = (cb?.pickerSearch || []).filter((x) => x.phase === ph);
    if (!sa.length) continue;
    rows3.push([ph === "type" ? "选择器搜索「西蒙」" : "清空搜索", cmp(medOf(sa, (x) => x.handler), medOf(sb, (x) => x.handler)), cmp(medOf(sa, (x) => x.afterTask), medOf(sb, (x) => x.afterTask)), cmp(medOf(sa, (x) => x.afterFrame), medOf(sb, (x) => x.afterFrame)), `${sa[0].cards} 卡`]);
  }
  mdTable(["对比页 · 人物选择器搜索", "handler", "afterTask", "afterFrame", "baseline 卡片数"], rows3);
  const rows4 = [];
  for (const ph of ["add-4th", "remove-back"]) {
    const sa = (ca?.toggle || []).filter((x) => x.phase === ph);
    const sb = (cb?.toggle || []).filter((x) => x.phase === ph);
    if (!sa.length) continue;
    rows4.push([ph === "add-4th" ? "加第 4 人（马基雅维利）" : "移除第 4 人", cmp(medOf(sa, (x) => x.handler), medOf(sb, (x) => x.handler)), cmp(medOf(sa, (x) => x.afterTask), medOf(sb, (x) => x.afterTask)), cmp(medOf(sa, (x) => x.afterFrame), medOf(sb, (x) => x.afterFrame))]);
  }
  mdTable(["对比页 · 增删对比人物", "handler", "afterTask", "afterFrame"], rows4);
}

/* ====================================================================== */
/* 7. memory                                                               */
/* ====================================================================== */
P("## 7. 内存（每路由新开标签页、等待稳定后强制 GC ×4，CDP Performance.getMetrics 中位数；JSHeapUsedSize）");
P("");
{
  const routes = ["home", "relations", "timeline", "person", "compare", "about"];
  const rows = [];
  for (const r of routes) {
    const sa = A.memory?.[r]?.summary;
    const sb = B?.memory?.[r]?.summary;
    if (!sa) continue;
    const mv = (s, k) => (s && s[k] ? s[k].median : null);
    rows.push([`\`${r}\``, cmp(mv(sa, "jsHeapUsedMB"), mv(sb, "jsHeapUsedMB")), cmp(mv(sa, "nodes"), mv(sb, "nodes"), "int"), cmp(mv(sa, "listeners"), mv(sb, "listeners"), "int"), cmp(mv(sa, "jsHeapTotalMB"), mv(sb, "jsHeapTotalMB"))]);
  }
  mdTable(["路由", "JSHeapUsed", "DOM 节点数", "事件监听器数", "JSHeapTotal"], rows);
}

/* ====================================================================== */
/* 8. micro                                                                */
/* ====================================================================== */
if (MICRO) {
  P("## 8. 数据层微基准（Node，esbuild 打包基线快照与当前源码为 CJS 后同进程对照）");
  P("");
  const m = MICRO;
  P(`- 环境：Node ${m.meta.node}，${m.meta.platform}；每项 ${m.meta.runs} 轮取中位数（warm 命中为数百至数千次调用的单次均值/中位）。`);
  P("");
  const L = m.layout;
  const d = (x) => (x ? `${r2(x.maxDevPx)}px / 均值 ${r2(x.meanDevPx)}px` : "—");
  mdTable(["computeLayout 场景", "baseline（旧实现）", "baseline（同输入 409 对）", "current 冷计算", "倍数（vs 旧实现/553 记录）", "current warm 命中", "坐标偏差 max / mean"], [
    ["全图 100 人（553 条带类型记录）", `${f(L.full.baseline_553records.ms)} ms`, `${f(L.full.baseline_409pairs.ms)} ms`, `${f(L.full.current_cold.ms)} ms`, `${L.full.speedup_cold_vs_553}×（同输入 ${L.full.speedup_cold_vs_pairs}×）`, `${r2(L.full.current_warm_perCallMs.median * 1000)} µs/call`, d(L.full.deviation_vs_baseline_553)],
    ["ego 34 人/113 对（西蒙）", `${f(L.ego.baseline.ms)} ms`, `${f(L.ego.baseline_pairs.ms)} ms`, `${f(L.ego.current_cold.ms)} ms`, `${L.ego.speedup_cold_vs_baseline}×（同输入 ${L.ego.speedup_cold_vs_baseline_pairs}×）`, `${r2(L.ego.current_warm_perCallMs.median * 1000)} µs/call`, d(L.ego.deviation_vs_baseline)],
    ["10 人子集（15 条记录）", `${f(L.ten.baseline.ms)} ms`, "—", `${f(L.ten.current_cold.ms)} ms`, `${L.ten.speedup_cold}×`, `${r2(L.ten.current_warm_perCallMs.median * 1000)} µs/call`, d(L.ten.deviation_vs_baseline)],
  ]);
  P(`> **重要**：最终实现保留与基线相同的 **520 轮退火**与力常数（不是「更早停止迭代」的近似），但它是 Float64Array 等价重写：斥力用 1/d² 化简、浮点结合顺序不同、距离过近时的脱困随机数发生器不同，非线性迭代后坐标**不逐点相同**。同输入（合并后 409 对 / ego 113 对）对照：全图最大偏差 ${r2(L.full.deviation_vs_baseline_409pairs.maxDevPx)}px、均值 ${r2(L.full.deviation_vs_baseline_409pairs.meanDevPx)}px（视口 1000×800）；ego 最大 ${r2(L.ego.deviation_vs_baseline_pairs.maxDevPx)}px、均值 ${r2(L.ego.deviation_vs_baseline_pairs.meanDevPx)}px。相对旧 553 条带类型记录输入的偏差更大（全图最大 ${r2(L.full.deviation_vs_baseline_553.maxDevPx)}px / 均值 ${r2(L.full.deviation_vs_baseline_553.meanDevPx)}px；ego 最大 ${r2(L.ego.deviation_vs_baseline.maxDevPx)}px；10 人最大 ${r2(L.ten.deviation_vs_baseline.maxDevPx)}px），主要来自「553 条记录 → 409 组唯一对」的口径合并，而非算法近似。视觉上是同一布局族，但不能称「逐点一致」——详见 RESULTS.md。`);
  P(`> **波动提示**：微基准对机器负载敏感。本表来自 run-all 那一轮（测量时机器较忙：基线全图 373.5 ms）；随后安静环境三次复测（bench-micro-recheck1..3.json）为：基线全图 96–99 ms → 当前冷算 13.5–14.1 ms（约 7×），ego 12.9–18.2 ms → 2.6–4.8 ms（×3.8–6.6），relationsOf ×48–60，neighbours ×12–16，search 合计 ×6.4–7.4，personMatches ×8.5–8.9。比值与量级为可信结论，绝对毫秒数随负载漂移；详见 RESULTS.md §6。`);
  P("");
  mdTable(["数据层 API", "baseline（100 人全量遍历）", "final（100 人全量遍历）", "倍数", "备注"], [
    ["relationsOf(slug)", `${r2(m.relationsOf.baselinePerCallMs * 1000)} µs/call（${m.relationsOf.calls} 次 ${m.relationsOf.baselineTotalMs}ms）`, `${r2(m.relationsOf.currentPerCallMs * 1000)} µs/call`, `${m.relationsOf.speedup}×`, "旧：每次线性扫描 553 条记录；新：O(1) 索引 + 预合并"],
    ["neighbours(slug)", `${r2(m.neighbours.baselinePerCallMs * 1000)} µs/call（${m.neighbours.calls} 次 ${m.neighbours.baselineTotalMs}ms）`, `${r2(m.neighbours.currentPerCallMs * 1000)} µs/call`, `${m.neighbours.speedup}×`, "100 人邻接集合逐一比对：mismatch 0/100"],
  ]);
  P("**search(query)（中位数，每查询 60 次）**：");
  P("");
  const qrows = Object.entries(m.search.queries).map(([q, v]) => [`\`${q || "(空)"}\``, cmp(v.baselineMs, v.currentMs, "ms"), `${v.baselineGroups} 组/${v.baselineRows} 行`, `${v.currentGroups} 组/${v.currentRows} 行`, v.parity && v.topParity ? "一致" : "不一致"]);
  mdTable(["查询", "baseline → final", "baseline 结果", "final 结果", "一致性"], qrows);
  P(`- 20 遍全部查询合计：${cmp(m.search.pass20xAllQueries.baselineMs, m.search.pass20xAllQueries.currentMs)}；全集结果/排序一致：${m.search.parityAll ? "是" : "否"}。`);
  P("");
  P("**personMatches(person, query)（全部 100 人 × 每查询 40 轮，取中位数）**：");
  P("");
  const prows = Object.entries(m.personMatches.queries).map(([q, v]) => [`\`${q}\``, cmp(v.baselineMs, v.currentMs, "ms"), `${v.baselineMatches} → ${v.currentMatches} 人`, v.parity ? "一致" : "不一致"]);
  mdTable(["查询", "baseline → final", "命中人数", "一致性"], prows);
  P(`- 20 遍（10 查询 × 100 人）合计：${cmp(m.personMatches.pass20xAllQueries.baselineMs, m.personMatches.pass20xAllQueries.currentMs)}；全查询命中集合一致：${m.personMatches.parityAll ? "是" : "否"}。`);
  P("");
  const c = m.coldLoad;
  mdTable(["模块冷加载（每个标签全新 Node 进程 × 7，取中位）", "baseline", "final"], [
    ["`require(data)` 初始化", `${f(c.baseline.initMs.median)} ms`, `${f(c.current.initMs.median)} ms（index 索引）`],
    ["`loadSearch()`", "（含在初始化内）", `${f(c.current.searchLoadMs.median)} ms`],
    ["`loadDetails()`", "（含在初始化内）", `${f(c.current.detailsLoadMs.median)} ms`],
    ["三步合计", `${f(c.baseline.initMs.median)} ms`, `${f(c.current.totalMs.median)} ms`],
  ]);
  P(`> 拆分后「全量加载」总成本高于旧单文件（${f(c.baseline.initMs.median)} → ${f(c.current.totalMs.median)} ms），换来的是首页只需解析轻量索引（init ${f(c.current.initMs.median)}ms），details/search 延后或按需。`);
  P("");
  P(`**口径一致性**：baseline stats edges=${m.consistency.stats.baseline.edges} / pairs=${m.consistency.stats.baseline.pairs}；final stats relations=${m.consistency.stats.current.relations} / relationRecords=${m.consistency.stats.current.relationRecords}；neighbours 集合 mismatch=${m.consistency.neighbours.mismatch}/${m.consistency.neighbours.slugs}（总邻接条目 ${m.consistency.neighbours.totalNeighbourEdges}）。relationsOf 展开条目：旧口径（按 4 类、每类去重）${m.consistency.relationsOfEntries.baseline} 条 → 新口径（合并无向对、按关系类型分入对应人物）${m.consistency.relationsOfEntries.current} 条（口径变化，见正文）。`);
  P("");
}

const text = lines.join("\n");
if (OUT) {
  writeFileSync(OUT, text + "\n", "utf8");
  console.log(`[summarize] wrote ${OUT} (${text.length} chars)`);
} else {
  console.log(text);
}

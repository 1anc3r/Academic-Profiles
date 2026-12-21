#!/usr/bin/env node
/**
 * benchmarks/smoke.mjs — 功能回归冒烟测试（对任意构建产物 dist 运行）
 *
 * 覆盖：
 *   A. 数据口径      persons / groups / relations(409 唯一人物对) / relationRecords(553) / externalRelations(677)
 *   B. 冷路由渲染    7 条路由的选择器、计数、首页统计、关系网口径文案、人物关系树计数
 *   C. 搜索          覆盖层开关、10 个查询的命中行/组数、空态、`/` 快捷键、Backspace 清空、点击结果跳转
 *   D. 关系网        选中/切换/取消、类型筛选 5 步（268/186/339/409/268）、流派筛选（8 人 11 组）、搜索定位（23 人 64 组）、
 *                    背景拖动平移、滚轮缩放、复位
 *   E. 时间轴        缩放按钮、行选中/取消、右把手缩放、横窗拖动、纵向滑块拖动、滚轮缩放、搜索过滤
 *   F. 人物页        TOC 锚点滚动、关系树展开/收起（库内/库外计数）、下一位翻页
 *   G. 对比页        3 人对照表、候选人搜索、加入第 4 人挤掉最早一位、移除、列数随之变化
 *   H. SPA 导航      首页点击人物卡片 → 人物页；再点导航 → 关系网
 *
 * 用法：
 *   node benchmarks/smoke.mjs                               # 默认 --dist dist --port 4180 --cdp-port 9340
 *   node benchmarks/smoke.mjs --dist .tmp-bench/final-dist --out .tmp-bench/smoke-final.json
 *   node benchmarks/smoke.mjs --dist dist --port 4199 --cdp-port 9359 --skip=timeline
 *
 * 依赖：benchmarks/lib/harness.mjs（无第三方包；Node 22+ 内置 WebSocket）+ 系统 Chrome + 工作区 src/generated 数据
 * 退出码：0 = 全部通过；1 = 有失败项（失败项逐条打印，并写入 --out JSON）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startStaticServer, launchChrome, CDP, Page, sleep, parseArgs, ROOT } from "./lib/harness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs();
const DIST = path.resolve(ROOT, args.dist || "dist");
const OUT = path.resolve(ROOT, args.out || "benchmarks/results/smoke.json");
const DATA_DIR = path.resolve(ROOT, args.data || "src/generated");
const PORT = Number(args.port || 4180);
const CDP_PORT = Number(args.cdpPort || 9340);
const CHROME_DIR = path.resolve(ROOT, args.chromeDir || `benchmarks/.work/chrome-smoke-${CDP_PORT}`);
const SKIP = new Set(args.skip ? String(args.skip).split(",").map((s) => s.trim()).filter(Boolean) : []);

const SKIP_GROUP = (g) => SKIP.has(g) || SKIP.has("all");
const results = [];
function check(group, name, ok, detail) {
  const d = detail === undefined ? "" : `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  results.push({ group, name, ok: !!ok, detail: detail === undefined ? null : detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${d}`);
}
function eq(group, name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(group, name, ok, ok ? JSON.stringify(actual) : `got ${JSON.stringify(actual)} / expected ${JSON.stringify(expected)}`);
}
function ok(group, name, cond, detail) {
  check(group, name, cond, detail);
}

/* ------------------------------------------------------------------ */
/* 0. 数据口径（纯 Node，读 src/generated）                              */
/* ------------------------------------------------------------------ */

const REL_RANK = { origin: 0, influence: 1, collaboration: 2, competition: 3 };
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
/** 与 src/data.tsx mergePairEdges / relationKeyFor 同一规则 */
function mergePairs(edges) {
  const kept = new Map();
  for (const e of edges) {
    const k = pairKey(e.source, e.target);
    const prev = kept.get(k);
    if (!prev || REL_RANK[e.type] < REL_RANK[prev.type]) kept.set(k, e);
  }
  return [...kept.values()];
}
function relationKeyFor(edge, slug) {
  if (edge.type === "collaboration") return "collaborations";
  if (edge.type === "competition") return "competitions";
  if (edge.type === "origin") return edge.target === slug ? "origins" : "influences";
  return edge.source === slug ? "influences" : "origins";
}
function relationsByKey(slug, pairs) {
  const out = { origins: [], influences: [], collaborations: [], competitions: [] };
  for (const e of pairs) {
    if (e.source !== slug && e.target !== slug) continue;
    const other = e.source === slug ? e.target : e.source;
    out[relationKeyFor(e, slug)].push(other);
  }
  return out;
}
function egoOf(slug, pairs) {
  const nodes = new Set([slug]);
  for (const e of pairs) {
    if (e.source === slug) nodes.add(e.target);
    if (e.target === slug) nodes.add(e.source);
  }
  const edges = pairs.filter((e) => nodes.has(e.source) && nodes.has(e.target));
  return { nodes: nodes.size, edges: edges.length };
}

let data = null;
try {
  const idx = JSON.parse(readFileSync(path.join(DATA_DIR, "index.json"), "utf8"));
  const det = JSON.parse(readFileSync(path.join(DATA_DIR, "details.json"), "utf8"));
  const people = idx.people || [];
  const slugs = new Set(people.map((p) => p.slug));
  const edges = idx.edges || [];
  const pairs = mergePairs(edges);
  const neighborSets = new Map(people.map((p) => [p.slug, new Set()]));
  for (const e of pairs) {
    neighborSets.get(e.source)?.add(e.target);
    neighborSets.get(e.target)?.add(e.source);
  }
  const byKey = new Map(people.map((p) => [p.slug, relationsByKey(p.slug, pairs)]));
  let externalTotal = 0;
  for (const d of Object.values(det)) {
    for (const k of Object.keys(d.externalRelations || {})) externalTotal += (d.externalRelations[k] || []).length;
  }
  data = { idx, det, people, slugs, edges, pairs, neighborSets, byKey, externalTotal };
} catch (e) {
  console.error(`[smoke] 无法读取数据目录 ${DATA_DIR}: ${e.message}`);
}

function checkData() {
  console.log("\n== A. 数据口径（src/generated） ==");
  if (!data) {
    check("data", "读取 src/generated/{index,details}.json", false, "missing");
    return;
  }
  const { idx, det, people, slugs, edges, pairs, neighborSets, byKey, externalTotal } = data;
  const stats = idx.stats || {};
  eq("data", "stats.persons = 100", stats.persons, 100);
  eq("data", "stats.groups = 15", stats.groups, 15);
  eq("data", "stats.relations = 409（唯一人物对口径）", stats.relations, 409);
  eq("data", "stats.relationRecords = 553（带类型记录）", stats.relationRecords, 553);
  eq("data", "stats.externalRelations = 677（库外关联）", stats.externalRelations, 677);
  eq("data", "people.length = 100", people.length, 100);
  eq("data", "groups.length = 15", (idx.groups || []).length, 15);
  eq("data", "edges.length = 553", edges.length, 553);
  eq("data", "唯一人物对 = 409", new Set(edges.map((e) => pairKey(e.source, e.target))).size, 409);
  eq("data", "stats.relations 与边表去重结果一致", stats.relations, new Set(edges.map((e) => pairKey(e.source, e.target))).size);
  eq("data", "stats.relationRecords 与边表长度一致", stats.relationRecords, edges.length);
  check("data", "所有边的端点都在 people 中", edges.every((e) => slugs.has(e.source) && slugs.has(e.target)), `${edges.filter((e) => !slugs.has(e.source) || !slugs.has(e.target)).length} bad`);
  check("data", "没有自环", edges.every((e) => e.source !== e.target), `${edges.filter((e) => e.source === e.target).length} self-loops`);
  check("data", "边类型仅 origin/influence/collaboration/competition", edges.every((e) => e.type in REL_RANK), [...new Set(edges.map((e) => e.type))].join(","));
  let mism = 0;
  for (const p of people) {
    const expected = neighborSets.get(p.slug).size;
    if (p.relationCount !== expected) mism++;
  }
  eq("data", "每人的 relationCount == 唯一库内关联人数（100/100）", mism, 0);
  eq("data", "Σ relationCount = 2 × 409 = 818", people.reduce((a, p) => a + p.relationCount, 0), 818);
  eq("data", "details 覆盖全部 100 人", Object.keys(det).length, 100);
  check("data", "details 键集合 == people slug 集合", Object.keys(det).every((s) => slugs.has(s)));
  eq("data", "库外关联合计 = 677", externalTotal, 677);
  eq("data", "每人都有 group 且属于 15 个流派", people.every((p) => (idx.groups || []).some((g) => g.id === p.group)), true);
  eq("data", "著作合计 = 719 部", Object.values(det).reduce((a, d) => a + (d.works || []).length, 0), 719);
  eq("data", "赫伯特·A·西蒙 relationCount = 33", people.find((p) => p.slug === "herbert-simon")?.relationCount, 33);
  eq("data", "赫伯特·A·西蒙 唯一人物对 = 33（42 条记录合并）", neighborSets.get("herbert-simon")?.size, 33);
  eq("data", "赫伯特·A·西蒙 合并后记录数 = 42 → 33 人", { records: data.edges.filter((e) => e.source === "herbert-simon" || e.target === "herbert-simon").length, people: neighborSets.get("herbert-simon")?.size }, { records: 42, people: 33 });
}

/* ------------------------------------------------------------------ */
/* 浏览器辅助                                                          */
/* ------------------------------------------------------------------ */

let cdp = null;
let server = null;
let chrome = null;

const mouse = (page, type, x, y, extra = {}) => cdp.send("Input.dispatchMouseEvent", { type, x, y, ...extra }, page.sessionId);
async function clickAt(page, x, y) {
  await mouse(page, "mouseMoved", x, y);
  await mouse(page, "mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
  await mouse(page, "mouseReleased", x, y, { button: "left", buttons: 0, clickCount: 1 });
  await sleep(40);
}
async function key(page, keyName, code, vk, modifiers = 0) {
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }, page.sessionId);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }, page.sessionId);
  await sleep(30);
}
const insertText = (page, text) => cdp.send("Input.insertText", { text }, page.sessionId);
const wheel = (page, x, y, deltaY) => cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY }, page.sessionId);

/**
 * 找到 selector 第 index 个元素（或其中 inner 子元素）在视口内、且 elementFromPoint 确实命中它自身的点。
 * 关系网节点会被图例遮挡、列表元素可能在滚动容器外：会先 scrollIntoView，再按 0/±90/±180/±280 滚动微调，
 * 并在元素内外多个候选点中选取第一个命中点。找不到返回 null。
 */
async function hitPoint(page, selector, index = 0, { inner = null } = {}) {
  const sel = JSON.stringify(selector);
  const innerJ = JSON.stringify(inner);
  const probe = `(() => {
    const els = [...document.querySelectorAll(${sel})];
    const el = els[${index}];
    if (!el) return null;
    const out = [];
    const target = ${inner ? `(el.querySelector(${innerJ}) || el)` : "el"};
    for (const node of [target, el]) {
      const r = node.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      out.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height });
    }
    return out;
  })()`;
  const first = await page.evaluate(probe);
  if (first && first[0]) {
    await page.evaluate(`(() => { const e = document.querySelectorAll(${sel})[${index}]; if (e) e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); return !!e; })()`);
    await sleep(160);
  }
  const fractions = [[0, 0], [0.26, 0], [-0.26, 0], [0, 0.26], [0, -0.26], [0.2, 0.2], [-0.2, 0.2], [0.2, -0.2], [-0.2, -0.2], [0.4, 0], [-0.4, 0], [0, 0.4], [0, -0.4]];
  for (const scrollDelta of [0, 80, -80, 160, -160, 260, -260, 380]) {
    if (scrollDelta) {
      await page.evaluate(`window.scrollBy(0, ${scrollDelta})`);
      await sleep(70);
    }
    const rects = await page.evaluate(probe);
    if (!rects || !rects.length) continue;
    for (const r of rects) {
      for (const [fx, fy] of fractions) {
        const x = Math.round((r.x + fx * Math.min(r.w, 60)) * 10) / 10;
        const y = Math.round((r.y + fy * Math.min(r.h, 60)) * 10) / 10;
        if (x < 1 || y < 1 || x > 1439 || y > 899) continue;
        const hit = await page.evaluate(`(() => {
          const h = document.elementFromPoint(${x}, ${y});
          if (!h) return null;
          const root = h.closest(${sel});
          if (!root) return { idx: -1, tag: h.tagName };
          return { idx: [...document.querySelectorAll(${sel})].indexOf(root), tag: h.tagName };
        })()`);
        if (hit && hit.idx === index) return { x, y, hitTag: hit.tag };
      }
    }
  }
  return null;
}

async function clickSel(page, selector, index = 0, { inner = null, settleMs = 260, label = selector } = {}) {
  const pt = await hitPoint(page, selector, index, { inner });
  if (!pt) {
    check("ui", `点击 ${label}`, false, `找不到可命中的坐标（selector=${selector} index=${index}）`);
    return false;
  }
  await clickAt(page, pt.x, pt.y);
  await sleep(settleMs);
  return true;
}

/** 真实鼠标拖动：按下 → 分步移动 → 抬起；前后清理文本选区（基线 TimelineChart 选区会引发 dragstart→pointercancel） */
async function drag(page, x0, y0, x1, y1, { steps = 18, stepMs = 16 } = {}) {
  await page.evaluate("(() => { try { window.getSelection()?.removeAllRanges(); } catch (e) {} return true; })()");
  await mouse(page, "mouseMoved", x0, y0);
  await mouse(page, "mousePressed", x0, y0, { button: "left", buttons: 1, clickCount: 1 });
  await sleep(34);
  for (let i = 1; i <= steps; i++) {
    const x = x0 + ((x1 - x0) * i) / steps;
    const y = y0 + ((y1 - y0) * i) / steps;
    await mouse(page, "mouseMoved", x, y, { button: "left", buttons: 1 });
    await sleep(stepMs);
  }
  await sleep(50);
  await mouse(page, "mouseReleased", x1, y1, { button: "left", buttons: 0, clickCount: 1 });
  await sleep(160);
  await page.evaluate("(() => { try { window.getSelection()?.removeAllRanges(); } catch (e) {} return true; })()");
  await sleep(60);
}

const READY = (sel) => `window.__bench && document.querySelector(${JSON.stringify(sel)}) && window.__bench.readyAt !== null`;
async function openPage(hash, readySel, readyTimeout = 45000) {
  const page = await Page.create(cdp);
  await page.goto(server.url + hash, { timeoutMs: 45000 });
  await page.waitFor(READY(readySel), { timeoutMs: readyTimeout, intervalMs: 12 });
  return page;
}
function pageErrorsOf(page) {
  return [...page.exceptions, ...page.consoleErrors, ...page.logErrors].map((e) => String(e).slice(0, 300));
}
async function focusSel(page, selector) {
  await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); if (typeof el.select === "function") el.select(); return true; })()`);
  await sleep(70);
}
async function typeInto(page, selector, text, waitMs = 240) {
  await focusSel(page, selector);
  await insertText(page, text);
  await sleep(waitMs);
}
async function backspaceAll(page, selector, waitMs = 240) {
  await focusSel(page, selector);
  await key(page, "Backspace", "Backspace", 8);
  await sleep(waitMs);
}

/* ------------------------------------------------------------------ */
/* B. 冷路由渲染                                                        */
/* ------------------------------------------------------------------ */

const ROUTE_DEFS = [
  { name: "home", hash: "#/", sel: ".home .card-grid > *", count: 100 },
  { name: "timeline", hash: "#/timeline", sel: ".timeline-chart .tl-row", count: 10 },
  { name: "relations", hash: "#/relations", sel: ".graph-svg .graph-node", count: 100 },
  { name: "compare", hash: "#/compare?ids=herbert-simon,max-weber,aaron-wildavsky", sel: ".compare-page .picker-card", count: 100 },
  { name: "person", hash: "#/p/herbert-simon", sel: ".person-page .person-section", count: 5 },
  { name: "person-hit", hash: "#/p/herbert-simon?q=" + encodeURIComponent("有限理性"), sel: ".person-page .person-section", count: 5 },
  { name: "about", hash: "#/about", sel: ".about-page .about-section", count: null },
];

async function checkRoutes() {
  console.log("\n== B. 冷路由渲染（每条路由新建页面，等待选择器就绪） ==");
  for (const r of ROUTE_DEFS) {
    let page;
    try {
      page = await openPage(r.hash, r.sel);
      await sleep(260);
      const info = await page.evaluate(`(() => ({
        count: document.querySelectorAll(${JSON.stringify(r.sel)}).length,
        readyAt: window.__bench ? window.__bench.readyAt : null,
        title: document.title,
        name: document.querySelector('.person-name')?.textContent?.trim() ?? null,
        bodyLen: document.body.innerText.length,
      }))()`);
      if (r.count !== null) eq(r.name, `${r.sel} × ${r.count}`, info.count, r.count);
      else ok(r.name, `${r.sel} 存在（×${info.count}）`, info.count >= 1, String(info.count));
      ok(r.name, `渲染就绪（readyAt=${info.readyAt === null ? "?" : Math.round(info.readyAt) + "ms"}，正文 ${info.bodyLen} 字符）`, info.readyAt !== null && info.bodyLen > 200);
      const errs = pageErrorsOf(page);
      eq(r.name, "无页面错误", errs.length, 0);
      if (errs.length) console.log("     errors:", JSON.stringify(errs.slice(0, 3)));
      // 路由专属断言
      if (r.name === "home") {
        const stats = await page.evaluate(`[...document.querySelectorAll('.stats .stat')].map(s => [s.querySelector('dt')?.textContent?.trim(), s.querySelector('dd')?.textContent?.trim()])`);
        eq("home", "首页统计条目", stats.map((s) => s[0]), ["人物", "流派", "跨度", "关系", "字数"]);
        eq("home", "首页统计数值（人物/流派/跨度/关系/字数）", stats.map((s) => s[1]), ["100", "15", "1400—至今", "409", "548,284"]);
        const simonCard = await page.evaluate(`(() => { const c = [...document.querySelectorAll('.home .card-grid > *')].find(e => e.textContent.includes('赫伯特·A·西蒙')); return c ? c.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
        ok("home", "人物卡片：赫伯特·A·西蒙 显示「33 条关系」（唯一库内关联人数）", !!simonCard && simonCard.includes("33 条关系"), simonCard ? simonCard.slice(0, 80) : "card not found");
        eq("home", "document.title", info.title, "学术人物志");
      }
      if (r.name === "timeline") {
        // .tl-name 的 textContent 同时包含姓名与 <tspan class="tl-years"> 年份；只取姓名
        const names = await page.evaluate(`[...document.querySelectorAll('.tl-row .tl-name')].map(e => { const c = e.cloneNode(true); c.querySelectorAll('.tl-years').forEach(x => x.remove()); return c.textContent.trim(); })`);
        eq("timeline", "初始首行", names[0], "尼科洛·马基雅维利");
        ok("timeline", "每行都有姓名", names.length === 10 && names.every(Boolean), names.length);
      }
      if (r.name === "relations") {
        const st = await page.evaluate(`(() => ({
          edges: document.querySelectorAll('.graph-svg path[marker-end]').length,
          header: document.body.innerText.replace(/\\s+/g, ' '),
          labels: [...document.querySelectorAll('.graph-node')].map(n => n.getAttribute('aria-label')),
          count: document.querySelector('.people-search-count')?.textContent?.trim() ?? null,
        }))()`);
        eq("relations", "连线 path 数 = 409", st.edges, 409);
        ok("relations", "节点 aria-label：赫伯特·A·西蒙，33 条关系", st.labels.includes("赫伯特·A·西蒙，33 条关系"), st.labels.find((l) => l && l.startsWith("赫伯特·A·西蒙")));
        eq("relations", "初始人数文案", st.count, "100 位人物");
      }
      if (r.name === "compare") {
        const st = await page.evaluate(`(() => ({
          selected: [...document.querySelectorAll('.picker-card[aria-pressed="true"] .picker-name')].map(e => e.textContent.trim()),
          tbodyRows: document.querySelectorAll('.compare-table tbody tr').length,
          cols: document.querySelectorAll('.compare-table thead th').length,
        }))()`);
        eq("compare", "已选人物数 = 3", st.selected.length, 3);
        ok("compare", "已选人物包含 赫伯特·A·西蒙", st.selected.includes("赫伯特·A·西蒙"), st.selected.join(" / "));
        eq("compare", "对照表 tbody 行数 = 7", st.tbodyRows, 7);
        eq("compare", "对照表列数 = 4（维度 + 3 人）", st.cols, 4);
      }
      if (r.name === "person") {
        eq("person", "人物姓名", info.name, "赫伯特·A·西蒙");
        const st = await page.evaluate(`(() => ({
          toc: [...document.querySelectorAll('.toc a')].map(a => a.getAttribute('href')),
          thoughts: document.querySelectorAll('.thought-block').length,
          rtGroups: document.querySelectorAll('.rt-group').length,
          rtListItems: document.querySelectorAll('.rt-list li').length,
        }))()`);
        ok("person", "TOC 含 4 个锚点（#sec-works/#sec-thoughts/#sec-relations/#sec-loc）", ["#sec-works", "#sec-thoughts", "#sec-relations", "#sec-loc"].every((h) => st.toc.includes(h)), st.toc.join(","));
        eq("person", "思想区块 = 5", st.thoughts, 5);
        eq("person", "关系树 4 组且初始收起", { g: st.rtGroups, li: st.rtListItems }, { g: 4, li: 0 });
        // 关系树计数 vs 数据层（唯一人物对合并后的分栏 + 库外）
        const expected = { origins: 0, influences: 0, collaborations: 0, competitions: 0 };
        if (data) {
          for (const k of Object.keys(expected)) expected[k] = data.byKey.get("herbert-simon")[k].length;
          const ext = data.det["herbert-simon"]?.externalRelations || {};
          const dom = await page.evaluate(`(() => Object.fromEntries(['origins','influences','collaborations','competitions'].map(k => { const g = document.querySelector('.rt-' + k); return [k, { n: g?.querySelector('.rt-count')?.textContent?.trim() ?? null, ext: g?.querySelector('.rt-count-ext')?.textContent?.trim() ?? null }]; })))()`);
          for (const k of Object.keys(expected)) {
            eq("person", `关系树 ${k} 库内数 = ${expected[k]}`, dom[k]?.n, String(expected[k]));
            const extN = (ext[k] || []).length;
            if (extN > 0) eq("person", `关系树 ${k} 库外数 = ${extN}`, dom[k]?.ext, `库外 ${extN}`);
            else eq("person", `关系树 ${k} 无库外标记`, dom[k]?.ext, null);
          }
        }
      }
      if (r.name === "person-hit") {
        eq("person-hit", "人物姓名", info.name, "赫伯特·A·西蒙");
        const st = await page.evaluate(`({ marks: document.querySelectorAll('.person-page mark').length, firstMark: document.querySelector('.person-page mark')?.textContent ?? null })`);
        ok("person-hit", "关键词「有限理性」高亮 mark 存在", st.marks > 0, `marks=${st.marks} first=${JSON.stringify(st.firstMark)}`);
      }
      if (r.name === "about") {
        const txt = await page.evaluate(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 400)`);
        ok("about", "关于页正文含「学术人物志」/「100 位学术人物」", txt.includes("100 位学术人物") || txt.includes("学术人物志"), txt.slice(0, 60));
      }
      console.log(`  [route] ${r.name}: readyAt=${info.readyAt === null ? "?" : Math.round(info.readyAt) + "ms"} count=${info.count}`);
    } catch (e) {
      check(r.name, "页面渲染", false, String(e.message || e).slice(0, 220));
    } finally {
      try {
        await page?.close();
      } catch {}
    }
  }
}

/* ------------------------------------------------------------------ */
/* C. 搜索                                                              */
/* ------------------------------------------------------------------ */

const READ_OVERLAY = `(() => {
  const o = document.querySelector('.search-overlay');
  const inp = document.querySelector('.search-overlay input');
  return {
    open: !!o,
    focused: !!inp && document.activeElement === inp,
    value: inp ? inp.value : null,
    groups: document.querySelectorAll('.search-group').length,
    rows: document.querySelectorAll('.search-row').length,
    empty: document.querySelector('.search-empty')?.textContent?.trim() ?? null,
    // 人物姓名在分组标题 .search-group-head .search-person；.search-row 只含「类型 + 简介片段」
    firstGroup: document.querySelector('.search-group-head .search-person')?.textContent?.trim() ?? null,
    firstRow: document.querySelector('.search-row')?.textContent?.trim().replace(/\\s+/g, ' ').slice(0, 60) ?? null,
  };
})()`;
const SEARCH_EXPECT = [
  ["西", 11, 11],
  ["西蒙", 2, 2],
  ["simon", 1, 1],
  ["有限", 7, 4],
  ["有限理性", 6, 3],
  ["决策", 20, 11],
  ["组织", 50, 22],
  ["p", 196, 66],
  ["xyz", 0, 0],
  ["马基雅维利", 1, 1],
];

async function checkSearch() {
  console.log("\n== C. 搜索（首页打开覆盖层） ==");
  let page;
  try {
    page = await openPage("#/", ".home .card-grid > *");
    await sleep(450);
    await clickSel(page, ".search-button", 0, { settleMs: 320, label: "搜索按钮" });
    let st = await page.evaluate(READ_OVERLAY);
    eq("search", "点击搜索按钮打开覆盖层并聚焦输入框", { open: st.open, focused: st.focused }, { open: true, focused: true });
    for (const [q, rows, groups] of SEARCH_EXPECT) {
      await typeInto(page, ".search-overlay input", q, 230);
      st = await page.evaluate(READ_OVERLAY);
      eq("search", `查询「${q}」→ ${rows} 行 / ${groups} 组`, { rows: st.rows, groups: st.groups }, { rows, groups });
      if (q === "西蒙") ok("search", "「西蒙」首组标题为 赫伯特·A·西蒙（首行=档案 + 简介片段）", st.firstGroup === "赫伯特·A·西蒙", `首组标题=${st.firstGroup} / 首行=${st.firstRow}`);
      if (q === "xyz") ok("search", "无结果空态提示", (st.empty || "").includes("没有找到"), st.empty);
    }
    // Backspace 清空 → 空态引导文案
    await backspaceAll(page, ".search-overlay input", 260);
    st = await page.evaluate(READ_OVERLAY);
    eq("search", "Backspace 清空后 value='' 且 0 行", { value: st.value, rows: st.rows }, { value: "", rows: 0 });
    ok("search", "空态文案「共 100 位人物、719 部著作可检索」", (st.empty || "").includes("共 100 位人物") && (st.empty || "").includes("719 部著作"), st.empty);
    // Esc 关闭
    await key(page, "Escape", "Escape", 27);
    await sleep(220);
    st = await page.evaluate(READ_OVERLAY);
    eq("search", "Esc 关闭覆盖层", st.open, false);
    // "/" 快捷键重新打开
    await key(page, "/", "Slash", 191);
    await sleep(280);
    st = await page.evaluate(READ_OVERLAY);
    ok("search", "按 / 重新打开覆盖层", st.open === true, `open=${st.open}`);
    if (!st.open) {
      await clickSel(page, ".search-button", 0, { settleMs: 260 });
    }
    // 点击结果跳转人物页
    await typeInto(page, ".search-overlay input", "西蒙", 320);
    st = await page.evaluate(READ_OVERLAY);
    const rowPt = await hitPoint(page, ".search-row", 0);
    ok("search", "找到首条结果可点击点", !!rowPt, rowPt ? `${rowPt.hitTag}@${rowPt.x},${rowPt.y}` : "null");
    if (rowPt) {
      await clickAt(page, rowPt.x, rowPt.y);
      await sleep(800);
      const nav = await page.evaluate(`({ hash: location.hash, overlay: !!document.querySelector('.search-overlay'), name: document.querySelector('.person-name')?.textContent?.trim() ?? null, sections: document.querySelectorAll('.person-section').length })`);
      ok("search", "点击结果 → 跳转人物页（#/p/…，覆盖层关闭）", nav.hash.startsWith("#/p/") && !nav.overlay && nav.name !== null, `${nav.hash} overlay=${nav.overlay}`);
      eq("search", "跳转后人物为 赫伯特·A·西蒙", nav.name, "赫伯特·A·西蒙");
      eq("search", "跳转后人物页渲染", nav.sections, 5);
    }
    eq("search", "无页面错误", pageErrorsOf(page).length, 0);
  } catch (e) {
    check("search", "搜索流程", false, String(e.message || e).slice(0, 240));
  } finally {
    try {
      await page?.close();
    } catch {}
  }
}

/* ------------------------------------------------------------------ */
/* D. 关系网                                                            */
/* ------------------------------------------------------------------ */

const READ_GRAPH = `(() => {
  const idle = document.querySelector('.panel-idle');
  return {
    nodes: document.querySelectorAll('.graph-node').length,
    edges: document.querySelectorAll('.graph-svg path[marker-end]').length,
    badge: document.querySelector('.graph-badge')?.textContent?.trim() ?? null,
    panelName: document.querySelector('.panel-person .panel-name')?.textContent?.trim() ?? null,
    selectedNodes: document.querySelectorAll('.graph-node.is-selected').length,
    count: document.querySelector('.people-search-count')?.textContent?.trim() ?? null,
    transform: document.querySelector('.graph-svg > g')?.getAttribute('transform') ?? null,
  };
})()`;

async function graphBackgroundPoint(page) {
  // 注意（Chrome 原生行为，非站点脚本）：当输入框仍聚焦（如刚在人物搜索里打过字）时，在 SVG 上左键拖动会让浏览器把页面平滑滚回顶部
  // （html { scroll-behavior: smooth }；实测无 scrollTo/focus/hashchange 等任何 JS 调用）。先 blur 再滚到图，保证随后滚轮/复位按钮的坐标仍然有效。
  await page.evaluate(`(() => { const a = document.activeElement; if (a && typeof a.blur === "function") a.blur(); document.querySelector('.graph-svg').scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); return true; })()`);
  await sleep(280);
  return page.evaluate(`(() => {
    const r = document.querySelector('.graph-svg').getBoundingClientRect();
    const cands = [[0.5, 0.5], [0.5, 0.36], [0.42, 0.5], [0.58, 0.5], [0.5, 0.64], [0.36, 0.42], [0.64, 0.42], [0.32, 0.6], [0.68, 0.6], [0.5, 0.78]];
    for (const [fx, fy] of cands) {
      const x = r.x + r.width * fx, y = r.y + r.height * fy;
      const h = document.elementFromPoint(x, y);
      if (h && h.closest('.graph-svg') && !h.closest('.graph-node')) return { x: +x.toFixed(1), y: +y.toFixed(1), tag: h.tagName };
    }
    return null;
  })()`);
}

async function checkRelations() {
  console.log("\n== D. 关系网（选中 / 类型 / 流派 / 搜索 / 拖动 / 缩放 / 复位） ==");
  let page;
  try {
    page = await openPage("#/relations", ".graph-svg .graph-node");
    await sleep(900);
    let st = await page.evaluate(READ_GRAPH);
    eq("relations", "初始：100 节点 / 409 连线 / 100 位人物", { n: st.nodes, e: st.edges, c: st.count }, { n: 100, e: 409, c: "100 位人物" });

    const labels = () => page.evaluate(`[...document.querySelectorAll('.graph-node')].map(n => n.getAttribute('aria-label'))`);
    let all = await labels();
    const simonIdx = all.findIndex((l) => l && l.startsWith("赫伯特·A·西蒙"));
    ok("relations", "找到 赫伯特·A·西蒙 节点（33 条关系）", simonIdx >= 0 && all[simonIdx] === "赫伯特·A·西蒙，33 条关系", all[simonIdx]);

    // --- 选中西蒙 → ego（34 节点 / 113 连线）
    await clickSel(page, ".graph-node", simonIdx, { inner: "circle", settleMs: 420, label: "西蒙节点" });
    st = await page.evaluate(READ_GRAPH);
    eq("relations", "选中西蒙 → ego 34 节点 / 113 连线", { n: st.nodes, e: st.edges }, { n: 34, e: 113 });
    eq("relations", "选中态：badge=自我中心网络 / panel=赫伯特·A·西蒙 / 1 个选中节点", { badge: st.badge, panel: st.panelName, sel: st.selectedNodes }, { badge: "自我中心网络", panel: "赫伯特·A·西蒙", sel: 1 });

    // --- 在 ego 内改选另一位邻居（预期为 威廉·F·魏劳毕，8 条关系 → 9 节点 / 25 连线）
    const ego = (await labels()).map((l, i) => ({ l, i })).filter((x) => x.l && !x.l.startsWith("赫伯特·A·西蒙"));
    ok("relations", "ego 内存在可改选的邻居", ego.length > 0, `候选 ${ego.length} 个，首个=${ego[0]?.l}`);
    if (ego.length) {
      await clickSel(page, ".graph-node", ego[0].i, { inner: "circle", settleMs: 420, label: "ego 邻居节点" });
      st = await page.evaluate(READ_GRAPH);
      eq("relations", "改选邻居 → 9 节点 / 25 连线（威廉·F·魏劳毕 ego）", { n: st.nodes, e: st.edges }, { n: 9, e: 25 });
      ok("relations", "panel 切换为邻居（威廉·F·魏劳毕）", st.panelName === "威廉·F·魏劳毕", st.panelName);
    }

    // --- 取消选中 → 回到全图
    await clickSel(page, ".panel-actions button.btn-ghost", 0, { settleMs: 420, label: "取消选中按钮" });
    st = await page.evaluate(READ_GRAPH);
    eq("relations", "取消选中 → 100 节点 / 409 连线 / badge 消失 / panel 关闭", { n: st.nodes, e: st.edges, badge: st.badge, panel: st.panelName }, { n: 100, e: 409, badge: null, panel: null });

    // --- 类型筛选 5 步（与基线测量同一顺序）
    const chips = await page.evaluate(`[...document.querySelectorAll('.relation-filter .chip')].map(c => c.textContent.trim())`);
    const originIdx = chips.findIndex((t) => t.includes("渊源"));
    const competeIdx = chips.findIndex((t) => t.includes("竞争"));
    ok("relations", "找到「渊源」「竞争」类型筛选项", originIdx >= 0 && competeIdx >= 0, `origin=${chips[originIdx]} compete=${chips[competeIdx]}`);
    const toggle = async (idx) => {
      await clickSel(page, ".relation-filter .chip", idx, { settleMs: 300, label: `类型筛选 ${chips[idx]}` });
      return page.evaluate(READ_GRAPH);
    };
    st = await toggle(originIdx);
    eq("relations", "关闭「渊源」→ 100 节点 / 268 连线", { n: st.nodes, e: st.edges }, { n: 100, e: 268 });
    st = await toggle(competeIdx);
    eq("relations", "再关闭「竞争」→ 186 连线", st.edges, 186);
    st = await toggle(originIdx);
    eq("relations", "恢复「渊源」→ 339 连线", st.edges, 339);
    st = await toggle(competeIdx);
    eq("relations", "恢复「竞争」→ 409 连线", st.edges, 409);
    st = await toggle(originIdx);
    eq("relations", "再关闭「渊源」→ 268 连线", st.edges, 268);

    // --- 流派筛选：行为科学公共行政学（8 人，去掉渊源后 11 组关系）
    const gchips = await page.evaluate(`[...document.querySelectorAll('.filterbar .filter-row:first-child .chip')].map(c => c.textContent.trim())`);
    // 流派 chip 文本 = 名称 + 人数（如「行为科学公共行政学8」）；去掉尾部数字再匹配
    const gIdx = gchips.findIndex((t) => t.replace(/\d+$/, "") === "行为科学公共行政学");
    ok("relations", "找到「行为科学公共行政学」流派筛选", gIdx >= 0, gchips.slice(0, 8).join(" / "));
    if (gIdx >= 0) {
      await clickSel(page, ".filterbar .filter-row:first-child .chip", gIdx, { settleMs: 320, label: "流派筛选" });
      st = await page.evaluate(READ_GRAPH);
      eq("relations", "流派筛选「行为科学公共行政学」→ 8 节点 / 11 连线", { n: st.nodes, e: st.edges }, { n: 8, e: 11 });
      await clickSel(page, ".filterbar .filter-row:first-child .chip", 0, { settleMs: 320, label: "全部流派" });
      st = await page.evaluate(READ_GRAPH);
      eq("relations", "切回「全部」→ 100 节点 / 268 连线", { n: st.nodes, e: st.edges }, { n: 100, e: 268 });
    }

    // --- 搜索定位：西蒙 → 自动进入 ego（26? 当前 268 连线状态下为 23 节点 / 64 连线）
    await typeInto(page, ".people-search input", "西蒙", 420);
    st = await page.evaluate(READ_GRAPH);
    eq("relations", "搜索「西蒙」→ 23 节点 / 64 连线 / panel=赫伯特·A·西蒙", { n: st.nodes, e: st.edges, panel: st.panelName }, { n: 23, e: 64, panel: "赫伯特·A·西蒙" });
    eq("relations", "搜索「西蒙」人数文案 = 2 / 100 位", st.count, "2 / 100 位");
    await backspaceAll(page, ".people-search input", 420);
    st = await page.evaluate(READ_GRAPH);
    eq("relations", "清空搜索 → 100 节点 / 268 连线 / 100 位人物", { n: st.nodes, e: st.edges, c: st.count }, { n: 100, e: 268, c: "100 位人物" });

    // --- 背景拖动平移
    const bg = await graphBackgroundPoint(page);
    ok("relations", "找到 svg 背景空白拖动点", !!bg, bg ? `${bg.tag}@${bg.x},${bg.y}` : "null");
    if (bg) {
      const tr0 = await page.evaluate(`document.querySelector('.graph-svg > g')?.getAttribute('transform')`);
      await drag(page, bg.x, bg.y, bg.x + 110, bg.y + 35);
      const tr1 = await page.evaluate(`document.querySelector('.graph-svg > g')?.getAttribute('transform')`);
      ok("relations", "背景拖动 → transform 平移发生变化", tr1 !== tr0, `${tr0} → ${tr1}`);
      // --- 滚轮缩放
      for (let i = 0; i < 6; i++) {
        await wheel(page, bg.x, bg.y, -120);
        await sleep(30);
      }
      await sleep(240);
      const tr2 = await page.evaluate(`document.querySelector('.graph-svg > g')?.getAttribute('transform')`);
      ok("relations", "滚轮缩放 → transform 的 scale 变化", tr2 !== tr1 && /scale\(/.test(tr2 || ""), `${tr1} → ${tr2}`);
      // --- 复位
      const resetPt = await hitPoint(page, ".graph-reset", 0);
      ok("relations", "找到复位按钮", !!resetPt, resetPt ? `${resetPt.hitTag}@${resetPt.x},${resetPt.y}` : "null");
      if (resetPt) {
        await clickAt(page, resetPt.x, resetPt.y);
        await sleep(300);
        const tr3 = await page.evaluate(`document.querySelector('.graph-svg > g')?.getAttribute('transform')`);
        ok("relations", "复位 → 视图回到 translate(0,0) scale(1)", /translate\(0[,\s]+0\)\s*scale\(1\)/.test(tr3 || ""), tr3);
      }
    }
    eq("relations", "无页面错误", pageErrorsOf(page).length, 0);
  } catch (e) {
    check("relations", "关系网流程", false, String(e.message || e).slice(0, 260));
  } finally {
    try {
      await page?.close();
    } catch {}
  }
}

/* ------------------------------------------------------------------ */
/* E. 时间轴                                                            */
/* ------------------------------------------------------------------ */

const READ_TL = `(() => {
  const sw = document.querySelector('.tl-scrub-window');
  const sr = sw ? sw.getBoundingClientRect() : null;
  const rows = [...document.querySelectorAll('.tl-row')];
  const nameOf = (r) => { const n = r.querySelector('.tl-name'); if (!n) return ''; return [...n.childNodes].filter(c => !(c.nodeType === 1 && c.classList && c.classList.contains('tl-years'))).map(c => c.textContent || '').join('').trim(); };
  return {
    rows: rows.length,
    names: rows.map(nameOf),
    panelName: document.querySelector('.panel-person .panel-name')?.textContent?.trim() ?? null,
    scrubLeft: sr ? +sr.left.toFixed(1) : null,
    scrubWidth: sr ? +sr.width.toFixed(1) : null,
    railThumbTop: (() => { const t = document.querySelector('.tl-rail-thumb'); if (!t) return null; const r = t.getBoundingClientRect(); return +r.top.toFixed(1); })(),
  };
})()`;

const near = (a, b, tol) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= tol;

async function checkTimeline() {
  console.log("\n== E. 时间轴（缩放按钮 / 行选中 / 横窗拖动 / 右把手 / 纵向滑块 / 滚轮 / 搜索） ==");
  let page;
  try {
    page = await openPage("#/timeline", ".timeline-chart .tl-row");
    await sleep(900);
    let st = await page.evaluate(READ_TL);
    eq("timeline", "初始 10 行，首行 尼科洛·马基雅维利", { rows: st.rows, first: st.names[0] }, { rows: 10, first: "尼科洛·马基雅维利" });

    const buttons = await page.evaluate(`[...document.querySelectorAll('.chart-toolbar button')].map((b, i) => ({ i, aria: b.getAttribute('aria-label') || '', text: b.textContent.trim() }))`);
    const btnIdx = (needle) => buttons.findIndex((b) => b.aria.includes(needle) || b.text.includes(needle));
    const plus = btnIdx("放大"), minus = btnIdx("缩小"), reset = btnIdx("复位");
    ok("timeline", "工具栏含 放大/缩小/复位 按钮", plus >= 0 && minus >= 0 && reset >= 0, buttons.map((b) => b.aria || b.text).join(" | "));
    const clickBtn = async (idx, label) => {
      const pt = await hitPoint(page, ".chart-toolbar button", idx);
      if (!pt) {
        check("timeline", `点击 ${label}`, false, "按钮不可点");
        return null;
      }
      await clickAt(page, pt.x, pt.y);
      await sleep(300);
      return page.evaluate(READ_TL);
    };

    // --- 缩放按钮：放大 ×3 → 宽度 590.2 / 472.2 / 377.8；缩小 ×2 → 472.2 / 590.2；复位 → 737.8
    const widths = [];
    for (let i = 0; i < 3; i++) {
      st = await clickBtn(plus, "放大");
      if (st) widths.push(st.scrubWidth);
    }
    for (let i = 0; i < 2; i++) {
      st = await clickBtn(minus, "缩小");
      if (st) widths.push(st.scrubWidth);
    }
    st = await clickBtn(reset, "复位");
    if (st) widths.push(st.scrubWidth);
    const expW = [590.2, 472.2, 377.8, 472.2, 590.2, 737.8];
    ok("timeline", "缩放按钮序列宽度 590.2→472.2→377.8→472.2→590.2→复位 737.8", widths.length === 6 && widths.every((w, i) => near(w, expW[i], 2.5)), widths.join(" → "));

    // --- 行选中 / 取消（pointerup 生效）
    const rowName = st.names[2];
    const rowPt = await hitPoint(page, ".tl-row .tl-name", 2);
    ok("timeline", "找到第 3 行可点击点", !!rowPt, rowPt ? `${rowPt.hitTag}@${rowPt.x},${rowPt.y}` : "null");
    if (rowPt) {
      await clickAt(page, rowPt.x, rowPt.y);
      await sleep(420);
      st = await page.evaluate(READ_TL);
      eq("timeline", `点击第 3 行 → 右侧 panel 显示「${rowName}」`, st.panelName, rowName);
      await clickAt(page, rowPt.x, rowPt.y);
      await sleep(420);
      st = await page.evaluate(READ_TL);
      eq("timeline", "再次点击同一行 → 取消选中（panel 关闭）", st.panelName, null);
    }

    // --- 先缩窄视野（右把手向左拖 170px），再测横窗拖动
    await page.evaluate(`(() => { document.querySelector('.tl-scrub-window').scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); return true; })()`);
    await sleep(320);
    const gripPt = await page.evaluate(`(() => { const g = document.querySelector('.tl-scrub-grip.is-right'); const t = g || document.querySelector('.tl-scrub-window'); const r = t.getBoundingClientRect(); return { x: g ? r.x + r.width / 2 : r.right - 10, y: r.y + r.height / 2 }; })()`);
    let before = await page.evaluate(READ_TL);
    await drag(page, gripPt.x, gripPt.y, gripPt.x - 170, gripPt.y);
    let after = await page.evaluate(READ_TL);
    ok("timeline", "右把手向左拖 170px → 视野窗口变窄", after.scrubWidth < before.scrubWidth - 60, `width ${before.scrubWidth} → ${after.scrubWidth}，left ${before.scrubLeft} → ${after.scrubLeft}`);
    eq("timeline", "拖动右把手时左边界保持不变", near(after.scrubLeft, before.scrubLeft, 2), true);

    // --- 横窗拖动（pan）：向右 90px → scrubLeft 增大；向左 90px → 回到原处
    await page.evaluate(`(() => { document.querySelector('.tl-scrub-window').scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); return true; })()`);
    await sleep(300);
    const winPt = await page.evaluate(`(() => { const r = document.querySelector('.tl-scrub-window').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    before = await page.evaluate(READ_TL);
    await drag(page, winPt.x, winPt.y, winPt.x + 90, winPt.y);
    after = await page.evaluate(READ_TL);
    ok("timeline", "横窗向右拖 90px → scrubLeft 右移（视野平移生效）", after.scrubLeft > before.scrubLeft + 35, `left ${before.scrubLeft} → ${after.scrubLeft}，width ${after.scrubWidth}`);
    await page.evaluate(`(() => { const r = document.querySelector('.tl-scrub-window').getBoundingClientRect(); window.__smokeWinPt = { x: r.x + r.width / 2, y: r.y + r.height / 2 }; return true; })()`);
    const winPt2 = await page.evaluate("window.__smokeWinPt");
    await drag(page, winPt2.x, winPt2.y, winPt2.x - 90, winPt2.y);
    st = await page.evaluate(READ_TL);
    ok("timeline", "横窗向左拖 90px → scrubLeft 回到原处", Math.abs(st.scrubLeft - before.scrubLeft) < 12, `left ${before.scrubLeft} → ${st.scrubLeft}`);

    // --- 右把手向内/向外拖（双向）
    const gripPt2 = await page.evaluate(`(() => { const g = document.querySelector('.tl-scrub-grip.is-right'); const t = g || document.querySelector('.tl-scrub-window'); const r = t.getBoundingClientRect(); return { x: g ? r.x + r.width / 2 : r.right - 10, y: r.y + r.height / 2 }; })()`);
    const w0 = st.scrubWidth;
    await drag(page, gripPt2.x, gripPt2.y, gripPt2.x - 70, gripPt2.y);
    st = await page.evaluate(READ_TL);
    const w1 = st.scrubWidth;
    ok("timeline", "右把手再向左拖 70px → 视野进一步变窄", w1 < w0 - 25, `width ${w0} → ${w1}`);
    const gripPt3 = await page.evaluate(`(() => { const g = document.querySelector('.tl-scrub-grip.is-right'); const t = g || document.querySelector('.tl-scrub-window'); const r = t.getBoundingClientRect(); return { x: g ? r.x + r.width / 2 : r.right - 10, y: r.y + r.height / 2 }; })()`);
    await drag(page, gripPt3.x, gripPt3.y, gripPt3.x + 70, gripPt3.y);
    st = await page.evaluate(READ_TL);
    ok("timeline", "右把手向右拖 70px → 视野变宽", st.scrubWidth > w1 + 20, `width ${w1} → ${st.scrubWidth}`);

    // --- 纵向滑块拖动 → 切换显示的十位人物
    await page.evaluate(`(() => { document.querySelector('.tl-rail').scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); return true; })()`);
    await sleep(320);
    const rail = await page.evaluate(`(() => { const r = document.querySelector('.tl-rail-thumb').getBoundingClientRect(); const t = document.querySelector('.tl-rail').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, trackH: t.height }; })()`);
    before = await page.evaluate(READ_TL);
    const delta = Math.max(60, Math.min(110, (rail.trackH || 360) * 0.3));
    await drag(page, rail.x, rail.y, rail.x, rail.y + delta);
    after = await page.evaluate(READ_TL);
    ok("timeline", "纵向滑块向下拖 → 首行人物切换", after.names[0] !== before.names[0], `${before.names[0]} → ${after.names[0]}`);
    const rail2 = await page.evaluate("(() => { const r = document.querySelector('.tl-rail-thumb').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
    await drag(page, rail2.x, rail2.y, rail2.x, rail2.y - delta);
    st = await page.evaluate(READ_TL);
    ok("timeline", "纵向滑块拖回 → 首行人物恢复", st.names[0] === before.names[0], `${after.names[0]} → ${st.names[0]}`);

    // --- 滚轮缩放（在 tll-stage 上滚动）
    await page.evaluate(`(() => { document.querySelector('.tl-stage').scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); return true; })()`);
    await sleep(320);
    const stage = await page.evaluate(`(() => { const r = document.querySelector('.tl-stage').getBoundingClientRect(); return { x: r.x + r.width * 0.5, y: r.y + r.height * 0.42 }; })()`);
    before = await page.evaluate(READ_TL);
    for (let i = 0; i < 6; i++) {
      await wheel(page, stage.x, stage.y, -100);
      await sleep(30);
    }
    await sleep(260);
    st = await page.evaluate(READ_TL);
    const wIn = st.scrubWidth;
    ok("timeline", "滚轮向上（-100 ×6）→ 视野变窄（缩放生效）", wIn < before.scrubWidth * 0.85, `width ${before.scrubWidth} → ${wIn}`);
    for (let i = 0; i < 6; i++) {
      await wheel(page, stage.x, stage.y, 100);
      await sleep(30);
    }
    await sleep(260);
    const wOut = (await page.evaluate(READ_TL)).scrubWidth;
    ok("timeline", "滚轮向下（+100 ×6）→ 视野变宽", wOut > wIn * 1.1, `width ${wIn} → ${wOut}`);

    // --- 搜索过滤
    await typeInto(page, ".people-search input", "西蒙", 360);
    st = await page.evaluate(READ_TL);
    eq("timeline", "搜索「西蒙」→ 2 行", st.rows, 2);
    ok("timeline", "筛选结果首行为 赫伯特·A·西蒙", (st.names[0] || "").includes("赫伯特·A·西蒙"), st.names.join(" / ").slice(0, 80));
    eq("timeline", "无页面错误", pageErrorsOf(page).length, 0);
  } catch (e) {
    check("timeline", "时间轴流程", false, String(e.message || e).slice(0, 260));
  } finally {
    try {
      await page?.close();
    } catch {}
  }
}

/* ------------------------------------------------------------------ */
/* F. 人物页                                                            */
/* ------------------------------------------------------------------ */

async function checkPerson() {
  console.log("\n== F. 人物页（TOC 滚动 / 关系树展开 / 下一位翻页） ==");
  let page;
  try {
    page = await openPage("#/p/herbert-simon", ".person-page .person-section");
    await sleep(800);
    const name0 = await page.evaluate(`document.querySelector('.person-name')?.textContent?.trim() ?? null`);
    eq("person", "初始人物", name0, "赫伯特·A·西蒙");

    // --- TOC 锚点：点击「学术著作」→ 平滑滚动到 #sec-works 附近
    await page.evaluate("window.scrollTo(0, 0)");
    await sleep(300);
    const tocPt = await hitPoint(page, '.toc a[href="#sec-works"]', 0);
    ok("person", "TOC 含可点击的 #sec-works 链接", !!tocPt, tocPt ? `${tocPt.hitTag}@${tocPt.x},${tocPt.y}` : "null");
    if (tocPt) {
      await clickAt(page, tocPt.x, tocPt.y);
      await sleep(1200);
      const s = await page.evaluate(`(() => { const el = document.querySelector('#sec-works'); return { top: el ? +el.getBoundingClientRect().top.toFixed(1) : null, y: +window.scrollY.toFixed(0) }; })()`);
      ok("person", "点击 TOC「学术著作」→ 页面滚动到 #sec-works（顶部进入视口上部）", s.y > 150 && s.top !== null && s.top > -80 && s.top < 280, `scrollY=${s.y} sectionTop=${s.top}`);
    }

    // --- 关系树：展开「竞争」→ 列出库内邻居 + 库外条目；再收起
    await page.evaluate("window.scrollTo(0, 0)");
    await sleep(250);
    if (data) {
      const expComp = data.byKey.get("herbert-simon").competitions.length + (data.det["herbert-simon"]?.externalRelations?.competitions || []).length;
      const compPt = await hitPoint(page, ".rt-competitions .rt-head", 0);
      ok("person", "找到「竞争」关系组标题", !!compPt, compPt ? `${compPt.hitTag}@${compPt.x},${compPt.y}` : "null");
      if (compPt) {
        await clickAt(page, compPt.x, compPt.y);
        await sleep(380);
        const s1 = await page.evaluate(`(() => { const g = document.querySelector('.rt-competitions'); return { open: g.classList.contains('is-open'), items: g.querySelectorAll('.rt-list li').length }; })()`);
        eq("person", "展开「竞争」→ 列表条目数 = 库内 1 + 库外 读数据", { open: s1.open, items: s1.items }, { open: true, items: expComp });
        // 再点一次收起
        const p2 = await hitPoint(page, ".rt-competitions .rt-head", 0);
        if (p2) {
          await clickAt(page, p2.x, p2.y);
          await sleep(380);
          const s2 = await page.evaluate(`(() => { const g = document.querySelector('.rt-competitions'); return { open: g.classList.contains('is-open'), items: g.querySelectorAll('.rt-list li').length }; })()`);
          eq("person", "再点收起「竞争」", s2, { open: false, items: 0 });
        }
      }
    }

    // --- 下一位翻页
    const nextPt = await hitPoint(page, ".person-pager a.next", 0);
    ok("person", "找到「下一位」翻页链接", !!nextPt, nextPt ? `${nextPt.hitTag}@${nextPt.x},${nextPt.y}` : "null");
    if (nextPt) {
      await clickAt(page, nextPt.x, nextPt.y);
      let changed = false;
      let newName = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 6000) {
        newName = await page.evaluate(`document.querySelector('.person-name')?.textContent?.trim() ?? null`);
        if (newName && newName !== name0) {
          changed = true;
          break;
        }
        await sleep(40);
      }
      await sleep(320);
      const nav = await page.evaluate(`({ hash: location.hash, sections: document.querySelectorAll('.person-section').length })`);
      ok("person", "点击「下一位」→ 人物切换且 hash 更新", changed && nav.hash.startsWith("#/p/") && nav.hash !== "#/p/herbert-simon", `${name0} → ${newName}，${nav.hash}`);
      ok("person", "新人物页已渲染（≥1 个 person-section）", nav.sections >= 1, `sections=${nav.sections}`);
    }
    eq("person", "无页面错误", pageErrorsOf(page).length, 0);
  } catch (e) {
    check("person", "人物页流程", false, String(e.message || e).slice(0, 260));
  } finally {
    try {
      await page?.close();
    } catch {}
  }
}

/* ------------------------------------------------------------------ */
/* G. 对比页                                                            */
/* ------------------------------------------------------------------ */

const READ_CMP = `(() => ({
  cards: document.querySelectorAll('.picker-card').length,
  selected: [...document.querySelectorAll('.picker-card[aria-pressed="true"] .picker-name')].map(e => e.textContent.trim()),
  table: !!document.querySelector('.compare-table'),
  tbodyRows: document.querySelectorAll('.compare-table tbody tr').length,
  cols: document.querySelectorAll('.compare-table thead th').length,
  count: document.querySelector('.people-search-count')?.textContent?.trim() ?? null,
  activeCards: document.querySelectorAll('.picker-card.is-active').length,
  hash: location.hash,
  // 选中顺序以 URL ids 为准（DOM 卡片按站点人物顺序排列，不等于选中顺序；Compare.tsx:103-127 slice(-3) 作用于 URL 顺序）
  ids: (() => { const m = /[?&]ids=([^&]*)/.exec(location.hash); return m ? m[1].split(",").filter(Boolean).map(decodeURIComponent) : []; })(),
}))()`;

async function checkCompare() {
  console.log("\n== G. 对比页（候选人搜索 / 加入第 4 人 / 移除） ==");
  let page;
  try {
    page = await openPage("#/compare?ids=herbert-simon,max-weber,aaron-wildavsky", ".compare-page .picker-card");
    await sleep(700);
    let st = await page.evaluate(READ_CMP);
    eq("compare", "初始 100 张候选卡 / 已选 3 人 / activeCards=3", { c: st.cards, s: st.selected.length, a: st.activeCards }, { c: 100, s: 3, a: 3 });
    eq("compare", "对照表存在：7 行 × 4 列", { t: st.table, r: st.tbodyRows, c: st.cols }, { t: true, r: 7, c: 4 });
    const beforeIds = st.ids;
    eq("compare", "初始选中顺序（URL ids）= herbert-simon, max-weber, aaron-wildavsky", beforeIds, ["herbert-simon", "max-weber", "aaron-wildavsky"]);

    // --- 候选人搜索
    await typeInto(page, ".compare-picker .people-search input", "西蒙", 360);
    st = await page.evaluate(READ_CMP);
    eq("compare", "候选人搜索「西蒙」→ 4 张卡（2 命中 + 3 已选去重）", st.cards, 4);
    eq("compare", "候选人计数 = 2 / 100 位", st.count, "2 / 100 位");
    await backspaceAll(page, ".compare-picker .people-search input", 360);
    st = await page.evaluate(READ_CMP);
    eq("compare", "清空搜索 → 100 张候选卡 / 100 位人物", { c: st.cards, cnt: st.count }, { c: 100, cnt: "100 位人物" });

    // --- 加入第 4 人：挤掉最早的一位（URL 顺序第一位）
    const pick = await page.evaluate(`(() => { const els = [...document.querySelectorAll('.picker-card')]; const i = els.findIndex(e => e.getAttribute('aria-pressed') !== 'true'); return { i, name: els[i]?.querySelector('.picker-name')?.textContent?.trim() ?? null }; })()`);
    // 名称 → slug 映射（用于把 URL ids 顺序与 DOM/搜索里的中文名对上）
    const idxPeople = JSON.parse(readFileSync(path.join(DATA_DIR, "index.json"), "utf8")).people || [];
    const slugOfName = new Map(idxPeople.map((p) => [p.name, p.slug]));
    ok("compare", "找到未选中的候选卡", pick.i >= 0 && !!pick.name, `${pick.name}（index ${pick.i}）`);
    if (pick.i >= 0) {
      await clickSel(page, ".picker-card", pick.i, { settleMs: 420, label: `候选卡 ${pick.name}` });
      st = await page.evaluate(READ_CMP);
      eq("compare", "加入第 4 人 → 仍为 3 人、包含新加入者", { len: st.selected.length, has: st.selected.includes(pick.name) }, { len: 3, has: true });
      // 语义：选中顺序 = URL ids 顺序；加入新人 = [...ids, newSlug].slice(-3) → 原 ids 第一位（赫伯特·A·西蒙）被挤出，原后两位保留
      const newSlug = slugOfName.get(pick.name);
      const expIds = [...beforeIds, newSlug].slice(-3);
      ok("compare", "最早选中者被挤出（URL 顺序 = 原后两位 + 新加入者；原第一位被挤出）", st.ids.length === 3 && st.ids[0] === expIds[0] && st.ids[1] === expIds[1] && st.ids[2] === expIds[2] && !st.ids.includes(beforeIds[0]) && st.selected.includes(pick.name), `${beforeIds.join(",")} → ${st.ids.join(",")}（新加入 ${newSlug}）`);
      eq("compare", "对照表 7 行 × 4 列 / URL ids 含新人物 slug", { r: st.tbodyRows, c: st.cols, url: st.hash.includes(`ids=${expIds.join(",")}`) && !!newSlug && st.ids[2] === newSlug }, { r: 7, c: 4, url: true });
      // 移除刚加入者
      const rmIdx = await page.evaluate(`(() => { const els = [...document.querySelectorAll('.picker-card')]; return els.findIndex(e => e.getAttribute('aria-pressed') === 'true' && e.querySelector('.picker-name')?.textContent?.trim() === ${JSON.stringify(pick.name)}); })()`);
      ok("compare", "找到刚加入的已选卡片", rmIdx >= 0, `index ${rmIdx}`);
      if (rmIdx >= 0) {
        await clickSel(page, ".picker-card", rmIdx, { settleMs: 420, label: "移除刚加入的卡片" });
        st = await page.evaluate(READ_CMP);
        eq("compare", "移除后者 → 剩 2 人、不再包含它", { len: st.selected.length, has: st.selected.includes(pick.name) }, { len: 2, has: false });
        eq("compare", "对照表列数随人数变为 3（维度 + 2 人），行数仍 7", { r: st.tbodyRows, c: st.cols, t: st.table }, { r: 7, c: 3, t: true });
      }
    }
    eq("compare", "无页面错误", pageErrorsOf(page).length, 0);
  } catch (e) {
    check("compare", "对比页流程", false, String(e.message || e).slice(0, 260));
  } finally {
    try {
      await page?.close();
    } catch {}
  }
}

/* ------------------------------------------------------------------ */
/* H. SPA 导航                                                          */
/* ------------------------------------------------------------------ */

async function checkSpa() {
  console.log("\n== H. SPA 导航（首页卡片 → 人物页 → 导航 → 关系网） ==");
  let page;
  try {
    page = await openPage("#/", ".home .card-grid > *");
    await sleep(500);
    const cardPt = await hitPoint(page, ".home .card-grid > *", 0);
    ok("spa", "找到首页第一张人物卡片", !!cardPt, cardPt ? `${cardPt.hitTag}@${cardPt.x},${cardPt.y}` : "null");
    if (cardPt) {
      await clickAt(page, cardPt.x, cardPt.y);
      let okNav = false;
      const t0 = Date.now();
      while (Date.now() - t0 < 8000) {
        const s = await page.evaluate(`({ hash: location.hash, name: document.querySelector('.person-name')?.textContent?.trim() ?? null })`);
        if (s.hash.startsWith("#/p/") && s.name) {
          okNav = true;
          break;
        }
        await sleep(50);
      }
      await sleep(500);
      const s = await page.evaluate(`({ hash: location.hash, name: document.querySelector('.person-name')?.textContent?.trim() ?? null, sections: document.querySelectorAll('.person-section').length })`);
      ok("spa", "点击人物卡片 → 人物页渲染（hash #/p/…）", okNav && s.sections >= 1, `${s.hash} / ${s.name} / sections=${s.sections}`);
    }
    // 导航到关系网（点击页头导航链接）
    const navPt = await hitPoint(page, 'a[href="#/relations"]', 0);
    ok("spa", "找到页头「关系网」导航链接", !!navPt, navPt ? `${navPt.hitTag}@${navPt.x},${navPt.y}` : "null");
    if (navPt) {
      await clickAt(page, navPt.x, navPt.y);
      let ready = false;
      const t0 = Date.now();
      while (Date.now() - t0 < 8000) {
        const n = await page.evaluate(`document.querySelectorAll('.graph-svg .graph-node').length`);
        if (n === 100) {
          ready = true;
          break;
        }
        await sleep(60);
      }
      await sleep(420);
      const g = await page.evaluate(READ_GRAPH);
      ok("spa", "点击「关系网」→ 100 节点 / 409 连线 / hash=#/relations", ready && g.nodes === 100 && g.edges === 409 && (await page.evaluate("location.hash")) === "#/relations", `nodes=${g.nodes} edges=${g.edges} hash=${await page.evaluate("location.hash")}`);
    }
    eq("spa", "无页面错误", pageErrorsOf(page).length, 0);
  } catch (e) {
    check("spa", "SPA 导航流程", false, String(e.message || e).slice(0, 260));
  } finally {
    try {
      await page?.close();
    } catch {}
  }
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */

const startedAt = new Date();
console.log(`[smoke] dist=${DIST} port=${PORT} cdp=${CDP_PORT} data=${DATA_DIR} skip=${[...SKIP].join(",") || "-"}`);
if (!SKIP_GROUP("data")) checkData();

let fatal = null;
try {
  if (!existsSync(path.join(DIST, "index.html"))) throw new Error(`dist not found: ${DIST}（先构建或传 --dist）`);
  mkdirSync(CHROME_DIR, { recursive: true });
  server = await startStaticServer(DIST, PORT);
  chrome = await launchChrome({ port: CDP_PORT, userDataDir: CHROME_DIR });
  cdp = new CDP(chrome.wsUrl);
  await cdp.connect();
  console.log(`[smoke] chrome=${chrome.browser || "?"} node=${process.version}`);

  if (!SKIP_GROUP("routes")) await checkRoutes();
  if (!SKIP_GROUP("search")) await checkSearch();
  if (!SKIP_GROUP("relations")) await checkRelations();
  if (!SKIP_GROUP("timeline")) await checkTimeline();
  if (!SKIP_GROUP("person")) await checkPerson();
  if (!SKIP_GROUP("compare")) await checkCompare();
  if (!SKIP_GROUP("spa")) await checkSpa();
} catch (e) {
  fatal = e.stack || e.message;
  console.error("[smoke] FATAL:", fatal);
} finally {
  try {
    await cdp?.close();
  } catch {}
  try {
    await chrome?.close();
  } catch {}
  try {
    await server?.close();
  } catch {}
}

const failed = results.filter((r) => !r.ok);
const groups = [...new Set(results.map((r) => r.group))];
const summary = {
  startedAt: startedAt.toISOString(),
  finishedAt: new Date().toISOString(),
  dist: DIST,
  chrome: chrome?.browser || null,
  node: process.version,
  total: results.length,
  passed: results.length - failed.length,
  failed: failed.length,
  fatal,
  byGroup: Object.fromEntries(groups.map((g) => [g, { total: results.filter((r) => r.group === g).length, failed: results.filter((r) => r.group === g && !r.ok).length }])),
};
try {
  mkdirSync(path.dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ summary, results }, null, 2));
} catch {}
console.log(`\n[smoke] ${summary.passed}/${summary.total} 通过，${summary.failed} 失败${fatal ? "（FATAL）" : ""} → ${OUT}`);
if (failed.length) {
  console.log("[smoke] 失败项：");
  for (const f of failed) console.log(`  ✗ [${f.group}] ${f.name} — ${typeof f.detail === "string" ? f.detail : JSON.stringify(f.detail)}`);
}
process.exitCode = failed.length || fatal ? 1 : 0;

/**
 * benchmarks/bench-e2e.mjs
 * End-to-end browser benchmark of the built static site using headless Chrome + raw CDP.
 *
 * Usage:
 *   node benchmarks/bench-e2e.mjs --dist .tmp-bench/baseline-dist --out .tmp-bench/bench-baseline.json --label baseline
 *   node benchmarks/bench-e2e.mjs --dist dist --out .tmp-bench/bench-final.json --label final --runs 7
 *   node benchmarks/bench-e2e.mjs --only routes,search --runs 3        # subset while iterating
 *
 * Notes / methodology
 *  - Each cold route load uses a brand-new page target (fresh JS context, HTTP cache disabled),
 *    viewport 1440x900, headless=new. "readyAt" = page performance.now() when the route's main
 *    content selector first exists + two rAFs (measured in-page; includes HTML fetch, JS parse/
 *    execute, React render and layout; excludes network latency of a remote host — localhost).
 *  - Interactions are measured in-page with window.__benchArm(type): time from window capture
 *    to bubble-end (React handler + synchronous commit), after a setTimeout(0), and after the
 *    next rAF. Drags record rAF frame gaps and longtask entries (PerformanceObserver).
 *  - The bench static server serves files UNCOMPRESSED with cache-control: no-store.
 *    Bundle sizes are measured separately on disk (see bench-build.mjs / RESULTS.md).
 */
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import {
  startStaticServer,
  launchChrome,
  CDP,
  Page,
  sleep,
  describe,
  fmt,
  parseArgs,
} from "./lib/harness.mjs";

const args = parseArgs();
const DIST = path.resolve(args.dist || "benchmarks/snapshot/baseline-dist");
const OUT = path.resolve(args.out || "benchmarks/results/bench-e2e-baseline.json");
const LABEL = args.label || path.basename(DIST);
const PORT = Number(args.port || 4173);
const CDP_PORT = Number(args.cdpPort || 9333);
const WORK_DIR = path.resolve(ROOT, args.work || "benchmarks/.work");
const RUNS = Number(args.runs || 7);
const INTER_RUNS = Number(args.interRuns || 3);
const ONLY = args.only ? String(args.only).split(",").map((s) => s.trim()).filter(Boolean) : null;
const WANT = (name) => !ONLY || ONLY.includes(name);

const ROUTES = [
  { name: "home", hash: "#/", sel: ".home .card-grid > *" },
  { name: "timeline", hash: "#/timeline", sel: ".timeline-chart .tl-row" },
  { name: "relations", hash: "#/relations", sel: ".graph-svg .graph-node" },
  { name: "compare", hash: "#/compare?ids=herbert-simon,max-weber,aaron-wildavsky", sel: ".compare-page .picker-card" },
  { name: "person", hash: "#/p/herbert-simon", sel: ".person-page .person-section" },
  { name: "person-hit", hash: "#/p/herbert-simon?q=" + encodeURIComponent("有限理性"), sel: ".person-page .person-section" },
  { name: "about", hash: "#/about", sel: ".about-page .about-section" },
];

const result = {
  meta: {
    label: LABEL,
    dist: DIST,
    startedAt: new Date().toISOString(),
    runs: RUNS,
    interRuns: INTER_RUNS,
    viewport: { width: 1440, height: 900 },
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    chrome: null,
    sel: Object.fromEntries(ROUTES.map((r) => [r.name, r.sel])),
  },
};

function save() {
  mkdirSync(path.dirname(OUT), { recursive: true });
  result.meta.updatedAt = new Date().toISOString();
  writeFileSync(OUT, JSON.stringify(result, null, 2));
}

const log = (...a) => console.log(...a);

/* ------------------------------------------------------------------ */
/* low-level input helpers                                             */
/* ------------------------------------------------------------------ */

function extendCdp(cdp) {
  return {
    mouse: (page, type, x, y, extra = {}) =>
      cdp.send("Input.dispatchMouseEvent", { type, x, y, ...extra }, page.sessionId),
    click: async (page, x, y) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, page.sessionId);
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 },
        page.sessionId,
      );
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 },
        page.sessionId,
      );
    },
    wheel: (page, x, y, deltaY) =>
      cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY }, page.sessionId),
    insertText: (page, text) => cdp.send("Input.insertText", { text }, page.sessionId),
    key: async (page, key, code, vk, modifiers = 0) => {
      await cdp.send(
        "Input.dispatchKeyEvent",
        { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers },
        page.sessionId,
      );
      await cdp.send(
        "Input.dispatchKeyEvent",
        { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers },
        page.sessionId,
      );
    },
  };
}

/**
 * Ensure element `index` of `selector` is inside the viewport and return its click point.
 * `inner` optionally selects a descendant (e.g. "circle" inside a graph node <g>) whose centre is used.
 */
async function ensureAndPoint(page, selector, index = 0, { inner = null, scroll = "center", settleMs = 220 } = {}) {
  const selJ = JSON.stringify(selector);
  const innerJ = JSON.stringify(inner);
  const probe = `(() => {
    const els = document.querySelectorAll(${selJ});
    const el = els[${index}];
    if (!el) return { missing: true, count: els.length };
    const r = el.getBoundingClientRect();
    return { missing: false, count: els.length, top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: innerWidth, vh: innerHeight, text: (el.textContent || '').trim().slice(0, 80), aria: el.getAttribute('aria-label') };
  })()`;
  let p = await page.evaluate(probe);
  if (p.missing) throw new Error(`element not found: ${selector}[${index}] (count=${p.count})`);
  const inView = p.top >= 76 && p.bottom <= p.vh - 8 && p.left >= 0 && p.right <= p.vw;
  if (!inView) {
    await page.evaluate(`(() => {
      const el = document.querySelectorAll(${selJ})[${index}];
      el.scrollIntoView({ block: ${JSON.stringify(scroll)}, inline: "center", behavior: "instant" });
    })()`);
    await sleep(settleMs);
  }
  await sleep(40);
  let point = await page.evaluate(`(() => {
    const el = document.querySelectorAll(${selJ})[${index}];
    if (!el) return null;
    let t = el;
    if (${innerJ}) { t = el.querySelector(${innerJ}) || el; }
    const r = t.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    const e = document.elementFromPoint(x, y);
    const o = e && e.closest ? e.closest(${selJ}) : null;
    const all = document.querySelectorAll(${selJ});
    return { x, y, w: r.width, h: r.height, top: r.top, left: r.left, scrollY: window.scrollY, text: (el.textContent || '').trim().slice(0, 80), aria: el.getAttribute('aria-label'), hitIndex: o ? [...all].indexOf(o) : -1, hitTag: e ? e.tagName + '.' + (e.getAttribute('class') || '') : null };
  })()`);
  if (!point) throw new Error(`element vanished: ${selector}[${index}]`);
  // The exact centre may be covered by an overlay (e.g. a graph legend over a node, a sticky bar).
  // Scan a few points inside the target's box and, if needed, nudge the scroll until the point really hits it.
  if (point.hitIndex !== index) {
    const fix = await page.evaluate(`(async () => {
      const els = document.querySelectorAll(${selJ});
      const el = els[${index}];
      if (!el) return null;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const cands = () => {
        let t = el;
        if (${innerJ}) t = el.querySelector(${innerJ}) || el;
        const r = t.getBoundingClientRect();
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
        const rad = Math.min(r.width, r.height) / 2;
        const offs = [[0, 0], [0, -0.55], [0, 0.55], [-0.55, 0], [0.55, 0], [0.35, -0.35], [-0.35, -0.35], [0.35, 0.35], [-0.35, 0.35]];
        return offs.map(([dx, dy]) => ({ x: cx + dx * rad, y: cy + dy * rad })).filter((c) => c.x > 2 && c.x < innerWidth - 2 && c.y > 80 && c.y < innerHeight - 2);
      };
      const check = () => {
        for (const c of cands()) {
          const e = document.elementFromPoint(c.x, c.y);
          const o = e && e.closest ? e.closest(${selJ}) : null;
          if (o === el) return c;
        }
        return null;
      };
      let c = check();
      if (c) return { x: c.x, y: c.y, scrollY: window.scrollY, fixed: true };
      const base = window.scrollY;
      const maxY = Math.max(0, document.documentElement.scrollHeight - innerHeight);
      for (const dy of [100, 200, 320, -100, -220, -340]) {
        window.scrollTo(0, Math.max(0, Math.min(maxY, base + dy)));
        await wait(70);
        c = check();
        if (c) return { x: c.x, y: c.y, scrollY: window.scrollY, fixed: true };
      }
      window.scrollTo(0, base);
      await wait(70);
      return null;
    })()`);
    if (fix) {
      point = { ...point, x: fix.x, y: fix.y, scrollY: fix.scrollY, hitIndex: index, hitTag: "fixed", fixed: true };
      await sleep(60);
    }
  }
  if (point.x < 0 || point.x > 1440 || point.y < 0 || point.y > 900) {
    throw new Error(`click point out of viewport for ${selector}[${index}]: ${JSON.stringify(point)}`);
  }
  return point;
}

/** Click an element via a real CDP mouse click, with in-page arm() timing around it. */
async function clickTimed(ctx, page, selector, { index = 0, inner = null, settleMs = 220, afterMs = 0, armType = "click", scroll = "center" } = {}) {
  const pt = await ensureAndPoint(page, selector, index, { inner, scroll, settleMs });
  await page.evaluate(`window.__benchArm(${JSON.stringify(armType)})`);
  await ctx.click(page, pt.x, pt.y);
  const arm = await page.waitFor("window.__armResult", { timeoutMs: 30000, intervalMs: 10 });
  if (afterMs) await sleep(afterMs);
  return { ...arm, target: { text: pt.text, aria: pt.aria, x: +pt.x.toFixed(1), y: +pt.y.toFixed(1), hitIndex: pt.hitIndex, hitTag: pt.hitTag, scrollY: pt.scrollY, fixed: !!pt.fixed } };
}

/** Type `text` into whatever element is focused (real Input.insertText), timed via arm('input'). */
async function typeTimed(ctx, page, text, { afterMs = 50 } = {}) {
  await page.evaluate(`window.__benchArm('input')`);
  await ctx.insertText(page, text);
  const arm = await page.waitFor("window.__armResult", { timeoutMs: 30000, intervalMs: 10 });
  if (afterMs) await sleep(afterMs);
  return arm;
}

/** Select all text in the focused input and delete it with a real Backspace key press. */
async function clearFocused(ctx, page, selector) {
  await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select(); })()`);
  await sleep(20);
  await ctx.key(page, "Backspace", "Backspace", 8);
  await sleep(60);
  return page.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
}

function frameStats(res, longtasksBefore = [], allLongtasks = []) {
  const gaps = res.gaps || [];
  const sorted = [...gaps].sort((a, b) => a - b);
  const sum = gaps.reduce((a, b) => a + b, 0);
  const newLt = allLongtasks.slice(longtasksBefore);
  return {
    frames: res.frames,
    duration: res.duration,
    maxGap: res.maxGap,
    avgGap: gaps.length ? +(sum / gaps.length).toFixed(2) : null,
    p95Gap: sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(2) : null,
    dropped25: gaps.filter((g) => g > 25).length,
    dropped50: gaps.filter((g) => g > 50).length,
    longtasks: newLt.map((t) => ({ start: t.start, dur: t.dur })),
    longtaskCount: newLt.length,
    longtaskSum: newLt.reduce((a, t) => a + t.dur, 0),
    longtaskMax: newLt.length ? Math.max(...newLt.map((t) => t.dur)) : 0,
  };
}

async function longtasks(page) {
  return page.evaluate("window.__bench.longtasks");
}

async function dragFrames(ctx, page, { x0, y0, x1, y1, steps = 18, stepMs = 16, armAt = -1, armType = "pointermove", release = true }) {
  const ltBefore = await page.evaluate("window.__bench.longtasks.length");
  // Baseline TimelineChart starts a text selection while dragging the scrub window; the NEXT
  // drag then triggers a native dragstart -> pointercancel and the drag dies. Clear the
  // selection before every drag so each trial starts from the same clean state (see RESULTS.md).
  await page.evaluate("(() => { try { window.getSelection()?.removeAllRanges(); } catch (e) {} return true; })()");
  await page.evaluate("window.__benchFramesStart()");
  await ctx.mouse(page, "mouseMoved", x0, y0);
  await ctx.mouse(page, "mousePressed", x0, y0, { button: "left", buttons: 1, clickCount: 1 });
  await sleep(34);
  let armRes = null;
  for (let i = 1; i <= steps; i++) {
    const x = x0 + ((x1 - x0) * i) / steps;
    const y = y0 + ((y1 - y0) * i) / steps;
    if (i === armAt) await page.evaluate(`window.__benchArm(${JSON.stringify(armType)})`);
    await ctx.mouse(page, "mouseMoved", x, y, { button: "left", buttons: 1 });
    if (i === armAt) armRes = await page.waitFor("window.__armResult", { timeoutMs: 30000, intervalMs: 10 });
    await sleep(stepMs);
  }
  await sleep(60);
  if (release) await ctx.mouse(page, "mouseReleased", x1, y1, { button: "left", buttons: 0, clickCount: 1 });
  await sleep(100);
  await page.evaluate("(() => { try { window.getSelection()?.removeAllRanges(); } catch (e) {} return true; })()");
  const frames = await page.evaluate("window.__benchFramesStop()");
  const lt = await longtasks(page);
  return { frames, armRes, stats: frameStats(frames, ltBefore, lt) };
}

/* ------------------------------------------------------------------ */
/* page state readers                                                  */
/* ------------------------------------------------------------------ */

const READ_HOME = `(() => ({
  cards: document.querySelectorAll('.home .card-grid > *').length,
  stats: [...document.querySelectorAll('.stats .stat')].map(e => e.textContent.trim().replace(/\\s+/g, ' ')),
  title: document.title,
  htmlLen: document.documentElement.outerHTML.length,
  domNodes: document.getElementsByTagName('*').length,
}))()`;

function infoExpression(routeName) {
  switch (routeName) {
    case "home":
      return READ_HOME;
    case "timeline":
      return `(() => ({
        rows: document.querySelectorAll('.tl-row').length,
        names: [...document.querySelectorAll('.tl-row .tl-name')].slice(0, 10).map(e => e.textContent.trim()),
        peopleCount: [...document.querySelectorAll('.tl-row')].length,
        htmlLen: document.documentElement.outerHTML.length,
        domNodes: document.getElementsByTagName('*').length,
      }))()`;
    case "relations":
      return `(() => ({
        nodes: document.querySelectorAll('.graph-node').length,
        edges: document.querySelectorAll('.graph-svg path[marker-end]').length,
        count: document.querySelector('.people-search-count')?.textContent?.trim() ?? null,
        idle: (document.querySelector('.panel-idle')?.textContent ?? '').trim().replace(/\\s+/g, ' ').slice(0, 120),
        htmlLen: document.documentElement.outerHTML.length,
        domNodes: document.getElementsByTagName('*').length,
      }))()`;
    case "compare":
      return `(() => ({
        cards: document.querySelectorAll('.picker-card').length,
        selected: [...document.querySelectorAll('.picker-card[aria-pressed="true"] .picker-name')].map(e => e.textContent.trim()),
        table: !!document.querySelector('.compare-table'),
        tbodyRows: document.querySelectorAll('.compare-table tbody tr').length,
        htmlLen: document.documentElement.outerHTML.length,
        domNodes: document.getElementsByTagName('*').length,
      }))()`;
    case "person":
    case "person-hit":
      return `(() => ({
        name: document.querySelector('.person-name')?.textContent?.trim() ?? null,
        sections: document.querySelectorAll('.person-section').length,
        thoughtBlocks: document.querySelectorAll('.thought-block').length,
        rtGroups: document.querySelectorAll('.rt-group').length,
        marks: document.querySelectorAll('mark').length,
        hitBanner: !!document.querySelector('.hit-banner'),
        htmlLen: document.documentElement.outerHTML.length,
        domNodes: document.getElementsByTagName('*').length,
      }))()`;
    case "about":
      return `(() => ({
        sections: document.querySelectorAll('.about-section').length,
        title: document.querySelector('.page-title')?.textContent?.trim() ?? null,
        htmlLen: document.documentElement.outerHTML.length,
        domNodes: document.getElementsByTagName('*').length,
      }))()`;
    default:
      return "({})";
  }
}

/* ------------------------------------------------------------------ */
/* section: cold route loads                                           */
/* ------------------------------------------------------------------ */

async function coldLoad(ctx, server, route) {
  const page = await Page.create(ctx.cdp);
  try {
    await page.goto(server.url + route.hash, { timeoutMs: 40000 });
    await page.waitFor(`window.__bench && document.querySelector(${JSON.stringify(route.sel)}) && window.__bench.readyAt !== null`, {
      timeoutMs: 40000,
      intervalMs: 8,
    });
    // Snapshot taken the moment the route content became ready: which JS was needed on the
    // critical path (first-screen JS) vs. what got prefetched afterwards (stable cumulative JS).
    const early = await page.evaluate(`(() => {
      const res = performance.getEntriesByType('resource');
      const js = res.filter(r => /\\.js(\\?|$)/.test(r.name) || r.initiatorType === 'script');
      const paint = performance.getEntriesByType('paint').map(p => ({ name: p.name, t: +p.startTime.toFixed(1) }));
      return { jsCount: js.length, jsEncoded: js.reduce((a, r) => a + (r.encodedBodySize || 0), 0), jsNames: js.map(r => r.name.split('/').pop()), resCount: res.length, paint };
    })()`);
    await sleep(650);
    const data = await page.evaluate(`(() => {
      const b = window.__bench;
      const nav = performance.getEntriesByType('navigation')[0];
      const res = performance.getEntriesByType('resource').map(r => ({ name: r.name.split('/').pop(), initiatorType: r.initiatorType, encodedBodySize: r.encodedBodySize || 0, decodedBodySize: r.decodedBodySize || 0, start: +r.startTime.toFixed(1), end: +r.responseEnd.toFixed(1), duration: +r.duration.toFixed(1) }));
      const js = res.filter(r => /\\.js(\\?|$)/.test(r.name) || r.initiatorType === 'script');
      const css = res.filter(r => /\\.css(\\?|$)/.test(r.name));
      const paint = performance.getEntriesByType('paint').map(p => ({ name: p.name, t: +p.startTime.toFixed(1) }));
      return {
        route: location.hash,
        t0: b.t0,
        readyAt: b.readyAt,
        readySel: b.readySel,
        longtasks: b.longtasks,
        nav: nav ? { responseEnd: +nav.responseEnd.toFixed(1), domInteractive: +nav.domInteractive.toFixed(1), dcl: +nav.domContentLoadedEventEnd.toFixed(1), load: +nav.loadEventEnd.toFixed(1), duration: +nav.duration.toFixed(1), transferSize: nav.transferSize } : null,
        js: { count: js.length, encoded: js.reduce((a, r) => a + r.encodedBodySize, 0), duration: +js.reduce((a, r) => a + r.duration, 0).toFixed(1) },
        css: { count: css.length, encoded: css.reduce((a, r) => a + r.encodedBodySize, 0) },
        resources: { count: res.length, encoded: res.reduce((a, r) => a + r.encodedBodySize, 0) },
        res,
        paint,
      };
    })()`);
    const info = await page.evaluate(infoExpression(route.name));
    const lt = data.longtasks || [];
    const fcp = (data.paint || []).find((p) => p.name === "first-contentful-paint");
    return {
      ok: true,
      ...data,
      early,
      info,
      metrics: {
        readyAt: data.readyAt,
        dcl: data.nav?.dcl ?? null,
        load: data.nav?.load ?? null,
        fcp: fcp ? fcp.t : null,
        longtaskCount: lt.length,
        longtaskSum: +lt.reduce((a, t) => a + t.dur, 0).toFixed(1),
        longtaskMax: lt.length ? Math.max(...lt.map((t) => t.dur)) : 0,
        jsEarlyEncoded: early.jsEncoded,
        jsEncoded: data.js.encoded,
      },
      pageErrors: [...page.exceptions, ...page.consoleErrors, ...page.logErrors],
      networkFailures: [...page.networkFailures],
    };
  } catch (e) {
    return { ok: false, error: e.message, pageErrors: [...page.exceptions, ...page.consoleErrors, ...page.logErrors].slice(0, 5) };
  } finally {
    await page.close();
  }
}

function summarizeRouteSamples(samples) {
  const ok = samples.filter((s) => s.ok);
  const keys = ["readyAt", "fcp", "dcl", "load", "longtaskCount", "longtaskSum", "longtaskMax", "jsEarlyEncoded", "jsEncoded"];
  const summary = {};
  for (const k of keys) {
    const vals = ok.map((s) => s.metrics[k]).filter((v) => typeof v === "number");
    if (vals.length) summary[k] = describe(vals);
  }
  summary.failures = samples.length - ok.length;
  return summary;
}

async function sectionRoutes(ctx, server) {
  const out = { samples: {}, summary: {}, warmHome: {} };
  for (const route of ROUTES) {
    const samples = [];
    for (let i = 0; i < RUNS; i++) {
      const s = await coldLoad(ctx, server, route);
      samples.push(s);
      log(`  [cold] ${route.name} #${i + 1}: ${s.ok ? `readyAt=${fmt(s.metrics.readyAt)}ms fcp=${fmt(s.metrics.fcp)}ms load=${fmt(s.metrics.load)}ms jsEarly=${fmt(s.metrics.jsEarlyEncoded / 1024, 0)}KB jsStable=${fmt(s.metrics.jsEncoded / 1024, 0)}KB longtasks=${s.metrics.longtaskCount} (${fmt(s.metrics.longtaskSum)}ms)` : `FAILED ${s.error}`}`);
    }
    out.samples[route.name] = samples;
    out.summary[route.name] = summarizeRouteSamples(samples);
    save();
  }

  // warm reload of home (HTTP cache enabled after first load)
  try {
    const page = await Page.create(ctx.cdp);
    await ctx.cdp.send("Network.setCacheDisabled", { cacheDisabled: false }, page.sessionId);
    await page.goto(server.url + "#/", { timeoutMs: 30000 });
    await page.waitFor("window.__bench && window.__bench.readyAt !== null", { timeoutMs: 30000 });
    await sleep(400);
    const samples = [];
    for (let i = 0; i < Math.max(3, RUNS - 2); i++) {
      const loaded = ctx.cdp.once("Page.loadEventFired", page.sessionId, 20000).catch(() => null);
      await ctx.cdp.send("Page.reload", { ignoreCache: false }, page.sessionId);
      await loaded;
      await page.waitFor("window.__bench && window.__bench.readyAt !== null", { timeoutMs: 30000, intervalMs: 8 });
      await sleep(300);
      const d = await page.evaluate(`(() => { const b = window.__bench; const nav = performance.getEntriesByType('navigation')[0]; return { readyAt: b.readyAt, dcl: nav ? +nav.domContentLoadedEventEnd.toFixed(1) : null, load: nav ? +nav.loadEventEnd.toFixed(1) : null, transferSize: nav ? nav.transferSize : null, resourceCount: performance.getEntriesByType('resource').length }; })()`);
      samples.push(d);
      log(`  [warm-home] #${i + 1}: readyAt=${fmt(d.readyAt)}ms load=${fmt(d.load)}ms`);
    }
    await page.close();
    out.warmHome = { samples, summary: { readyAt: describe(samples.map((s) => s.readyAt)), load: describe(samples.map((s) => s.load)) } };
  } catch (e) {
    out.warmHome = { error: e.message };
  }
  save();
  return out;
}

/* ------------------------------------------------------------------ */
/* section: SPA route transitions                                      */
/* ------------------------------------------------------------------ */

async function sectionSpa(ctx, server) {
  const page = await Page.create(ctx.cdp);
  await page.goto(server.url + "#/", { timeoutMs: 30000 });
  await page.waitFor("window.__bench && window.__bench.readyAt !== null", { timeoutMs: 30000 });
  await sleep(500);
  const links = await page.evaluate(`[...document.querySelectorAll('.main-nav a')].map((a, i) => ({ i, href: a.getAttribute('href'), text: a.textContent.trim() }))`);
  const order = ["#/timeline", "#/relations", "#/compare", "#/about", "#/"];
  const selByHash = { "#/timeline": ".timeline-chart .tl-row", "#/relations": ".graph-svg .graph-node", "#/compare": ".compare-page .picker-card", "#/about": ".about-page .about-section", "#/": ".home .card-grid > *" };
  const samples = [];
  const errors = [];
  for (let cycle = 0; cycle < Math.max(2, INTER_RUNS); cycle++) {
    for (const hash of order) {
      const link = links.find((l) => l.href === hash);
      if (!link) {
        errors.push(`no nav link for ${hash}`);
        continue;
      }
      const idx = links.filter((l) => l.href === link.href).length ? links.indexOf(link) : 0;
      // links are in DOM order; index in `.main-nav a`
      const pt = await ensureAndPoint(page, ".main-nav a", idx, { settleMs: 150 });
      const ltBefore = await page.evaluate("window.__bench.longtasks.length");
      await page.evaluate(`window.__benchNav(${JSON.stringify(selByHash[hash])}, ${JSON.stringify(hash)})`);
      await ctx.click(page, pt.x, pt.y);
      const nav = await page.waitFor("window.__navResult", { timeoutMs: 20000, intervalMs: 10 });
      await sleep(260);
      const lt = await longtasks(page);
      const after = await page.evaluate(`({ hash: location.hash, domCount: document.getElementsByTagName('*').length, active: document.querySelector('.main-nav a.is-active')?.textContent?.trim() ?? null })`);
      samples.push({ cycle, hash, nav, newLongtasks: lt.slice(ltBefore).map((t) => ({ start: t.start, dur: t.dur })), active: after.active, hashAfter: after.hash });
      log(`  [spa] ${hash} cycle ${cycle}: toDom=${nav.toDom}ms toFrame=${nav.toFrame}ms ok=${nav.ok}`);
    }
  }
  await page.close();
  const byHash = {};
  for (const hash of order) {
    const ss = samples.filter((s) => s.hash === hash && s.nav?.ok);
    byHash[hash] = {
      n: ss.length,
      toDom: describe(ss.map((s) => s.nav.toDom)),
      toFrame: describe(ss.map((s) => s.nav.toFrame)),
      longtaskCount: ss.reduce((a, s) => a + s.newLongtasks.length, 0),
      longtaskSum: +ss.reduce((a, s) => a + s.newLongtasks.reduce((x, t) => x + t.dur, 0), 0).toFixed(1),
    };
  }
  return { samples, byHash, errors };
}

/* ------------------------------------------------------------------ */
/* section: search overlay                                             */
/* ------------------------------------------------------------------ */

async function sectionSearch(ctx, server) {
  const page = await Page.create(ctx.cdp);
  await page.goto(server.url + "#/", { timeoutMs: 30000 });
  await page.waitFor("window.__bench && window.__bench.readyAt !== null", { timeoutMs: 30000 });
  await sleep(500);
  const out = { openClose: [], queries: [], typing: [], shortcuts: [] };
  const readOverlay = `(() => {
    const o = document.querySelector('.search-overlay');
    const inp = document.querySelector('.search-overlay input');
    return {
      open: !!o,
      focused: !!inp && document.activeElement === inp,
      value: inp ? inp.value : null,
      groups: document.querySelectorAll('.search-group').length,
      rows: document.querySelectorAll('.search-row').length,
      empty: document.querySelector('.search-empty')?.textContent?.trim().slice(0, 80) ?? null,
      heads: [...document.querySelectorAll('.search-group-head')].map(e => e.textContent.trim().replace(/\\s+/g, ' ').slice(0, 50)),
      firstRow: document.querySelector('.search-row')?.textContent?.trim().replace(/\\s+/g, ' ').slice(0, 60) ?? null,
      htmlLen: o ? o.outerHTML.length : 0,
    };
  })()`;

  // open + close cycles
  for (let i = 0; i < INTER_RUNS; i++) {
    const openArm = await clickTimed(ctx, page, ".search-button", { afterMs: 220 });
    const st = await page.evaluate(readOverlay);
    await page.evaluate("window.__benchArm('keydown')");
    await ctx.key(page, "Escape", "Escape", 27);
    const closeArm = await page.waitFor("window.__armResult", { timeoutMs: 15000, intervalMs: 10 });
    await sleep(120);
    const closed = await page.evaluate("!document.querySelector('.search-overlay')");
    out.openClose.push({ open: { ...openArm, ...st }, close: { ...closeArm, closed } });
    log(`  [search] open#${i + 1}: handler=${openArm.handler}ms afterFrame=${openArm.afterFrame}ms close handler=${closeArm.handler}ms closed=${closed}`);
    await sleep(120);
  }

  // open again with keyboard shortcut "/" on home (if supported) — record, non-fatal
  try {
    await page.evaluate("window.__benchArm('keydown')");
    await ctx.key(page, "/", "Slash", 191);
    const arm = await page.waitFor("window.__armResult", { timeoutMs: 2000, intervalMs: 10 }).catch(() => null);
    await sleep(150);
    const isOpen = await page.evaluate("!!document.querySelector('.search-overlay')");
    out.shortcuts.push({ key: "/", arm, opened: isOpen });
    if (isOpen) {
      await ctx.key(page, "Escape", "Escape", 27);
      await sleep(150);
    }
  } catch (e) {
    out.shortcuts.push({ key: "/", error: e.message });
  }

  // ensure overlay open
  if (!(await page.evaluate("!!document.querySelector('.search-overlay')"))) {
    await clickTimed(ctx, page, ".search-button", { afterMs: 200 });
  }
  const inputSel = ".search-overlay input";
  const resetInput = async () => {
    await page.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(inputSel)}); if (i) { i.focus(); i.select(); } })()`);
    await sleep(25);
  };

  // whole-query inserts
  const queries = ["西", "西蒙", "simon", "有限", "有限理性", "决策", "组织", "p", "xyz", "马基雅维利"];
  for (const q of queries) {
    await resetInput();
    const arm = await typeTimed(ctx, page, q, { afterMs: 60 });
    const st = await page.evaluate(readOverlay);
    out.queries.push({ query: q, ...arm, groups: st.groups, rows: st.rows, empty: st.empty, heads: st.heads, firstRow: st.firstRow, htmlLen: st.htmlLen });
    log(`  [search] "${q}": handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms rows=${st.rows} groups=${st.groups}`);
    await sleep(50);
  }
  // clear via real Backspace
  await resetInput();
  await ctx.key(page, "Backspace", "Backspace", 8);
  await sleep(120);
  const cleared = await page.evaluate(readOverlay);
  out.clearBackspace = { value: cleared.value, rows: cleared.rows, empty: cleared.empty };

  // char-by-char typing on a fresh state
  for (const word of ["有限理性", "simon"]) {
    await resetInput();
    await ctx.key(page, "Backspace", "Backspace", 8);
    await sleep(120);
    const steps = [];
    for (const ch of word) {
      const arm = await typeTimed(ctx, page, ch, { afterMs: 60 });
      const st = await page.evaluate(readOverlay);
      steps.push({ ch, ...arm, rows: st.rows, groups: st.groups, value: st.value, empty: st.empty });
    }
    out.typing.push({ word, steps });
    log(`  [search] typing "${word}": ${steps.map((s) => `${s.ch}=${s.handler}/${s.afterFrame}ms`).join(" ")}`);
    await sleep(60);
  }
  // close overlay and read memory-ish
  await page.evaluate("window.__benchArm('keydown')");
  await ctx.key(page, "Escape", "Escape", 27);
  await page.waitFor("window.__armResult", { timeoutMs: 10000, intervalMs: 10 });
  await page.close();
  return out;
}

/* ------------------------------------------------------------------ */
/* section: relations                                                  */
/* ------------------------------------------------------------------ */

const READ_RELATIONS = `(() => {
  const idle = document.querySelector('.panel-idle');
  return {
    nodes: document.querySelectorAll('.graph-node').length,
    edges: document.querySelectorAll('.graph-svg path[marker-end]').length,
    badge: document.querySelector('.graph-badge')?.textContent?.trim() ?? null,
    panelName: document.querySelector('.panel-person .panel-name')?.textContent?.trim() ?? null,
    selectedNodes: document.querySelectorAll('.graph-node.is-selected').length,
    count: document.querySelector('.people-search-count')?.textContent?.trim() ?? null,
    idleText: idle ? idle.textContent.trim().replace(/\\s+/g, ' ').slice(0, 90) : null,
    transform: document.querySelector('.graph-svg > g')?.getAttribute('transform') ?? null,
    htmlLen: document.querySelector('.graph-svg')?.outerHTML.length ?? 0,
  };
})()`;

async function sectionRelations(ctx, server) {
  const page = await Page.create(ctx.cdp);
  await page.goto(server.url + "#/relations", { timeoutMs: 40000 });
  await page.waitFor("window.__bench && document.querySelector('.graph-svg .graph-node') && window.__bench.readyAt !== null", { timeoutMs: 40000, intervalMs: 8 });
  await sleep(1000);
  const out = { initial: await page.evaluate(READ_RELATIONS), typeToggle: [], groupToggle: [], select: [], search: [], dragPan: [], wheelZoom: [], reset: [] };
  out.chips = await page.evaluate(`[...document.querySelectorAll('.relation-filter .chip')].map((c, i) => ({ i, text: c.textContent.trim() }))`);
  out.groupChips = await page.evaluate(`[...document.querySelectorAll('.filterbar .filter-row:first-child .chip')].map((c, i) => ({ i, text: c.textContent.trim() }))`);
  const originIdx = Math.max(0, out.chips.findIndex((c) => c.text.includes("渊源")));
  const competeIdx = Math.max(0, out.chips.findIndex((c) => c.text.includes("竞争")));
  log(`  [relations] initial: nodes=${out.initial.nodes} edges=${out.initial.edges} count=${out.initial.count} idle="${out.initial.idleText}"`);

  // --- node select (full graph -> ego -> other ego -> deselect). Done on the initial full graph,
  //     where nodes sit at their unfiltered positions (after type filters some nodes move under the legend overlay).
  const nodes = await page.evaluate(`[...document.querySelectorAll('.graph-node')].map((n, i) => ({ i, label: n.getAttribute('aria-label') }))`);
  const simon = nodes.find((n) => n.label.startsWith("赫伯特·A·西蒙")) || nodes[0];
  for (let i = 0; i < Math.max(2, INTER_RUNS); i++) {
    // select simon
    let ltBefore = await page.evaluate("window.__bench.longtasks.length");
    let arm = await clickTimed(ctx, page, ".graph-node", { index: simon.i, inner: "circle", settleMs: 320, afterMs: 200 });
    let st = await page.evaluate(READ_RELATIONS);
    let lt = await longtasks(page);
    out.select.push({ phase: "select", target: simon.label, ...arm, ...st, longtaskCount: lt.length - ltBefore, longtaskSum: +lt.slice(ltBefore).reduce((a, t) => a + t.dur, 0).toFixed(1) });
    log(`  [relations] select ${simon.label}: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms nodes=${st.nodes} edges=${st.edges} badge=${st.badge} panel=${st.panelName} hit=${arm.target.hitIndex}/${arm.target.hitTag}`);
    await sleep(250);
    // re-find target node indices inside ego for second selection
    const egoNodes = await page.evaluate(`[...document.querySelectorAll('.graph-node')].map((n, i) => ({ i, label: n.getAttribute('aria-label') }))`);
    const other = egoNodes.find((n) => n.label !== simon.label && !n.label.startsWith("赫伯特·A·西蒙"));
    if (other) {
      const selNow = await page.evaluate(`document.querySelector('.graph-node.is-selected')?.getAttribute('aria-label') ?? null`);
      const other2 = egoNodes.find((n) => n.label === other.label) || egoNodes[0];
      ltBefore = await page.evaluate("window.__bench.longtasks.length");
      arm = await clickTimed(ctx, page, ".graph-node", { index: other2.i, inner: "circle", settleMs: 300, afterMs: 200 });
      st = await page.evaluate(READ_RELATIONS);
      lt = await longtasks(page);
      out.select.push({ phase: "select-other", from: selNow, target: other2.label, ...arm, ...st, longtaskCount: lt.length - ltBefore, longtaskSum: +lt.slice(ltBefore).reduce((a, t) => a + t.dur, 0).toFixed(1) });
      log(`  [relations] select-other ${other2.label}: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms nodes=${st.nodes} edges=${st.edges} panel=${st.panelName}`);
      await sleep(250);
    }
    // deselect via panel button
    ltBefore = await page.evaluate("window.__bench.longtasks.length");
    arm = await clickTimed(ctx, page, ".panel-actions button.btn-ghost", { settleMs: 220, afterMs: 200 });
    st = await page.evaluate(READ_RELATIONS);
    lt = await longtasks(page);
    out.select.push({ phase: "deselect-button", ...arm, ...st, longtaskCount: lt.length - ltBefore, longtaskSum: +lt.slice(ltBefore).reduce((a, t) => a + t.dur, 0).toFixed(1) });
    log(`  [relations] deselect button: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms nodes=${st.nodes} edges=${st.edges} badge=${st.badge}`);
    await sleep(250);
  }

  // --- type chip toggles (recompute layout + render)
  for (let i = 0; i < Math.max(2, INTER_RUNS); i++) {
    const idx = i % 2 === 0 ? originIdx : competeIdx;
    const label = i % 2 === 0 ? "toString-off" : "toString-off-2";
    const ltBefore = await page.evaluate("window.__bench.longtasks.length");
    const arm = await clickTimed(ctx, page, ".relation-filter .chip", { index: idx, afterMs: 140 });
    const st = await page.evaluate(READ_RELATIONS);
    const lt = await longtasks(page);
    const newLt = lt.slice(ltBefore);
    out.typeToggle.push({ step: i, chip: out.chips[idx]?.text, ...arm, ...st, longtaskCount: newLt.length, longtaskSum: +newLt.reduce((a, t) => a + t.dur, 0).toFixed(1) });
    log(`  [relations] type toggle ${out.chips[idx]?.text}: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms nodes=${st.nodes} edges=${st.edges} idle="${st.idleText}"`);
    await sleep(160);
  }

  // --- group chip filter
  const groupIdx = out.groupChips.findIndex((c) => c.text.includes("行为科学"));
  for (let i = 0; i < 2; i++) {
    const onArm = await clickTimed(ctx, page, ".filterbar .filter-row:first-child .chip", { index: groupIdx >= 0 ? groupIdx : 1, afterMs: 140 });
    const onSt = await page.evaluate(READ_RELATIONS);
    out.groupToggle.push({ phase: "on", chip: out.groupChips[groupIdx]?.text, ...onArm, ...onSt });
    log(`  [relations] group on: handler=${onArm.handler}ms afterFrame=${onArm.afterFrame}ms nodes=${onSt.nodes} edges=${onSt.edges}`);
    await sleep(180);
    const offArm = await clickTimed(ctx, page, ".filterbar .filter-row:first-child .chip", { index: 0, afterMs: 140 });
    const offSt = await page.evaluate(READ_RELATIONS);
    out.groupToggle.push({ phase: "off", ...offArm, ...offSt });
    log(`  [relations] group off: handler=${offArm.handler}ms afterFrame=${offArm.afterFrame}ms nodes=${offSt.nodes} edges=${offSt.edges}`);
    await sleep(180);
  }

  // --- people search auto-select (input latency)
  const searchSel = ".people-search input";
  for (let i = 0; i < Math.max(2, INTER_RUNS); i++) {
    await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(searchSel)}); el.focus(); el.select(); })()`);
    await sleep(30);
    await page.evaluate("window.__benchArm('input')");
    await ctx.insertText(page, "西蒙");
    const typeArm = await page.waitFor("window.__armResult", { timeoutMs: 30000, intervalMs: 10 });
    await sleep(220);
    let arm = typeArm;
    let st = await page.evaluate(READ_RELATIONS);
    out.search.push({ phase: "type", query: "西蒙", ...arm, ...st });
    log(`  [relations] search 西蒙: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms nodes=${st.nodes} edges=${st.edges} panel=${st.panelName} count=${st.count}`);
    await sleep(220);
    // clear
    await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(searchSel)}); el.focus(); el.select(); })()`);
    await sleep(30);
    await page.evaluate("window.__benchArm('input')");
    await ctx.key(page, "Backspace", "Backspace", 8);
    arm = await page.waitFor("window.__armResult", { timeoutMs: 30000, intervalMs: 10 });
    await sleep(180);
    st = await page.evaluate(READ_RELATIONS);
    out.search.push({ phase: "clear", ...arm, ...st });
    log(`  [relations] search clear: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms nodes=${st.nodes} edges=${st.edges} count=${st.count}`);
    await sleep(200);
  }

  // --- pan drag on svg background
  const svgPt = async () => {
    await page.evaluate(`(() => { const el = document.querySelector('.graph-svg'); el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); })()`);
    await sleep(300);
    return page.evaluate(`(() => { const r = document.querySelector('.graph-svg').getBoundingClientRect(); return { x: r.x + r.width * 0.5, y: r.y + r.height * 0.5, w: r.width, h: r.height }; })()`);
  };
  for (let i = 0; i < 2; i++) {
    const svg = await svgPt();
    const dir = i % 2 === 0 ? 1 : -1;
    const trBefore = await page.evaluate(`document.querySelector('.graph-svg > g')?.getAttribute('transform')`);
    const r = await dragFrames(ctx, page, { x0: svg.x, y0: svg.y, x1: svg.x + 120 * dir, y1: svg.y + 40 * dir, steps: 18, stepMs: 16, armAt: 9 });
    const trAfter = await page.evaluate(`document.querySelector('.graph-svg > g')?.getAttribute('transform')`);
    out.dragPan.push({ trial: i, transformBefore: trBefore, transformAfter: trAfter, armRes: r.armRes, ...r.stats });
    log(`  [relations] pan drag #${i + 1}: frames=${r.stats.frames} maxGap=${r.stats.maxGap}ms avgGap=${r.stats.avgGap}ms dropped>50=${r.stats.dropped50} moveHandler=${r.armRes?.handler}ms moveFrame=${r.armRes?.afterFrame}ms longtasks=${r.stats.longtaskCount}/${r.stats.longtaskSum}ms`);
    await sleep(250);
  }

  // --- wheel zoom
  for (let i = 0; i < 2; i++) {
    const svg = await svgPt();
    const trBefore = await page.evaluate(`document.querySelector('.graph-svg > g')?.getAttribute('transform')`);
    const ltBefore = await page.evaluate("window.__bench.longtasks.length");
    await page.evaluate("window.__benchFramesStart()");
    const deltas = i % 2 === 0 ? [-120, -120, -120, -120, -120, -120] : [120, 120, 120, 120, 120, 120];
    for (const dy of deltas) {
      await ctx.wheel(page, svg.x, svg.y, dy);
      await sleep(28);
    }
    await sleep(120);
    const frames = await page.evaluate("window.__benchFramesStop()");
    const lt = await longtasks(page);
    const trAfter = await page.evaluate(`document.querySelector('.graph-svg > g')?.getAttribute('transform')`);
    out.wheelZoom.push({ trial: i, transformBefore: trBefore, transformAfter: trAfter, ...frameStats(frames, ltBefore, lt) });
    log(`  [relations] wheel zoom #${i + 1}: frames=${frames.frames} maxGap=${frameStats(frames).maxGap}ms dropped>50=${frameStats(frames, ltBefore, lt).dropped50} longtasks=${lt.length - ltBefore}/${lt.slice(ltBefore).reduce((a, t) => a + t.dur, 0)}ms`);
    await sleep(250);
  }

  // --- reset button (only meaningful after pan/zoom)
  try {
    const arm = await clickTimed(ctx, page, ".graph-reset", { afterMs: 150 });
    out.reset.push({ ...arm, transform: await page.evaluate(`document.querySelector('.graph-svg > g')?.getAttribute('transform')`) });
    log(`  [relations] reset: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms transform=${out.reset[0].transform}`);
  } catch (e) {
    out.reset.push({ error: e.message });
  }

  out.pageErrors = [...page.exceptions, ...page.consoleErrors, ...page.logErrors];
  await page.close();
  return out;
}

/* ------------------------------------------------------------------ */
/* section: timeline                                                   */
/* ------------------------------------------------------------------ */

const READ_TIMELINE = `(() => {
  const sw = document.querySelector('.tl-scrub-window');
  const sr = sw ? sw.getBoundingClientRect() : null;
  const rows = [...document.querySelectorAll('.tl-row')];
  return {
    rows: rows.length,
    names: rows.map(r => (r.querySelector('.tl-name')?.textContent ?? '').trim()),
    selectedRow: document.querySelector('.tl-row.is-selected .tl-name')?.textContent?.trim() ?? null,
    panelName: document.querySelector('.panel-person .panel-name')?.textContent?.trim() ?? null,
    scrubLeft: sr ? +sr.left.toFixed(1) : null,
    scrubWidth: sr ? +sr.width.toFixed(1) : null,
    railThumbTop: (() => { const t = document.querySelector('.tl-rail-thumb'); if (!t) return null; const r = t.getBoundingClientRect(); return +r.top.toFixed(1); })(),
    htmlLen: document.querySelector('.timeline-layout')?.outerHTML.length ?? 0,
  };
})()`;

async function sectionTimeline(ctx, server) {
  const page = await Page.create(ctx.cdp);
  await page.goto(server.url + "#/timeline", { timeoutMs: 30000 });
  await page.waitFor("window.__bench && document.querySelector('.timeline-chart .tl-row') && window.__bench.readyAt !== null", { timeoutMs: 30000, intervalMs: 8 });
  await sleep(900);
  const out = { initial: await page.evaluate(READ_TIMELINE), zoomButtons: [], rowClick: [], scrubPan: [], gripDrag: [], railDrag: [], wheelZoom: [], search: [] };
  out.buttons = await page.evaluate(`[...document.querySelectorAll('.chart-toolbar button')].map((b, i) => ({ i, aria: b.getAttribute('aria-label') || '', text: b.textContent.trim() }))`);
  log(`  [timeline] initial: rows=${out.initial.rows} first=${out.initial.names[0]} scrub=[${out.initial.scrubLeft}, w=${out.initial.scrubWidth}]`);

  // --- zoom buttons: 放大 x3, 缩小 x2, 复位
  const btnIdx = (needle) => out.buttons.findIndex((b) => b.aria.includes(needle) || b.text.includes(needle));
  const plus = btnIdx("放大");
  const minus = btnIdx("缩小");
  const reset = btnIdx("复位");
  const full = btnIdx("全史");
  for (let i = 0; i < 3; i++) {
    const arm = await clickTimed(ctx, page, ".chart-toolbar button", { index: plus, afterMs: 120 });
    const st = await page.evaluate(READ_TIMELINE);
    out.zoomButtons.push({ btn: "zoom-in", ...arm, ...st });
    log(`  [timeline] zoom-in: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms scrubWidth=${st.scrubWidth} first=${st.names[0]}`);
    await sleep(140);
  }
  for (let i = 0; i < 2; i++) {
    const arm = await clickTimed(ctx, page, ".chart-toolbar button", { index: minus, afterMs: 120 });
    const st = await page.evaluate(READ_TIMELINE);
    out.zoomButtons.push({ btn: "zoom-out", ...arm, ...st });
    log(`  [timeline] zoom-out: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms scrubWidth=${st.scrubWidth} first=${st.names[0]}`);
    await sleep(140);
  }
  try {
    const arm = await clickTimed(ctx, page, ".chart-toolbar button", { index: reset, afterMs: 160 });
    const st = await page.evaluate(READ_TIMELINE);
    out.zoomButtons.push({ btn: "reset", ...arm, ...st });
    log(`  [timeline] reset: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms scrubWidth=${st.scrubWidth}`);
  } catch (e) {
    out.zoomButtons.push({ btn: "reset", error: e.message });
  }
  await sleep(180);

  // --- row click select / deselect (click a row name)
  for (let i = 0; i < 2; i++) {
    const pt = await ensureAndPoint(page, ".tl-row .tl-name", 2, { scroll: "center", settleMs: 280 });
    // row selection is resolved on pointerup (svg pointer handlers), not click
    await page.evaluate("window.__benchArm('pointerup')");
    await ctx.click(page, pt.x, pt.y);
    let arm = await page.waitFor("window.__armResult", { timeoutMs: 30000, intervalMs: 10 });
    await sleep(160);
    let st = await page.evaluate(READ_TIMELINE);
    out.rowClick.push({ phase: "select", ...arm, ...st });
    log(`  [timeline] row select: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms panel=${st.panelName}`);
    await sleep(160);
    await page.evaluate("window.__benchArm('pointerup')");
    await ctx.click(page, pt.x, pt.y);
    arm = await page.waitFor("window.__armResult", { timeoutMs: 30000, intervalMs: 10 });
    await sleep(160);
    st = await page.evaluate(READ_TIMELINE);
    out.rowClick.push({ phase: "deselect", ...arm, ...st });
    log(`  [timeline] row deselect: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms panel=${st.panelName}`);
    await sleep(160);
  }

  const stagePoint = async () => {
    await page.evaluate(`(() => { const el = document.querySelector('.tl-stage'); el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); })()`);
    await sleep(320);
    return page.evaluate(`(() => { const r = document.querySelector('.tl-stage').getBoundingClientRect(); return { x: r.x + r.width * 0.5, y: r.y + r.height * 0.42, w: r.width, h: r.height }; })()`);
  };

  // --- scrub window pan (drag horizontal)
  // The default domain spans almost the full history, so the scrub window covers nearly the
  // whole track and pan is clamped until zoomed in. Narrow the window via the right grip first.
  {
    await page.evaluate(`(() => { document.querySelector('.tl-scrub-window').scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); })()`);
    await sleep(320);
    const zpt = await page.evaluate(`(() => { const g = document.querySelector('.tl-scrub-grip.is-right'); const r = g ? g.getBoundingClientRect() : (() => { const w = document.querySelector('.tl-scrub-window').getBoundingClientRect(); return { x: w.right - 10, y: w.y + w.height / 2, width: 1, height: 1 }; })(); return { x: r.x + r.width * 0.5, y: r.y + r.height * 0.5 }; })()`);
    const zr = await dragFrames(ctx, page, { x0: zpt.x, y0: zpt.y, x1: zpt.x - 170, y1: zpt.y, steps: 18, stepMs: 16, armAt: 9, release: true });
    const zst = await page.evaluate(READ_TIMELINE);
    out.scrubZoomIn = { armRes: zr.armRes, ...zr.stats, after: { scrubWidth: zst.scrubWidth, scrubLeft: zst.scrubLeft } };
    log(`  [timeline] scrub pre-zoom (right grip -170px): frames=${zr.stats.frames} maxGap=${zr.stats.maxGap}ms moveHandler=${zr.armRes?.handler}ms moveFrame=${zr.armRes?.afterFrame}ms scrubWidth->${zst.scrubWidth} scrubLeft->${zst.scrubLeft}`);
    await sleep(240);
  }
  for (let i = 0; i < 2; i++) {
    const before = await page.evaluate(READ_TIMELINE);
    await page.evaluate(`(() => { const el = document.querySelector('.tl-scrub-window'); el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); return true; })()`);
    await sleep(320);
    const pt = await page.evaluate(`(() => { const r = document.querySelector('.tl-scrub-window').getBoundingClientRect(); return { x: r.x + r.width * 0.5, y: r.y + r.height * 0.5 }; })()`);
    const dir = i % 2 === 0 ? 1 : -1;
    const r = await dragFrames(ctx, page, { x0: pt.x, y0: pt.y, x1: pt.x + 90 * dir, y1: pt.y, steps: 18, stepMs: 16, armAt: 9 });
    const after = await page.evaluate(READ_TIMELINE);
    out.scrubPan.push({ trial: i, before: { scrubLeft: before.scrubLeft, scrubWidth: before.scrubWidth, first: before.names[0] }, after: { scrubLeft: after.scrubLeft, scrubWidth: after.scrubWidth, first: after.names[0] }, armRes: r.armRes, ...r.stats });
    log(`  [timeline] scrub pan #${i + 1}: frames=${r.stats.frames} maxGap=${r.stats.maxGap}ms avgGap=${r.stats.avgGap}ms dropped>50=${r.stats.dropped50} moveHandler=${r.armRes?.handler}ms moveFrame=${r.armRes?.afterFrame}ms longtasks=${r.stats.longtaskCount}/${r.stats.longtaskSum}ms scrubLeft ${before.scrubLeft}->${after.scrubLeft} first ${before.names[0]}->${after.names[0]}`);
    await sleep(240);
  }

  // --- grip drag (right grip = zoom in)
  for (let i = 0; i < 2; i++) {
    const before = await page.evaluate(READ_TIMELINE);
    await page.evaluate(`(() => { document.querySelector('.tl-scrub-window').scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); })()`);
    await sleep(320);
    const pt = await page.evaluate(`(() => { const g = document.querySelector('.tl-scrub-grip.is-right'); const r = g ? g.getBoundingClientRect() : (() => { const w = document.querySelector('.tl-scrub-window').getBoundingClientRect(); return { x: w.right - 10, y: w.y + w.height / 2, width: 1, height: 1 }; })(); return { x: r.x + r.width * 0.5, y: r.y + r.height * 0.5 }; })()`);
    const dir = i % 2 === 0 ? -1 : 1;
    const r = await dragFrames(ctx, page, { x0: pt.x, y0: pt.y, x1: pt.x + 110 * dir, y1: pt.y, steps: 18, stepMs: 16, armAt: 9 });
    const after = await page.evaluate(READ_TIMELINE);
    out.gripDrag.push({ trial: i, before: { scrubWidth: before.scrubWidth, scrubLeft: before.scrubLeft, first: before.names[0] }, after: { scrubWidth: after.scrubWidth, scrubLeft: after.scrubLeft, first: after.names[0] }, armRes: r.armRes, ...r.stats });
    log(`  [timeline] grip drag #${i + 1}: frames=${r.stats.frames} maxGap=${r.stats.maxGap}ms avgGap=${r.stats.avgGap}ms dropped>50=${r.stats.dropped50} moveHandler=${r.armRes?.handler}ms moveFrame=${r.armRes?.afterFrame}ms longtasks=${r.stats.longtaskCount}/${r.stats.longtaskSum}ms width ${before.scrubWidth}->${after.scrubWidth} first ${before.names[0]}->${after.names[0]}`);
    await sleep(240);
  }

  // --- rail drag (vertical thumb)
  for (let i = 0; i < 2; i++) {
    const before = await page.evaluate(READ_TIMELINE);
    await page.evaluate(`(() => { document.querySelector('.tl-rail').scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); })()`);
    await sleep(320);
    const pt = await page.evaluate(`(() => { const r = document.querySelector('.tl-rail-thumb').getBoundingClientRect(); return { x: r.x + r.width * 0.5, y: r.y + r.height * 0.5, trackH: document.querySelector('.tl-rail').getBoundingClientRect().height }; })()`);
    const dir = i % 2 === 0 ? 1 : -1;
    const delta = Math.max(60, Math.min(110, (pt.trackH || 360) * 0.3)) * dir;
    const r = await dragFrames(ctx, page, { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y + delta, steps: 18, stepMs: 16, armAt: 9 });
    const after = await page.evaluate(READ_TIMELINE);
    out.railDrag.push({ trial: i, before: { thumbTop: before.railThumbTop, first: before.names[0] }, after: { thumbTop: after.railThumbTop, first: after.names[0] }, armRes: r.armRes, ...r.stats });
    log(`  [timeline] rail drag #${i + 1}: frames=${r.stats.frames} maxGap=${r.stats.maxGap}ms avgGap=${r.stats.avgGap}ms dropped>50=${r.stats.dropped50} moveHandler=${r.armRes?.handler}ms moveFrame=${r.armRes?.afterFrame}ms longtasks=${r.stats.longtaskCount}/${r.stats.longtaskSum}ms first ${before.names[0]}->${after.names[0]}`);
    await sleep(240);
  }

  // --- wheel zoom on stage
  for (let i = 0; i < 2; i++) {
    const st = await stagePoint();
    const before = await page.evaluate(READ_TIMELINE);
    const ltBefore = await page.evaluate("window.__bench.longtasks.length");
    await page.evaluate("window.__benchFramesStart()");
    const deltas = i % 2 === 0 ? [-100, -100, -100, -100, -100, -100] : [100, 100, 100, 100, 100, 100];
    for (const dy of deltas) {
      await ctx.wheel(page, st.x, st.y, dy);
      await sleep(28);
    }
    await sleep(120);
    const frames = await page.evaluate("window.__benchFramesStop()");
    const lt = await longtasks(page);
    const after = await page.evaluate(READ_TIMELINE);
    const fs = frameStats(frames, ltBefore, lt);
    out.wheelZoom.push({ trial: i, before: { scrubWidth: before.scrubWidth, first: before.names[0] }, after: { scrubWidth: after.scrubWidth, first: after.names[0] }, ...fs });
    log(`  [timeline] wheel zoom #${i + 1}: frames=${fs.frames} maxGap=${fs.maxGap}ms avgGap=${fs.avgGap}ms dropped>50=${fs.dropped50} longtasks=${fs.longtaskCount}/${fs.longtaskSum}ms width ${before.scrubWidth}->${after.scrubWidth}`);
    await sleep(240);
  }

  // --- search filters rows
  const searchSel = ".people-search input";
  await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(searchSel)}); el.scrollIntoView({ block: 'center', behavior: 'instant' }); el.focus(); el.select(); })()`);
  await sleep(300);
  const arm = await typeTimed(ctx, page, "西蒙", { afterMs: 160 });
  const stAfter = await page.evaluate(READ_TIMELINE);
  out.search.push({ query: "西蒙", ...arm, rows: stAfter.rows, names: stAfter.names, htmlLen: stAfter.htmlLen });
  log(`  [timeline] search 西蒙: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms rows=${stAfter.rows} names=${stAfter.names.join("/")}`);
  out.pageErrors = [...page.exceptions, ...page.consoleErrors, ...page.logErrors];
  await page.close();
  return out;
}

/* ------------------------------------------------------------------ */
/* section: person                                                     */
/* ------------------------------------------------------------------ */

const READ_PERSON = `(() => ({
  scrollY: +window.scrollY.toFixed(0),
  activeToc: document.querySelector('.toc a.is-active')?.textContent?.trim() ?? null,
  marks: document.querySelectorAll('mark').length,
  sections: document.querySelectorAll('.person-section').length,
  rtOpen: [...document.querySelectorAll('.rt-group')].filter(g => g.classList.contains('is-open')).map(g => g.className.match(/rt-(\\w+)/)?.[1] ?? '?'),
  rtListCount: document.querySelectorAll('.rt-list li').length,
}))()`;

async function sectionPerson(ctx, server) {
  const page = await Page.create(ctx.cdp);
  await page.goto(server.url + "#/p/herbert-simon", { timeoutMs: 30000 });
  await page.waitFor("window.__bench && document.querySelector('.person-page .person-section') && window.__bench.readyAt !== null", { timeoutMs: 30000, intervalMs: 8 });
  await sleep(900);
  const out = { initial: {}, tocNav: [], rtToggle: [], manualScroll: null, pager: null };
  out.initial = await page.evaluate(`(() => ({
    name: document.querySelector('.person-name')?.textContent?.trim(),
    sections: document.querySelectorAll('.person-section').length,
    thoughtBlocks: document.querySelectorAll('.thought-block').length,
    tocLinks: [...document.querySelectorAll('.toc a')].map(a => a.getAttribute('href')),
    rtGroups: [...document.querySelectorAll('.rt-group')].map(g => ({ cls: g.className.trim(), count: g.querySelector('.rt-count')?.textContent?.trim() })),
    rtListItems: document.querySelectorAll('.rt-list li').length,
    docHeight: document.documentElement.scrollHeight,
    htmlLen: document.querySelector('.person-body')?.outerHTML.length ?? 0,
    domNodes: document.getElementsByTagName('*').length,
    longtasks: window.__bench.longtasks,
  }))()`);
  log(`  [person] initial: sections=${out.initial.sections} docHeight=${out.initial.docHeight} rtListItems=${out.initial.rtListItems} htmlLen=${out.initial.htmlLen}`);

  // --- TOC smooth scroll navigation: click -> wait until target heading near top
  for (const target of ["#sec-works", "#sec-thoughts", "#sec-relations", "#sec-loc"]) {
    const ltBefore = await page.evaluate("window.__bench.longtasks.length");
    await page.evaluate("window.__benchFramesStart()");
    const clickT0 = Date.now();
    await page.evaluate("window.__benchArm('click')");
    let pt;
    try {
      pt = await ensureAndPoint(page, `.toc a[href="${target}"]`, 0, { settleMs: 260 });
    } catch (e) {
      out.tocNav.push({ target, error: e.message });
      await page.evaluate("window.__benchFramesStop()");
      continue;
    }
    await ctx.click(page, pt.x, pt.y);
    const arm = await page.waitFor("window.__armResult", { timeoutMs: 30000, intervalMs: 10 });
    // wait until target heading top <= 160 or scroll stops
    let settle = -1;
    const deadline = Date.now() + 4500;
    let lastY = -1;
    let stable = 0;
    while (Date.now() < deadline) {
      const s = await page.evaluate(`(() => { const el = document.getElementById(${JSON.stringify(target.slice(1))}); const r = el ? el.getBoundingClientRect() : null; return { y: window.scrollY, top: r ? r.top : null }; })()`);
      if (s.top !== null && s.top <= 175 && s.top >= 40) {
        settle = Date.now() - clickT0;
        break;
      }
      if (Math.abs(s.y - lastY) < 1) stable++;
      else stable = 0;
      lastY = s.y;
      if (stable >= 8) {
        settle = Date.now() - clickT0;
        break;
      }
      await sleep(25);
    }
    await sleep(180);
    const frames = await page.evaluate("window.__benchFramesStop()");
    const lt = await longtasks(page);
    const st = await page.evaluate(READ_PERSON);
    let headingTop = null;
    try {
      headingTop = await page.evaluate(`(() => { const el = document.getElementById(${JSON.stringify(target.slice(1))}); return el ? +el.getBoundingClientRect().top.toFixed(0) : null; })()`);
    } catch {}
    out.tocNav.push({ target, clickArm: arm, scrollSettleWallMs: settle, headingTop, ...frameStats(frames, ltBefore, lt), ...st });
    log(`  [person] toc ${target}: clickHandler=${arm.handler}ms scrollWall=${settle}ms headingTop=${headingTop} frames=${frames.frames} maxGap=${frameStats(frames).maxGap}ms dropped>50=${frameStats(frames, ltBefore, lt).dropped50} active=${st.activeToc}`);
    await sleep(200);
  }

  // --- RelationTree expand / collapse
  for (const kind of ["competitions", "origins"]) {
    for (let i = 0; i < 2; i++) {
      const phase = i === 0 ? "expand" : "collapse";
      const ltBefore = await page.evaluate("window.__bench.longtasks.length");
      let arm;
      try {
        arm = await clickTimed(ctx, page, `.rt-${kind} .rt-head`, { index: 0, settleMs: 320, afterMs: 160 });
      } catch (e) {
        out.rtToggle.push({ kind, phase, error: e.message });
        continue;
      }
      const st = await page.evaluate(READ_PERSON);
      const listInfo = await page.evaluate(`(() => { const g = document.querySelector('.rt-${kind}'); return { open: g.classList.contains('is-open'), items: g.querySelectorAll('.rt-list li').length, listHtml: g.querySelector('.rt-list')?.outerHTML.length ?? 0 }; })()`);
      const lt = await longtasks(page);
      out.rtToggle.push({ kind, phase, ...arm, ...listInfo, longtaskCount: lt.length - ltBefore, longtaskSum: +lt.slice(ltBefore).reduce((a, t) => a + t.dur, 0).toFixed(1) });
      log(`  [person] rt ${kind} ${phase}: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms open=${listInfo.open} items=${listInfo.items}`);
      await sleep(180);
    }
  }

  // --- manual scroll sweep through the whole page (scroll handler cost)
  await page.evaluate("window.scrollTo(0, 0)");
  await sleep(500);
  {
    const ltBefore = await page.evaluate("window.__bench.longtasks.length");
    await page.evaluate("window.__benchFramesStart()");
    const t0 = Date.now();
    const total = await page.evaluate("document.documentElement.scrollHeight");
    const steps = 26;
    for (let i = 1; i <= steps; i++) {
      await page.evaluate(`window.scrollTo(0, ${Math.round((total * i) / steps)})`);
      await sleep(30);
    }
    const duration = Date.now() - t0;
    const frames = await page.evaluate("window.__benchFramesStop()");
    const lt = await longtasks(page);
    const st = await page.evaluate(READ_PERSON);
    out.manualScroll = { totalHeight: total, steps, wallMs: duration, ...frameStats(frames, ltBefore, lt), endScrollY: st.scrollY, activeToc: st.activeToc };
    log(`  [person] manual scroll: frames=${frames.frames} maxGap=${frameStats(frames).maxGap}ms avgGap=${frameStats(frames).avgGap}ms dropped>50=${frameStats(frames, ltBefore, lt).dropped50} longtasks=${frameStats(frames, ltBefore, lt).longtaskCount}/${frameStats(frames, ltBefore, lt).longtaskSum}ms wall=${duration}ms endY=${st.scrollY}`);
  }
  await sleep(200);

  // --- pager: next person link
  await page.evaluate("window.scrollTo(0, 0)");
  await sleep(300);
  try {
    const pager = await page.evaluate(`[...document.querySelectorAll('.person-pager a')].map((a, i) => ({ i, href: a.getAttribute('href'), text: a.textContent.trim().replace(/\\s+/g, ' ').slice(0, 40) }))`);
    const next = pager.find((p) => p.text.includes("下一位") || p.href.includes("max-weber")) || pager[pager.length - 1];
    if (next) {
      const pt = await ensureAndPoint(page, ".person-pager a", next.i, { settleMs: 300 });
      const ltBefore = await page.evaluate("window.__bench.longtasks.length");
      // also race: wait for title change
      const prevName = await page.evaluate(`document.querySelector('.person-name')?.textContent?.trim()`);
      await ctx.click(page, pt.x, pt.y);
      let changed = false;
      let toDom = -1;
      const t0 = Date.now();
      while (Date.now() - t0 < 8000) {
        const cur = await page.evaluate(`document.querySelector('.person-name')?.textContent?.trim()`);
        if (cur && cur !== prevName) {
          changed = true;
          toDom = Date.now() - t0;
          break;
        }
        await sleep(15);
      }
      await sleep(260);
      const lt = await longtasks(page);
      out.pager = { link: next, prevName, newName: await page.evaluate(`document.querySelector('.person-name')?.textContent?.trim()`), changed, toDomWallMs: toDom, longtaskCount: lt.length - ltBefore, longtaskSum: +lt.slice(ltBefore).reduce((a, t) => a + t.dur, 0).toFixed(1) };
      log(`  [person] pager -> ${out.pager.newName}: changed=${changed} wall=${toDom}ms longtasks=${out.pager.longtaskCount}/${out.pager.longtaskSum}ms`);
    } else {
      out.pager = { skipped: true, pager };
    }
  } catch (e) {
    out.pager = { error: e.message };
  }

  out.pageErrors = [...page.exceptions, ...page.consoleErrors, ...page.logErrors];
  await page.close();
  return out;
}

/* ------------------------------------------------------------------ */
/* section: compare                                                    */
/* ------------------------------------------------------------------ */

const READ_COMPARE = `(() => ({
  cards: document.querySelectorAll('.picker-card').length,
  selected: [...document.querySelectorAll('.picker-card[aria-pressed="true"] .picker-name')].map(e => e.textContent.trim()),
  table: !!document.querySelector('.compare-table'),
  tbodyRows: document.querySelectorAll('.compare-table tbody tr').length,
  cols: document.querySelectorAll('.compare-table thead th').length,
  hint: document.querySelector('.compare-hint')?.textContent?.trim().slice(0, 60) ?? null,
  count: document.querySelector('.people-search-count')?.textContent?.trim() ?? null,
  pickerCount: document.querySelector('.compare-picker .picker-count')?.textContent?.trim() ?? null,
  activeCards: document.querySelectorAll('.picker-card.is-active').length,
  url: location.hash,
}))()`;

async function sectionCompare(ctx, server) {
  const page = await Page.create(ctx.cdp);
  await page.goto(server.url + "#/compare?ids=herbert-simon,max-weber,aaron-wildavsky", { timeoutMs: 30000 });
  await page.waitFor("window.__bench && document.querySelector('.compare-page .picker-card') && window.__bench.readyAt !== null", { timeoutMs: 30000, intervalMs: 8 });
  await sleep(900);
  const out = { initial: await page.evaluate(READ_COMPARE), pickerSearch: [], toggle: [] };
  log(`  [compare] initial: cards=${out.initial.cards} selected=${out.initial.selected.join(" / ")} tbodyRows=${out.initial.tbodyRows} cols=${out.initial.cols}`);

  // picker search
  const searchSel = ".compare-picker .people-search input";
  out.searchSel = await page.evaluate(`!!document.querySelector(${JSON.stringify(searchSel)})`);
  const sel = out.searchSel ? searchSel : ".people-search input";
  for (let i = 0; i < Math.max(2, INTER_RUNS); i++) {
    await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center', behavior: 'instant' }); el.focus(); el.select(); })()`);
    await sleep(280);
    let arm = await typeTimed(ctx, page, "西蒙", { afterMs: 160 });
    let st = await page.evaluate(READ_COMPARE);
    out.pickerSearch.push({ phase: "type", query: "西蒙", ...arm, ...st });
    log(`  [compare] search 西蒙: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms cards=${st.cards} count=${st.count}`);
    await sleep(160);
    await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); el.select(); })()`);
    await sleep(30);
    await page.evaluate("window.__benchArm('input')");
    await ctx.key(page, "Backspace", "Backspace", 8);
    arm = await page.waitFor("window.__armResult", { timeoutMs: 30000, intervalMs: 10 });
    await sleep(160);
    st = await page.evaluate(READ_COMPARE);
    out.pickerSearch.push({ phase: "clear", ...arm, ...st });
    log(`  [compare] search clear: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms cards=${st.cards} count=${st.count}`);
    await sleep(160);
  }

  // toggle cards: click unselected -> selected (4th replaces), then click selected -> remove (back to 3)
  for (let i = 0; i < 2; i++) {
    const before = await page.evaluate(READ_COMPARE);
    const unsel = await page.evaluate(`(() => { const els = [...document.querySelectorAll('.picker-card')]; const i = els.findIndex(e => e.getAttribute('aria-pressed') !== 'true'); return { i, name: els[i]?.querySelector('.picker-name')?.textContent?.trim() ?? null }; })()`);
    let arm = await clickTimed(ctx, page, ".picker-card", { index: unsel.i, settleMs: 320, afterMs: 180 });
    let st = await page.evaluate(READ_COMPARE);
    out.toggle.push({ phase: "add-4th", before: before.selected, clicked: unsel.name, ...arm, ...st });
    log(`  [compare] add 4th (${unsel.name}): handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms selected=${st.selected.join(" / ")} tbodyRows=${st.tbodyRows}`);
    await sleep(200);
    // remove the just-added card (now selected); it may be anywhere in the list — find by aria-pressed true & name
    const rmIdx = await page.evaluate(`(() => { const els = [...document.querySelectorAll('.picker-card')]; return els.findIndex(e => e.getAttribute('aria-pressed') === 'true' && e.querySelector('.picker-name')?.textContent?.trim() === ${JSON.stringify(unsel.name)}); })()`);
    if (rmIdx >= 0) {
      arm = await clickTimed(ctx, page, ".picker-card", { index: rmIdx, settleMs: 320, afterMs: 180 });
      st = await page.evaluate(READ_COMPARE);
      out.toggle.push({ phase: "remove-back", removed: unsel.name, ...arm, ...st });
      log(`  [compare] remove back: handler=${arm.handler}ms afterFrame=${arm.afterFrame}ms selected=${st.selected.join(" / ")} tbodyRows=${st.tbodyRows}`);
      await sleep(200);
    }
  }
  out.pageErrors = [...page.exceptions, ...page.consoleErrors, ...page.logErrors];
  await page.close();
  return out;
}

/* ------------------------------------------------------------------ */
/* section: memory                                                     */
/* ------------------------------------------------------------------ */

async function sectionMemory(ctx, server) {
  const out = {};
  const memRoutes = [
    { name: "home", hash: "#/" },
    { name: "relations", hash: "#/relations" },
    { name: "timeline", hash: "#/timeline" },
    { name: "person", hash: "#/p/herbert-simon" },
    { name: "compare", hash: "#/compare?ids=herbert-simon,max-weber,aaron-wildavsky" },
    { name: "about", hash: "#/about" },
  ];
  for (const r of memRoutes) {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const page = await Page.create(ctx.cdp);
      try {
        await page.goto(server.url + r.hash, { timeoutMs: 40000 });
        await page.waitFor("window.__bench && window.__bench.readyAt !== null", { timeoutMs: 40000, intervalMs: 8 });
        await sleep(700);
        if (r.name === "relations") {
          // also measure the retained heap of the selected (ego) state
          try {
            const idx = await page.evaluate(`(() => { const ns = [...document.querySelectorAll('.graph-node')]; return ns.findIndex(n => (n.getAttribute('aria-label') || '').startsWith('赫伯特·A·西蒙')); })()`);
            if (idx >= 0) {
              const pt = await ensureAndPoint(page, ".graph-node", idx, { inner: "circle", settleMs: 320 });
              await ctx.click(page, pt.x, pt.y);
              await page.waitFor("document.querySelector('.panel-person')", { timeoutMs: 20000 });
              await sleep(500);
            }
          } catch (e) {
            out._selectError = e.message;
          }
        }
        for (let k = 0; k < 4; k++) {
          await ctx.cdp.send("HeapProfiler.collectGarbage", {}, page.sessionId).catch(() => {});
          await sleep(90);
        }
        const m = await page.getMetrics();
        samples.push({
          jsHeapUsed: m.JSHeapUsedSize,
          jsHeapTotal: m.JSHeapTotalSize,
          nodes: m.Nodes,
          documents: m.Documents,
          listeners: m.JSEventListeners,
          layoutCount: m.LayoutCount,
          recalcStyleCount: m.RecalcStyleCount,
          layoutDuration: m.LayoutDuration,
          recalcStyleDuration: m.RecalcStyleDuration,
          scriptDuration: m.ScriptDuration,
          taskDuration: m.TaskDuration,
        });
      } catch (e) {
        samples.push({ error: e.message });
      } finally {
        await page.close();
      }
    }
    const ok = samples.filter((s) => !s.error);
    out[r.name] = {
      samples,
      summary: {
        jsHeapUsedMB: describe(ok.map((s) => s.jsHeapUsed / 1048576)),
        jsHeapTotalMB: describe(ok.map((s) => s.jsHeapTotal / 1048576)),
        nodes: describe(ok.map((s) => s.nodes)),
        listeners: describe(ok.map((s) => s.listeners)),
        documents: describe(ok.map((s) => s.documents)),
      },
    };
    log(`  [memory] ${r.name}: heapUsed=${fmt(out[r.name].summary.jsHeapUsedMB.median, 2)}MB nodes=${out[r.name].summary.nodes.median} listeners=${out[r.name].summary.listeners.median} documents=${out[r.name].summary.documents.median}`);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */

const server = await startStaticServer(DIST, PORT);
const chrome = await launchChrome({ port: CDP_PORT, userDataDir: path.join(WORK_DIR, `chrome-${CDP_PORT}`) });
const cdp = new CDP(chrome.wsUrl);
await cdp.connect();
const ctx = { cdp, ...extendCdp(cdp) };
result.meta.chrome = chrome.browser || null;
result.meta.port = PORT;
result.meta.userAgent = await (async () => {
  try {
    const p = await Page.create(cdp);
    const ua = await p.evaluate("navigator.userAgent");
    const vp = await p.evaluate("({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })");
    await p.close();
    return { ua, vp };
  } catch {
    return null;
  }
})();
save();
log(`[bench-e2e] label=${LABEL} dist=${DIST} chrome=${chrome.browser} node=${process.version} runs=${RUNS} only=${ONLY || "all"}`);

let fatal = null;
try {
  if (WANT("routes")) {
    log("\n== routes: cold page loads ==");
    result.routes = await sectionRoutes(ctx, server);
    save();
  }
  if (WANT("spa")) {
    log("\n== spa: hash-route transitions ==");
    result.spa = await sectionSpa(ctx, server);
    save();
  }
  if (WANT("search")) {
    log("\n== search: overlay open/close, typing ==");
    result.search = await sectionSearch(ctx, server);
    save();
  }
  if (WANT("relations")) {
    log("\n== relations: filters / select / drag / zoom ==");
    result.relations = await sectionRelations(ctx, server);
    save();
  }
  if (WANT("timeline")) {
    log("\n== timeline: zoom buttons / row select / scrub / rail / wheel ==");
    result.timeline = await sectionTimeline(ctx, server);
    save();
  }
  if (WANT("person")) {
    log("\n== person: toc / relation tree / scroll / pager ==");
    result.person = await sectionPerson(ctx, server);
    save();
  }
  if (WANT("compare")) {
    log("\n== compare: picker search / toggle ==");
    result.compare = await sectionCompare(ctx, server);
    save();
  }
  if (WANT("memory")) {
    log("\n== memory: heap after GC ==");
    result.memory = await sectionMemory(ctx, server);
    save();
  }
} catch (e) {
  fatal = e.stack || e.message;
  console.error("[bench-e2e] FATAL:", fatal);
  result.meta.fatal = fatal;
  save();
} finally {
  try {
    await cdp.close();
  } catch {}
  await chrome.close();
  await server.close();
}
result.meta.finishedAt = new Date().toISOString();
save();
log(`\n[bench-e2e] done -> ${OUT}${fatal ? " (with fatal error)" : ""}`);
if (fatal) process.exitCode = 1;

#!/usr/bin/env node
/**
 * benchmarks/bench-idle.mjs — 首页 / 关于页「空闲预取」观测（回答：首屏关键 JS 之外，稳定后累计 JS 到底多大？）
 *
 * 背景：最终版把人物正文（details chunk，3.88MB）与检索语料（search chunk，491KB）拆成异步 chunk。
 * 首页/关于页首屏只同步加载入口 index-*.js；停留 1.8s 后（无任何操作）会在 requestIdleCallback
 * 里空闲预取 details+search（见 src/App.tsx useDetails）。因此：
 *   - 「首屏关键 JS」= readyAt 时刻已加载的 JS（home/about 仅入口 chunk）；
 *   - 「稳定后累计 JS」= 空闲预取完成后的累计 JS（home/about 最终也会到 ~4.93MB，但不在首屏关键路径上）。
 * bench-e2e 的 jsStable 只在 readyAt 后等 650ms，抓不到 1.8s 才启动的兜底预取；本脚本单独把
 * 时间轴拉长到 --seconds（默认 7s），记录累积 JS 字节随时间的变化、资源清单与预取期间的长任务。
 *
 * 用法：
 *   node benchmarks/bench-idle.mjs                     # baseline 快照 + 当前 dist 各 3 轮
 *   node benchmarks/bench-idle.mjs --dist dist --baseline-dist benchmarks/snapshot/baseline-dist \
 *        --out benchmarks/results/bench-idle.json --runs 3 --seconds 7 --port 4175 --cdp-port 9335
 * 只读：不修改任何源码/构建产物。
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CDP, Page, ROOT, fmt, launchChrome, parseArgs, sleep, startStaticServer } from "./lib/harness.mjs";

const args = parseArgs();
const DIST = path.resolve(ROOT, args.dist || "dist");
const BASE_DIST = path.resolve(ROOT, args.baselineDist || "benchmarks/snapshot/baseline-dist");
const OUT = path.resolve(ROOT, args.out || "benchmarks/results/bench-idle.json");
const RUNS = Number(args.runs || 3);
const SECONDS = Number(args.seconds || 7);
const PORT = Number(args.port || 4175);
const CDP_PORT = Number(args.cdpPort || 9335);
const WORK = path.resolve(ROOT, args.work || "benchmarks/.work");
mkdirSync(path.dirname(OUT), { recursive: true });
mkdirSync(WORK, { recursive: true });

const ROUTES = [
  { name: "home", hash: "#/", sel: ".home .card-grid > *" },
  { name: "about", hash: "#/about", sel: ".about-page .about-section" },
];
const POINTS = [0, 650, 1500, 2000, 2500, 3000, 3500, 4000, 5000, 6000].filter((t) => t <= SECONDS * 1000);

function log(s = "") {
  console.log(s);
}

/** 在页面内取当前累计 JS / 资源 / 长任务快照 */
const PROBE = `(() => {
  const res = performance.getEntriesByType('resource');
  const js = res.filter(r => /\\.js(\\?|$)/.test(r.name) || r.initiatorType === 'script');
  const b = window.__bench || {};
  const readyAt = b.readyAt ?? null;
  const lt = (b.longtasks || []).map(t => ({ start: t.start, dur: t.dur }));
  return {
    t: +performance.now().toFixed(1),
    readyAt,
    jsEncoded: js.reduce((a, r) => a + (r.encodedBodySize || 0), 0),
    jsTransfer: js.reduce((a, r) => a + (r.transferSize || 0), 0),
    jsDecoded: js.reduce((a, r) => a + (r.decodedBodySize || 0), 0),
    jsNames: js.map(r => r.name.split('/').pop()),
    resCount: res.length,
    resEncoded: res.reduce((a, r) => a + (r.encodedBodySize || 0), 0),
    longtasks: lt,
    routeLoading: Boolean(document.querySelector('.route-loading')),
  };
})()`;

async function observe(distDir, label, port) {
  const server = await startStaticServer(distDir, port);
  const chrome = await launchChrome({ port: CDP_PORT, userDataDir: path.join(WORK, `chrome-idle-${CDP_PORT}`) });
  const cdp = new CDP(chrome.wsUrl);
  await cdp.connect();
  const out = { samples: {} };
  try {
    for (const route of ROUTES) {
      const samples = [];
      for (let i = 0; i < RUNS; i++) {
        const page = await Page.create(cdp);
        try {
          await page.goto(server.url + route.hash, { timeoutMs: 40000 });
          await page.waitFor(`window.__bench && document.querySelector(${JSON.stringify(route.sel)}) && window.__bench.readyAt !== null`, { timeoutMs: 40000, intervalMs: 8 });
          const first = await page.evaluate(PROBE);
          await sleep(80);
          const startWall = Date.now();
          const timeline = [{ at: 0, jsEncoded: first.jsEncoded, jsNames: first.jsNames, longtasks: first.longtasks, routeLoading: first.routeLoading }];
          let prev = first.jsEncoded;
          let stableSince = 0;
          const deadline = Date.now() + SECONDS * 1000;
          while (Date.now() < deadline) {
            await sleep(150);
            const p = await page.evaluate(PROBE);
            const at = Date.now() - startWall;
            timeline.push({ at, jsEncoded: p.jsEncoded, jsNames: p.jsNames, longtasks: p.longtasks, routeLoading: p.routeLoading });
            if (p.jsEncoded !== prev) {
              prev = p.jsEncoded;
              stableSince = 0;
            } else {
              stableSince += 150;
            }
            // 稳定超过 2.5s 且已过 4s：提前结束
            if (stableSince >= 2500 && at >= 4000) break;
          }
          const last = timeline[timeline.length - 1];
          const readyAt = first.readyAt ?? 0;
          const lut = last.longtasks || [];
          const afterReady = lut.filter((t) => t.start >= readyAt - 2);
          samples.push({
            ok: true,
            readyAt: +readyAt.toFixed(1),
            initialJsEncoded: first.jsEncoded,
            finalJsEncoded: last.jsEncoded,
            finalJsNames: last.jsNames,
            settledAt: last.at ?? null,
            timeline,
            longtasksAfterReady: { count: afterReady.length, sum: +afterReady.reduce((a, t) => a + t.dur, 0).toFixed(1), max: afterReady.length ? +Math.max(...afterReady.map((t) => t.dur)).toFixed(1) : 0, items: afterReady.map((t) => ({ start: +t.start.toFixed(1), dur: +t.dur.toFixed(1) })) },
          });
          log(`  [idle] ${label} ${route.name} #${i + 1}: readyAt=${fmt(readyAt)}ms js@ready=${fmt(first.jsEncoded / 1024, 1)}KB → js@${fmt(last.at)}ms=${fmt(last.jsEncoded / 1024, 1)}KB (${last.jsNames.join(", ")}) longtasksAfterReady=${afterReady.length}/${fmt(afterReady.reduce((a, t) => a + t.dur, 0))}ms`);
        } catch (e) {
          samples.push({ ok: false, error: e.message });
          log(`  [idle] ${label} ${route.name} #${i + 1}: FAILED ${e.message}`);
        } finally {
          await page.close();
        }
      }
      out.samples[route.name] = samples;
    }
  } finally {
    try {
      await cdp.close();
    } catch {}
    await chrome.close();
    await server.close();
  }
  return out;
}

const result = {
  meta: { startedAt: new Date().toISOString(), node: process.version, runs: RUNS, seconds: SECONDS, baselineDist: BASE_DIST, finalDist: DIST, note: "jsEncoded = performance.getEntriesByType('resource') 中 JS encodedBodySize 之和；timeline 采样间隔约 150–250ms" },
};
log(`[bench-idle] baseline=${BASE_DIST}`);
result.baseline = await observe(BASE_DIST, "baseline", PORT);
log(`[bench-idle] final=${DIST}`);
result.final = await observe(DIST, "final", PORT + 1);
result.meta.finishedAt = new Date().toISOString();
writeFileSync(OUT, JSON.stringify(result, null, 2), "utf8");
log(`[bench-idle] wrote ${OUT}`);

/**
 * benchmarks/lib/harness.mjs
 * Zero-dependency benchmark harness for the Academic-Profiles static site.
 *
 *  - startStaticServer(root, port): tiny static file server (no compression, no-store).
 *  - launchChrome({port, userDataDir}): headless=new Chrome with remote debugging.
 *  - CDP: minimal Chrome DevTools Protocol client over Node's built-in WebSocket.
 *  - Page: one flat-session page target with navigation / evaluate / metrics helpers.
 *  - stats helpers: median / mean / min / max / p95 / summarize.
 *
 * Requires Node >= 22 (global WebSocket + fetch). Tested on Node v25.6.1.
 */
import http from "node:http";
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* static server                                                       */
/* ------------------------------------------------------------------ */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

export function startStaticServer(rootDir, port = 4173, host = "127.0.0.1") {
  const root = path.resolve(rootDir);
  if (!existsSync(path.join(root, "index.html"))) {
    return Promise.reject(new Error(`static root has no index.html: ${root}`));
  }
  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url, "http://localhost");
      let rel = decodeURIComponent(u.pathname);
      if (rel.endsWith("/")) rel += "index.html";
      const fp = path.resolve(root, "." + rel);
      if (fp !== root && !fp.startsWith(root + path.sep)) {
        res.writeHead(403);
        res.end("forbidden");
        return;
      }
      if (!existsSync(fp) || statSync(fp).isDirectory()) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      const st = statSync(fp);
      res.writeHead(200, {
        "content-type": MIME[path.extname(fp).toLowerCase()] ?? "application/octet-stream",
        "content-length": st.size,
        "cache-control": "no-store",
      });
      createReadStream(fp).pipe(res);
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(err));
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", (err) => reject(new Error(`cannot listen on ${host}:${port}: ${err.message}`)));
    server.listen(port, host, () => {
      resolve({
        url: `http://${host}:${port}/`,
        port,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/* ------------------------------------------------------------------ */
/* Chrome lifecycle                                                    */
/* ------------------------------------------------------------------ */

export const DEFAULT_CHROME =
  process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

export async function launchChrome({
  port = 9333,
  userDataDir = ".tmp-bench/chrome-bench",
  chromePath = DEFAULT_CHROME,
  extraArgs = [],
  startupTimeoutMs = 25000,
} = {}) {
  if (!existsSync(chromePath)) throw new Error(`Chrome not found: ${chromePath}`);
  const profile = path.resolve(userDataDir);
  mkdirSync(profile, { recursive: true });
  const args = [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-features=Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,CalculateNativeWinOcclusion",
    "--hide-scrollbars",
    "--mute-audio",
    "--window-size=1440,900",
    "--force-device-scale-factor=1",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    ...extraArgs,
    "about:blank",
  ];
  const proc = spawn(chromePath, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr += d.toString();
    if (stderr.length > 20000) stderr = stderr.slice(-10000);
  });
  let exited = null;
  proc.once("exit", (code) => {
    exited = code;
  });

  const deadline = Date.now() + startupTimeoutMs;
  let info = null;
  while (Date.now() < deadline) {
    if (exited !== null) break;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) {
        info = await r.json();
        break;
      }
    } catch {
      /* not up yet */
    }
    await sleep(120);
  }
  if (!info) {
    try {
      proc.kill();
    } catch {
      /* ignore */
    }
    throw new Error(`Chrome did not expose CDP on ${port} (exit=${exited}). stderr tail:\n${stderr.slice(-1500)}`);
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      if (process.platform === "win32" && proc.pid) {
        spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      } else {
        proc.kill("SIGKILL");
      }
    } catch {
      /* ignore */
    }
    await sleep(150);
  };
  return { proc, port, wsUrl: info.webSocketDebuggerUrl, browser: info.Browser, close };
}

/* ------------------------------------------------------------------ */
/* CDP client                                                          */
/* ------------------------------------------------------------------ */

export class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("CDP websocket open timeout")), 10000);
      this.ws.addEventListener("open", () => {
        clearTimeout(t);
        resolve();
      });
      this.ws.addEventListener("error", () => {
        clearTimeout(t);
        reject(new Error("CDP websocket error"));
      });
    });
    this.ws.addEventListener("message", (ev) => this._onMessage(ev.data));
    this.ws.addEventListener("close", () => {
      for (const { reject } of this.pending.values()) reject(new Error("CDP socket closed"));
      this.pending.clear();
    });
  }

  _onMessage(data) {
    let msg;
    try {
      msg = JSON.parse(typeof data === "string" ? data : Buffer.from(data).toString("utf8"));
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) {
        const err = new Error(`${p.method}: ${msg.error.message}${msg.error.data ? ` (${msg.error.data})` : ""}`);
        err.code = msg.error.code;
        p.reject(err);
      } else {
        p.resolve(msg.result ?? {});
      }
      return;
    }
    const key = msg.sessionId ? `${msg.sessionId}:${msg.method}` : msg.method;
    const list = this.handlers.get(key);
    if (list) for (const cb of [...list]) cb(msg.params, msg);
  }

  send(method, params = {}, sessionId, timeoutMs = 30000) {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error("CDP socket not open"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: CDP timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, cb, sessionId) {
    const key = sessionId ? `${sessionId}:${method}` : method;
    const list = this.handlers.get(key) ?? [];
    list.push(cb);
    this.handlers.set(key, list);
    return () => {
      const cur = this.handlers.get(key);
      if (cur) this.handlers.set(key, cur.filter((x) => x !== cb));
    };
  }

  once(method, sessionId, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      let off = () => {};
      const timer = setTimeout(() => {
        off();
        reject(new Error(`no ${method} event within ${timeoutMs}ms`));
      }, timeoutMs);
      off = this.on(
        method,
        (params) => {
          clearTimeout(timer);
          off();
          resolve(params);
        },
        sessionId,
      );
    });
  }

  async close() {
    try {
      await this.send("Browser.close", {}, undefined, 3000);
    } catch {
      /* ignore */
    }
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ */
/* Page target                                                         */
/* ------------------------------------------------------------------ */

/** Script injected at document start into every benchmark page. */
export const INIT_SCRIPT = `
(() => {
  const routeSelector = () => {
    const h = location.hash || "";
    if (h.startsWith("#/relations")) return ".graph-svg .graph-node";
    if (h.startsWith("#/timeline")) return ".timeline-chart .tl-row";
    if (h.startsWith("#/compare")) return ".compare-page .picker-card";
    if (h.startsWith("#/about")) return ".about-page .about-section";
    if (h.startsWith("#/p/")) return ".person-page .person-section";
    return ".home .card-grid > *";
  };
  const b = {
    t0: performance.now(),
    readyAt: null,
    readySel: null,
    longtasks: [],
    route: location.hash,
  };
  window.__bench = b;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        b.longtasks.push({ start: +e.startTime.toFixed(1), dur: +e.duration.toFixed(1), name: e.name });
      }
    }).observe({ type: "longtask", buffered: true });
  } catch (e) {}
  let done = false;
  const check = () => {
    if (done) return;
    const sel = routeSelector();
    if (!sel || !document.querySelector(sel)) return;
    done = true;
    b.readySel = sel;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (b.readyAt === null) b.readyAt = +performance.now().toFixed(2);
      });
    });
  };
  try {
    new MutationObserver(check).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}
  const iv = setInterval(() => {
    check();
    if (done) clearInterval(iv);
  }, 8);
  check();
})();
`;

/**
 * Arm a one-shot probe on the next event of `type` reaching window.
 * Call window.__benchArm(type) BEFORE dispatching the input; it stores the
 * result on window.__armResult once the task + next animation frame finish:
 *   { handler, afterTask, afterFrame, at }
 *   handler    = bubble listener end - window capture start (React handler + sync commit)
 *   afterTask  = after a setTimeout(0) macrotask (layout/paint-ish work queued in the same task)
 *   afterFrame = after the next requestAnimationFrame callback (frame committed)
 */
export const ARM_SCRIPT = `
window.__benchArm = (type) => {
  window.__armResult = null;
  let t0 = 0;
  const onCapture = () => { t0 = performance.now(); };
  const onBubble = () => {
    const t1 = performance.now();
    window.removeEventListener(type, onCapture, true);
    window.removeEventListener(type, onBubble, false);
    setTimeout(() => {
      const t2 = performance.now();
      requestAnimationFrame(() => {
        const t3 = performance.now();
        window.__armResult = { handler: +(t1 - t0).toFixed(3), afterTask: +(t2 - t0).toFixed(3), afterFrame: +(t3 - t0).toFixed(3), at: +t0.toFixed(1) };
      });
    }, 0);
  };
  window.addEventListener(type, onCapture, true);
  window.addEventListener(type, onBubble, false);
};
window.__benchFramesStart = () => {
  const b = window.__bench;
  b.frames = [];
  b.recording = true;
  const push = (t) => { if (b.recording) b.frames.push(+t.toFixed(2)); };
  push(performance.now());
  const loop = (t) => { if (!b.recording) return; push(t); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
};
window.__benchFramesStop = () => {
  const b = window.__bench;
  b.recording = false;
  const f = b.frames || [];
  const gaps = [];
  for (let i = 1; i < f.length; i++) gaps.push(+(f[i] - f[i - 1]).toFixed(2));
  return { frames: f.length, duration: f.length ? +(f[f.length - 1] - f[0]).toFixed(1) : 0, gaps, maxGap: gaps.length ? Math.max(...gaps) : 0, longtasks: b.longtasks.slice() };
};
window.__benchMark = () => window.__bench.longtasks.length;
/**
 * Measure an SPA hash-route transition: call BEFORE clicking the link.
 * Starts timing at the click event (window capture) and resolves when
 * expectedHash is active AND selector exists in the DOM.
 * Result on window.__navResult: { toDom, toFrame, hash, ok } (ms from click).
 */
window.__benchNav = (selector, expectedHash) => {
  window.__navResult = null;
  let t0 = 0;
  let done = false;
  let tDom = 0;
  let mo = null;
  let iv = 0;
  let guard = 0;
  const onCap = () => { t0 = performance.now(); };
  window.addEventListener("click", onCap, true);
  const matches = () => {
    if (!t0) return false;
    const h = location.hash || "";
    const hashOk = !expectedHash || h === expectedHash || h.startsWith(expectedHash + "?") || h.startsWith(expectedHash + "/") || (expectedHash.endsWith("/") && h.startsWith(expectedHash));
    return hashOk && !!document.querySelector(selector);
  };
  const finish = () => {
    if (window.__navResult) return;
    requestAnimationFrame(() => {
      const tFrame = performance.now();
      window.__navResult = { toDom: +(tDom - t0).toFixed(2), toFrame: +(tFrame - t0).toFixed(2), hash: location.hash, ok: true };
    });
  };
  const check = () => {
    if (done || !matches()) return false;
    done = true;
    tDom = performance.now();
    window.removeEventListener("click", onCap, true);
    if (mo) mo.disconnect();
    clearInterval(iv);
    clearTimeout(guard);
    finish();
    return true;
  };
  mo = new MutationObserver(check);
  mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  iv = setInterval(check, 4);
  guard = setTimeout(() => {
    if (window.__navResult) return;
    window.removeEventListener("click", onCap, true);
    if (mo) mo.disconnect();
    clearInterval(iv);
    window.__navResult = { toDom: -1, toFrame: -1, hash: location.hash, ok: false };
  }, 12000);
  requestAnimationFrame(check);
};
`;

export class Page {
  constructor(cdp, targetId, sessionId) {
    this.cdp = cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.consoleErrors = [];
    this.consoleWarnings = [];
    this.exceptions = [];
    this.logErrors = [];
    this.networkFailures = [];
    this.offs = [];
    this._ignoreErrors = false;
  }

  static async create(cdp, { initScript = INIT_SCRIPT + "\n" + ARM_SCRIPT, url = null } = {}) {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(cdp, targetId, sessionId);
    await page._init();
    if (initScript) await page.addInitScript(initScript);
    if (url) await page.goto(url);
    return page;
  }

  async _init() {
    const s = this.sessionId;
    for (const d of ["Page.enable", "Runtime.enable", "Network.enable", "Performance.enable", "Log.enable"]) {
      try {
        await this.cdp.send(d, {}, s);
      } catch {
        /* optional domain */
      }
    }
    try {
      await this.cdp.send("Network.setCacheDisabled", { cacheDisabled: true }, s);
      await this.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, s);
      await this.cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
        s,
      );
      await this.cdp.send("Target.activateTarget", { targetId: this.targetId });
    } catch {
      /* optional */
    }
    this.offs.push(
      this.cdp.on(
        "Runtime.consoleAPICalled",
        (p) => {
          const text = (p.args || [])
            .map((a) => (a.value !== undefined ? String(a.value) : a.description ?? a.type ?? ""))
            .join(" ");
          if (p.type === "error") this.consoleErrors.push(text);
          else if (p.type === "warning" || p.type === "warn") this.consoleWarnings.push(text);
        },
        s,
      ),
      this.cdp.on(
        "Runtime.exceptionThrown",
        (p) => {
          const d = p.exceptionDetails || {};
          const text = d.exception?.description || d.text || "exception";
          this.exceptions.push(text);
        },
        s,
      ),
      this.cdp.on(
        "Log.entryAdded",
        (p) => {
          const e = p.entry || {};
          if (e.level === "error") this.logErrors.push(`${e.text}${e.url ? ` @ ${e.url}` : ""}`);
        },
        s,
      ),
      this.cdp.on(
        "Network.loadingFailed",
        (p) => {
          if (p.canceled || p.errorText === "net::ERR_ABORTED") return;
          this.networkFailures.push(`${p.errorText} ${p.type ?? ""}`);
        },
        s,
      ),
    );
  }

  addInitScript(source) {
    return this.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source }, this.sessionId);
  }

  async goto(url, { timeoutMs = 20000 } = {}) {
    const loaded = this.cdp.once("Page.loadEventFired", this.sessionId, timeoutMs).catch(() => null);
    const res = await this.cdp.send("Page.navigate", { url }, this.sessionId, timeoutMs);
    if (res.errorText) throw new Error(`navigate ${url}: ${res.errorText}`);
    await loaded;
    return res;
  }

  async evaluate(expression, { awaitPromise = false, returnByValue = true, timeoutMs = 30000 } = {}) {
    const r = await this.cdp.send(
      "Runtime.evaluate",
      { expression, awaitPromise, returnByValue, userGesture: false, includeCommandLineAPI: false },
      this.sessionId,
      timeoutMs,
    );
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(`evaluate failed: ${d.exception?.description || d.text || "unknown"}\n  expr: ${expression.slice(0, 300)}`);
    }
    return r.result?.value;
  }

  async waitFor(expression, { timeoutMs = 15000, intervalMs = 20 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
      try {
        last = await this.evaluate(expression);
        if (last) return last;
      } catch (e) {
        last = e.message;
      }
      await sleep(intervalMs);
    }
    throw new Error(`waitFor timeout: ${expression}\n  last=${JSON.stringify(last)}\n  pageErrors=${JSON.stringify([...this.exceptions, ...this.consoleErrors])}`);
  }

  async getMetrics() {
    const r = await this.cdp.send("Performance.getMetrics", {}, this.sessionId);
    const out = {};
    for (const m of r.metrics || []) out[m.name] = m.value;
    return out;
  }

  async close() {
    for (const off of this.offs) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
    this.offs = [];
    try {
      await this.cdp.send("Target.closeTarget", { targetId: this.targetId }, undefined, 5000);
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ */
/* stats helpers                                                       */
/* ------------------------------------------------------------------ */

export function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
}

export function describe(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return { n: 0 };
  const sum = nums.reduce((a, b) => a + b, 0);
  return {
    n: nums.length,
    median: +quantile(nums, 0.5).toFixed(3),
    mean: +(sum / nums.length).toFixed(3),
    min: +nums[0].toFixed(3),
    max: +nums[nums.length - 1].toFixed(3),
    p95: +quantile(nums, 0.95).toFixed(3),
  };
}

/** "12.3 ms" style formatting, keeping ~3 significant digits. */
export function fmt(value, digits) {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  if (typeof value !== "number") return String(value);
  if (digits !== undefined) return value.toFixed(digits);
  const abs = Math.abs(value);
  if (abs === 0) return "0";
  if (abs >= 1000) return value.toFixed(0);
  if (abs >= 100) return value.toFixed(1);
  if (abs >= 10) return value.toFixed(2);
  if (abs >= 1) return value.toFixed(3);
  if (abs >= 0.001) return value.toFixed(4);
  return value.toExponential(2);
}

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    const camel = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (next === undefined || next.startsWith("--")) { out[key] = true; out[camel] = true; }
    else {
      out[key] = next;
      out[camel] = next;
      i++;
    }
  }
  return out;
}

export const ROOT = path.resolve(process.cwd());

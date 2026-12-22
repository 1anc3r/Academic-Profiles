#!/usr/bin/env node
/**
 * 学术人物志 · 文档截图脚本（可复跑）
 * ------------------------------------------------------------------
 * 用本机 Chrome 无头模式 + 原生 CDP（Node 内置 WebSocket，零第三方依赖）
 * 对 `dist/` 的构建产物逐页截图，输出到 `docs/screenshots/`，供 README 引用。
 *
 * 用法（在仓库根目录执行）：
 *   node scripts/screenshot.mjs                # 截全部
 *   node scripts/screenshot.mjs --list         # 只列出截图清单
 *   node scripts/screenshot.mjs --only=home,timeline   # 只截指定几张（文件名或去掉 .png 的名字）
 *   node scripts/screenshot.mjs --dist=.tmp-lead-dist --out=.tmp-shots/preview
 *                                              # 可选：指定构建目录/输出目录（默认 dist/ → docs/screenshots/）
 *   node scripts/screenshot.mjs --keep-profile # 结束后保留 .tmp-shots/chrome 便于排查
 *
 * 约定与前置条件：
 *   - 先执行 `pnpm run build` 生成 `dist/`，本脚本不会替你构建，也不会修改 dist。
 *   - 静态服务固定 127.0.0.1:4174（直接托管 dist/）；CDP 固定 9444；
 *     Chrome 使用独立档案目录 `.tmp-shots/chrome`，不碰日常浏览器。
 *     （9333 / 4173 是 benchmarks 的端口，本脚本不使用。）
 *   - 默认 Chrome 路径 `C:\Program Files\Google\Chrome\Application\chrome.exe`，
 *     可用环境变量 CHROME_PATH 覆盖。
 *   - 桌面视口 1440×1000；移动端视口 390×844（CSS 像素，2x 像素密度输出 780×1688）。
 *   - 每个页面使用唯一 `?shot=...` 查询参数整页重载，保证路由/主题/展开状态干净；
 *     主题通过新文档脚本固定写入 localStorage（ap-theme），不依赖系统深浅色。
 *   - 逐张收集 console error / 未捕获异常 / 失败请求；有错误时仍会继续截完其余页面，
 *     最后以非零退出码结束并打印问题，便于 CI 或本地发现回归。
 *   - 结束时自动关闭 Chrome、关闭静态服务并清理 `.tmp-shots/chrome`。
 *
 * 环境：Node >= 22（使用内置 WebSocket / fetch），Windows + Chrome。
 */

import http from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let DIST_DIR = path.join(ROOT, 'dist');
let OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const TMP_DIR = path.join(ROOT, '.tmp-shots');
const PROFILE_DIR = path.join(TMP_DIR, 'chrome');

const HOST = '127.0.0.1';
const HTTP_PORT = 4174;
const CDP_PORT = 9444;
const BASE_URL = `http://${HOST}:${HTTP_PORT}`;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
].filter(Boolean);

const DESKTOP = { width: 1440, height: 1000, dsf: 1, mobile: false };
const MOBILE = { width: 390, height: 844, dsf: 2, mobile: true };

/** 固定等待（毫秒） */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// 命令行参数
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const opts = { only: null, list: false, keepProfile: false, help: false, dist: null, out: null };
  for (const arg of argv) {
    if (arg === '--list') opts.list = true;
    else if (arg === '--keep-profile') opts.keepProfile = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--only=')) {
      opts.only = arg
        .slice('--only='.length)
        .split(',')
        .map((s) => s.trim().replace(/\.png$/i, ''))
        .filter(Boolean);
    } else if (arg.startsWith('--dist=')) {
      opts.dist = arg.slice('--dist='.length).trim();
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length).trim();
    } else {
      throw new Error(`未知参数：${arg}（--help 查看用法）`);
    }
  }
  return opts;
}

// ---------------------------------------------------------------------------
// 截图清单：每个模块至少一张；文件名即 docs/screenshots/<file>
// prepare(p) 里的 p 为页面操作助手（见 createPage）。
// ---------------------------------------------------------------------------
const SHOTS = [
  {
    file: 'home.png',
    route: '/',
    ready: '.home .person-card',
    title: '首页',
    prepare: async () => {},
  },
  {
    file: 'person.png',
    route: '/p/herbert-simon',
    ready: '.person-page .person-body',
    title: '人物档案（顶部：身份、一句话定位、目录）',
    prepare: async () => {},
  },
  {
    file: 'person-timeline.png',
    route: '/p/herbert-simon',
    ready: '.person-page .person-body',
    title: '人物档案（生平年表）',
    prepare: async (p) => {
      await p.scrollToSelector('#sec-timeline', { offset: 84 });
    },
  },
  {
    file: 'person-works.png',
    route: '/p/herbert-simon',
    ready: '.person-page .person-body',
    title: '人物档案（学术著作：著作时间轴与著作表）',
    prepare: async (p) => {
      await p.scrollToSelector('#sec-works', { offset: 84 });
    },
  },
  {
    file: 'person-relations.png',
    route: '/p/herbert-simon',
    ready: '.person-page .person-body',
    title: '人物档案（学术脉络与关系树：渊源、合作展开，竞争、影响折叠）',
    prepare: async (p) => {
      await p.scrollToSelector('#sec-relations', { offset: 84 });
      // 西蒙的竞争/影响各有 14 人，全部展开会超出单屏；这里只展开渊源与合作，
      // 既能看到库内跳转与「库外」标注，也能在一屏内看全四组与中心人物。
      await p.evaluate(`(() => {
        const heads = ['origins', 'collaborations']
          .map((kind) => document.querySelector('.relation-tree .rt-' + kind + ' .rt-head[aria-expanded="false"]'))
          .filter(Boolean);
        heads.forEach((b) => b.click());
        return heads.length;
      })()`);
      await p.sleep(220);
      // 展开后页面变长，重新对齐小节标题
      await p.scrollToSelector('#sec-relations', { offset: 84 });
    },
  },
  {
    file: 'timeline.png',
    route: '/timeline',
    ready: '.timeline-page .timeline-svg',
    title: '时间轴（初始视野 + 认识时间轴面板）',
    prepare: async (p) => {
      await p.scrollToSelector('.timeline-layout', { offset: 82 });
    },
  },
  {
    file: 'timeline-selected.png',
    route: '/timeline',
    ready: '.timeline-page .timeline-svg',
    title: '时间轴（选中托马斯·孟：高亮与右侧人物面板）',
    prepare: async (p) => {
      await p.scrollToSelector('.timeline-layout', { offset: 82 });
      await p.click('text.tl-name[data-row="2"]');
      await p.waitFor(`Boolean(document.querySelector('.timeline-panel .panel-person .panel-details'))`, {
        label: '时间轴选中态面板',
      });
      await p.sleep(160);
    },
  },
  {
    file: 'relations.png',
    route: '/relations',
    ready: '.relations-page .graph-svg .graph-node',
    title: '关系网（全库网络 + 认识关系网面板）',
    prepare: async (p) => {
      await p.scrollToSelector('.net-layout', { offset: 82 });
    },
  },
  {
    file: 'relations-ego.png',
    route: '/relations',
    ready: '.relations-page .graph-svg .graph-node',
    title: '关系网（搜索定位西蒙 → 自我中心网络与右侧关系清单）',
    prepare: async (p) => {
      await p.type('.people-search input', '西蒙');
      await p.waitFor(
        `Boolean(document.querySelector('.relations-page .graph-badge') && document.querySelector('.net-panel .panel-person') && document.querySelector('.net-panel .rel-external'))`,
        { label: '关系网选中态（西蒙 ego 图）' },
      );
      await p.sleep(200);
      await p.scrollToSelector('.net-layout', { offset: 82 });
    },
  },
  {
    file: 'compare.png',
    route: '/compare?ids=herbert-simon,charles-lindblom,max-weber',
    ready: '.compare-page .compare-table',
    title: '对照（西蒙 × 林德布洛姆 × 韦伯，表格视图）',
    prepare: async (p) => {
      await p.scrollToSelector('.compare-table-wrap', { offset: 82 });
    },
  },
  {
    file: 'compare-picker.png',
    route: '/compare?ids=herbert-simon,charles-lindblom,max-weber',
    ready: '.compare-page .compare-table',
    title: '对照（人物选择器与已选状态）',
    prepare: async () => {},
  },
  {
    file: 'about.png',
    route: '/about',
    ready: '.about-page',
    title: '关于',
    prepare: async () => {},
  },
  {
    file: 'search.png',
    route: '/',
    ready: '.home .person-card',
    title: '全局搜索浮层（按 / 呼出，搜索“官僚制”）',
    prepare: async (p) => {
      await p.pressKey('/', { code: 'Slash', keyCode: 191 });
      const opened = await p
        .waitFor(`Boolean(document.querySelector('.search-overlay'))`, { timeout: 800, label: '搜索浮层' })
        .then(() => true)
        .catch(() => false);
      if (!opened) await p.click('.search-button');
      await p.waitFor(`Boolean(document.querySelector('.search-overlay'))`, { label: '搜索浮层' });
      await p.sleep(120);
      await p.type('.search-field input', '官僚制');
      await p.waitFor(`document.querySelectorAll('.search-results .search-row').length > 0`, {
        label: '搜索结果',
      });
      await p.sleep(200);
    },
  },
  {
    file: 'mobile-home.png',
    route: '/',
    ready: '.home .person-card',
    viewport: MOBILE,
    title: '移动端首页（390×844，底部标签栏）',
    prepare: async () => {},
  },
  {
    file: 'person-dark.png',
    route: '/p/herbert-simon',
    ready: '.person-page .person-body',
    theme: 'dark',
    title: '深色主题下的人物档案（西蒙）',
    prepare: async () => {},
  },
];

// ---------------------------------------------------------------------------
// 静态文件服务（仅托管 dist/）
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

async function startStaticServer() {
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }
      const url = new URL(req.url || '/', BASE_URL);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      if (pathname.endsWith('/')) pathname += 'index.html';
      const filePath = path.resolve(DIST_DIR, '.' + pathname);
      if (filePath !== DIST_DIR && !filePath.startsWith(DIST_DIR + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      let info;
      try {
        info = await stat(filePath);
      } catch {
        info = null;
      }
      // 只有 index.html 做兜底（本项目用哈希路由，静态资源缺失仍应 404 以暴露问题）
      const target = info && info.isFile() ? filePath : null;
      if (!target) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      createReadStream(target).pipe(res);
    } catch (error) {
      res.writeHead(500);
      res.end('Internal Server Error');
      console.error('静态服务异常：', error);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        reject(new Error(`静态服务端口 ${HTTP_PORT} 已被占用，请先释放该端口后重试。`));
      } else reject(error);
    });
    server.listen(HTTP_PORT, HOST, () => resolve());
  });
  return server;
}

// ---------------------------------------------------------------------------
// 极简 CDP 客户端（浏览器级 WebSocket + flatten session）
// ---------------------------------------------------------------------------
class Cdp {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.addEventListener('open', () => resolve(this), { once: true });
      ws.addEventListener('error', () => reject(new Error(`CDP WebSocket 连接失败：${this.url}`)), {
        once: true,
      });
      ws.addEventListener('message', (event) => this.#onMessage(event));
      ws.addEventListener('close', () => {
        for (const entry of this.pending.values()) entry.reject(new Error('CDP 连接已关闭'));
        this.pending.clear();
      });
    });
  }

  #onMessage(event) {
    let msg;
    try {
      const raw = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(`${entry.method}: ${msg.error.message}`));
      else entry.resolve(msg.result);
      return;
    }
    if (typeof msg.method === 'string') {
      for (const fn of this.listeners.get('*') || []) fn(msg.method, msg.params || {}, msg.sessionId);
    }
  }

  /** 注册全局事件监听（* 表示所有方法）；返回取消函数 */
  onAny(fn) {
    const set = this.listeners.get('*') || new Set();
    set.add(fn);
    this.listeners.set('*', set);
    return () => set.delete(fn);
  }

  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`CDP 尚未连接，无法发送 ${method}`));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时：${method}`));
      }, 30000);
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

async function fetchJson(url, timeoutMs = 1200) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

const cdpVersion = () => fetchJson(`http://${HOST}:${CDP_PORT}/json/version`);

/** 若 9444 上有上次残留的调试 Chrome，先请它退出，避免端口冲突 */
async function closeStaleBrowser() {
  const version = await cdpVersion();
  if (!version?.webSocketDebuggerUrl) return;
  console.log(`· 检测到 ${CDP_PORT} 端口有残留的调试浏览器，先尝试关闭…`);
  try {
    const browser = await new Cdp(version.webSocketDebuggerUrl).connect();
    await Promise.race([browser.send('Browser.close').catch(() => {}), sleep(1200)]);
    browser.close();
  } catch {
    /* ignore */
  }
  for (let i = 0; i < 40; i++) {
    if (!(await cdpVersion())) return;
    await sleep(150);
  }
  throw new Error(
    `端口 ${CDP_PORT} 被占用且无法自动关闭；请先结束残留的 Chrome（用户数据目录 ${PROFILE_DIR}）后重试。`,
  );
}

async function launchChrome() {
  const executable = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!executable) {
    throw new Error(
      `未找到 Chrome。请安装 Chrome，或用环境变量 CHROME_PATH 指向 chrome.exe。\n已尝试：\n  ${CHROME_CANDIDATES.join('\n  ')}`,
    );
  }
  await closeStaleBrowser();
  await mkdir(TMP_DIR, { recursive: true });
  await rm(PROFILE_DIR, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  await mkdir(PROFILE_DIR, { recursive: true });

  const chromeArgs = [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--remote-debugging-address=${HOST}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--window-size=1440,1000',
    '--force-device-scale-factor=1',
    '--force-color-profile=srgb',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-popup-blocking',
    '--disable-prompt-on-repost',
    '--disable-gpu',
    '--disable-features=Translate,OptimizationHints,MediaRouter,CalculateNativeWinOcclusion',
    'about:blank',
  ];
  const proc = spawn(executable, chromeArgs, { stdio: 'ignore', windowsHide: true });
  let exited = false;
  proc.once('exit', () => {
    exited = true;
  });
  proc.once('error', (error) => {
    exited = true;
    console.error('Chrome 启动失败：', error.message);
  });

  let version = null;
  for (let i = 0; i < 160; i++) {
    if (exited) throw new Error('Chrome 在启动阶段提前退出（可尝试加 --keep-profile 排查，或确认 Chrome 未被策略禁止无头运行）。');
    version = await cdpVersion();
    if (version?.webSocketDebuggerUrl) break;
    await sleep(150);
  }
  if (!version?.webSocketDebuggerUrl) {
    try {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
    throw new Error(`Chrome 调试端口 ${CDP_PORT} 在 24 秒内未就绪。`);
  }
  return { proc, executable, version };
}

// ---------------------------------------------------------------------------
// 页面操作助手
// ---------------------------------------------------------------------------
function createPage(cdp, sessionId) {
  const state = {
    errors: [],
    pending: new Set(),
    requests: 0,
    loadWaiters: [],
    consoleErrors: [],
    exceptions: [],
  };

  cdp.onAny((method, params, sid) => {
    if (sid !== sessionId) return;
    switch (method) {
      case 'Runtime.consoleAPICalled': {
        if (params.type !== 'error') break;
        const text = (params.args || [])
          .map((arg) => arg.value ?? arg.description ?? arg.unserializableValue ?? '')
          .join(' ');
        state.consoleErrors.push(text);
        state.errors.push(`console.error: ${text}`);
        break;
      }
      case 'Runtime.exceptionThrown': {
        const details = params.exceptionDetails || {};
        const text = details.exception?.description || details.text || '未知异常';
        state.exceptions.push(text);
        state.errors.push(`exception: ${text}`);
        break;
      }
      case 'Log.entryAdded': {
        const entry = params.entry || {};
        if (entry.level !== 'error') break;
        // 网络 404 会同时以 Network.loadingFailed / Log 出现，这里只记录非重复信息
        const text = `${entry.text}${entry.url ? ` (${entry.url})` : ''}`;
        if (!state.errors.some((existing) => existing.includes(entry.text))) {
          state.errors.push(`log.error: ${text}`);
        }
        break;
      }
      case 'Network.requestWillBeSent': {
        state.pending.add(params.requestId);
        state.requests += 1;
        break;
      }
      case 'Network.loadingFinished':
      case 'Network.loadingFailed': {
        state.pending.delete(params.requestId);
        if (method === 'Network.loadingFailed') {
          const errorText = params.errorText || '未知网络错误';
          if (!params.canceled && errorText !== 'net::ERR_ABORTED') {
            state.errors.push(`network: ${errorText} ${params.requestId}`);
          }
        }
        break;
      }
      case 'Page.loadEventFired': {
        const waiters = state.loadWaiters.splice(0);
        waiters.forEach((resolve) => resolve());
        break;
      }
      default:
        break;
    }
  });

  const send = (method, params) => cdp.send(method, params, sessionId);

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      throw new Error(
        `页面脚本错误：${details.exception?.description || details.text || '未知错误'}`,
      );
    }
    return result.result?.value;
  }

  async function waitFor(predicate, { timeout = 12000, interval = 80, label = '条件' } = {}) {
    const started = Date.now();
    let lastError = null;
    while (Date.now() - started < timeout) {
      try {
        const value =
          typeof predicate === 'function' ? await predicate() : await evaluate(predicate);
        if (value) return value;
      } catch (error) {
        lastError = error;
      }
      await sleep(interval);
    }
    throw new Error(
      `等待超时（${timeout}ms）：${label}${lastError ? `；最近一次错误：${lastError.message}` : ''}`,
    );
  }

  const page = {
    cdp,
    sessionId,
    state,
    send,
    evaluate,
    waitFor,
    sleep,

    /** 整页导航到 hash 路由，等待 load 事件并确认应用已挂载 */
    async goto(hashPath, { ready, timeout = 15000 } = {}) {
      state.errors.length = 0;
      state.consoleErrors.length = 0;
      state.exceptions.length = 0;
      state.pending.clear();
      state.requests = 0;
      const url = `${BASE_URL}/?shot=${encodeURIComponent(
        `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      )}#${hashPath}`;
      const loaded = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`页面加载超时：${url}`)), timeout);
        state.loadWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      const nav = await send('Page.navigate', { url });
      if (nav.errorText) throw new Error(`导航失败：${nav.errorText}（${url}）`);
      await loaded;
      // 等应用挂载到目标节点；不同页面有各自的 ready 选择器
      if (ready) {
        await waitFor(`Boolean(document.querySelector(${JSON.stringify(ready)}))`, {
          timeout,
          label: `页面就绪选择器 ${ready}`,
        });
      }
      // 字体就绪、资源请求收尾、回到顶部
      await evaluate(`(async () => {
        if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) {} }
        return true;
      })()`);
      try {
        await waitFor(() => state.pending.size === 0, { timeout: 6000, interval: 60, label: '网络空闲' });
      } catch {
        /* 个别长连接不影响静态页面截图 */
      }
      await evaluate(`window.scrollTo({ top: 0, left: 0, behavior: 'instant' }); true`);
      await sleep(60);
      return url;
    },

    async scrollTo(top) {
      await evaluate(`window.scrollTo({ top: ${Number(top)}, left: 0, behavior: 'instant' }); true`);
      await sleep(120);
    },

    /** 把某元素滚动到视口顶部向下 offset 像素处；offset 默认避开 sticky 头部 */
    async scrollToSelector(selector, { offset = 84, block = 'start', index = 0 } = {}) {
      const info = await evaluate(`(() => {
        const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
        if (!el) throw new Error('找不到滚动目标：' + ${JSON.stringify(selector)});
        const r = el.getBoundingClientRect();
        const top = r.top + window.scrollY;
        window.scrollTo({ top: Math.max(0, Math.round(top - ${offset})), left: 0, behavior: 'instant' });
        return { top: Math.round(top), scrollY: window.scrollY };
      })()`);
      await sleep(160);
      return info;
    },

    /** 取元素中心点（视口 CSS 像素坐标）；可选先滚动到视口中央 */
    async centerOf(selector, { index = 0, scrollIntoView = false } = {}) {
      if (scrollIntoView) {
        await evaluate(`(() => {
          const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
          if (!el) throw new Error('找不到元素：' + ${JSON.stringify(selector)});
          const r = el.getBoundingClientRect();
          if (r.top < 72 || r.bottom > window.innerHeight - 8) {
            el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          }
          return true;
        })()`);
        await sleep(140);
      }
      const rect = await evaluate(`(() => {
        const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
        if (!el) throw new Error('找不到元素：' + ${JSON.stringify(selector)});
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height, top: r.top, bottom: r.bottom };
      })()`);
      if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y)) {
        throw new Error(`元素没有可点击区域：${selector}`);
      }
      if (rect.x < 0 || rect.y < 0 || rect.x > 1440 + 400 || rect.y > 4000) {
        throw new Error(`元素中心点在视口之外（${Math.round(rect.x)}, ${Math.round(rect.y)}）：${selector}`);
      }
      return rect;
    },

    /** 真实鼠标点击（CDP Input），用于 SVG/按钮等需要 pointer 事件的场景 */
    async click(selector, { index = 0, scrollIntoView = true, delay = 36 } = {}) {
      const rect = await page.centerOf(selector, { index, scrollIntoView });
      const x = Math.min(Math.max(rect.x, 1), 1439);
      const y = Math.min(Math.max(rect.y, 1), 999);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
      await send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      await sleep(delay);
      await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      await sleep(80);
      return { x, y };
    },

    /** 真实按键（Input.dispatchKeyEvent）；key 为 DOM key，如 '/'、'Escape'、'ArrowDown' */
    async pressKey(key, { code = '', keyCode = 0, text = '', modifiers = 0 } = {}) {
      const base = {
        key,
        code: code || key,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
        modifiers,
      };
      await send('Input.dispatchKeyEvent', {
        ...base,
        type: text ? 'keyDown' : 'rawKeyDown',
        ...(text ? { text, unmodifiedText: text } : {}),
      });
      await send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
      await sleep(60);
    },

    /** 在输入框中键入文本（优先走真实插入；若受控输入未响应则退回原生 setter + input 事件） */
    async type(selector, text, { clear = true, delay = 150 } = {}) {
      const exists = await evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
      if (!exists) throw new Error(`找不到输入框：${selector}`);
      await page.click(selector, { scrollIntoView: true });
      await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        el.focus();
        if (${clear ? 'true' : 'false'}) { try { el.select(); } catch (e) {} }
        return true;
      })()`);
      await send('Input.insertText', { text });
      await sleep(delay);
      let value = await evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
      if (value !== text) {
        // 某些受控输入对 Input.insertText 不响应，退回受控组件可识别的原生 setter 写法
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
          setter.call(el, ${JSON.stringify(text)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`);
        await sleep(delay);
        value = await evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
      }
      if (value !== text) {
        throw new Error(`输入框内容未生效：期望「${text}」，实际「${value}」`);
      }
      return value;
    },

    /** 等待字体、过渡/动画、两帧绘制全部结束，避免截到动画中间态 */
    async settle() {
      await evaluate(`(async () => {
        if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) {} }
        const animations = document.getAnimations ? document.getAnimations() : [];
        const finite = animations.filter((a) => {
          try {
            const timing = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
            return !timing || timing.iterations !== Infinity;
          } catch (e) { return true; }
        });
        await Promise.race([
          Promise.all(finite.map((a) => a.finished.catch(() => {}))),
          new Promise((r) => setTimeout(r, 1500)),
        ]);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return true;
      })()`);
      await sleep(90);
    },

    async screenshot() {
      const result = await send('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
      });
      return Buffer.from(result.data, 'base64');
    },
  };

  return page;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
let server = null;
let cdp = null;
let chromeProc = null;
let keepProfile = false;

async function cleanup() {
  // 1) 关闭浏览器
  if (cdp) {
    try {
      await Promise.race([cdp.send('Browser.close').catch(() => {}), sleep(1500)]);
    } catch {
      /* ignore */
    }
    cdp.close();
    cdp = null;
  }
  if (chromeProc) {
    const exited = await Promise.race([
      new Promise((resolve) => chromeProc.once('exit', () => resolve(true))),
      sleep(2500).then(() => false),
    ]);
    if (!exited && chromeProc.exitCode === null) {
      try {
        spawnSync('taskkill', ['/PID', String(chromeProc.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        /* ignore */
      }
      await sleep(300);
    }
    chromeProc = null;
  }
  // 2) 关闭静态服务
  if (server) {
    await new Promise((resolve) => server.close(() => resolve()));
    server = null;
  }
  // 3) 清理临时 Chrome 档案（.tmp-shots/chrome 属本脚本专用）
  if (!keepProfile) {
    await rm(PROFILE_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }).catch(() => {});
    await rmdir(TMP_DIR).catch(() => {});
  }
}

function forCleanup(signal) {
  return async () => {
    console.log(`\n收到 ${signal}，正在清理…`);
    await cleanup().catch(() => {});
    process.exit(130);
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      '用法：node scripts/screenshot.mjs [--list] [--only=name1,name2] [--dist=dist] [--out=docs/screenshots] [--keep-profile]',
    );
    return;
  }
  if (opts.list) {
    for (const shot of SHOTS) {
      const vp = shot.viewport || DESKTOP;
      console.log(
        `${shot.file.padEnd(24)} ${String(vp.width + '×' + vp.height).padEnd(10)} #${shot.route}  ${shot.title}`,
      );
    }
    console.log(`\n共 ${SHOTS.length} 张 → docs/screenshots/`);
    return;
  }
  keepProfile = opts.keepProfile;
  if (opts.dist) DIST_DIR = path.resolve(ROOT, opts.dist);
  if (opts.out) OUT_DIR = path.resolve(ROOT, opts.out);

  // 校验 dist
  if (!existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error('未找到 dist/index.html。请先执行 `pnpm run build` 生成构建产物，再运行截图脚本。');
  }
  const assetsDir = path.join(DIST_DIR, 'assets');
  let builtAt = '未知';
  if (existsSync(assetsDir)) {
    try {
      const info = await stat(assetsDir);
      builtAt = info.mtime.toISOString();
    } catch {
      /* ignore */
    }
  }

  let selected = SHOTS;
  if (opts.only?.length) {
    const wanted = new Set(opts.only);
    selected = SHOTS.filter((shot) => wanted.has(shot.file.replace(/\.png$/i, '')) || wanted.has(shot.file));
    const known = new Set(SHOTS.flatMap((shot) => [shot.file.replace(/\.png$/i, ''), shot.file]));
    const unknown = opts.only.filter((name) => !known.has(name));
    if (unknown.length) throw new Error(`--only 指定了未知截图：${unknown.join(', ')}（--list 查看清单）`);
    if (!selected.length) throw new Error('--only 没有匹配到任何截图');
  }

  process.once('SIGINT', forCleanup('SIGINT'));
  process.once('SIGTERM', forCleanup('SIGTERM'));

  await mkdir(OUT_DIR, { recursive: true });
  console.log('学术人物志 · 文档截图');
  console.log(`· dist：${DIST_DIR}（assets 修改时间 ${builtAt}）`);
  console.log(`· 输出：${OUT_DIR}`);
  console.log(`· 计划：${selected.length} 张（共 ${SHOTS.length} 张）`);

  server = await startStaticServer();
  console.log(`· 静态服务：${BASE_URL}`);

  const launched = await launchChrome();
  chromeProc = launched.proc;
  console.log(`· Chrome：${launched.executable}`);
  cdp = await new Cdp(launched.version.webSocketDebuggerUrl).connect();
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = createPage(cdp, sessionId);

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Log.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  // 禁止页面触发下载/弹窗干扰
  await cdp.send('Page.setLifecycleEventsEnabled', { enabled: true }, sessionId).catch(() => {});

  let themeScriptId = null;
  async function setTheme(theme) {
    if (themeScriptId) {
      await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: themeScriptId }, sessionId).catch(() => {});
      themeScriptId = null;
    }
    if (theme) {
      const { identifier } = await cdp.send(
        'Page.addScriptToEvaluateOnNewDocument',
        {
          source: `try { localStorage.setItem('ap-theme', ${JSON.stringify(theme)}); } catch (error) {}`,
        },
        sessionId,
      );
      themeScriptId = identifier;
    }
  }

  const results = [];
  let failed = 0;
  for (let i = 0; i < selected.length; i++) {
    const shot = selected[i];
    const viewport = shot.viewport || DESKTOP;
    const theme = shot.theme || 'light';
    const prefix = `[${i + 1}/${selected.length}] ${shot.file}`;
    const startedAt = Date.now();
    try {
      await cdp.send(
        'Emulation.setDeviceMetricsOverride',
        {
          width: viewport.width,
          height: viewport.height,
          deviceScaleFactor: viewport.dsf,
          mobile: viewport.mobile,
          screenWidth: viewport.width,
          screenHeight: viewport.height,
        },
        sessionId,
      );
      await setTheme(theme);
      const url = await page.goto(shot.route, { ready: shot.ready });
      if (shot.prepare) await shot.prepare(page);
      await page.settle();
      const buffer = await page.screenshot();
      const outFile = path.join(OUT_DIR, shot.file);
      await writeFile(outFile, buffer);

      // 读取 PNG IHDR 校验真实像素尺寸
      const pixelWidth = buffer.readUInt32BE(16);
      const pixelHeight = buffer.readUInt32BE(20);
      const expectedWidth = viewport.width * viewport.dsf;
      const expectedHeight = viewport.height * viewport.dsf;
      const sizeKB = Math.round(buffer.length / 1024);
      const errorList = [...new Set(page.state.errors)];
      const dimensionOk = pixelWidth === expectedWidth && pixelHeight === expectedHeight;
      const ok = errorList.length === 0 && dimensionOk;
      if (!ok) failed += 1;
      results.push({ shot, sizeKB, pixelWidth, pixelHeight, errors: errorList, ok, url });
      console.log(
        `${ok ? '✓' : '✗'} ${prefix}  ${pixelWidth}×${pixelHeight}px  ${sizeKB} KB  ${Date.now() - startedAt}ms`,
      );
      if (!dimensionOk) {
        console.error(`    ! 像素尺寸异常：期望 ${expectedWidth}×${expectedHeight}，实际 ${pixelWidth}×${pixelHeight}`);
      }
      if (errorList.length) {
        for (const error of errorList) console.error(`    ! ${error}`);
      }
    } catch (error) {
      failed += 1;
      const errors = [...new Set(page.state.errors)];
      results.push({ shot, error: error.message, errors, ok: false });
      console.error(`✗ ${prefix}  失败：${error.message}`);
      for (const item of errors) console.error(`    ! ${item}`);
    }
  }

  // 汇总
  console.log('\n—— 截图汇总 ——');
  for (const result of results) {
    if (result.ok) {
      console.log(`  ✓ ${result.shot.file.padEnd(24)} ${String(result.sizeKB).padStart(4)} KB  ${result.pixelWidth}×${result.pixelHeight}  #${result.shot.route}`);
    } else {
      console.log(`  ✗ ${result.shot.file.padEnd(24)} ${result.error || result.errors.join('; ')}`);
    }
  }
  console.log(`共 ${results.length} 张，成功 ${results.filter((r) => r.ok).length} 张，失败 ${failed} 张。`);
  if (failed > 0) process.exitCode = 1;
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  exitCode = 1;
  console.error(`\n截图中止：${error.message}`);
} finally {
  try {
    await cleanup();
  } catch (error) {
    console.error('清理时出错：', error.message);
  }
  if (exitCode) process.exitCode = exitCode;
}

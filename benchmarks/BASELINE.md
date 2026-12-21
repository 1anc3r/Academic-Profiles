# 基线性能与正确性快照（BASELINE）

> 测量时间：2026-12-21 22:28–22:35（Asia/Shanghai），优化前基线。
> 构建快照：`.tmp-bench/baseline-dist`（22:14:02 复制；入口 `assets/index-BYAKk8Iz.js` 4,409,998 B、`assets/index-D_BrwVUn.css` 38,245 B、`favicon.svg` 6,223 B、`index.html` 1,004 B；gzip-9 后 JS 1,013,809 B ≈ 990.05 KB）。
> 原始数据：`.tmp-bench/bench-baseline.json`（e2e）、`.tmp-bench/bench-baseline.log`、`.tmp-bench/bench-micro.json`（微基准）、`.tmp-bench/bench-build-baseline.json`（构建）。本文件所有数字都来自这三份落盘文件，可复跑核对。

本文件是「优化前」的冻结记录：之后任何最终版对比（见 [RESULTS.md](./RESULTS.md)）都以这里的同一套方法、同一台机器、同一组脚本对最终 `dist` 重跑后的数据为准。脚本只测不改：`benchmarks/**` 与 `.tmp-bench/**` 之外没有写入，也未做任何 git commit。

---

## 0. 一页结论（基线的主要开销在哪）

| 维度 | 基线关键数字（中位数；括号为原始样本范围） | 说明 |
| --- | --- | --- |
| 首页冷启动 `home` readyAt | **450.6 ms**（388.7–608.0） | 单文件 4.41 MB JS 下载+解析+执行+首帧 |
| 其余路由冷启动 readyAt | timeline **238.3** / relations **488.9** / compare **316.2** / person **350.7** / about **200.8** ms | 全部路由都要先解析同一份 4.41 MB JS |
| 首页长任务 | 2 个 / 合计 **317 ms**（最大 260 ms） | 解析/执行主线程阻塞；relations 最多（3 个 / 303 ms） |
| 关系网每次「重算布局」 | 首次选中 **~112 ms**；取消选中 **~115 ms**（每次一个 99–118 ms 长任务）；类型筛选 **102–130 ms**；流派「全部」**~106–111 ms**；搜索清空 **~113–128 ms**；SPA 首次进入 relations **116.2 ms**（5 次合计 11 个长任务 / 1089 ms） | 最大热点：`computeLayout` 全图 ~104 ms + `ForceGraph` 渲染里对每个节点执行 `nodeEdges.filter(samePair)` 的 O(V·E) 扫描（100 人 × 409 组关系） |
| 时间轴 | 缩放按钮 afterFrame 21–31 ms；行选中 38.9 ms（首帧）；拖动/缩放滚动窗的连续手势 **0 掉帧（>50ms）、0 长任务**，帧间隔稳定 16.7–16.8 ms | 时间轴渲染本身已在 60 fps 物理下限；可优化空间只在 handler/首帧，不在「流畅度」 |
| 搜索 | `p` 查询 afterFrame **62.8 ms**（66 组 / 196 行）、`马基雅维利` 44.7 ms、`simon` 逐字 47.9–69.6 ms；打开弹层 63.2 ms | 每次按键全量扫描 100 人 + 719 部著作/别名，并渲染大量结果 |
| 对比页选择器搜索 | afterFrame ~19.7 ms（type 中位 19.7 / clear 18.4） | 中等开销 |
| 人物页 | 初始 2 个长任务（76:61ms、160:239ms）；目录跳转平滑滚动 439–1054 ms（0 掉帧）；手动滚动 68 帧 / 0 掉帧 | 长任务来自整页（含关系/著作列表）一次渲染；滚动本身已达 60 fps |
| computeLayout（Node 微基准） | 全图 100 人 **104.0 ms**；ego 34 人/113 对 **21.5 ms**；10 人 **1.24 ms** | 旧实现迭代到收敛；新实现已更早停止（近似解，见 §9） |
| 数据层 API | `relationsOf` 8.54 µs/call；`neighbours` 1.97 µs/call；`search` 0.7–1.0 ms/次（20 遍 170 ms）；`personMatches`（100 人×10 查询 20 遍）110.7 ms | 旧 `relationsOf` 每次线性扫 553 条记录、`neighbours` 每次全量重算 |
| 构建 | content-build 2.35 s + check-content 2.15 s + tsc 5.94 s + vite build 2.30 s ≈ **12.7 s**；dist JS 4.41 MB（gzip-9 1013.8 KB）+ CSS 38.2 KB | 单 chunk > 500 kB 警告 |

> 一句话：基线的「慢」集中在**关系网每一次布局重算（~100–130 ms 主线程长任务）**与**首屏 4.41 MB 单包解析（~300 ms 长任务）**，以及大结果集搜索（~50–70 ms）；而时间轴/人物页的滚动已经贴着 60 fps 下限，拖动本身没有掉帧。

---

## 1. 环境与测量方法

### 1.1 环境

| 项 | 值 |
| --- | --- |
| 机器 | Intel Core i5-10200H @ 2.40 GHz（4 核 8 线程笔记本），Windows 11（NT 10.0.26300） |
| 浏览器 | Google Chrome **160.0.8195.19**，`--headless=new`，独立 `--user-data-dir`，通过 Node 25 内置 WebSocket 直连 CDP（无 puppeteer/playwright） |
| Node | v25.6.1 / win32 x64 |
| 视口 | 1440×900，DPR 1（`Emulation.setDeviceMetricsOverride`） |
| 静态服务 | 脚本内置 Node HTTP 服务，**无压缩、`Cache-Control: no-store`**（刻意如此：让「传输字节 = raw 字节」，并排除磁盘缓存对冷启动的干扰；真实 CDN 的 gzip/brotli 收益见 RESULTS 讨论） |
| 构建命令 | `node scripts/build-content.mjs` / `node scripts/check-content.mjs` / `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` / `node node_modules/vite/bin/vite.js build` |
| 版本控制 | 不 commit；基线/最终源码快照与产物都在 `.tmp-bench/` |

### 1.2 `benchmarks/bench-e2e.mjs` 的测量口径

每个场景都新开一个 CDP target（冷启动用独立浏览器上下文），用 `http://127.0.0.1:<port>/#/route` 直达：

- **`readyAt`**：路由主选择器（`home: .home .card-grid > *`、`timeline: .timeline-chart .tl-row`、`relations: .graph-svg .graph-node`、`compare: .compare-page .picker-card`、`person`/`person-hit`: `.person-page .person-section`、`about: .about-page .about-section`）首次出现后，再等 **2 次 `requestAnimationFrame`** 的 `performance.now()`（相对 navigationStart）。代表「用户看到内容」的时间点。
- **`FCP`**：`PerformancePaintTiming` 的 first-contentful-paint；**`load`**：`performance.timing.loadEventEnd - navigationStart`。
- **`jsEarly` / `jsStable`**（`jsEarlyEncoded` / `jsEncoded`）：`performance.getEntriesByType("resource")` 中 `.js` 的 `encodedBodySize` 之和，分别在 readyAt 时刻与再等 650 ms 后读取；`res` 记录每条资源的 start/end/duration/encodedBodySize（最终版用它区分「首屏关键 JS」与「稳定后累计 JS」）。
- **长任务**：`PerformanceObserver({type:"longtask", buffered:true})` 全量采集；每轮记录个数、总时长、最大值；路由的 `longtask*,` 为该次冷启动全程。
- **交互单步**：在页面内注入 `__arm(name)` 采集器：先取 `t0=performance.now()` → 执行一次真实 CDP 鼠标/键盘事件 → 事件处理函数返回时记 `handler`（同步 JS）→ 用 `MessageChannel` 宏任务测 `afterTask`（含微任务/渲染前排队）→ 再用一次 `requestAnimationFrame` 测 `afterFrame`（含该帧绘制前的等待，**下限约 16.7 ms**）→ 等 60 ms 收本轮 longtask。`handler` 是最能反映代码本身快慢的数字，`afterFrame` 更接近用户「什么时候看到变化」。
- **连续手势**（拖动/滚轮/滚动）：在页面里以 rAF 循环记录每帧间隔，持续注入 ~0.85–1.1 s 的 CDP 输入（pointermove / wheel / scrollBy）；报告 `frames`、`maxGap`、`avgGap`、`dropped25`/`dropped50`（帧间隔 >25/50 ms 的个数）、长任务。基线采样率约 60 Hz（16.7 ms/帧）。
- **搜索**：先 `Input.insertText` 一次性插入整词（queries），逐字键入用 CDP 单字符输入（typing）；Backspace 清空。
- **内存**：每路由新开 target，等待稳定（`window.__ready` + 若干 rAF/空闲）后 `HeapProfiler.collectGarbage` ×4，读 `Performance.getMetrics` 的 `JSHeapUsedSize` / `JSHeapTotalSize` / `Nodes` / `JSEventListeners`；每路由 3 次取中位。**注意**：relations 路由的选中 ego 步骤因 harness 问题失败（`_selectError`，见 §12），因此 relations 内存样本是**未选中 ego** 的状态。

### 1.3 样本量

| 场景 | 样本量 |
| --- | --- |
| 冷启动 7 条路由（home/timeline/relations/compare/person/person-hit/about） | 各 **7** 次；`warm home` 5 次 |
| SPA 导航（5 条路由） | 5 个循环 × 5 跳 |
| 搜索 open/close | 5 次；10 个查询各 1 次；2 个词逐字；`/` 快捷键与 Backspace 清空各 1 次 |
| 关系网单步 | 15 次选中（5 轮 × 3 个阶段：选中西蒙 → 改选魏劳毕 → 取消）；类型筛选 5 步 × 5 轮；流派 2 步 × 5 轮；搜索 type/clear × 5 轮；平移/滚轮各 2 次；复位 1 次 |
| 时间轴单步 | 缩放按钮 6 次（放大 ×3、缩小 ×2、复位 ×1）；行选中/取消 ×5 轮；平移/拖把手/拖 rail/滚轮 各 2 次；搜索 1 次 |
| 人物页 | 目录 4 个目标各 1 次；关系树 2 组展开/收起 × 5 轮；手动滚动 1 次；下一位 1 次（失败，见 §12） |
| 对比页 | 选择器搜索 type/clear 各 5 轮；加/减第 4 人各 5 轮 |
| 内存 | 6 条路由各 3 次（强制 GC ×4） |
| 数据层微基准 | 每项 9 轮取中位；`coldLoad` 每标签全新 Node 进程 × 7 |
| 构建 | 各标签 3 轮（基线阶段只跑 baseline；最终版 baseline/current 交替各 3 轮） |

**噪声说明**：冷启动 readyAt 的单次波动可达 ±10–15%（样本如 home 388.7–608.0 ms）。本文件与前后的对比都取**中位数**并附 p95/原始样本；小于 ~5% 的差异不应解读为优化效果。基线 e2e 运行时（22:28:44–22:32:41）团队其他成员仍在编辑/构建（CPU 有竞争），可能使绝对值略偏高——但各轮相对高低稳定（如 relations 始终最慢、timeline 始终最快），且与 lead 早先的冒烟数字量级一致。

---

## 2. 冷启动路由（7 runs，中位数）

| 路由 | readyAt (ms) | p95 | FCP | load | 长任务 个数 / 总时长 | 首屏 JS | 样本 readyAt (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `home`（首页人物卡片） | **450.6** | 598.2 | 472 | 157.5 | 2 / 317 ms（max 260） | 4,409,998 B | 608.0, 388.7, 575.3, 404.2, 501.3, 423.0, 450.6 |
| `timeline`（时间轴） | **238.3** | 302.6 | 260 | 124.9 | 1 / 81 ms | 4,409,998 B | 248.8, 238.3, 223.5, 325.7, 217.0, 247.9, 213.3 |
| `relations`（关系网） | **488.9** | 616.8 | 428 | 133.8 | 3 / 303 ms（max 134） | 4,409,998 B | 454.6, 485.7, 443.6, 609.1, 620.1, 548.1, 488.9 |
| `compare`（人物对比） | **316.2** | 349.1 | 336 | 130.4 | 2 / 223 ms（max 170） | 4,409,998 B | 347.8, 312.9, 306.1, 316.2, 327.6, 316.1, 349.7 |
| `person`（人物页，无 hash 直达） | **350.7** | 408.8 | 364 | 126.9 | 1 / 200 ms（max 194） | 4,409,998 B | 331.9, 350.7, 335.8, 351.7, 415.5, 337.9, 393.0 |
| `person-hit`（人物页，带目标 id） | **344.3** | 370.3 | 364 | 125.1 | 1 / 203 ms（max 196） | 4,409,998 B | 332.7, 344.8, 336.0, 378.5, 323.8, 351.2, 344.3 |
| `about`（关于） | **200.8** | 286.3 | 220 | 130.5 | 1 / 71 ms（max 66） | 4,409,998 B | 304.0, 245.0, 194.9, 200.8, 196.7, 183.4, 219.0 |
| `warm home`（同标签页从 about 回首页） | **113.8** | — | — | 83.8 | — | 4,409,998 B（已缓存/已解析） | 101.1, 108.4, 97.8, 109.9, 125.0 |

观察：

- 全部路由都加载同一份 4.41 MB 单 JS；**about 是唯一不渲染重数据的路由，readyAt 200.8 ms** 基本就是「下载+解析+执行 4.41 MB + 路由切换」的地板；home / relations 在此基础上再加各自的数据处理长任务（+250 / +290 ms）。
- `relations` 是冷启动最慢且方差最大的路由（443.6–620.1 ms），首屏含一次全图 `computeLayout` 与 100 节点 + 409 边的 SVG 绘制。
- `home` 长任务 317 ms 主要来自首次解析/执行（`parse` + 100 张人物卡渲染）；`person` 的 200 ms 长任务来自整页（含著作/关系/思想列表）一次渲染。
- `person` 与 `person-hit` 量级相同（350.7 vs 344.3），未见显著差异。
- `jsEarly`/`jsStable` 基线均为 4,409,998 B（无拆分、无懒加载；等待 650 ms 后没有新增 JS 资源）。

---

## 3. SPA 导航（已加载首页后点顶栏；5 个循环）

| 目标路由 | toDom（hash 变→主节点出现） | toFrame（+1 rAF） | 长任务（5 次合计） | 备注 |
| --- | --- | --- | --- | --- |
| `#/`（回首页） | 18.7 ms | 30.9 ms | 0 | 仅重渲染人物卡片 |
| `#/timeline` | 19.5 ms | 30.6 ms | 0 | 基线里时间轴首屏渲染较轻 |
| `#/relations` | **116.2 ms** | **116.2 ms** | **11 个 / 1089 ms**（每次 2–3 个长任务，合计约 100–240 ms） | 每次进入 relations 都重新挂载并跑一次全图布局 + 409 边 SVG 构建 |
| `#/compare` | 18.3 ms | 30.8 ms | 0 | — |
| `#/about` | 14.7 ms | 30.5 ms | 0 | — |

`#/relations` 的 SPA 导航是第二个显著热点（与冷启动同一根因：布局重算 + 关系渲染）。

---

## 4. 搜索（首页搜索弹层）

**弹层打开/关闭（n=5）**

| 指标 | 中位数 | 原始样本 |
| --- | --- | --- |
| 打开 handler | 2.2 ms | 31.0（首次冷） / 2.2 / 2.1 / 2.1 / 2.2 |
| 打开 afterFrame | 63.2 ms | 84.7 / 63.2 / 74.9 / 50.7 / 60.4 |
| 关闭(Esc) handler | 1.9 ms | 4.4 / 2.0 / 1.3 / 1.7 / 1.9 |
| 关闭 afterFrame | 28.7 ms | 27.3 / 35.8 / 21.3 / 29.6 / 28.7 |
| 快捷键 `/` 打开 | handler 2.1 ms / afterFrame 60.4 ms | — |

> 打开弹层的 handler 很轻（2 ms），afterFrame 却在 50–85 ms：`open` 之后首次渲染了「全部 100 人 / 719 部著作」的默认结果（空查询显示热门/全部）；关闭后的 28.7 ms 主要在等下一帧。首开 handler 31 ms 含一次冷路径（构建/绑定）。

**一次性插入整词（单次 `Input.insertText`）**

| 查询 | 结果（组 / 行） | handler | afterFrame |
| --- | --- | --- | --- |
| `西` | 11 / 11 | 2.8 | 30.4 |
| `西蒙` | 2 / 2 | 1.5 | 8.3 |
| `simon` | 1 / 1 | 1.5 | 11.1 |
| `有限` | 4 / 7 | 2.2 | 8.9 |
| `有限理性` | 3 / 6 | 1.1 | 7.9 |
| `决策` | 11 / 20 | 1.4 | 17.2 |
| `组织` | 22 / 50 | 3.0 | 28.4 |
| **`p`** | **66 / 196** | **9.4** | **62.8** |
| `xyz` | 0 / 0 | 3.0 | 12.3 |
| `马基雅维利` | 1 / 1 | 3.4 | 44.7 |

**逐字输入**

| 序列 | 每步 结果行数 | 每步 handler | 每步 afterFrame |
| --- | --- | --- | --- |
| `有限理性`（4 键） | 有→33 / 限→7 / 理→6 / 性→6 | 3.1 / 2.2 / 1.4 / 1.0 | 24.7 / 5.2 / 11.1 / 3.6 |
| `simon`（5 键） | s→288 / i→95 / m→7 / o→1 / n→1 | 5.9 / 4.4 / 1.8 / 1.7 / 1.5 | **47.9 / 57.1 / 48.8** / 3.7 / **69.6** |

- 重查询（`p`、单字母 `s`/`i`、长词 `马基雅维利`）每次按键 45–70 ms；`simon` 的 `n` 只命中 1 行却仍 69.6 ms，说明 afterFrame 含渲染/布局抖动，不能仅归因于结果数量。
- **Backspace 清空**：值清空为 `""`，结果归 0 行，空状态文案正常（`共 100 位人物、719 部著作可检索。`）。

---

## 5. Relations 关系网（100 人 / 409 组唯一关系；选中西蒙后 ego = 34 人 / 113 条合并后边）

初始（5 轮）：渲染 `nodes=100`、`edges=409`、计数文案 `100 位人物`、`graph-node` 100 个、边 409、面板空；容器 innerHTML 约 166 KB；`transform` 为 `translate(0,0) scale(1)`。

**选中 / 改选 / 取消选中（每轮 3 步，共 5 轮；单位 ms）**

| 阶段 | handler 中位（样本） | afterTask 中位 | afterFrame 中位（样本） | 本轮长任务（各轮 个数/时长） |
| --- | --- | --- | --- | --- |
| 点选西蒙（100→34 节点、113 条合并边） | 19.9（16.6–35.7；**首轮 35.7**） | 28.9 | 31.3（**首轮 111.8**，其余 28.3–32.4） | 1/110、0、0、0、0 |
| 改选其他 ego（威廉·F·魏劳毕：34→9 节点、25 边） | 3.0（2.9–8.9） | 12.5 | 22.2（17.9–27.7） | 全部 0 |
| **取消选中**（34→100 节点、409 边） | **100.8**（97.0–116.3） | **112.2** | **115.1**（110.5–134.6） | **1/118、1/99、1/103、1/100、1/114** |

> 首次点选西蒙的 112 ms（首轮）是挂载后第一轮布局的完整冷路径；后续轮次命中缓存后降到 ~30 ms。**取消选中每次都回到 100 节点全图布局，5/5 轮 99–118 ms 长任务**。改选其他 ego 只算 9 节点小图，故仅 ~20 ms。

**类型筛选（渊源 237 条 / 竞争 70 条 / 全部；5 轮 × 5 步）**

| 步骤 | 选中 chip | 结果图 | handler | afterTask | afterFrame | 长任务 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 渊源237 | 268 边 | 123.4 | 130.1 | 130.1 | 1 / 127 ms |
| 2 | 竞争70（再叠加） | 186 边 | 102.8 | 107.8 | 107.9 | 1 / 105 ms |
| 3 | 渊源237（取消） | 339 边 | 95.2 | 102.0 | 102.1 | 1 / 99 ms |
| 4 | 竞争70（取消→全部） | 409 边 | 93.5 | 102.4 | 102.5 | 1 / 99 ms |
| 5 | 渊源237 | 268 边 | 89.8 | 96.5 | 104.8 | 1 / 93 ms |

每次类型切换都触发一次重新布局，**每步 1 个 ~93–127 ms 长任务**。

**流派筛选（行为科学公共行政学 8 人 → 全部）**

| 步骤 | 图规模 | handler | afterTask | afterFrame |
| --- | --- | --- | --- | --- |
| 选「行为科学公共行政学」（100→8 人） | 8 人 / 11 边 | 5.2（首次 7.7） | 16.0 | 29.3（首次 30.4） |
| 回「全部」（8→100 人，保持竞争筛选） | 100 人 / 268 边 | 90.3（89.7–90.8） | 101.2 | 106.4（101.9–110.8） |

**关系网内搜索框（选中西蒙状态下）**

| 步骤 | 结果 | handler | afterTask | afterFrame |
| --- | --- | --- | --- | --- |
| 输入「西蒙」 | 面板 `2 / 100 位`；图 23 人 / 64 边 | 3.5（4.2） | 13.9 | 20.3 |
| 清空 | 面板 `100 位人物`；图 100 人 / 268 边 | 1.1 | 107.7 | 113.0（127.5–128.0 的轮次） |

> 清空搜索把图从 23 人恢复到 100 人 → 又一次全图布局（~110–128 ms）。

**连续手势（各 2 次）**

| 手势 | frames | maxGap | avgGap | 掉帧 >50 ms | 长任务 | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 拖拽平移 | 54 / 55 | 16.8 / 16.8 ms | 16.4 / 16.26 ms | 0 / 0 | 0 / 0 | transform `translate(0,0)` → `translate(119.86,39.95)` 正常往返 |
| 滚轮缩放 | 37 / 39 | **50.0** / 16.8 ms | 17.44 / 15.85 ms | 0 / 0 | **1 / 50 ms**（trial 0）；0（trial 1） | 缩放生效；其中 1 次出现 50 ms 长任务（不稳定，偶发） |

**复位**：handler 3.7 ms / afterFrame 30.2 ms，`transform` 回到 `translate(0,0) scale(1)`。

- 4 个关系类型 chip 与 16 个流派 chip 文案、计数正常；页面 `pageErrors` 为空。

---

## 6. Timeline 时间轴

初始：可见行 10 行（首行 `尼科洛·马基雅维利 1469—1527`），滚动窗 `scrubLeft=162.2`、`scrubWidth=737.8`（几乎占满轨道），`railThumbTop=731.6`。

| 操作 | handler (ms) | afterFrame (ms) | 结果 |
| --- | --- | --- | --- |
| ＋ 放大 ×3 | 2.7 / 1.6 / 1.2 | 26.8 / 26.9 / 21.1 | scrubWidth 590.2 → 472.2 → 377.8 |
| － 缩小 ×2 | 1.1 / 2.5 | 27.3 / 22.5 | 472.2 → 590.2 |
| 复位 | 1.0 | 31.2 | 737.8 |
| 点选行（托马斯·孟） | 3.2（1.5–3.6） | 48.4（首轮）；29.3–48.4 | 右侧人物面板出现「托马斯·孟」 |
| 再点取消 | 1.6（1.3–1.8） | 29.5（20.4–29.5） | 面板关闭 |
| 搜索「西蒙」 | 2.2 | 12.2 | 行 2 条（赫伯特·A·西蒙、詹姆斯·G·马奇） |

**连续手势（各 2 次）**

| 手势 | frames | maxGap | avgGap | 掉帧 >50 ms | 长任务 | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 拖动滚动窗（pan） | 53 / 54 | 16.8 / 16.8 ms | 16.19 / 16.17 ms | 0 / 0 | 0 / 0 | scrubLeft 162.2 → 251.9 → 162.2（width 568.3） |
| 拖左右把手（resize） | 53 / 54 | 16.8 / 16.8 ms | 16.15 / 16.18 ms | 0 / 0 | 0 / 0 | width 568.3 → 458.6 → 568.3 |
| 拖右侧缩略轨道（rail） | 52 / 52 | 16.8 / 16.8 ms | 16.32 / 16.34 ms | 0 / 0 | 0 / 0 | 首行 马基雅维利 → 伦纳德·D·怀特 → 回；thumbTop 88.6 → 423.6 |
| 滚轮缩放 | 33 / 32 | 16.8 / 16.7 ms | 15.76 / 16.04 ms | 0 / 0 | 0 / 0 | width 104.5 → 39.4 → 106.4 |

**基线发现的两处缺陷（已转告 lead / perf-viz）**

1. **真实 UX 缺陷：滚动窗拖动会被浏览器原生文本拖拽打断。** 事件追踪（`.tmp-bench/diag-timeline.mjs`）显示：首次拖动后文字进入选区；**第二次在滚动窗上按下并移动时，浏览器触发 `dragstart`（目标 `tl-scrub-window`）并随即发出 `pointercancel`**，`pointerup`/后续 `pointermove` 不再到达，拖动直接中断（harness 因此卡在 `waitFor` 超时）。基线需在拖动前清选区才能稳定测量；修复方向：给滚动窗/把手加 `user-select:none`、`draggable=false` 或 `preventDefault()` 阻止 `dragstart`（或改用 pointer capture + 拖拽热区不放文字）。**若最终版 TimelineChart 重写未处理此问题，该缺陷仍在。**
2. **滚动窗在默认全域时 pan 无效**（不是性能问题）：默认 domain 已覆盖全部年份，向右拖时被 clamp 回原位；基线测量脚本因此先放大再拖 pan（width 568.3 时才可移动）。

> 时间轴的关键结论：**手势层的渲染已是 60 fps 满帧（16.7–16.8 ms），没有任何长任务**；优化只能体现在按钮/选中/搜索的 handler 或首帧（afterFrame）上，**不可能在「拖动流畅度」上做出 100×**（物理下限）。基线占位符 `scrubWidth 737.8` 的默认轨道 + 虚拟化 ~10 行本身已经很轻。

---

## 7. 人物页与对比页

### 7.1 人物页（赫伯特·A·西蒙，`#/person/herbert-simon`）

初始：`person-section` 5 个、思想块 5、目录链接 10、关系树分组 4、滚动高度 **7844 px**、DOM 节点 763；冷启动长任务 2 个：`start 76 ms / 61 ms`、`start 160 ms / 239 ms`（合计 300 ms）。

| 目录跳转 | click handler | 平滑滚动耗时（稳定到不再移动） | frames | maxGap | 掉帧>50 | 长任务 | 落点 headingTop |
| --- | --- | --- | --- | --- | --- | --- | --- |
| → 学术著作 | 0.4 ms | 685 ms | 54 | 16.8 ms | 0 | 0 | 94 px |
| → 学术思想 | 0.2 ms | 439 ms | 40 | 16.8 ms | 0 | 0 | — |
| → 学术脉络与关系 | 0.2 ms | 536 ms | 45 | 16.8 ms | 0 | 0 | — |
| → 定位（页底/当前段） | 0.2 ms | 1054 ms | 76 | 16.8 ms | 0 | 0 | 92 px |

| 关系树折叠（5 轮） | handler | afterFrame | 条目数 |
| --- | --- | --- | --- |
| 「竞争」展开 | 1.6 ms | 32.2 ms | 19 项（listHtml 4634 B） |
| 「竞争」收起 | 0.7 ms | 27.9 ms | 0 |
| 「渊源」展开 | 0.5 ms | 25.2 ms | 7 项 |
| 「渊源」收起 | 0.3 ms | 22.1 ms | 0 |

- 手动滚动（26 步、共 1401 px）：68 帧、wall 1125 ms、maxGap 16.8 ms、avgGap 16.6 ms、掉帧 0、长任务 0。
- 滚动本身满帧；耗时 439–1054 ms 是 `scrollIntoView({behavior:"smooth"})` 的距离决定，不是卡顿。
- **「下一位」翻页测量失败**（见 §12 测量局限）。

### 7.2 对比页（`#/compare?ids=herbert-simon,max-weber,aaron-wildavsky`）

初始：选择器 100 张人物卡、已选 3 人、对比表 7 行 × 4 列（指标列 + 3 人）。

| 选择器搜索（5 轮） | handler 中位 | afterTask | afterFrame | 结果 |
| --- | --- | --- | --- | --- |
| 输入「西蒙」 | 9.0（2.9–27.7） | 13.1 | 19.7（14.2–35.3，首轮 35.3） | 卡片 100 → 4（`count 2 / 100 位`） |
| 清空 | 4.3（2.2–14.4） | 17.6 | 18.4（14.3–35.9） | 卡片恢复 100 |

| 增删对比人物（5 轮） | handler 中位 | afterTask | afterFrame |
| --- | --- | --- | --- |
| 加第 4 人（马基雅维利） | 3.8（3.5–4.0） | 23.1 | 33.1（26.2–40.0） |
| 移除第 4 人 | 3.2（3.1–3.2） | 13.3 | 29.4（27.3–31.4） |

> 加/减对比人物后渲染 4 列 × 7 行表格 afterFrame ~30 ms，其中 handler 仅 ~3.5 ms，主要是布局/绘制；基线不是瓶颈。

---

## 8. 内存（强制 GC ×4 后，中位数，MiB）

| 路由 | JSHeapUsedSize | JSHeapTotalSize | DOM 节点数 | 事件监听器数 |
| --- | --- | --- | --- | --- |
| `home` | 10.66 MB | 11.2 MB | 2534 | 174 |
| `relations`（未选中 ego，见 §12） | 11.35 MB | 11.7 MB | 1191 | 219 |
| `timeline` | 10.89 MB | 11.4 MB | 834 | 179 |
| `person` | 10.69 MB | 11.2 MB | 1206 | 165 |
| `compare` | 10.63 MB | 10.9 MB | 1800 | 251 |
| `about` | 10.23 MB | 10.9 MB | 146 | 149 |

> 基线堆占用约 10–11.4 MB（含 `site.json` 解析后的 JS 对象与 DOM）。拆分数据层后首页堆应更低（只留索引），但 relations/person 类页面可能因额外索引略有上升——最终版以同一脚本同口径测量对比（`--only memory`，需保证选中 ego 失败行为一致，否则注明差异）。

---

## 9. 数据层微基准（Node 25，esbuild 打包为 CJS 后同进程对照）

方法：`benchmarks/bench-micro.mjs` 用 esbuild 把**基线源码快照**（`.tmp-bench/baseline-src/src/...`）和**当前工作区源码**分别打包为独立 CJS，在 Node 里对照调用（无浏览器、无渲染、无 I/O）。每项 9 轮取中位；`computeLayout` 的「warm 命中」为缓存命中后的单次调用耗时（数百至数千次调用均值）。

> **阅读提示（2026-12-21 23:05 补注）**：本节表格写于 22:37，当时「当前」列测的是**中间版本源码**（`computeLayout` 为 `MAX_ITERATIONS = 226` 的近似布局，全图坐标偏差 241 px）。之后 perf-viz 重写了 `src/lib/graph.ts`：迭代上限提高到 **520**（与基线一致，坐标偏差降为 max 90 px），并加入按图缓存；因此**本节「当前」列已不代表最终版**。最终版的微基准（520 迭代）与多轮波动见 [`RESULTS.md`](RESULTS.md) 与 [`results/tables.md`](results/tables.md) §8；基线列（104.0 ms / 96.5 ms / 21.5 ms / 1.24 ms 等）是基线在安静机器上的代表性数值。
>
> 另：微基准对机器状态极敏感——同一 `bench-micro.mjs`、同一基线快照，在 22:48 `run-all` 那一轮里基线全图冷算测得 373.5 ms（当前 32.3 ms，比值 11.55×），而安静环境下三次复测基线为 96–99 ms、当前 13.5–14.1 ms（比值 ~7×）。正式 `tables.md` 用同进程配对（同一轮里 baseline 与 current 相邻测量），但单轮绝对值仍会随负载漂移；可比的是同一轮内的比值与量级。（`results/bench-micro-recheck1..3.json` 为三轮复测原始数据。）

### 9.1 computeLayout

| 场景 | 基线旧实现（553 条带类型记录） | 基线（同输入 409 对，归一后） | 当前冷计算 | 倍数（vs 旧实现） | 当前 warm 命中 | 坐标偏差（当前 vs 旧实现） |
| --- | --- | --- | --- | --- | --- | --- |
| 全图 100 人 | **104.0 ms** | 96.5 ms | **5.74 ms** | **18.1×**（同输入 16.8×） | **33 µs/call** | max **241.1 px** / mean 54.0 px |
| ego 34 人 / 113 对（西蒙） | **21.5 ms** | 12.6 ms | **1.08 ms** | **19.9×**（同输入 11.7×） | **9 µs/call** | max **160.2 px** / mean 65.5 px |
| 10 人子集（15 条记录） | **1.24 ms** | — | **0.12 ms** | **10.0×** | **2 µs/call** | max **118.9 px** / mean 32.9 px |

**必须诚实说明的两点**：

1. **当前布局不是旧布局的逐点复刻**：旧实现迭代到收敛（数百轮），当前实现采用固定/上限迭代与更早停止准则 + 缓存，坐标与基线最大偏差 119–241 px、平均 33–65 px。视觉上仍是合理的力导向布局、无重叠缠绕（见 smoke 的节点边界/连线检查），但**不能称「逐点一致」**；「倍数」应理解为「近似布局的代价对比」，不是「同一结果的更快算法」。
2. **warm 命中（33 µs）才是交互里的实际成本**：缓存使重复布局（同筛选/同图）近乎免费；冷计算 5.74 ms 仍比旧实现快 18×，且 5.74 ms 已在帧预算内（<16.7 ms），这是关系网重算从 ~110 ms 降到 ~20–30 ms（含 React/SVG 渲染）的关键。

### 9.2 数据层查询

| API | 基线（100 人全量遍历） | 当前 | 倍数 | 说明 |
| --- | --- | --- | --- | --- |
| `relationsOf(slug)` | 8.54 µs/call（10,000 次 85.36 ms） | 0.20 µs/call | **43.2×** | 旧：每次线性扫描 553 条带类型记录；新：O(1) 索引 + 预合并 |
| `neighbours(slug)` | 1.97 µs/call（10,000 次 19.67 ms） | 0.135 µs/call | **14.6×** | 100 人邻接集合逐一比对：mismatch **0/100**（总邻接条目 818） |

**search(query)**（每查询 60 次取中位；结果/排序与旧实现全集一致）

| 查询 | 基线 → 当前 | 倍数 | 结果 |
| --- | --- | --- | --- |
| `西` | 0.740 → 0.123 ms | 6.0× | 11 组 / 11 行 |
| `西蒙` | 0.756 → 0.117 ms | 6.5× | 2 组 / 2 行 |
| `simon` | 0.818 → 0.098 ms | 8.3× | 1 组 / 1 行 |
| `有限` | 0.815 → 0.095 ms | 8.6× | 4 组 / 7 行 |
| `有限理性` | 0.815 → 0.095 ms | 8.6× | 3 组 / 6 行 |
| `决策` | 0.804 → 0.089 ms | 9.0× | 11 组 / 20 行 |
| `组织` | 0.833 → 0.114 ms | 7.3× | 22 组 / 50 行 |
| `p` | 0.994 → 0.257 ms | 3.9× | 66 组 / 196 行 |
| `xyz` | 0.731 → 0.114 ms | 6.4× | 0 组 / 0 行 |
| `马基雅维利` | 0.812 → 0.082 ms | 9.9× | 1 组 / 1 行 |
| 20 遍全部查询合计 | 169.79 → 23.08 ms | **7.4×** | 全部一致 |

**personMatches(person, query)**（100 人 × 每查询 40 轮取中位；20 遍 = 10 查询 × 100 人）

| 查询 | 基线 → 当前 | 倍数 | 命中 |
| --- | --- | --- | --- |
| `西` | 0.578 → 0.082 ms | 7.0× | 11 人 |
| `西蒙` | 0.580 → 0.081 ms | 7.2× | 2 人 |
| `simon` | 0.587 → 0.092 ms | 6.4× | 1 人 |
| `有限` | 0.580 → 0.063 ms | 9.2× | 3 人 |
| `有限理性` | 0.566 → 0.060 ms | 9.4× | 3 人 |
| `决策` | 0.531 → 0.053 ms | 10.0× | 9 人 |
| `组织` | 0.530 → 0.052 ms | 10.2× | 17 人 |
| `p` | 0.340 → 0.041 ms | 8.3× | 66 人 |
| `xyz` | 0.563 → 0.061 ms | 9.2× | 0 人 |
| `马基雅维利` | 0.555 → 0.053 ms | 10.5× | 1 人 |
| 20 遍合计 | 110.71 → 12.92 ms | **8.6×** | 全部一致 |

**模块冷加载**（`coldLoad`：每个标签全新 Node 进程 ×7，中位）

| 阶段 | 基线（单文件） | 当前（拆分） |
| --- | --- | --- |
| `require(data)` 初始化 | **125.3 ms** | 88.4 ms（仅轻量索引 `index.json`） |
| `loadSearch()` | （含在初始化内） | 9.3 ms |
| `loadDetails()` | （含在初始化内） | 100.6 ms |
| 合计（全量） | **125.3 ms** | 196.7 ms |

> 拆分后「全量加载」总成本反而高于旧单文件（+57%）：索引 + 详情 + 检索三份数据有冗余；换来的是首页只需同步解析轻量索引（88.4 ms），详情/检索延后或按需加载。**这是用「总字节/总解析成本」换「首屏关键路径」的取舍**，RESULTS 会如实给出关键 JS、累计 JS 与 readyAt 的对照。

**口径一致性（微基准内校验）**

- 基线 `stats = { persons:100, groups:15, edges:553, ... }`（553 条带类型关系记录）；唯一无向人物对 **409**。
- 当前 `stats = { relations:409, relationRecords:553, ... }`；`neighbours` 邻接集合两者逐人一致（0/100 不一致）。
- `relationsOf` 展开条目：旧口径（按 4 类分组、每类内去重）1020 条 → 新口径（合并无向对、按关系类型分入对应人物）818 条——**口径变化**，不是丢数据；按唯一人物对 = 409。

---

## 10. 构建耗时与产物（3 轮，中位数）

**阶段耗时**（`bench-build-baseline.json`；每轮清空副本 `dist/` 与 `src/generated/`，依次 `contentBuild → checkContent → tsc → viteBuild`；时间含 Node 进程启动开销几十 ms）

| 阶段 | 基线（中位） | 3 轮样本 |
| --- | --- | --- |
| `node scripts/build-content.mjs` | **2348.2 ms** | 2736.0 / 2041.5 / 2348.2 |
| `node scripts/check-content.mjs` | 2150.9 ms | 2116.5 / 2150.9 / 2168.8 |
| `tsc --noEmit` | **5943.1 ms** | 6194.5 / 5943.1 / 5532.2 |
| `vite build` | **2296.8 ms** | 2296.8 / 2287.4 / 2632.9 |
| 合计（wall，含进程启动） | **12682.1 ms** | 13378.2 / 12388.5 / 12682.1 |

> lead 早先给出的单次数字是 content-build 2.91 s / tsc 5.7 s / vite 2.95 s，与这里的 3 轮中位（2.35 / 5.94 / 2.30 s）同一量级，差异在运行间波动内。**基线构建慢点主要在 tsc（~5.9 s）与 content-build（~2.3 s）**，vite 打包本身 ~2.3 s。

**产物（baseline 构建）**

| 文件 | raw (B) | gzip-9 (B) | 说明 |
| --- | --- | --- | --- |
| `assets/index-BMbhSdy2.js` | 4,409,985 | 1,013,777（990.02 KB） | 唯一 JS 入口，直接 `<script type="module">` 加载 |
| `assets/index-D_BrwVUn.css` | 38,245 | 8,095（7.91 KB） | 唯一 CSS |
| `favicon.svg` | 6,223 | 2,862 | — |
| `index.html` | 1,004 | 569 | — |
| **合计** | **4,455,457** | **1,025,303** | entry JS 占比 99.0%（raw） |

**与快照 `baseline-dist` 的 13 B 差异（已定位）**：重构建的基线 JS 为 4,409,985 B，而 22:14 快照为 4,409,998 B（`index-BYAKk8Iz.js`）。逐字节 diff 第一处差异在 offset 224710：快照 `stats = {edges:553,...}`，重构建 `.tmp-bench/baseline-src` 里是 `stats = {relations:409,...}`——即快照是在「关系数口径统一」前构建的，而 `baseline-src` 快照复制时已包含口径字段改名。**e2e 的全部基线数字用 22:14 的快照（4,409,998 B）**；构建阶段耗时与体积用 `.tmp-bench/baseline-src` 重构建（4,409,985 B）。13 B 对耗时/体积结论无影响，但两份基线不是同一字节，特此注明。

**gzip 口径差异**：本仓库脚本统一使用 `zlib.gzipSync(level=9)`：快照 JS = 1,013,809 B（990.05 KB）。lead 早先速览里的「gzip 1,015.24 KB」按同一文件反推是 1,039,606 B，比 gzip-9 大 ~25 KB（约 2.5%）——应为不同压缩器/级别或更早的文件版本；**本文与 RESULTS 的 gzip 数字一律按本脚本的 gzip-9 实测**，并会在 RESULTS 同时标注 lead 汇报口径的差异。

---

## 11. 基线瓶颈与缺陷清单（按影响排序，供优化对照）

| # | 位置 / 证据 | 现象与量级 | 根因线索 |
| --- | --- | --- | --- |
| 1 | 关系网「取消选中 / 类型筛选 / 流派全部 / 搜索清空 / SPA→relations」§5、§3 | 每次 **~95–135 ms**（1 个 99–127 ms 长任务）；SPA 进入 relations 每次 116 ms、5 轮共 11 个长任务 / 1089 ms | `computeLayout` 全图旧实现 ~104 ms（§9.1）+ `ForceGraph` 渲染对每个 node 执行 `nodeEdges.filter(samePair)` 的 O(V·E) 扫描（100×409）；重算未缓存 |
| 2 | 冷启动 §2 | 首页 readyAt **450.6 ms**、长任务 2 个 / **317 ms**；全部路由共 4.41 MB 单 JS | 单 chunk 4.41 MB：下载+解析+执行；about 的地板 200.8 ms 即打包代价 |
| 3 | 搜索 §4 | `p` afterFrame **62.8 ms**；`simon` 逐字 48–70 ms；打开弹层 63 ms | 每次按键全量扫描 `personMatches`（100 人 × 多字段）+ 大量结果行渲染 |
| 4 | 人物页冷启动 §7.1 | 2 个长任务 61 + 239 ms | 整页（含著作、关系、思想列表）一次渲染；DOM 763 / 高 7844 px |
| 5 | 关系网滚轮缩放 §5 | 2 次中有 1 次 50 ms 长任务 | 缩放中重渲染 SVG/边（未做节流/缓存；基线不稳定） |
| 6 | 时间轴文本选区 → `dragstart` → `pointercancel` §6 | 第二次拖滚动窗直接中断（真实 UX 缺陷） | 未禁选/未阻止原生 drag；见 §6 缺陷 1 |
| 7 | 时间轴默认全域 pan 无效 §6 | 拖动无位移（UX 问题） | domain 已覆盖全部年份，clamp 回原值；基线脚本先放大再测 |
| 8 | 对比页选择器搜索 §7.2 | afterFrame ~19.7 ms（首轮 35.3） | 中等；非主要瓶颈 |
| 9 | 数据层 §9.2 | `relationsOf` 8.54 µs、`neighbours` 1.97 µs、`search` 0.7–1.0 ms、`personMatches` 0.34–0.59 ms/人 | 旧实现均无索引，每次全量遍历；20 遍合计 170 ms / 111 ms |
| 10 | 构建 §10 | tsc ~5.9 s、content-build ~2.3 s、vite ~2.3 s | —（构建优化不是用户可感知的主目标，但需完整记录） |

**已确认「无法 100×」的项（物理下限）**：时间轴/人物页/关系网/对比页的滚动与拖动帧率——基线已 0 掉帧、maxGap 16.7–16.8 ms、0 长任务（vsync 60 Hz 下限 = 16.67 ms/帧，任何渲染都无法比一帧更快）；冷启动 readyAt 也受「下载至少一份 JS + 解析 + 首帧」的物理下限约束。RESULTS 会逐项区分「实测倍数」「受下限约束」与「持平/回退」。

---

## 12. 测量局限与数据质量（如实记录）

1. **人物页「下一位」翻页（pager）基线测量失败**：`{error: "Input.dispatchMouseEvent: Invalid parameters (Failed to deserialize params.x - BINDINGS: mandatory field missing at position 24)"}`——harness 点击坐标缺值；baseline 与最终版若都失败则对比表中标注「未测」，不计入结论（不阻塞）。
2. **关系网内存样本未选中 ego**：`memory._selectError = "waitFor timeout: document.querySelector('.panel-person') … Runtime.evaluate: Object reference chain is too long"`——harness 的 `waitFor` 把找到的 DOM 节点按值返回导致序列化失败；因此 `relations` 的堆内存是「100 人初始图、未选 ego」状态。最终版同脚本同口径对比；如需选中态内存须另行测量（会影响可比性，未做）。
3. **relations 滚轮缩放偶发长任务**：2 次 trial 中 1 次 50 ms，另一次 0——基线此处不稳定，最终版用同样的 2 次 trial 可能 0/0 或 1/1；不可过度解读。
4. **基线 e2e 运行期间团队其他成员仍在构建/编辑**：CPU 竞争使绝对值可能略偏高，样本离散（home 388.7–608.0 ms）；已用 7 次中位 + p95 + 原始样本，并保留 5 次交互轮次取中位。最终版正式跑（7 runs / 5 inter）应尽量在无其他构建时执行（lead 会冻结 dist 后通知）。
5. **`afterFrame` 的 16.7 ms 下限**：它从处理函数返回后开始等下一次 rAF，加上绘制提交，最短约 16–17 ms；因此 afterFrame 从 ~25 ms 降到 ~17 ms 就接近尽头。判断代码优化用 `handler`/`afterTask` 与「有没有长任务」更敏感。
6. **无压缩 + `no-store` 静态服务**：`encodedBodySize` = 磁盘 raw 字节；真实部署若启用 brotli/gzip，会改变传输时间（基线快照 brotli 实测：JS 634,404 B / gzip-9 1,013,809 B）。冷启动 readyAt 的「下载」部分在 localhost 几乎可忽略，主要成本是解析/执行/渲染——因此本基准对「减小关键 JS」的收益略偏保守于真实慢网络，对「解析成本」的收益则直接反映。
7. **headless Chrome 的合成输入**：CDP 鼠标/滚轮事件与真实设备在滚动惯性、合成器线程上有差异；本基准对 JS 主线程耗时（handler/afterTask/长任务）可信度高，对纯合成帧率的结论仅作参考。
8. **快照 vs 重构建的 13 B 差异** 与 **gzip 口径差异** 见 §10。
9. **`summarize.mjs` 仅做表格汇总**；小数精度/中位数算法（偶数个取均值）在脚本内固定，最终版对比用同一脚本输出。

---

## 13. 复现命令

```powershell
# 基线 e2e（完整 7 runs + 5 轮交互，端口 4173/9333；使用冻结的基线快照）
node benchmarks/bench-e2e.mjs --dist .tmp-bench/baseline-dist --out .tmp-bench/bench-baseline.json --label baseline --runs 7 --inter-runs 5 --port 4173 --cdp-port 9333

# 快速子集（迭代用）
node benchmarks/bench-e2e.mjs --dist <dist> --only routes,spa,search --runs 3 --port 4190 --cdp-port 9360

# 数据层微基准（esbuild 打包 baseline-src 与当前源码）
node benchmarks/bench-micro.mjs --out .tmp-bench/bench-micro.json

# 构建阶段耗时 + 产物体积（baseline/current 交替，各 3 轮）
node benchmarks/bench-build.mjs --labels baseline --runs 3 --out .tmp-bench/bench-build-baseline.json

# 从 JSON 生成对比表（Markdown）
node benchmarks/summarize.mjs --baseline .tmp-bench/bench-baseline.json --final .tmp-bench/bench-final.json --micro .tmp-bench/bench-micro.json --out .tmp-bench/tables.md
```

依赖：Node ≥ 25（脚本内部用 `WebSocket` 全局对象；Node 22+ 即可）、本机 Chrome 路径自动探测（`C:\Program Files\Google\Chrome\Application\chrome.exe`）或 `--chrome <path>`；e2e 会启动临时静态服务并拉起 headless Chrome（临时 profile 在 `.tmp-bench/chrome-<cdpPort>`，结束后清理）。

**脚本清单（`benchmarks/`）**

| 文件 | 作用 | 状态 |
| --- | --- | --- |
| `lib/harness.mjs` | 极简 CDP 客户端 + 静态服务 + PNG 解码 + 输入注入 | 复用（baseline 已用） |
| `bench-e2e.mjs` | 浏览器端到端基准（冷启动/SPA/搜索/关系网/时间轴/人物/对比/内存） | 已跑基线 7+5 轮 |
| `bench-micro.mjs` | 数据层微基准（computeLayout / relationsOf / neighbours / search / personMatches / coldLoad / 口径一致性） | 已跑 |
| `bench-build.mjs` | 构建分阶段耗时 + dist 文件体积（raw/gzip-9） | 已跑基线 3 轮 |
| `summarize.mjs` | 把 JSON 生成对比用 Markdown 表 | 已用基线验证 |
| `smoke.mjs` | 功能/口径 smoke 回归 | 已完成，最终版 170/170 通过（见 RESULTS.md §8） |
| `run-all.mjs` | 一键复跑（micro + build + e2e + smoke + idle + summarize） | 已实现并实测通过（见 RESULTS.md §10） |
| `BASELINE.md` / `RESULTS.md` | 基线冻结 / 最终对比报告 | 本文件 / 最终版后写（RESULTS.md 已产出） |


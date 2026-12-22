# 加载与性能：移动端限速实测（BEFORE → AFTER）

> 配套 [README](../README.md) 的「[加载与性能：数据按需加载](../README.md#加载与性能数据按需加载)」。本文记录 2026-12-22 对**旧版构建（BEFORE，线上资源的本地镜像）**与**新版最终构建（AFTER，`VITE_BASE=/Academic-Profiles/`）**在本地 gzip 静态服务、Chrome CDP 限速下的同条件对比，并整理数据层结构、缓存/失败策略、复现方式与局限。
>
> 测量对象：BEFORE `assets/index-Bkb3ETjI.js` + `details-utbqNJ8d.js` + `search-Dx9U-iUq.js`；AFTER `assets/index-CFScTp_J.js`（563,848 B）+ `assets/index-DplsdIs5.css`（39,505 B）+ `dist/data/`。测量日期：2026-12-22。

## 0. 结论摘要

- **人物深链 · 马基雅维利，slow（下行 80KiB/s / 上行 30KiB/s / 150ms RTT）**：内容就绪 **14,415.2 → 2,909.9 ms**（−79.8%，**4.95×**）；路由 spinner **11,934.4 → 378.5 ms**；整窗口传输 **1,124,125 → 209,637 B**（−81.4%，5.36× 小），其中就绪前只传了 **182,177 B**（旧版 1,124,125 B）。
- **同一人物深链，4G（200KiB/s / 96KiB/s / 150ms RTT）**：内容就绪 **6,261.5 → 1,530.2 ms**（−75.6%，**4.09×**）；spinner **4,989.2 → 273.5 ms**；传输同为 1,124,125 → 209,637 B。
- **首页**：首卡就绪 slow **2,847.1 → 2,771.9 ms**、4G **1,602 → 1,563.5 ms**，基本持平（入口 JS 主导，符合预期）；但整窗口传输 **1,124,125 → 198,664 B（−82.3%）**——旧版首页在就绪后仍空闲预取整包 details + search（约 0.96MB），新版只预取 `search.json`（27,460 B）。
- **其余路由（slow）**：人物页 · 西蒙 14,404 → 3,200.4 ms；时间轴 14,390.6 → 3,283.9 ms；关系网 14,483.2 → 2,648.9 ms；对照（3 人）14,373 → 3,696.8 ms；首页 → 搜索「西蒙」导航到首行 4,182 → 3,378.2 ms。
- **搜索输入 → 首行结果**：slow **1,035.2 → 155.6 ms**（6.65×），4G **586.9 → 219.9 ms**（2.67×）；搜索数据块 wire **97,769 → 27,460 B**（−71.9%）。
- **稳定性**：AFTER 共 24 次运行全部 ok，`consoleErrors / exceptions / failedRequests / pageErrors` 均为 0，HTTP 非 200 为 0；最长的一次 spinner 是 slow 对照页的 1,090.7 ms。BEFORE 有效运行 26 次同样错误计数全 0（首轮搜索 2 次失败是临时测量脚本的 `evalJson` 解析 bug，不是旧站问题；修复后补测，见 §7）。
- **一句话**：卡顿根因是“进入人物页 / 时间轴 / 对照前必须先下完整 details + search 大块才渲染”；新版把整库正文拆成按人 JSON，并让搜索语料只在空闲/打开搜索时预热，瓶颈回到无法省略的入口 JS（约 158KB gzip）。

> 说明：以上为**本地镜像 + Chrome CDP 限速**的可复现实验，不等同真机真实网络；真机预期见 §5.3，局限见 §7。

## 1. 背景与根因

- 反馈场景：手机（Quark）网络下行约 15–82 KB/s，进入人物页要等 10 多秒；首屏已有站点页头，但正文区域长时间停在「正在展开人物档案…」。
- 旧版把 100 位人物的全部正文打进一个 `details` 分包（原始 3,882,207 B，约 3.79MB；gzip 后 wire 856,259 B），把检索语料打进一个 `search` 分包（原始 491,229 B；wire 97,769 B）。进入人物页时两者与正文一起阻塞渲染；在首页空闲约 1.8s 后也会预取这两个块。
- 实测旧版在 slow 下 spinner 持续 11.9s、内容就绪 14.4s；即使 4G 下内容就绪也要 6.26s。**根因不是入口 JS/CSS，也不是 DOM 渲染，而是“先下整库再显示”。**
- 新版目标：保留同一个入口与页面结构，把正文、时间轴、检索语料拆成 `public/data/` 下的静态按需文件，首屏与各页面只取各自必需的最小数据；搜索语料不阻塞正文。入口 JS 体积基本不变（wire 157,626 → 158,636 B，+1,010 B），因此首页首屏时间持平是预期结果。

## 2. 数据层：旧版 vs 新版

### 2.1 旧版（BEFORE）

| 文件 | 角色 | 原始字节 | 实测 wire 字节（slow） |
| --- | --- | ---: | ---: |
| `index.html` | 入口 HTML | 1,015 | 810 |
| `assets/index-Bkb3ETjI.js` | entry JS（含路由与全量 details/search 动态块引用） | 560,202 | 157,626 |
| `assets/index-CFIjfZNX.css` | 样式 | 39,189 | 8,611 |
| `assets/details-utbqNJ8d.js` | **全量 details 块**（100 人正文） | 3,882,207 | 856,259 |
| `assets/search-Dx9U-iUq.js` | **全量 search 块**（检索索引） | 491,229 | 97,769 |
| `favicon.svg` | 站点图标 | 6,144 | 3,050 |
| **合计（人物页等一次冷访问）** | 6 个请求 | — | **1,124,125** |

- 旧版人物页 / 时间轴 / 关系网 / 对照页在就绪前都要下完这 1.12MB；首页 `bytes@ready` 只有 167,047 B（文档 + entry + CSS），就绪后继续空闲预取 details 856,259 + search 97,769 + favicon 3,050 = 957,078 B（details 约 4.7s 开始、约 16.5s 结束），整窗口同样是 1,124,125 B。

### 2.2 新版（AFTER）

首屏入口（已含轻量索引）：`index-CFScTp_J.js` 563,848 B 原始（gzip 158.39KB，wire 158,636 B）+ `index-DplsdIs5.css` 39,505 B 原始（gzip 8.43KB，wire 8,664 B）+ `index.html`（1,040 B 原始，wire 816 B）+ `favicon.svg`（6,223 B 原始，wire 3,088 B）。其中 `src/generated/index.json` 约 247KiB 原始 / 约 58KiB gzip，**内联进入口**。

| 数据文件 | 内容 | 原始体积 | gzip / wire | 加载时机（详见 §6） |
| --- | --- | --- | --- | --- |
| `src/generated/index.json`（内联） | 人物索引、流派、时期、关系边、统计、`dataVersion` | 253,303 B（约 247KiB） | 约 58KiB gzip | 首屏随入口 |
| `public/data/p/<slug>.json` ×100 | 单人正文：定位、年表、著作、思想、关系说明 | 23.0–74.7KiB（中位 37.9KiB） | 5.1–25.4KiB（中位 9.6KiB）；wire 见右例 | 人物页只取当前 1 人；时间轴选中人物、对照已选 2–3 人时按需取；关系网仅选中人物有库外关联时取 |
| `public/data/timeline.json` | 时间轴图表的紧凑著作数据 | 53,647 B | wire 20,626 B | 进入时间轴页（悬停/聚焦「时间轴」链接时预热） |
| `public/data/search.json` | 紧凑检索语料，运行时重建索引 | 74,390 B | wire 27,460 B | 空闲 1.2s 后预取；打开搜索浮层（输入框聚焦）时加载；时间轴、关系网、对照页后台加载 |

- 单人物 JSON 例（原始 / wire）：马基雅维利 41,577 B / 10,973 B；赫伯特·西蒙 37,634 B / 8,634 B；林德布洛姆 32,673 B / 7,688 B；马克斯·韦伯 76,492 B / 26,230 B。
- 所有按需 URL 带 `?v=<dataVersion>`（本次测量为 `?v=ce680c0de59c`）；`dataVersion` 是构建时对全量数据计算的内容哈希，写入 `index.json`。原始字节与 wire 字节的差异来自 HTTP 头与 gzip 封装；`raw`/`gzip` 进位按 1000 或 1024 会有小差别。
- 构建时由 `scripts/build-content.mjs` 生成：`public/data/p/*.json`、`public/data/timeline.json`、`public/data/search.json`（`public/data/` 需要提交），以及 `src/generated/site.json`（全量，构建源/校验用）与 `src/generated/index.json`（轻量索引）。`pnpm build` 的 `vite build` 会把 `public/` 复制到 `dist/data/`。

### 2.3 请求清单对比（slow，4G 集合相同、仅发生更早）

| 场景 | BEFORE 请求（wire B） | AFTER 请求（wire B） |
| --- | --- | --- |
| 人物页 · 马基雅维利 | html 810 + entry 157,626 + CSS 8,611 + **details 856,259** + **search 97,769** + favicon 3,050 = **1,124,125** | html 816 + entry 158,636 + CSS 8,664 + **`p/niccolo-machiavelli.json` 10,973** + favicon 3,088 + `search.json` 27,460† = **209,637** |
| 首页 | html 810 + entry 157,626 + CSS 8,611 + favicon 3,050† + **details 856,259†** + **search 97,769†** = **1,124,125** | html 816 + entry 158,636 + CSS 8,664 + favicon 3,088† + `search.json` 27,460† = **198,664** |
| 时间轴 | 同旧版人物页 6 请求 = **1,124,125** | 首页 5 项 + `timeline.json` 20,626 = **219,290**（6 请求） |
| 关系网 | 同旧版人物页 6 请求 = **1,124,125** | html + entry + CSS + favicon 3,088† + `search.json` 27,460† = **198,664**（5 请求，不取人物/timeline） |
| 对照（西蒙 × 林德布洛姆 × 韦伯） | 同旧版人物页 6 请求 = **1,124,125** | 首页 4 项 + `search.json` 27,460 + 西蒙 8,634 + 林德布洛姆 7,688 + 韦伯 26,230 = **241,216**（8 请求） |
| 首页 → 搜索「西蒙」 | html 810 + entry 157,626 + CSS 8,611 + favicon 3,050 + **search 97,769** + details（在途未计） = **267,866 B**（6 请求；**已完成字节/下界**：快照时 details 空闲预取仍在途 `inFlightAtEnd=1`、未计入；4G 时 details 于 7,740.5ms 才完成，整窗口为 1,124,125） | 首页 5 项 = **198,664**（5 请求；点击搜索立即取 `search.json` 27,460） |

`†` = 该请求在内容就绪之后才完成；`bytes@ready` 只统计就绪前完成的请求。`*` BEFORE slow search 的 267,866 B 为已完成字节/下界（快照时 details 预取未完成、不计入）；若等它完成，整窗口同为 1,124,125 B（4G 即如此）。

- **请求数不是重点**：人物页 6 → 6，但旧的 856,259 B `details` 被 10,973 B 的单人 JSON 取代，97,769 B 的 `search` 降到 27,460 B 且移到正文就绪之后。首页 6 → 5、关系网 6 → 5、对照 6 → 8（多 3 份人物 JSON + 并行搜索语料）。
- 入口本身略增（entry wire +1,010 B，约 +0.6%；CSS +53 B；favicon +38 B 为请求头/封装差异），**字节下降几乎全部来自不再加载 details/search 大块**。

## 3. 实测方法

### 3.1 构建与服务

- **BEFORE**：2026-12-22 21:24–21:29 从 GitHub Pages 抓取的旧版资源，镜像到 `.tmp-mobile/live-snapshot/Academic-Profiles/`，以 `http://127.0.0.1:4188/Academic-Profiles/` 原路径提供；文件未改一字节。
- **AFTER**：lead 定稿的 `dist/`（mtime 2026-12-22 21:36:16，`VITE_BASE=/Academic-Profiles/`），直接服务 `dist/` 并剥离 `/Academic-Profiles` 前缀；URL 与 BEFORE 同构，不改写文件。中间快照 `.tmp-mobile/dist-before/` 未用于任何数字。
- 同一个 Node 静态服务器：`:4188`，对 `.html/.js/.css/.json/.svg/...` 在带 `Accept-Encoding: gzip` 时做 gzip（zlib level 6，内存缓存），`Cache-Control: no-store`，带 `Content-Length`/`Content-Type`/`Vary`；缺失的带扩展名资源返回 404。BEFORE/AFTER 使用同一服务器与同一 gzip6，对比公平（与 GitHub Pages CDN 的 wire 字节可能差 1–2%）。

### 3.2 设备与网络 profile

- Chrome **160.0.8195.19**（`--headless=new`，独立 `--remote-debugging-port=9455`、独立 profile；禁用后台节流参数），Windows。
- 设备模拟：`390×844` CSS px、`deviceScaleFactor: 2`、`mobile: true`、触摸仿真、Android 14 / Pixel 8 UA、`zh-CN`、浅色主题。
- 冷缓存：每轮新建独立 browser context / target，`Network.setCacheDisabled(true)` + `Network.clearBrowserCache`，服务器 `no-store`；**不启用 CPU throttling**（本地无法可信模拟真机 CPU/JS 引擎）。
- 网络限速（CDP `Network.emulateNetworkConditions`）：

| profile | 下行 | 上行 | RTT | connectionType |
| --- | --- | --- | --- | --- |
| `slow` | 80KiB/s（81,920 B/s ≈ 655 kbps） | 30KiB/s（30,720 B/s） | 150 ms | `cellular3g` |
| `4g` | 200KiB/s（204,800 B/s ≈ 1.64 Mbps） | 96KiB/s（98,304 B/s） | 150 ms | `cellular4g` |

### 3.3 内容就绪（content-ready）判定

时间零点 `t=0` 为主文档导航开始。脚本在 `document start` 注入 20ms 轮询与 `PerformanceObserver`，DOM 时间戳均为 `performance.now()`。

| 场景 | 路由 | content-ready 判定 |
| --- | --- | --- |
| 人物页 | `#/p/niccolo-machiavelli`（及 `#/p/herbert-simon`） | `.person-page .person-body` 存在且有非空正文文本（即真实正文 article 就绪） |
| 首页 | `#/` | `.person-card` 首卡出现且非空文本 |
| 时间轴 | `#/timeline`（默认未选人） | `.timeline-chart` 出现 |
| 关系网 | `#/relations`（默认未选人） | `.graph-node` 出现（`.net-layout` 内 SVG 节点） |
| 对照 | `#/compare?ids=herbert-simon,charles-lindblom,max-weber` | `.compare-table` 出现（需 3 份人物 JSON） |
| 搜索 | `#/` → 点 `.search-button` → 聚焦 `.search-overlay input` → `Input.insertText("西蒙")` | 首条 `.search-row` 出现（首条为赫伯特·A·西蒙；`ready` 仍从导航起点算，另列输入→首行） |

- **FCP**：`paint` 的 `first-contentful-paint` 的 `startTime`。**Shell**：`.search-button` 首次出现。**spinner**：`.route-loading[role=status]` 从首次可见到消失的时长（首页/关系网/搜索不出现）；搜索另有 `.search-empty[role=status]`「正在加载检索索引…」可见时长。
- **Wire bytes**：CDP `Network.loadingFinished.encodedDataLength` 求和（含 HTTP 头与 gzip 后 body，不含未完成请求）；**bytes@ready** 为 `doneBeforeReady` 的请求之和；**整窗口**包含就绪后空闲预取的 `search.json`（或旧版 details/search）。页面内 Resource Timing 的 `transferSize` 会略小，本文统一用 CDP 值。
- **运行次数**：`person` 与 `home` 取 n=3 中位；`herbert`、`timeline`、`relations`、`compare`、`search` 为 n=1（单次实测值）。BEFORE 的 `herbert`/`compare`/`search` 来自修复 harness 后的补测（`search` 补测 n=1：slow ready 4,182ms、输入→首行 1,035.2ms；4G ready 2,241ms、输入→首行 586.9ms）；AFTER 的 `home` 取独立重跑的 n=3 结果。
- 观察窗口：就绪后至少再观察 1.2–1.5s，并等“无在途请求 + 静默 3–4s”后收尾；因此整窗口字节反映一次冷访问的真实总流量，而不是“到就绪为止”。

### 3.4 LIVE 直测旁证（不进入对比表）

对线上 `https://1anc3r.github.io/Academic-Profiles/` 用 slow 直测 1 次人物页：spinner 42.4s、内容就绪 45.08s、wire 1,137,377 B；其中 `details` 单请求 39.4s（本机到 GitHub 实测 `details` 仅约 51KB/s、TTFB 约 0.48s）。原因是这台机器到 GitHub Pages 的真实 WAN 对大资源带宽很低，再叠加 CDP 限速变成双重限速。它只作旁证（不进入对比表）：线上同样是“页头先到、随后长时间等 details + search”；BEFORE/AFTER 结论只用同一本地服务器 + 同一 profile 的镜像数据。

## 4. 实测结果

### 4.1 slow（下行 80KiB/s / 上行 30KiB/s / 150ms RTT）

`BEFORE → AFTER`；`person`、`home` 为 3 次中位，其余为单次。

| 路由 | FCP ms | 路由 spinner ms | Content-ready ms | ready 变化 | Wire bytes（整窗口） | bytes@ready | 请求数 | 全网络完成 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 人物页 · 马基雅维利 | 2,500 → 2,544 | 11,934.4 → 378.5 | **14,415.2 → 2,909.9** | −79.8% · 4.95× | 1,124,125 → 209,637（−81.4%） | 1,124,125 → 182,177 | 6 → 6 | 14,348.2 → 4,247 |
| 人物页 · 赫伯特·西蒙 | 2,480 → 2,540 | 11,942.7 → 677.2 | **14,404 → 3,200.4** | −77.8% · 4.50× | 1,124,125 → 207,298（−81.6%） | 1,124,125 → 179,838 | 6 → 6 | 14,353.5 → 4,242 |
| 首页 | 2,860 → 2,784 | — → — | **2,847.1 → 2,771.9** | ≈持平（−2.6%） | 1,124,125 → 198,664（−82.3%） | 167,047 → 168,116 | 6 → 5 | 16,492.4 → 4,499.5 |
| 时间轴 | 2,472 → 2,560 | 11,936.7 → 739.1 | **14,390.6 → 3,283.9** | −77.2% · 4.38× | 1,124,125 → 219,290（−80.5%） | 1,124,125 → 191,830 | 6 → 6 | 14,330 → 3,359.3 |
| 关系网 | 2,488 → 2,684 | 12,013.8 → — | **14,483.2 → 2,648.9** | −81.7% · 5.47× | 1,124,125 → 198,664（−82.3%） | 1,124,125 → 168,116 | 6 → 5 | 14,356.4 → 3,201.6 |
| 对照（3 人） | 2,460 → 2,612 | 11,932.7 → 1,090.7 | **14,373 → 3,696.8** | −74.3% · 3.89× | 1,124,125 → 241,216（−78.5%） | 1,124,125 → 213,756 | 6 → 8 | 14,324.8 → 3,700 |
| 首页 → 搜索「西蒙」 | 2,752 → 2,812 | — → — | **4,182 → 3,378.2** | −19.2% · 1.24× | 267,866 → 198,664（−25.8%）* | 267,866 → 198,664 | 6 → 5 | 4,156.3 → 3,360.6 |

`*` BEFORE slow search 的 267,866 B 为已完成字节/下界（快照时 `details` 空闲预取仍在途、`inFlightAtEnd=1`，未完成、不计入）；若等它完成，整窗口同样是 1,124,125 B（4G 搜索即如此，`details` 于 7,740.5ms 完成）。`全网络完成` 是最后一个请求结束的派生时刻（包含 ready 后的空闲预热），不是内容就绪时间。

### 4.2 4G（下行 200KiB/s / 上行 96KiB/s / 150ms RTT）

| 路由 | FCP ms | 路由 spinner ms | Content-ready ms | ready 变化 | Wire bytes（整窗口） | bytes@ready | 请求数 | 全网络完成 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 人物页 · 马基雅维利 | 1,280 → 1,276 | 4,989.2 → 273.5 | **6,261.5 → 1,530.2** | −75.6% · 4.09× | 1,124,125 → 209,637（−81.4%） | 1,124,125 → 182,177 | 6 → 6 | 6,182.2 → 2,763.9 |
| 人物页 · 赫伯特·西蒙 | 1,264 → 1,292 | 4,947 → 257.8 | **6,190.8 → 1,535.7** | −75.2% · 4.03× | 1,124,125 → 207,298（−81.6%） | 1,124,125 → 179,838 | 6 → 6 | 6,142 → 2,801.4 |
| 首页 | 1,616 → 1,576 | — → — | **1,602 → 1,563.5** | ≈持平（−2.4%） | 1,124,125 → 198,664（−82.3%） | 167,047 → 168,116 | 6 → 5 | 8,299.7 → 3,075.6 |
| 时间轴 | 1,268 → 1,336 | 4,963.3 → 421.9 | **6,210.2 → 1,738.5** | −72.0% · 3.57× | 1,124,125 → 219,290（−80.5%） | 1,124,125 → 191,830 | 6 → 6 | 6,159.7 → 1,753.3 |
| 关系网 | 1,284 → 1,436 | 5,067.4 → — | **6,324.7 → 1,403.1** | −77.8% · 4.51× | 1,124,125 → 198,664（−82.3%） | 1,124,125 → 168,116 | 6 → 5 | 6,158.9 → 1,732.3 |
| 对照（3 人） | 1,256 → 1,420 | 4,946.4 → 719.9 | **6,185.2 → 2,139.6** | −65.4% · 2.89× | 1,124,125 → 241,216（−78.5%） | 1,124,125 → 241,216 | 6 → 8 | 6,140.1 → 1,957.2 |
| 首页 → 搜索「西蒙」 | 1,536 → 1,548 | — → — | **2,241 → 1,886.8** | −15.8% · 1.19× | 1,124,125 → 198,664（−82.3%） | 267,866 → 198,664 | 6 → 5 | 7,740.5 → 1,868.4 |

### 4.3 搜索专项（导航 → 点搜索 → 输入「西蒙」→ 首行结果）

| profile | 导航→首行 ms | 输入→首行 ms | 点搜索→首行 ms | 「正在加载检索索引…」可见 ms | 搜索块 wire B |
| --- | --- | --- | --- | --- | --- |
| slow | 4,182 → 3,378.2（−19.2%） | **1,035.2 → 155.6**（6.65×） | 1,436.5 → 574.2 | 1,022.9 → 144.2 | 97,769 → 27,460（−71.9%） |
| 4G | 2,241 → 1,886.8（−15.8%） | **586.9 → 219.9**（2.67×） | 708.6 → 345.3 | 571.1 → 207.7 | 97,769 → 27,460（−71.9%） |

- 「导航→首行」的瓶颈本来就是首页入口载入 + 搜索块，所以该口径改善有限；真正的搜索等待（输入→首行）降低 85.0%（slow）/ 62.5%（4G）。
- 字节口径：BEFORE slow 搜索整窗口 267,866 B 只是已完成字节/下界（快照时 details 空闲预取仍在途、未完成、不计入）；BEFORE 4G 为 1,124,125 B（details 于 7,740.5ms 完成）；AFTER 两种网络均为 198,664 B（5 请求，含 favicon）。搜索场景不单独做“总字节加速比”，只看搜索块 97,769 → 27,460 B 与输入延迟。

### 4.4 按路由解读

- **人物页（最大收益）**：slow 内容就绪 14.42s → 2.91s、spinner 11.93s → 0.38s；4G 6.26s → 1.53s。AFTER 首屏不再是“只有页头 + 全屏 spinner”：页头与 `h1.person-name`（姓名/年份/领域标签）在 shell 时刻（slow 约 2.53s）已出现，只多等 10,973 B 的马基雅维利 JSON（单请求 366ms @ slow）；旧版人物名与正文都要等到 14.42s 才挂载。西蒙同理，只取自己的 8,634 B JSON（slow 3.20s / spinner 677.2ms）。
- **首页**：首卡就绪基本持平（入口 + 内嵌索引决定，slow 2.85s → 2.77s，4G 1.60s → 1.56s）。BEFORE slow 在 ready（2,847.1ms）时只传了 167,047 B（文档 + entry + CSS）；ready 后继续空闲预取 details 856,259 + search 97,769 + favicon 3,050 = 957,078 B（details 约 4.7s 开始、约 16.5s 结束），全窗口 1,124,125 B。AFTER slow ready（2,771.9ms）时 168,116 B；ready 后只取 favicon 3,088 + `search.json` 27,460（4,096.7→4,614.2ms），全窗口 198,664 B。4G 字节相同（时间更早）。整窗口 −82.3%，手机流量/后台占用/解析成本明显降低。
- **时间轴**：slow 14.39s → 3.28s（4.38×）、4G 6.21s → 1.74s（3.57×）；只多等 `timeline.json` 20,626 B（与 `search.json` 并行，图表在 timeline 完成时即就绪，ready 时 191,830 B）。选中人物后的右栏详情不在本矩阵（见 §7）。
- **关系网**：AFTER 默认全图直接由内嵌索引绘制，无路由 spinner（BEFORE 路由 spinner 12,013.8ms @ slow / 5,067.4ms @ 4G，内容同样等到约 12–14s 才一起出现）；slow 14.48s → 2.65s（5.47×）、4G 6.32s → 1.40s（4.51×）；不取任何人物 JSON，整窗口只有空闲的 `search.json`。
- **对照（3 人）**：slow 14.37s → 3.70s（3.89×）、4G 6.19s → 2.14s（2.89×）；并行取 3 份共 42,552 B 的人物 JSON（8,634 + 7,688 + 26,230），就绪由最大的韦伯（26,230 B，slow 约 3.68s 完成）决定，spinner 1,090.7ms（slow，为 AFTER 最长）；选 3 个更重的人物时耗时会随各自 JSON 增长，仍是几十 KB 量级。
- **稳定性**：AFTER 24/24 次 ok，0 console error / 0 exception / 0 failed request / 0 非 200；spinner 最长 1,090.7ms（slow compare），人物页 378.5ms（slow）/273.5ms（4G）。BEFORE 有效运行 26 次错误计数同样全 0；BEFORE 最长的路由 spinner 是关系网 12,013.8ms（旧版关系网同样等到约 12s 后内容才一起出现）。

## 5. 讨论

### 5.1 为什么不是「100×」

- 入口 JS（gzip 158.39KB）+ 内联索引（gzip 约 58KB）没有变，这是任何路由都绕不开的物理下限。slow 下入口约 2.4s 完成（FCP ≈ 2.5s），4G 下约 1.26s（FCP ≈ 1.28s）。
- 新版人物页在 shell 之后只多一个约 10.7KB gzip 的 JSON（含 RTT 约 0.37s @ slow），所以 content-ready ≈ shell + 0.38s ≈ 2.91s；首页只靠入口，≈ 2.77s，与旧版基本持平。**首页/首屏不可能因本轮改动变快，也不应期待；被根除的是“进入详情路由先等 1.1MB”的阻塞。**
- 原先被阻塞的路由（人物/时间轴/关系网/对照）因此获得 3.57–5.47× 的 slow 提升（4G 2.89–4.51×）；搜索的“输入→首行”提升 6.65×（slow）/2.67×（4G），而“导航→首行”因入口主导只提升 1.24×/1.19×。
- 旧版在 4G 下人物页也要 6.2s、slow 下 14.4s；新版 4G 1.53s、slow 2.91s。对“10 秒+”问题，这是把整包等待换成入口 + 单人小文件。

### 5.2 缓存与重复访问（未单独测量）

- 每个 run 都是冷缓存、单次导航；未测暖缓存、返回/前进、PWA 或 BFCache。实际重复访问时入口与按需 JSON 可命中 HTTP 缓存（`?v=<dataVersion>` 内容不变则 URL 不变），预期更快；但本文不把未测的暖缓存收益计入结论。

### 5.3 真机预期（非实测结论）

- 按反馈视频的 Quark 实测链路（15–82 KB/s、shell 约 2s、旧版 spinner 约 13s）推算：新构建在 shell 后只多一个约 10.7KB gzip 的 JSON（含 RTT 约 0.13–0.7s），**人物页 spinner 预期从 13s 降到 <1s（约 0.3–0.8s），正文约 2.5–4s 内就绪**；4G 下预期约 1.5–2s（本地 4G 1.53s）。若链路极慢到约 10KB/s，也只多约 1s；入口约 158KiB 仍是极慢网络下的主导项，但不再有 13s 级整包等待。
- 上述是方向与量级推算；真机受运营商/Wi-Fi、设备 CPU/内存、Quark 内核与缓存影响，须以真机实测为准。

## 6. 缓存、版本与失败策略

### 6.1 版本化 URL 与缓存

- 所有按需 URL 由 `dataUrl(file)` 拼成 `${BASE_URL}data/${file}?v=${site.dataVersion}`；`BASE_URL` 随 `VITE_BASE` 变化，GitHub Pages 子路径（`/Academic-Profiles/`）下同样可用。`dataVersion` 由构建脚本对全量数据计算（12 位十六进制内容哈希），写入 `index.json`；内容一变即换 URL，内容不变则长期命中 HTTP 缓存。
- `src/data.tsx` 在模块级缓存：`loadPersonDetail(slug)`（`Map<slug, PersonDetails>`）、`loadTimelineData()`、`loadSearch()`。并发调用共享同一个在途 Promise——链接预取与页面加载同时触发时只发一次请求，后到的调用复用结果。
- 请求失败会清掉对应缓存/在途 Promise，下一次调用或“重试”重新发起。缓存仅存活于当前页面会话内存，不写 localStorage、不注册 Service Worker；刷新页面即回到冷启动。
- 预热失败的请求静默忽略（不影响页面）；真正需要该数据的页面会展示局部错误与重试（见 6.3）。

### 6.2 预热与加载触发

| 触发 | 行为 |
| --- | --- |
| 悬停/聚焦人物链接（`a[href^="#/p/"]`，`pointerover`/`focusin`） | 预取该人 `p/<slug>.json`；移动端点按触发的 `pointerover` 也会命中，随后点击复用同一在途 Promise |
| 悬停/聚焦「时间轴」链接 | 预取 `timeline.json` |
| 无操作约 1.2s 后 | `requestIdleCallback(..., { timeout: 1500 })` 预取 `search.json`（不支持时回退到立即执行） |
| 打开搜索浮层（输入框自动聚焦） | 立即加载 `search.json` |
| 进入时间轴 / 关系网 / 对照页 | 挂载后后台加载 `search.json`，以便按著作、思想检索；加载完成后自动刷新筛选结果 |
| 时间轴选中人物 | 取该人的 `p/<slug>.json` 填充右栏生平年表与著作；姓名/生卒年/一句话定位先用索引渲染 |
| 关系网选中人物且 `externalCount > 0` | 取该人正文补全「库外」名单与说明；无库外关联时只用索引 |
| 对照选定 2–3 人 | 并行取这几人的 `p/<slug>.json`（已缓存的跳过）；选择器始终只读索引 |

### 6.3 失败处理：局部报错 + 重试，不阻塞已就绪部分

| 位置 | 加载中 | 失败 | 重试方式 | 仍可用部分 |
| --- | --- | --- | --- | --- |
| 人物页正文 | `RouteLoading`「正在展开人物档案…」 | 「内容加载失败：{error}」+「重试」 | 按钮 | 顶部姓名、年份、标签、导航等索引信息（`person-head`） |
| 时间轴图表 | 「正在加载时间轴数据…」 | 同上组件错误态 +「重试」 | 按钮 | 页头与页面框架 |
| 时间轴右栏年表/著作 | 「正在加载生平年表与著作…」 | 「生平年表与著作加载失败：{error}」+「重试」 | 按钮 | 图表与其他已选信息；人物基本信息来自索引 |
| 关系网面板（库外关联） | 「正在加载库外关联…」 | 「库外关联加载失败：{error}」+「重试」 | 按钮 | 全图浏览、内部关系（索引）与其他面板内容 |
| 对照表 | 「正在准备对照表…」 | `RouteLoading` 错误态 +「重试」 | 按钮 | 上方选择器、已缓存人物与已选状态 |
| 搜索浮层 | 有输入且语料未就绪：「正在加载检索索引…」 | 「检索索引加载失败：{error}」 | 关闭后重新打开（失败时 Promise 已清） | 无输入时的总量提示；索引未就绪时筛选回退到索引字段 |
| 任何预取 | —（静默） | 忽略 | 真正需要时按上表重试 | 不影响当前页面 |

- 搜索就绪采用订阅通知：`loadSearch()` 完成后通知已挂载的搜索浮层、时间轴、关系网与对照页，相关检索/筛选结果自动重算；此前 `personMatches` 等只基于轻量索引字段。
- 这些错误路径是代码审查与局部验证结论，**不是**本轮限速矩阵的覆盖范围（矩阵只跑无故障正常路径，全部 0 错误）。

## 7. 局限与未覆盖项

- **基准是本地镜像**：BEFORE 是线上旧文件的本地镜像，不是对线上直测；两者都经同一 gzip6 本地服务器（与 CDN 的 wire 字节可能差 1–2%）。LIVE 直测只作旁证，不进入对比表。
- **合成网络**：CDP `Network.emulateNetworkConditions` 是浏览器层限速 + 固定 RTT，没有丢包、抖动、TLS/多连接慢启动；**没有 CPU throttling**，不能代表低端真机 CPU/Quark 内核；真机数值会随设备/网络浮动。
- **冷启动、单次导航**：每轮新 context、禁缓存、no-store；未测暖缓存、返回/前进、PWA、BFCache、多标签。
- **未覆盖的交互**：关系网选人后的 `p/*.json` 加载、时间轴选人后的右栏详情、对照选人过程中的加载态、搜索键盘导航与 `/` 快捷键、切换 hash 路由后的二次加载。本矩阵只测直达默认态；这些路径复用同一数据加载器，风险低于主路径，但不应视为已测结论。
- **样本量小**：`person` / `home` 为 n=3 中位；其余场景每 profile 仅 n=1；`herbert`/`compare`/`search` 的 BEFORE 来自修复 harness 后的补测（各 n=1）。DOM 时间是 20ms 轮询首次命中（±20ms 粒度）。
- **指标边界**：整窗口 wire 含 favicon、HTTP 头与 ready 后空闲预热；`bytes@ready` 不含 ready 后才完成的请求；`全网络完成` 为派生值；**CLS 未采集**，LCP 只记录不作主指标；无 CPU/内存指标。
- **BEFORE 搜索口径**：slow 的 BEFORE 搜索快照时 details 空闲预取仍在途（`inFlightAtEnd=1`），267,866 B 为已完成字节/下界（未完成、不计入）；4G 的 BEFORE 搜索在 ready 后仍等完 details（7,740.5ms 完成，整窗口 1,124,125 B）。首轮 BEFORE 搜索 2 次失败是临时 harness 的 `evalJson` 解析 bug（把输入框回读的 `"西蒙"` 当 JSON 解析，`Unexpected token '西'`），**不是旧站问题**；修复后补测 n=1 成功：slow ready 4,182ms（输入→首行 1,035.2ms）、4G ready 2,241ms（输入→首行 586.9ms），旧失败记录保留在原始 JSON。
- **AFTER 冻结性**：所有 AFTER 数字对应 21:36:16 的 `dist/`（`index-CFScTp_J.js` / `index-DplsdIs5.css`）。若之后重建 `dist/`，须用同一命令重测。
- 本轮原始逐次 JSON、临时测量脚本与 `REPORT.md` 位于临时目录 `.tmp-mobile/`（**未入库，随后清理**）；本文主表已覆盖关键数据，person/home 的逐次值见附录。

## 8. 本轮临时 harness 与复现存档

### 8.1 构建（GitHub Pages 同款 base）

```bash
# bash / GitHub Actions
VITE_BASE=/Academic-Profiles/ pnpm build
```

```powershell
# PowerShell
$env:VITE_BASE='/Academic-Profiles/'; pnpm build
```

`pnpm build` 会重新生成 `public/data/`（`p/*.json`、`timeline.json`、`search.json`）与 `src/generated/index.json`；构建后的 `dist/` 即 AFTER。BEFORE 本轮使用临时目录 `.tmp-mobile/live-snapshot/`（从线上抓取的旧构建镜像，未入库，随后清理）；长期复现时需用同一镜像方法自行抓取旧构建，本仓库不再保留该快照。

### 8.2 本轮临时测量台（未入库，仅存档）

> `.tmp-mobile/measure.mjs`、`report.mjs` 是本轮一次性 CDP 测量台，**不随仓库提交、随后会被清理**；以下命令仅作本轮存档，不是长期可复现的仓库入口（脚本不存在时无法直接运行）。需要长期复现时，请按下方“手工复现要点”用 DevTools 或自备 CDP 脚本复刻。脚本只写 `.tmp-mobile/`，不修改 `dist/`、`src/`、`public/`、`package.json`。

```powershell
# BEFORE（本地镜像；回放原始线上 BEFORE 文件）
node .tmp-mobile/measure.mjs --label=before-local-mirror --dist=.tmp-mobile/live-snapshot --url=http://127.0.0.1:4188/Academic-Profiles/ --profiles=slow,4g --scenarios=person,home,timeline,relations,compare,search --runs=3 --secondary-runs=1 --shots=auto
node .tmp-mobile/measure.mjs --label=before-local-mirror-extra --dist=.tmp-mobile/live-snapshot --url=http://127.0.0.1:4188/Academic-Profiles/ --profiles=slow,4g --scenarios=person,herbert,compare,search --runs=1 --secondary-runs=1 --shots=auto

# AFTER（直接服务 final dist，URL 与 BEFORE 同构）
node .tmp-mobile/measure.mjs --label=after-local --dist=dist --base-path=/Academic-Profiles --url=http://127.0.0.1:4188/Academic-Profiles/ --profiles=slow,4g --scenarios=person,herbert,home,timeline,relations,compare,search --runs=3 --secondary-runs=1 --runs-home=1 --shots=auto
node .tmp-mobile/measure.mjs --label=after-home-n3 --dist=dist --base-path=/Academic-Profiles --url=http://127.0.0.1:4188/Academic-Profiles/ --profiles=slow,4g --scenarios=home --runs=3 --shots=none

# 从 results/*.summary.json 重新生成汇总报告
node .tmp-mobile/report.mjs
```

手工复现要点（没有该脚本时）：用带 gzip 的静态服务器托管 `dist/`（URL 前缀 `/Academic-Profiles/`），Chrome DevTools 切到 390×844、DPR 2、Android UA 的移动设备，Network 设为 Slow 4G/自定义限速（80KiB/s 下 / 30KiB/s 上 / 150ms RTT 与 200KiB/s / 96KiB/s / 150ms），勾选 Disable cache，硬刷新后按 §3.3 的选择器记录“首次出现且非空”的时间，并用 DevTools 的传输大小与请求数核对。

### 8.3 相关文件（仓库内）

- 数据生成：`scripts/build-content.mjs`、`scripts/lib/search-index.mjs`、`scripts/lib/content.mjs`、`scripts/lib/config.mjs`
- 运行时加载：`src/data.tsx`（`loadPersonDetail` / `loadTimelineData` / `loadSearch` / `dataUrl`）、`src/types.ts`、`src/components/RouteLoading.tsx`
- 按需数据：`public/data/p/*.json`、`public/data/timeline.json`、`public/data/search.json`
- 截图：`docs/screenshots/mobile-home.png`、`docs/screenshots/person.png`（新版首屏）、`docs/screenshots/person-dark.png`

## 附录：person / home 逐次值（n=3）

| 场景 | BEFORE ready ms（逐次） | AFTER ready ms（逐次） | BEFORE wire / 请求 | AFTER wire / 请求 |
| --- | --- | --- | --- | --- |
| 人物页 · 马基雅维利（slow） | 14,393.9 · 14,415.2 · 14,438.2 | 2,909.9 · 2,920.6 · 2,900 | 1,124,125 / 6 | 209,637 / 6 |
| 人物页 · 马基雅维利（4G） | 6,229.6 · 6,261.5 · 6,284.8 | 1,514.7 · 1,530.2 · 1,543.5 | 1,124,125 / 6 | 209,637 / 6 |
| 首页（slow） | 2,918.5 · 2,847.1 · 2,844 | 2,780.1 · 2,771.9 · 2,747.5 | 1,124,125 / 6 | 198,664 / 5 |
| 首页（4G） | 1,765 · 1,590.9 · 1,602 | 1,571.9 · 1,563.5 · 1,519.3 | 1,124,125 / 6 | 198,664 / 5 |

- BEFORE 人物页 spinner 逐次（slow）11,921.1 · 11,950.9 · 11,934.4 ms；AFTER 386.5 · 378.5 · 372.7 ms（4G：4,972.4 · 5,006.5 · 4,989.2 → 260.5 · 273.5 · 276.7 ms）。
- 其余场景每 profile 仅 1 次，数值即主表所列；原始逐次字段（每请求 URL/status/wire bytes/start/end、FCP、LCP、longtask、console/exception 等）见本轮临时目录 `.tmp-mobile/results/*.json`（未入库，随后清理）。

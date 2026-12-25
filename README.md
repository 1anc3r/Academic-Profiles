# 学术人物志 Academic Profiles

学术人物志是一个只读的静态知识网站： 将 `content/*.md` 中的人物档案（Markdown）编译为静态、无后端、可离线部署的类 wiki 站点，提供人物页、时间轴、关系网、对照表与全站搜索。

- **纯静态**：Vite + React + TypeScript，哈希路由（`#/p/…`），可部署到 GitHub Pages、对象存储或任意静态服务器。
- **无后端、无账号、无追踪**：轻量索引、关系边、生卒年在构建时生成并内联；正文、时间轴、检索语料拆为静态 JSON 按需加载。运行时不收集访问数据。
- **原文不动**：构建脚本只读 `content/*.md`，转为结构化 JSON；部署不暴露档案原件。

## 快速开始

```bash
pnpm install
pnpm dev        # 编译内容并启动 http://localhost:5173
pnpm build      # 编译内容 + 结构校验 + tsc + vite build → dist/
pnpm preview    # 预览 dist/
```

`pnpm build` 依次执行：

1. `scripts/build-content.mjs`：将 `content/config.md` 映射同步到 `src/site.config.json`，解析档案生成全量数据 `src/generated/site.json`、轻量索引 `src/generated/index.json` 及 `public/data/` 按需数据；
2. `scripts/check-content.mjs`：校验五段齐全、表格列数一致、无残留标记、关系端点存在、代表著作可匹配，不通过即失败；
3. `tsc --noEmit` 与 `vite build`：打包入口（内联轻量索引）与 CSS，`public/` 原样复制到 `dist/`。

构建产物：

| 文件 | 内容 | 体积（约） |
| --- | --- | --- |
| `src/generated/site.json` | 全量数据，仅供脚本与校验，不进前端 | 7.5 MB |
| `src/generated/index.json` | 人物、流派、时期、关系边、统计、`dataVersion`，随入口内联 | 247 KB / 58 KB gzip |
| `public/data/p/<slug>.json` ×100 | 单人正文 | 23–75 KB（中位 38 KB）/ 5–25 KB gzip（中位约 10 KB） |
| `public/data/timeline.json` | 时间轴紧凑著作数据 | 54 KB / 20 KB gzip |
| `public/data/search.json` | 紧凑检索语料，运行时重建索引 | 74 KB / 27 KB gzip |

## 功能

当前运行示例收录**公共管理领域 100 位人物、15 个流派、9 个学术时期、409 组库内关系，正文合计 548,340 字**；兼容**其他学科**，按「[新增一位人物](#新增一位人物)」操作。「[关系口径](#关系口径)」见下文。

### 首页

![首页](docs/screenshots/home.png)

人物卡片按生年排序、宽屏多列/窄屏单列；卡片展示中英文名、生卒年、流派、一句话定位、著作数与唯一关联人物数。流派、时期通过按钮筛选，无需输入。

### 人物详情页

![档案顶部](docs/screenshots/person.png)
![生平年表](docs/screenshots/person-timeline.png)
![学术著作](docs/screenshots/person-works.png)
![学术脉络与关系](docs/screenshots/person-relations.png)

- 路由 `#/p/…`；左侧目录随滚动高亮，底部可跳转上/下一位。
- 生平时间轴位于年表上方，著作时间轴位于著作表上方：空心点为著作、实心点为代表著作（可多部）；悬停显示详情。两图共用时间视野（生卒年、年表事件、著作年份并集）与时期带，同年份纵向对齐；卒年待考以虚线表示。
- 学术脉络以四方图展示**渊源（上）、影响（下）、合作（左）、竞争（右）**，四组默认折叠；组标题显示库内人数，有库外人物时另标「库外 N」，图中央显示「库内 N 人 · 库外 M 人」。
- 同一对人物只归入优先级最高的一组：**渊源 > 影响 > 合作 > 竞争**。库内人物可点击跳转；档案中出现但本库无档案者标「库外」，点击跳转必应搜索，不画线、不计入。
- 四方图下方按四类逐条给出档案中的关系说明；四方图中央人数与首页卡片、关系网同为「库内唯一关联人物数」口径。

### 时间轴

![时间轴默认视图](docs/screenshots/timeline.png)
![选中人物](docs/screenshots/timeline-selected.png)

- 路由 `#/timeline`；左侧为图表，右侧为读图说明、学术锚点速查与时期配色。
- 一次显示 10 行人物，姓名位于横条左端、随条移动，靠近右边界时自动右对齐；纵向滑块翻人物、横向滑块移时间；结果不足 10 人时图表收缩、纵向滑块置灰。
纵向滑块默认居中，如：100 位人物，时间轴默认展示 100/2+10/2=45~55 位人物；人物按代表著作发表年份归入对应时期，配色为出生所在时期；多部代表作取最早一部，落在转折点上归入后一时期。圆点为著作，实心点为全部代表作。
- 选中人物后，右侧显示基本信息、「打开档案 / 取消选中」及可折叠的生平年表、著作列表。
- 搜索框用于**定位**：姓名/英文名/别名过滤人物。流派、时期通过按钮筛选，无需输入。
- 支持拖动平移、滚轮缩放、点击查看详情；移动端，单指滑动交给页面，双指拖动平移、双指缩放；右上角提供缩放与复位按钮。

### 关系网

![关系网默认视图](docs/screenshots/relations.png)
![自我中心网络](docs/screenshots/relations-ego.png)

- 路由 `#/relations`；左侧为图表，右侧为读图说明、连线解释；
- 力导向图默认展示全库 100 人、409 组关系，同一对人物只画一条边（按优先级取类型），库外人物不画线、不计入；节点颜色表示流派，大小表示关系数；连线样式：渊源/影响为单向实线箭头（颜色随源流派）；合作为双向蓝色虚线；竞争为双向红色点线。
- 选中人物后，切换为自我中心网络，右侧显示基本信息、「打开档案 / 取消选中」及可折叠的四类关系分组（标题含库内/库外人数）；库内人物可跳转档案，库外人物跳转必应搜索。
- 搜索框用于**定位**：姓名/英文名/别名精确命中唯一人物时直接选中并切换为其中心网络，清空即取消选中（而非过滤其余人物）。流派、时期、关系通过按钮筛选，无需输入。
- 支持拖动平移、滚轮缩放、点击查看详情；移动端，单指滑动交给页面，双指拖动平移、双指缩放；右上角提供缩放与复位按钮。

### 对照表

![人物选择器](docs/screenshots/compare-picker.png)
![对照表](docs/screenshots/compare.png)

- 可选 2–3 人，URL 形如 `#/compare?ids=herbert-simon,charles-lindblom,max-weber`，可分享收藏。
- 对比一句话定位、历史坐标、核心问题、核心贡献、学术思想、代表著作、学术脉络（含库外人物）。
- 选满 3 人后再点新人物自动替换最早选中者；再次点击已选人物可取消，也可清空重选；不足 2 人时提示继续选择。
- 选择器支持按姓名、英文名、拼音或著作搜索；库外人物同样跳转必应搜索、不计入关系。
- 体验类似汽车参数对比，适合西蒙与林德布洛姆、威尔逊与古德诺等成对比较。

### 关于

![关于页](docs/screenshots/about.png)

路由 `#/about`，说明站点定位与四项作用：**整理**（五段体例）、**演变**（生平与著作时间轴）、**连接**（四类关系网）、**对照**（同表读同一问题）。

三项声明：数据收集自互联网，事实以原始出版物为准；流派与时期为编者编排（时期按代表作年份归入），不代表人物本人认同；关系仅收录档案明确写出的记录，不做推断。页脚注明无后台、无账号、不收集访问数据。

### 全站搜索

![搜索浮层](docs/screenshots/search.png)

- 任意页面按 `/` 或 `Ctrl/⌘ + K`，或点击页头搜索按钮呼出；`Esc` 或点击空白关闭。
- 覆盖中英文姓名、别名、拼音、著作、思想、流派；结果按人物分组，标注命中类型（档案/著作/思想/流派）并高亮关键词。
- 支持 ↑/↓ 选择、Enter 打开、鼠标悬停点击；打开档案进入人物页，打开著作/思想定位到对应条目并高亮，打开流派回到首页筛选。
- 语料为构建期生成的 `search.json`，浏览器内重建索引；浮层打开时按需加载，失败可关闭重开重试。

### 主题与移动端

![深色主题](docs/screenshots/person-dark.png)

- **深色主题**：页头月亮/太阳按钮切换；首次访问跟随系统 `prefers-color-scheme`，选择存于 `localStorage`（`ap-theme`）。

<img src="docs/screenshots/mobile-home.png" width="320" alt="移动端首页（390×844，2x 像素比）：顶部品牌、搜索与主题按钮，主视觉、数据统计、筛选与底部五个标签" />

- **移动端**：顶部仅保留品牌、搜索、主题按钮，主导航收为底部「人物/时间轴/关系网/对照/关于」五个标签；统计、筛选与卡片自动适配窄屏。

## 关系口径

站内「关系数」统一指**库内唯一人物对**：两位在库人物间只要有至少一条带类型关系记录即计 1 组；同一对无论记录多少条、方向如何，只计 1 组。当前 100 人共 **409 组**。

- 档案原文带类型记录（渊源/影响/合作/竞争，按「类型+起点+终点」去重）共 **553 条**；另有 **677 条**指向库外人物，库外人物不画线、不计入。
- 同一对人物同时命中多类或多条记录时，按 `渊源 > 影响 > 合作 > 竞争` 取一条；关系网连线、关系树归组、选中分栏、对照表脉络均用此合并结果。
- 首页「关系 409」与关系网显示的是当前筛选下的唯一人物对数；人物卡片、关系树人数为该人物的唯一关联人物数（如西蒙为 33，而涉及他的原始记录有 42 条）。
- 数据总览：100 人 · 15 流派 · 9 时期 · 409 组库内关系 · 553 条类型记录 · 677 条库外记录 · 548,340 字（字数按当前正文重新统计）。

口径定义见 `src/data.tsx` 与 `scripts/lib/content.mjs`。

## 新增一位人物

1. 档案放入 `content/`，接受标准 Markdown（`#`/`##` 标题、`>` 引语可选、`**` 强调）。
2. 标题写在 frontmatter `title` 或首行 `# H1`（推荐 `中文名（English Name，生卒年）`）；均无则退回文件名。
3. 正文沿用五段体例（`一、定位` … `五、学术脉络与关系`）。
4. 在 `content/config.md` 的流派映射表登记流派，在时期与锚点映射表登记时期、锚点。
5. 「三、学术著作」表中把代表作**整行加粗**（至少 1 部）。
6. 运行 `pnpm build`，首页、时间轴、关系图、搜索语料自动收录。

**代表著作**：`src/site.config.json` 中 `representative` 为数组，支持多部：

```json
"representative": [
  { "title": "理想国", "year": -380 },
  { "title": "法律篇", "year": -350 }
]
```

- 来源优先级：著作表加粗行 → 配置中登记但未加粗的条目（按标题前缀回填）→ 均无则为空数组，校验报错。
- `pnpm content` 用加粗行重写 `representative`，同时保留手工补充的未加粗条目，两种方式可混用。
- 按年份升序；缺年份保留 `null`，页面只显示书名。
- 学术时期（时期带颜色）由最早一部代表作年份决定；时间轴、对照表、人物页均列出全部代表作。

**拼音搜索**：由 `pinyin` 字段（`full` 全拼、`initials` 首字母）提供，`pnpm content`/`build` 时按中文姓名自动生成（无声调，`full` 以空格分隔音节）并写回配置：

```json
"pinyin": { "full": "he bo te xi meng", "initials": "hbtxm" }
```

已填拼音原样保留，便于修正多音字；修改中文名后将该字段清空为 `{ "full": "", "initials": "" }` 再构建即可重算；姓名无汉字或结果为空时校验提示。

## 目录

```
content/                   原始人物档案（单一事实来源）
scripts/
  build-content.mjs        解析档案，生成索引、关系边与按需数据
  check-content.mjs        构建期结构校验
  screenshot.mjs           README 截图（Chrome headless + CDP，可复跑）
  lib/                     解析、配置同步、拼音与检索语料
src/
  data.tsx                 索引与按需加载层（loadPersonDetail / loadTimelineData / dataUrl 等）
  types.ts                 PersonIndex、PersonDetails、TimelinePayload 等类型
  lib/                     路由、搜索、力导向布局、文本工具
  site.config.json         映射表与站点配置（由 config.md 同步）
  pages/                   Home / Person / Timeline / Relations / Compare / About / NotFound
  components/              头部、底部标签、筛选、卡片、时间轴、关系图、搜索浮层、主题切换等
  generated/               构建产物（已 gitignore）
public/
  favicon.svg
  data/                    按需数据（需提交；随 build 复制到 dist/data/）
docs/
  PERFORMANCE.md           移动端限速实测与复现要点
  screenshots/             README 截图（由 screenshot.mjs 生成）
```

## 加载与性能

数据分两层：入口内联轻量索引 + `public/data/` 按需文件。首屏只加载入口 JS/CSS 与索引，各页面只取所需 JSON。入口 JS 约 564 KB raw / 158 KB gzip，CSS 约 40 KB raw / 8.4 KB gzip，不再有 `details`/`search` 大分包。

**各页策略**

- **首页/关于**：仅用内联索引；除空闲 1.2s 后预取 `search.json` 外无额外请求。
- **人物页**：头部信息来自索引立即显示，正文只取 1 个 `p/<slug>.json`（中位约 10 KB gzip）；悬停或聚焦链接时预热，点击复用在途 Promise，不重复请求。
- **时间轴**：先取 `timeline.json` 绘图；选中人物后再取其正文填充右侧年表与著作，切换时先显示索引中的姓名、生卒年与定位。
- **关系网**：默认全图仅靠索引；选中人物仅在有库外关联（`externalCount > 0`）时取正文补全库外名单与说明。
- **对照表**：选择器只读索引；选定后并行取所选人物正文（缓存命中跳过），不加载整库。
- **搜索/筛选**：`search.json` 在空闲约 1.2s 后预取（`requestIdleCallback`，超时 1.5s），打开浮层时立即加载；时间轴、关系网、对照页后台预加载，完成后自动刷新筛选结果。语料未就绪时输入框显示加载提示，就绪后自动出结果。

**缓存与失败处理**

- 按需 URL 由 `dataUrl()` 拼成 `data/<file>?v=<dataVersion>`；内容不变则长期命中 HTTP 缓存。
- 每个文件模块级缓存并对在途请求去重，`loadPersonDetail`、`loadTimelineData`、`loadSearch` 并发调用共享同一 Promise；失败清缓存，重试重新发起；预热失败静默忽略。
- 失败只影响局部：人物页正文、时间轴图表与右侧面板、关系网库外面板、对照表、搜索浮层各自显示错误与「重试」，已就绪内容不受影响。

**实测对比**（390×844、Chrome 160 CDP 本地镜像限速，详见 [docs/PERFORMANCE.md](docs/PERFORMANCE.md)）：slow（下行 80 KiB/s、上行 30 KiB/s、150 ms RTT）下人物页深链内容就绪 14,415 → 2,910 ms（4.95×），路由 spinner 11,934 → 379 ms，整窗口传输 1,124,125 → 209,637 B（−81.4%）；4G 下 6,262 → 1,530 ms（4.09×）。首页首屏基本持平，但整窗口传输均下降约 82%；搜索「输入→首行」slow 下 1,035 → 156 ms。以上为可复现实验，不等同真机网络。

## 部署到 GitHub Pages

仓库已带 `.github/workflows/deploy.yml`：

1. 新建仓库（建议 `pa-persona-wiki`），推送本目录到 `main`；
2. **Settings → Pages → Source** 选择 **GitHub Actions**；
3. 等待 workflow 完成，地址为 `https://<用户名>.github.io/pa-persona-wiki/`。

workflow 以 `VITE_BASE=/<仓库名>/` 注入子路径，无需手改 `vite.config.ts`；部署到用户主页根路径或自定义域名时设 `VITE_BASE=/`。`public/data/` 随仓库提交，workflow 每次 build 重新生成并随 `dist/` 发布。

## 命令速查

| 命令 | 作用 |
| --- | --- |
| `pnpm content` | 仅重新编译内容，生成 `index.json` 与 `public/data/` |
| `pnpm check` | 仅跑结构校验 |
| `pnpm build` | 生成数据 → 校验 → `tsc` → `vite build` → `dist/` |
| `pnpm preview` | 预览 `dist/` |
| `pnpm shot` | 重拍 README 截图到 `docs/screenshots/` |

截图脚本基于本机 Chrome（headless + CDP，零额外依赖），默认托管 `dist/` 于 `127.0.0.1:4174`、CDP 端口 `9444`，结束后清理临时配置；请先 `pnpm build`，勿用 `pnpm preview` 端口。常用选项：`--list`、`--only=home,timeline`、`--dist=<目录>`、`--out=<目录>`、`--keep-profile`，`--help` 查看全部。

## 说明

- 分支与引用均来自档案原文；引语可选，若为概括性引语页面标注「非原文」。
- 流派分组、学科时期、时间轴锚点为编者编排，不代表人物本人认同。
- 站点不写入、不修改 `content/`；索引与按需数据均在构建期生成。
- README 截图仅用于文档展示，站点运行不依赖截图脚本。
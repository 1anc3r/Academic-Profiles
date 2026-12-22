import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { buildSite } from "./lib/content.mjs";
import { syncConfig } from "./lib/config.mjs";
import { buildSearchPayload } from "./lib/search-index.mjs";

const root = process.cwd();

const synced = syncConfig(root);
if (synced.warnings.length) {
  console.log(`配置提示（${synced.warnings.length}）：`);
  for (const w of synced.warnings) console.log(`  · ${w}`);
}
console.log(
  `✓ 已从 content/config.md 同步配置：${synced.cfg.people ? Object.keys(synced.cfg.people).length : 0} 人 · ${synced.cfg.groups.length} 流派 · ${synced.cfg.milestones.length} 个锚点`,
);

const { site, errors, warnings, cfg } = buildSite(root);

if (warnings.length) {
  console.log(`\n提示（${warnings.length}）：`);
  for (const w of warnings) console.log(`  · ${w}`);
}

if (errors.length) {
  console.error(`\n内容存在 ${errors.length} 处错误，构建终止：`);
  for (const e of errors) console.error(`  × ${e}`);
  process.exit(1);
}

const outDir = join(root, "src", "generated");
mkdirSync(outDir, { recursive: true });

/* ───────────────────────────── 前端数据拆分（构建期编译） ─────────────────────────────
   以前：index.json（内联）+ details.json（3.9MB，所有非首页路由共用）+ search.json（0.48MB），
   移动端进入人物档案必须等 details + search 全部下载（约 960KB gzip → 10s+ 白屏）。
   现在：
   · src/generated/index.json：轻量索引（约 60KB gzip），随入口内联，首屏/首页/关系网直出；
   · public/data/p/<slug>.json：每人正文（中位 ~20KB raw / ~5KB gzip），按需加载；
   · public/data/timeline.json：时间轴图表所需的紧凑著作数据（约 44KB raw / 20KB gzip）；
   · public/data/search.json：检索语料（约 74KB raw / 27KB gzip），懒加载 + 闲时预取；
   · src/generated/site.json：全量数据（供工具/校验脚本使用，不进入前端）。
   关系口径的唯一真源仍在 scripts/lib/content.mjs；本文件只做字段拆分与产物生成。
   public/data/ 是构建产物但需要提交到仓库（GitHub Pages 直接托管静态 dist，CI 只跑 build）。 */

/** 拆到单人正文文件的大字段（人物正文）。 */
const HEAVY_KEYS = new Set([
  "representative",
  "quote",
  "context",
  "coreQuestion",
  "coreContribution",
  "coreQuestions",
  "coreContributions",
  "sections",
  "timeline",
  "works",
  "thoughts",
  "relations",
  "externalRelations",
]);

const groupById = new Map(site.groups.map((g) => [g.id, g]));

const index = {
  ...site,
  people: [],
  /* dataVersion 在内容哈希算完后补在末尾。 */
};
const details = {};
const seenGroups = new Set();

for (const person of site.people) {
  const base = {};
  const detail = {};
  for (const [key, value] of Object.entries(person)) {
    if (HEAVY_KEYS.has(key)) detail[key] = value;
    else base[key] = value;
  }
  const group = groupById.get(person.group);
  const externalCount = Object.values(person.externalRelations).reduce((n, list) => n + list.length, 0);
  index.people.push({
    ...base,
    workCount: person.works.length,
    cardLine: person.oneLiner || (person.context ?? "").slice(0, 90),
    externalCount,
  });
  details[person.slug] = detail;
  if (group) seenGroups.add(group.id);
}

/* 时间轴图表：每人只保留 [年份文案, 书名, 排序年, 是否代表著作]。 */
const timeline = { works: {} };
for (const person of site.people) {
  timeline.works[person.slug] = person.works.map((work) =>
    work.representative
      ? [work.year, work.title, work.sortYear, 1]
      : [work.year, work.title, work.sortYear],
  );
}

/* 检索语料：紧凑 payload（与 index.people 顺序对齐），由 scripts/lib/search-index.mjs 生成；
   前端 src/lib/search.ts 拉取后按 index + 此 payload 重建与旧版完全一致的检索条目。 */
const searchPayload = buildSearchPayload(site);

/* 数据版本：对全部前端数据内容取哈希；任何内容变化都会让 ?v= 变化，从而绕过 CDN/浏览器缓存。 */
const hash = createHash("sha256");
hash.update("index:");
hash.update(JSON.stringify(index));
hash.update("\ntimeline:");
hash.update(JSON.stringify(timeline));
hash.update("\nsearch:");
hash.update(JSON.stringify(searchPayload));
hash.update("\ndetails:");
for (const person of site.people) {
  hash.update(person.slug);
  hash.update(":");
  hash.update(JSON.stringify(details[person.slug]));
}
const dataVersion = hash.digest("hex").slice(0, 12);
index.dataVersion = dataVersion;

/* 输出：src/generated/{site,index}.json + public/data/**。每次重建先清空 public/data，避免已删除人物残留。 */
const writeJson = (file, value) => {
  const text = JSON.stringify(value);
  writeFileSync(file, text + "\n", "utf8");
  return Buffer.byteLength(text, "utf8");
};

const siteText = JSON.stringify(site, null, 2) + "\n";
writeFileSync(join(outDir, "site.json"), siteText, "utf8");
const sizes = {
  index: writeJson(join(outDir, "index.json"), index),
  full: Buffer.byteLength(siteText, "utf8"),
  person: 0,
  personMax: 0,
  personMin: Infinity,
  timeline: 0,
  search: 0,
  people: 0,
};

const dataDir = join(root, "public", "data");
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(join(dataDir, "p"), { recursive: true });

for (const person of site.people) {
  const bytes = writeJson(join(dataDir, "p", `${person.slug}.json`), details[person.slug]);
  sizes.person += bytes;
  sizes.personMax = Math.max(sizes.personMax, bytes);
  sizes.personMin = Math.min(sizes.personMin, bytes);
  sizes.people += 1;
}
sizes.timeline = writeJson(join(dataDir, "timeline.json"), timeline);
sizes.search = writeJson(join(dataDir, "search.json"), searchPayload);

const kb = (n) => `${(n / 1024).toFixed(n >= 1024 * 100 ? 0 : 1)} KB`;
const gzKb = (path) => `${(gzipSync(readFileSync(path)).length / 1024).toFixed(1)} KB`;
const sizeNote = (label, path, bytes) => `${label} ${kb(bytes)} raw / ${gzKb(path)} gzip`;

const { stats } = site;
console.log(
  `✓ 解析 ${stats.persons} 份档案 → src/generated/site.json（${stats.persons} 人 · ${stats.groups} 流派 · ${stats.relations} 组关系（${stats.relationRecords} 条带类型关系记录）· ${stats.externalRelations} 条库外关联 · ${stats.chars.toLocaleString("zh-CN")} 字符 · 跨度 ${stats.spanStart}—${stats.spanLabel}）`,
);
console.log(`  关系口径：同一对人物只计 1 组关系；人物 relationCount = 库内唯一关联人物数`);
console.log(`  数据版本 dataVersion = ${dataVersion}`);
console.log(
  `  首屏索引：src/generated/index.json（随入口内联）${sizeNote("", join(outDir, "index.json"), sizes.index)}；全量 site.json（仅脚本用）${kb(sizes.full)}`,
);
console.log(
  `  按需正文：public/data/p/<slug>.json × ${sizes.people} 人，合计 ${kb(sizes.person)} raw；单人 ${kb(sizes.personMin)}–${kb(sizes.personMax)}（均值约 ${kb(sizes.person / sizes.people)}）`,
);
console.log(
  `  时间轴图表：public/data/timeline.json ${sizeNote("", join(dataDir, "timeline.json"), sizes.timeline)} · 检索语料：public/data/search.json ${sizeNote("", join(dataDir, "search.json"), sizes.search)}`,
);
console.log(
  `  说明：进入人物页只需入口 + 该人物的 1 个 JSON（不再下载全量正文与检索索引）；push 前请提交 public/data/ 变更（Vite 会原样复制到 dist/data/）。`,
);
console.log(`  配置：${cfg.site.title} / ${cfg.site.discipline}`);

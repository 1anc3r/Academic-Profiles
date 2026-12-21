import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSite } from "./lib/content.mjs";
import { syncConfig } from "./lib/config.mjs";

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
const outFile = join(outDir, "site.json");
writeFileSync(outFile, JSON.stringify(site, null, 2) + "\n", "utf8");

/* ───────────────────────────── 前端数据拆分（构建期编译索引） ─────────────────────────────
   site.json 保持全量（工具/测试/校验脚本继续使用，不进入前端 bundle）。
   前端入口只同步加载 index.json（轻量人物索引，约为全量数据的 1/13）；
   人物正文 details.json、检索语料 search.json 作为独立 chunk，由前端按需/闲时加载。
   关系口径的唯一真源仍在 scripts/lib/content.mjs；本文件只做字段拆分与检索索引预编译。 */

/** 拆到 details.json 的大字段（人物正文）。 */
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

const norm = (value) => value.toLowerCase().replace(/\s+/g, "");
const groupById = new Map(site.groups.map((g) => [g.id, g]));

const index = {
  ...site,
  people: [],
};
const details = {};
const searchEntries = [];
const searchDocs = [];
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

  /* ── 检索语料与人物检索字段：与 src/lib/search.ts 原运行时构建逻辑逐字段一致，前移到构建期 ── */
  const pinyinFull = person.pinyin.full ? norm(person.pinyin.full) : "";
  const pinyinInitials = person.pinyin.initials ? norm(person.pinyin.initials) : "";
  searchEntries.push({
    key: `${person.slug}:self`,
    slug: person.slug,
    kind: "档案",
    label: person.oneLiner || `${person.name}的档案`,
    haystack: norm([person.name, person.en, ...person.aliases, person.oneLiner, group?.name ?? ""].join(" ")),
    pinyin: norm(person.pinyin.full),
    initials: norm(person.pinyin.initials),
    rank: 0,
  });
  for (const work of person.works) {
    searchEntries.push({
      key: `${person.slug}:work:${work.title}`,
      slug: person.slug,
      kind: "著作",
      label: work.title,
      haystack: norm(`${work.title} ${work.year}`),
      pinyin: "",
      initials: "",
      rank: 2,
    });
  }
  for (const thought of person.thoughts) {
    searchEntries.push({
      key: `${person.slug}:thought:${thought.title}`,
      slug: person.slug,
      kind: "思想",
      label: thought.title,
      haystack: norm(thought.title),
      pinyin: "",
      initials: "",
      rank: 3,
    });
  }
  if (group && !seenGroups.has(group.id)) {
    seenGroups.add(group.id);
    searchEntries.push({
      key: `${person.slug}:group:${group.id}`,
      slug: person.slug,
      kind: "流派",
      label: group.name,
      haystack: norm(group.name),
      pinyin: "",
      initials: "",
      rank: 4,
      target: group.id,
    });
  }
  searchDocs.push([
    person.slug,
    {
      name: norm(person.name),
      en: norm(person.en),
      aliases: person.aliases.map(norm),
      oneLiner: norm(person.oneLiner),
      pinyinFull,
      pinyinInitials,
      works: person.works.map((work) => norm(work.title)),
      group: group ? norm(group.name) : "",
    },
  ]);
}

const files = {
  "index.json": index,
  "details.json": details,
  "search.json": { entries: searchEntries, docs: searchDocs },
};
const sizes = {};
for (const [name, value] of Object.entries(files)) {
  const text = JSON.stringify(value);
  writeFileSync(join(outDir, name), text + "\n", "utf8");
  sizes[name] = Buffer.byteLength(text, "utf8");
}
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;

const { stats } = site;
console.log(
  `✓ 解析 ${stats.persons} 份档案 → src/generated/site.json（${stats.persons} 人 · ${stats.groups} 流派 · ${stats.relations} 组关系（${stats.relationRecords} 条带类型关系记录）· ${stats.externalRelations} 条库外关联 · ${stats.chars.toLocaleString("zh-CN")} 字符 · 跨度 ${stats.spanStart}—${stats.spanLabel}）`,
);
console.log(`  关系口径：同一对人物只计 1 组关系；人物 relationCount = 库内唯一关联人物数`);
console.log(
  `  前端数据拆分：index.json（轻量索引，首屏同步）${kb(sizes["index.json"])} · details.json（人物正文，按需 chunk）${kb(sizes["details.json"])} · search.json（检索语料，已预编译）${kb(sizes["search.json"])} · 合计 ${kb(sizes["index.json"] + sizes["details.json"] + sizes["search.json"])}`,
);
console.log(`  配置：${cfg.site.title} / ${cfg.site.discipline}`);

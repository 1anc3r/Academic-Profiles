import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSite, listContentFiles, loadConfig } from "./lib/content.mjs";

const root = process.cwd();
const cfg = loadConfig(root);
const { site, errors, warnings } = buildSite(root);

const H2_ORDER = ["一、定位", "二、生平年表", "三、学术著作", "四、学术思想", "五、学术脉络与关系"];
const RESIDUAL = /(TODO|FIXME|<!--|\{\{|\}\}|```)/;
const LINK_OR_IMAGE = /(!?\[[^\]]*\]\([^)]*\))/;

const byName = new Map(listContentFiles(root).map((f) => [f.name, f]));

/* 额外静态检查：直接读原文，便于给出文件级提示 */
for (const [slug, person] of Object.entries(cfg.people)) {
  const file = byName.get(person.file);
  if (!file) continue;
  const md = readFileSync(file.path, "utf8");
  const lines = md.split(/\r?\n/);

  const h1 = lines.filter((l) => /^#\s+/.test(l));
  if (h1.length !== 1) errors.push(`${person.file} 的 H1 数量为 ${h1.length}，应为 1`);

  const h2 = lines.filter((l) => /^##\s+/.test(l)).map((l) => l.replace(/^##\s+/, "").trim());
  if (h2.length !== 5 || h2.some((t, i) => t !== H2_ORDER[i])) {
    errors.push(`${person.file} 的五个 H2 标题不符合固定顺序`);
  }

  const h3Count = lines.filter((l) => /^###\s+/.test(l)).length;
  if (h3Count < 10 || h3Count > 20) warnings.push(`${person.file} 的 H3 数量异常（${h3Count}）`);

  lines.forEach((line, idx) => {
    if (RESIDUAL.test(line)) warnings.push(`${person.file}:${idx + 1} 存在残留标记`);
    if (LINK_OR_IMAGE.test(line)) warnings.push(`${person.file}:${idx + 1} 出现链接或图片，档案应保持纯文本`);
  });
}

const slugByAlias = new Map();
for (const [slug, person] of Object.entries(cfg.people)) {
  for (const alias of [person.name, ...(person.aliases ?? [])]) {
    if (!alias) continue;
    if (slugByAlias.has(alias) && slugByAlias.get(alias) !== slug) {
      errors.push(`别名「${alias}」同时指向 ${slugByAlias.get(alias)} 与 ${slug}，关系抽取会产生歧义`);
    }
    slugByAlias.set(alias, slug);
  }
}

for (const person of site.people) {
  const { file } = cfg.people[person.slug];

  if (!person.representative.length) errors.push(`${file} 未匹配到代表著作（“三、学术著作”需至少一行加粗）`);
  if (!person.pinyin.full || !person.pinyin.initials) warnings.push(`${person.name} 的拼音为空，无法按拼音检索（检查姓名是否含汉字，或手工填写 pinyin）`);
  if (!person.oneLiner) warnings.push(`${person.name} 缺少「一句话定位」`);
  if (!person.quote.source) warnings.push(`${person.name} 的引语缺少出处行`);

  const years = person.works.map((w) => w.sortYear).filter((y) => y !== null);
  for (let i = 1; i < years.length; i++) {
    if (years[i] < years[i - 1]) {
      warnings.push(`${person.name} 的著作年份未按升序排列（第 ${i + 1} 部：${person.works.filter((w) => w.sortYear !== null)[i]?.title}）`);
      break;
    }
  }
  for (const w of person.works) {
    if (w.sortYear === null) warnings.push(`${person.name} 的著作年份不是数字：「${w.year} ${w.title}」`);
  }
  for (const t of person.timeline) {
    if (t.span) warnings.push(`${person.name} 的生平行含跨年区间：「${t.year}」`);
  }
  for (const [key, label] of [
    ["origins", "学术渊源"],
    ["influences", "学术影响"],
    ["collaborations", "同代学术合作"],
    ["competitions", "同代学术竞争"],
  ]) {
    if (cfg.people[person.slug] && person.sectionsFound.relations) {
      const sub = person.sections.find((s) => s.title.startsWith("五、"))?.subs.find((s) => s.title.includes(label));
      if (sub && person.relations[key].length === 0) {
        const external = person.externalRelations[key].length;
        warnings.push(
          external
            ? `${person.name} 的「${label}」没有库内条目，已列出 ${external} 位库外人物（不建关系边）`
            : `${person.name} 的「${label}」没有可识别的库内条目（正文保留）`,
        );
      }
    }
  }
}

/* 关系口径校验：stats.relations 必须是唯一人物对数，stats.relationRecords 必须等于带类型记录数，
   person.relationCount 必须等于该人物的唯一库内关联人数；三者互相自洽。 */
const pairKeyOf = (e) => (e.source < e.target ? `${e.source}|${e.target}` : `${e.target}|${e.source}`);
const uniquePairs = new Set(site.edges.map(pairKeyOf));
if (site.stats.relationRecords !== site.edges.length) errors.push("关系统计 relationRecords 与关系记录列表不一致");
if (site.stats.relations !== uniquePairs.size) errors.push("关系统计 relations 与唯一人物对数不一致");
if (site.stats.relations > site.stats.relationRecords) errors.push("唯一人物对数不应大于带类型关系记录数");
const neighboursBySlug = new Map(site.people.map((p) => [p.slug, new Set()]));
for (const e of site.edges) {
  neighboursBySlug.get(e.source)?.add(e.target);
  neighboursBySlug.get(e.target)?.add(e.source);
}
for (const e of site.edges) {
  const ids = new Set(site.people.map((p) => p.slug));
  if (!ids.has(e.source) || !ids.has(e.target)) errors.push(`关系边端点不在库内：${e.source} → ${e.target}`);
}
let relationCountSum = 0;
for (const p of site.people) {
  const unique = neighboursBySlug.get(p.slug).size;
  relationCountSum += p.relationCount;
  if (p.relationCount !== unique) {
    errors.push(`${p.name} 的 relationCount=${p.relationCount} 与唯一库内关联人数 ${unique} 不一致`);
  }
}
if (relationCountSum !== site.stats.relations * 2) {
  errors.push(`人物关系数之和 ${relationCountSum} 应等于唯一人物对数 ${site.stats.relations} 的 2 倍`);
}
for (const p of site.people) {
  for (const [key, list] of Object.entries(p.externalRelations)) {
    const seen = new Set();
    for (const r of list) {
      if (!r.name) errors.push(`${p.name} 的「${key}」存在无名库外人物`);
      if (!r.url.startsWith("https://cn.bing.com/search?q=")) {
        errors.push(`${p.name} 的库外人物「${r.name}」检索链接不合格：${r.url}`);
      }
      if (!r.url.endsWith(encodeURIComponent(r.query))) {
        errors.push(`${p.name} 的库外人物「${r.name}」检索词与链接不一致`);
      }
      const id = `${key}|${r.name}|${r.en}`;
      if (seen.has(id)) errors.push(`${p.name} 的「${key}」库外人物重复：${r.name}`);
      seen.add(id);
    }
  }
}

if (warnings.length) {
  console.log(`\n提示（${warnings.length} 项，不阻断构建）：`);
  for (const w of warnings) console.log(`  · ${w}`);
}

if (errors.length) {
  console.error(`\n校验失败（${errors.length} 项）：`);
  for (const e of errors) console.error(`  × ${e}`);
  process.exit(1);
}

const perPerson = site.people
  .map((p) => `\n  · ${p.name} ${p.relationCount}`);
console.log(
  `\n✓ 校验通过：${site.stats.persons} 份档案 · 5 段结构 · 2 张四列表 · ${site.stats.relations} 组关系（唯一人物对）· ${site.stats.relationRecords} 条带类型关系记录`,
);
console.log(`  各人关系数（库内唯一关联人物）：${perPerson}`);
console.log(`  时期分布：${site.periods.map((p) => `\n  · ${p.name} ${site.people.filter((x) => x.periodId === p.id).length}`)}`);

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listContentFiles, scanDossier, toRepresentatives } from "./content.mjs";
import { pinyinOf } from "./pinyin.mjs";

/* ------------------------------------------------------------------ *
 * content/config.md 是流派、时期、学术锚点与人物归属的源配置。
 * 每次 build 前由 build-content.mjs 调用 syncConfig()：
 *   - 解析 config.md 的四列表格，合并进 src/site.config.json；
 *   - 从每份档案“三、学术著作”里所有加粗条目解析代表著作（支持多部）；
 *   - 保留 site.config.json 里人工维护的 slug、别名、拼音、颜色与 site 元信息。
 * ------------------------------------------------------------------ */

const GROUP_IDS = {
  政治哲学: "political-philosophy",
  政治经济学: "political-economy",
  传统公共行政学: "traditional",
  管理主义: "managerialism",
  行为科学公共行政学: "behavioral-pa",
  行为科学: "behavioral",
  新公共行政学: "new-pa",
  政策科学: "policy",
  公共选择理论: "public-choice",
  新公共管理: "npm",
  新公共服务: "new-public-service",
  公共价值管理: "public-value",
  公共治理理论: "governance",
  中央与地方关系理论: "central-local",
  比较公共行政: "comparative-pa",
  未分派: "ungrouped",
};

const GROUP_COLORS = {
  "political-philosophy": "#8a6f4d",
  "political-economy": "#a1794f",
  traditional: "#5f7a6a",
  managerialism: "#9a7b4f",
  "behavioral-pa": "#7d6a86",
  behavioral: "#6b7c93",
  "new-pa": "#5f8585",
  policy: "#9a5f52",
  "public-choice": "#44536b",
  npm: "#8b5e3c",
  "new-public-service": "#57707a",
  "public-value": "#7a5a6b",
  governance: "#4f6b52",
  "central-local": "#6b5b4a",
  "comparative-pa": "#5d6e80",
  ungrouped: "#7a7468",
};

const PERIOD_COLORS = [
  "#8a6f4d",
  "#5f7a6a",
  "#6b7c93",
  "#7d6a86",
  "#5f8585",
  "#9a5f52",
  "#44536b",
  "#6d5b72",
  "#4f6b52",
];

function cells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isDivider(c) {
  return c.every((x) => /^:?-{2,}:?$/.test(x));
}

function tableRows(lines, headingKeyword) {
  const rows = [];
  let active = false;
  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      active = line.includes(headingKeyword);
      continue;
    }
    if (!active || !line.trimStart().startsWith("|")) continue;
    const row = cells(line);
    if (!row.length || isDivider(row)) continue;
    if (row[0] === "person" || row[0] === "period" || row[0] === "人物") continue;
    rows.push(row);
  }
  return rows;
}

function parsePeriodRange(raw) {
  // 允许负数年与 1-4 位数字：-440—1887、1700—1887、2010—至今（后者由调用方容错）
  const m = String(raw).match(/(-?\d{1,4})\s*[—–~～－-]\s*(-?\d{1,4})/);
  return m ? { start: Number(m[1]), end: Number(m[2]) } : null;
}

function cleanMilestoneLabel(text) {
  const book = text.match(/《[^》]+》/);
  if (book) return book[0];
  let t = text.trim().replace(/^[，,；;、\s]+/, "");
  const quote = t.match(/^(.+?)(提出|上台|发表|诞生)[“"]([^”"]+)[”"]/);
  if (quote) {
    const head = quote[1].replace(/(年|会议)$/, "会议");
    if (/会议|政府|战争|革命|运动/.test(head)) return head;
    return `${head}《${quote[3]}》`;
  }
  t = t.replace(/(提出|上台|诞生|发表).*$/, "").replace(/[，,；;、\s]+$/, "");
  return t;
}

function splitMilestones(raw) {
  const text = String(raw).replace(/》(?=\d{4})/g, "》；");
  const segments = text
    .split("；")
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const seg of segments) {
    const m = seg.match(/^(\d{4})年?\s*(.*)$/);
    if (m) {
      out.push({ year: Number(m[1]), label: cleanMilestoneLabel(m[2]) });
    } else if (out.length) {
      out[out.length - 1].label = `${out[out.length - 1].label}${cleanMilestoneLabel(seg)}`.trim();
    }
  }
  return out.filter((m) => m.label);
}

/** 人物—理论流派映射表只作为 config.md 缺项时的兜底归属。 */
function fallbackGroups(root) {
  const path = join(root, "content", "人物—理论流派映射表.md");
  const map = new Map();
  let md = "";
  try {
    md = readFileSync(path, "utf8");
  } catch {
    return map;
  }
  for (const line of md.split(/\r?\n/)) {
    if (!line.trimStart().startsWith("|")) continue;
    const row = cells(line);
    if (row.length < 2 || row[0] === "人物" || row[0].startsWith("---")) continue;
    const group = row[1].replace(/\*\*/g, "").trim();
    if (/^(流派|—|-|无)$/.test(group)) continue;
    if (row[0] && group) map.set(row[0].replace(/\*\*/g, "").trim(), group);
  }
  return map;
}

function shortLabel(label) {
  return label.replace(/时期$/, "").replace(/发展$/, "");
}

function slugOf(name) {
  return String(name)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function chineseSlug(name) {
  return String(name)
    .replace(/[^\p{Script=Han}A-Za-z0-9]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function englishVariants(en) {
  const raw = String(en || "").trim();
  if (!raw) return [];
  const out = new Set([raw]);
  const withoutInitials = raw.replace(/\b[A-Z]\.\s*/g, "").replace(/\s{2,}/g, " ").trim();
  if (withoutInitials && withoutInitials !== raw) out.add(withoutInitials);
  const tokens = withoutInitials.split(/\s+/).filter(Boolean);
  const surname = tokens[tokens.length - 1];
  if (surname && surname.length > 2 && !/^(jr|sr|ii|iii)\.?$/i.test(surname)) out.add(surname);
  return [...out];
}

function chineseShort(full) {
  const parts = String(full).split("·").filter(Boolean);
  if (parts.length < 2) return "";
  const last = parts[parts.length - 1].trim();
  return last.length >= 2 ? last : "";
}

export function syncConfig(root) {
  const warnings = [];
  const md = readFileSync(join(root, "content", "config.md"), "utf8");
  const lines = md.split(/\r?\n/);
  const existing = JSON.parse(readFileSync(join(root, "src", "site.config.json"), "utf8"));

  /* 1. 流派：按 config.md 的行顺序，保留同名旧 id 与颜色 */
  const groups = [];
  const groupIdByName = new Map();
  for (const row of tableRows(lines, "学术流派映射表")) {
    const name = row[1];
    if (!name || groupIdByName.has(name)) continue;
    const prev = existing.groups?.find((g) => g.name === name);
    const id = prev?.id ?? GROUP_IDS[name] ?? `group-${groups.length + 1}`;
    const color = prev?.color ?? GROUP_COLORS[id] ?? PERIOD_COLORS[groups.length % PERIOD_COLORS.length];
    groups.push({ id, name, color });
    groupIdByName.set(name, id);
  }

  /* 2. 时期与锚点：按起始年匹配旧配置，保留 id/short/color 与已校对标签 */
  const periods = [];
  const milestones = [];
  for (const row of tableRows(lines, "学术时期及学术锚点映射表")) {
    const range = parsePeriodRange(row[0]);
    if (!range) {
      warnings.push(`config.md 的时期行「${row.join(" | ")}」起止年无法识别，已跳过`);
      continue;
    }
    const label = row[1].trim();
    /* 起始年变了（例如 1400 → -440）时仍按名称继承 id 之外的 short/color */
    const prev =
      existing.periods?.find((p) => p.start === range.start) ??
      existing.periods?.find((p) => p.name === label);
    periods.push({
      id: prev?.start === range.start ? prev.id : `period-${range.start < 0 ? `m${Math.abs(range.start)}` : range.start}`,
      name: label,
      short: prev?.short ?? shortLabel(label),
      start: range.start,
      end: range.end,
      color: prev?.color ?? PERIOD_COLORS[periods.length % PERIOD_COLORS.length],
    });
    for (const m of splitMilestones(row[2] ?? "")) {
      if (milestones.some((x) => x.year === m.year)) continue;
      const old = existing.milestones?.find((x) => x.year === m.year);
      milestones.push({ year: m.year, label: old?.label ?? m.label });
    }
  }
  milestones.sort((a, b) => a.year - b.year);

  /* 3. 人物：config.md 的顺序优先，档案里多出的人追加到末尾 */
  const files = listContentFiles(root);
  const byFile = new Map(files.map((f) => [f.name, f]));
  const fallback = fallbackGroups(root);
  const entries = [];
  const seenFiles = new Set();

  for (const [name, groupName] of tableRows(lines, "学术流派映射表")) {
    if (!name) continue;
    const file = `${name}个人介绍.md`;
    if (!byFile.has(file)) {
      warnings.push(`config.md 登记了「${name}」，但没有对应档案，已跳过`);
      continue;
    }
    seenFiles.add(file);
    entries.push({ configName: name, file, groupName });
  }
  for (const f of files) {
    if (seenFiles.has(f.name)) continue;
    const configName = f.name.replace(/个人介绍\.md$/, "");
    warnings.push(`档案「${f.name}」不在 config.md 中，已按映射表归属补入`);
    entries.push({ configName, file: f.name, groupName: fallback.get(configName) ?? "" });
  }

  const usedSlugs = new Set();
  const people = {};
  const pending = [];

  for (const entry of entries) {
    const mdText = readFileSync(byFile.get(entry.file).path, "utf8");
    const scan = scanDossier(mdText);
    const fullName = scan.header?.name ?? entry.configName;
    const prev = existing.people
      ? Object.entries(existing.people).find(([, p]) => p.file === entry.file)
      : null;
    const prevSlug = prev?.[0];
    const prevCfg = prev?.[1];
    if (prevSlug) usedSlugs.add(prevSlug);

    const groupName = entry.groupName || fallback.get(entry.configName) || "";
    let groupId = groupIdByName.get(groupName);
    if (!groupId && groupName) {
      groupId = GROUP_IDS[groupName] ?? `group-${groups.length + 1}`;
      groups.push({
        id: groupId,
        name: groupName,
        color: GROUP_COLORS[groupId] ?? PERIOD_COLORS[groups.length % PERIOD_COLORS.length],
      });
      groupIdByName.set(groupName, groupId);
    }
    if (!groupId) {
      groupId = "ungrouped";
      if (!groupIdByName.has("未分派")) {
        groups.push({ id: "ungrouped", name: "未分派", color: GROUP_COLORS.ungrouped });
        groupIdByName.set("未分派", "ungrouped");
      }
    }

    let slug = prevSlug ?? "";
    const badSlug = !slug || /^person-\d+$/.test(slug) || /^\d{4}(-\d{4})?$/.test(slug);
    if (badSlug) {
      const fromEn = slugOf(scan.header?.en ?? "");
      slug = fromEn || chineseSlug(fullName);
    }
    if (!slug) slug = `person-${Object.keys(people).length + 1}`;
    let unique = slug;
    let n = 2;
    while (usedSlugs.has(unique) && prevSlug !== unique) unique = `${slug}-${n++}`;
    slug = unique;
    usedSlugs.add(slug);

    const boldWorks = (scan.boldWorks ?? [])
      .filter((w) => w.title && typeof w.year === "number")
      .map((w) => ({ title: w.title, year: w.year }));
    const prevReps = toRepresentatives(prevCfg?.representative);
    const representative = [...boldWorks];
    for (const rep of prevReps) {
      if (!representative.some((r) => r.title === rep.title)) representative.push(rep);
    }
    representative.sort((a, b) => {
      if (a.year === null) return 1;
      if (b.year === null) return -1;
      return a.year - b.year;
    });

    // 拼音：手上填过的原样保留（便于修正多音字），空着的按中文名自动生成
    const generated = pinyinOf(fullName);
    const keptPinyin = prevCfg?.pinyin?.full ? prevCfg.pinyin : null;
    if (!keptPinyin && !generated.full) {
      warnings.push(`「${fullName}」无法自动生成拼音，请在 site.config.json 里手工填写 pinyin`);
    }

    people[slug] = {
      file: entry.file,
      group: groupId,
      representative,
      aliases: [...(prevCfg?.aliases ?? [])],
      pinyin: keptPinyin ?? generated,
    };
    pending.push({ slug, fullName, en: scan.header?.en ?? "", shortName: chineseShort(fullName) });
  }

  /* 4. 别名：补全中文名/英文名/中文短名/英文姓，并剔除会跨人歧义的短名 */
  const aliasCount = new Map();
  const proposed = new Map();
  for (const p of pending) {
    const set = new Set(people[p.slug].aliases);
    set.add(p.fullName);
    for (const v of englishVariants(p.en)) set.add(v);
    if (p.shortName) set.add(p.shortName);
    const list = [...set].filter(Boolean);
    proposed.set(p.slug, list);
    for (const a of list) aliasCount.set(a, (aliasCount.get(a) ?? 0) + 1);
  }
  for (const p of pending) {
    const list = proposed
      .get(p.slug)
      .filter((a) => aliasCount.get(a) === 1 || a === p.fullName || a === p.en)
      .filter((a) => a && !/^\d{4}([—–-](\d{4})?)?$/.test(a) && !/^person-\d+$/.test(a));
    people[p.slug].aliases = list;
  }

  const cfg = {
    site: existing.site,
    periods,
    milestones,
    groups,
    people,
    corrections: existing.corrections ?? [],
  };

  writeFileSync(join(root, "src", "site.config.json"), JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return { cfg, warnings };
}

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/* ------------------------------------------------------------------ *
 * 解析：把档案 Markdown 拆成结构化数据。
 * 只支持档案实际使用的子集：H1/H2/H3、段落、有序/无序列表、表格、引用。
 * ------------------------------------------------------------------ */

const H2_ORDER = [
  "一、定位",
  "二、生平年表",
  "三、学术著作",
  "四、学术思想",
  "五、学术脉络与关系",
];

const CUE = /(学生|老师|同事|合作|影响|启发|继承|受[^。；]{0,12}影响|出自|师承|指导|纲领)/;

export function loadConfig(root) {
  return JSON.parse(readFileSync(join(root, "src", "site.config.json"), "utf8"));
}

export function listContentFiles(root) {
  const dir = join(root, "content");
  return readdirSync(dir)
    .filter((f) => f.endsWith("个人介绍.md"))
    .map((f) => ({ name: f, path: join(dir, f), size: statSync(join(dir, f)).size }));
}

function splitLines(md) {
  return md.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
}

function parseInline(text) {
  const out = [];
  let rest = text;
  const re = /\*\*([^*]+)\*\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(rest)) !== null) {
    if (m.index > last) out.push({ text: rest.slice(last, m.index) });
    out.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < rest.length) out.push({ text: rest.slice(last) });
  return out.map((s) => ({ ...s, text: s.text.replace(/\s+/g, " ").trim() })).filter((s) => s.text);
}

export function plainText(inl) {
  return inl.map((s) => s.text).join("");
}

function countChars(inl) {
  return inl.reduce((n, s) => n + s.text.replace(/\s/g, "").length, 0);
}

function makeCounter() {
  let chars = 0;
  return {
    add(inl) {
      chars += countChars(inl);
    },
    get value() {
      return chars;
    },
  };
}

function parseTableRow(line) {
  const s = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return s.split("|").map((c) => c.trim());
}

function isSeparatorRow(cells) {
  return cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseBlocks(lines, ctx) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^(##|###)\s/.test(line)) break;

    if (line.trimStart().startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].trimStart().startsWith("|")) {
        const cells = parseTableRow(lines[i]);
        if (!isSeparatorRow(cells)) rows.push(cells);
        i++;
      }
      if (rows.length) {
        const head = rows[0].map((c) => parseInline(c));
        const body = rows.slice(1).map((r) => r.map((c) => parseInline(c)));
        head.forEach((c) => ctx.counter.add(c));
        body.forEach((r) => r.forEach((c) => ctx.counter.add(c)));
        blocks.push({ t: "table", head, rows: body });
      }
      continue;
    }

    const ordered = /^(\d+)\.\s+/.test(line);
    const bullet = /^[-*]\s+/.test(line);
    if (ordered || bullet) {
      const items = [];
      while (i < lines.length) {
        const cur = lines[i];
        const mOrdered = cur.match(/^(\d+)\.\s+(.*)$/);
        const mBullet = cur.match(/^[-*]\s+(.*)$/);
        if (ordered && mOrdered) {
          items.push([mOrdered[2]]);
          i++;
        } else if (!ordered && mBullet) {
          items.push([mBullet[1]]);
          i++;
        } else if (
          cur.trim() &&
          !/^(##|###|\||[-*]\s|\d+\.\s|>)/.test(cur.trim()) &&
          items.length
        ) {
          items[items.length - 1].push(cur.trim());
          i++;
        } else {
          break;
        }
      }
      const parsed = items
        .map((parts) => parseInline(parts.join(" ")))
        .map((inl) => (ctx.counter.add(inl), { inl }))
        .filter((it) => it.inl.length);
      if (parsed.length) blocks.push({ t: "list", ordered, items: parsed });
      continue;
    }

    if (line.trimStart().startsWith(">")) {
      const parts = [];
      while (i < lines.length && lines[i].trimStart().startsWith(">")) {
        parts.push(lines[i].trimStart().replace(/^>\s?/, ""));
        i++;
      }
      const inl = parseInline(parts.join(" "));
      ctx.counter.add(inl);
      blocks.push({ t: "quote", inl });
      continue;
    }

    const para = [line.trim()];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(##|###|\||[-*]\s|\d+\.\s|>)/.test(lines[i].trim())
    ) {
      para.push(lines[i].trim());
      i++;
    }
    const inl = parseInline(para.join(" "));
    ctx.counter.add(inl);
    blocks.push({ t: "p", inl });
  }
  return blocks;
}

function parseSections(lines, ctx) {
  const sections = [];
  let cur = null;
  for (const line of lines) {
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      cur = { title: h2[1].trim(), blocks: [], subs: [], lines: [] };
      sections.push(cur);
      continue;
    }
    if (cur) cur.lines.push(line);
  }
  for (const sec of sections) {
    const subLines = [];
    let sub = null;
    for (const line of sec.lines) {
      const h3 = line.match(/^###\s+(.+)$/);
      if (h3) {
        if (sub) sec.subs.push(sub);
        sub = { title: h3[1].trim(), lines: [] };
        continue;
      }
      if (sub) sub.lines.push(line);
      else subLines.push(line);
    }
    if (sub) sec.subs.push(sub);
    sec.blocks = parseBlocks(subLines, ctx);
    delete sec.lines;
    sec.subs = sec.subs.map((s, idx) => {
      const blocks = parseBlocks(s.lines, ctx);
      return { title: s.title, blocks, id: `sub-${idx + 1}` };
    });
  }
  return sections;
}

function findSection(sections, prefix) {
  return sections.find((s) => s.title.startsWith(prefix));
}

function findSub(section, keyword) {
  return section?.subs.find((s) => s.title.includes(keyword));
}

function subPlain(section, keyword) {
  const sub = findSub(section, keyword);
  if (!sub) return "";
  const parts = [];
  for (const b of sub.blocks) {
    if (b.t === "p" || b.t === "quote") parts.push(plainText(b.inl));
    else if (b.t === "list") parts.push(b.items.map((item) => plainText(item.inl)).join("；"));
  }
  return parts
    .join(" ")
    .replace(/[。！？；]\s*；/g, (m) => m[0])
    .replace(/\s+/g, " ")
    .trim();
}

/** 把一个子标题下的有序列表逐条取出（不带序号），供对照表按原始顺序编号展示 */
function subItems(section, keyword) {
  const sub = findSub(section, keyword);
  if (!sub) return [];
  const items = [];
  for (const b of sub.blocks) {
    if (b.t !== "list") continue;
    for (const item of b.items) {
      const text = plainText(item.inl).replace(/\s+/g, " ").trim();
      if (text) items.push(text);
    }
  }
  if (!items.length) {
    const text = subPlain(section, keyword);
    if (text) items.push(text);
  }
  return items;
}

function parseYear(raw) {
  const m = String(raw).match(/(约)?(前)?\s*(\d{3,4})/);
  if (!m) return null;
  const year = Number(m[3]);
  return m[2] ? -year : year;
}

function formatYear(year) {
  return year < 0 ? `前${-year}` : String(year);
}

function parseHeader(line, ctx) {
  const m = line.match(/^#\s+(.+)$/);
  if (!m) return null;
  const title = m[1].trim();
  const inner = title.match(/^(.+?)（(.+)）$/);
  const name = inner ? inner[1].trim() : title;
  const rest = inner ? inner[2].trim() : "";
  const yearLike = /^(约?前?\d{3,4})\s*[—–-]\s*(约?前?\d{3,4})?\s*$/.test(rest);
  let en = "";
  let yearsRaw = "";
  if (yearLike) {
    yearsRaw = rest;
  } else {
    const parts = rest.split(/[，,]/).map((s) => s.trim());
    en = parts[0] || "";
    yearsRaw = parts.slice(1).join(" ");
  }
  const ym = yearsRaw.match(/(约?前?\d{3,4})\s*[—–-]\s*(约?前?\d{3,4})?/);
  const birth = ym ? parseYear(ym[1]) : null;
  const death = ym && ym[2] ? parseYear(ym[2]) : null;
  return { title, name, en, birth, death, yearsRaw };
}

export function cleanWorkTitle(title) {
  const book = String(title).match(/《([^》]+)》/);
  if (book) return book[1].trim();
  return String(title)
    .replace(/（[^）]*）/g, "")
    .replace(/\([^)]*\)/g, "")
    .trim();
}

/**
 * 代表著作归一化：配置里可以是单个对象、数组或 null，统一成 `{ title, year }[]`。
 * 年份允许为 null（原著标记了加粗但年份待考）。
 */
export function toRepresentatives(value) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const out = [];
  for (const item of list) {
    if (!item) continue;
    const title = cleanWorkTitle(item.title ?? "");
    if (!title) continue;
    if (out.some((r) => r.title === title)) continue;
    const year = typeof item.year === "number" ? item.year : parseYear(item.year ?? "");
    out.push({ title, year: Number.isFinite(year) ? year : null });
  }
  return out.sort((a, b) => {
    if (a.year === null) return 1;
    if (b.year === null) return -1;
    return a.year - b.year;
  });
}

/** 轻量扫描：只取 H1 信息与“三、学术著作”里全部加粗著作，供配置同步使用。 */
export function scanDossier(md) {
  const lines = splitLines(md);
  const header = parseHeader(lines.find((l) => /^#\s+/.test(l))?.trim() ?? "", null);
  const worksAt = lines.findIndex((l) => /^##\s+三、学术著作/.test(l));
  const boldWorks = [];
  if (worksAt !== -1) {
    let inTable = false;
    for (let i = worksAt + 1; i < lines.length; i++) {
      const line = lines[i];
      if (/^##\s+/.test(line)) break;
      if (!line.trimStart().startsWith("|")) continue;
      const cells = parseTableRow(line);
      if (isSeparatorRow(cells)) continue;
      inTable = true;
      if (cells.length < 2) continue;
      const titleInl = parseInline(cells[1]);
      if (!titleInl.some((s) => s.bold)) continue;
      const title = cleanWorkTitle(plainText(titleInl));
      if (!title || boldWorks.some((w) => w.title === title)) continue;
      boldWorks.push({ title, year: parseYear(cells[0]) });
    }
    if (!inTable) boldWorks.length = 0;
  }
  return { header, boldWorks };
}

export function parseProfile(md, slug, cfgPerson, cfg) {
  const ctx = { counter: makeCounter() };
  const lines = splitLines(md);
  const h1Lines = lines.filter((l) => /^#\s+/.test(l));
  const header = h1Lines.length ? parseHeader(h1Lines[0].trim(), ctx) : null;

  const quote = { text: "", source: "", paraphrased: false };
  const firstH2 = lines.findIndex((l) => /^##\s+/.test(l));
  const top = firstH2 === -1 ? [] : lines.slice(0, firstH2);
  const quoteLines = top.filter((l) => l.trimStart().startsWith(">"));
  if (quoteLines.length) {
    const texts = quoteLines.map((l) => l.trimStart().replace(/^>\s?/, ""));
    const sourceIdx = texts.findIndex((t) => t.startsWith("——"));
    quote.text = (sourceIdx === -1 ? texts : texts.slice(0, sourceIdx))
      .join(" ")
      .replace(/^[“"]/, "")
      .replace(/[”"]$/, "")
      .trim();
    quote.source = sourceIdx === -1 ? "" : texts[sourceIdx].replace(/^——\s*/, "").trim();
    quote.paraphrased = /概括|概述|大意/.test(quote.source);
    ctx.counter.add(parseInline(quote.text));
    ctx.counter.add(parseInline(quote.source));
  }

  const sections = parseSections(lines.slice(firstH2 === -1 ? 0 : firstH2), ctx);
  const SECTION_KEYS = ["loc", "life", "works", "thoughts", "relations"];
  sections.forEach((sec, i) => {
    sec.key = SECTION_KEYS[i] ?? `section-${i}`;
  });
  const loc = findSection(sections, "一、");
  const lifeSec = findSection(sections, "二、");
  const workSec = findSection(sections, "三、");
  const thoughtSec = findSection(sections, "四、");
  const relSec = findSection(sections, "五、");

  const timeline = [];
  const works = [];
  for (const b of lifeSec?.blocks ?? []) {
    if (b.t !== "table") continue;
    const head = b.head.map((c) => plainText(c));
    if (head[0] !== "年份") continue;
    for (const row of b.rows) {
      const cells = row.map((c) => plainText(c));
      const sortYear = parseYear(cells[0]);
      timeline.push({
        year: cells[0],
        age: cells[1] ?? "",
        event: cells[2] ?? "",
        significance: cells[3] ?? "",
        sortYear,
        span: /\d{4}\s*[—–-]\s*\d{4}/.test(cells[0]),
      });
    }
  }
  for (const b of workSec?.blocks ?? []) {
    if (b.t !== "table") continue;
    const head = b.head.map((c) => plainText(c));
    if (head[0] !== "年份") continue;
    for (const row of b.rows) {
      const cells = row.map((c) => plainText(c));
      works.push({
        year: cells[0],
        title: cells[1] ?? "",
        kind: cells[2] ?? "",
        summary: cells[3] ?? "",
        sortYear: parseYear(cells[0]),
        bold: row[1]?.some((s) => s.bold) ?? false,
      });
    }
  }

  /* 代表著作：档案里加粗的著作全部算，配置里登记但未加粗的按标题回填 */
  const cfgReps = toRepresentatives(cfgPerson.representative);
  const representatives = [];
  const repWorks = [];
  for (const w of works) {
    if (!w.bold) continue;
    const title = cleanWorkTitle(w.title);
    if (!title || representatives.some((r) => r.title === title)) continue;
    representatives.push({ title, year: w.sortYear ?? null });
    repWorks.push(w);
  }
  for (const rep of cfgReps) {
    if (representatives.some((r) => r.title === rep.title)) continue;
    const repNorm = rep.title.replace(/[《》\s]/g, "");
    const hit =
      works.find((w) => {
        const t = cleanWorkTitle(w.title).replace(/\s/g, "");
        return t === repNorm || t.startsWith(repNorm) || repNorm.startsWith(t);
      }) ?? null;
    if (hit) {
      if (!repWorks.includes(hit)) repWorks.push(hit);
      representatives.push({ title: cleanWorkTitle(hit.title) || rep.title, year: hit.sortYear ?? rep.year });
    } else {
      representatives.push({ title: rep.title, year: rep.year });
    }
  }
  for (const w of repWorks) w.representative = true;
  representatives.sort((a, b) => {
    if (a.year === null) return 1;
    if (b.year === null) return -1;
    return a.year - b.year;
  });

  const thoughts = (thoughtSec?.subs ?? []).map((s, i) => ({
    id: `thought-${i + 1}`,
    title: s.title,
    blocks: s.blocks,
  }));

  /* 关系：只解析五段的 (一)渊源 (二)影响 (三)合作 (四)竞争 列表项 */
  const REL_KINDS = [
    { key: "origins", type: "origin", title: "学术渊源", dir: "toSelf" },
    { key: "influences", type: "influence", title: "学术影响", dir: "fromSelf" },
    { key: "collaborations", type: "collaboration", title: "同代学术合作", dir: "both" },
    { key: "competitions", type: "competition", title: "同代学术竞争", dir: "both" },
  ];
  const allPeople = Object.entries(cfg.people).map(([s, c]) => ({ slug: s, ...c }));
  const aliasesOf = (p) => [p.name, ...(p.aliases ?? [])].filter(Boolean);
  const candidates = allPeople
    .filter((p) => p.slug !== slug)
    .map((p) => ({ slug: p.slug, names: aliasesOf(p).sort((a, b) => b.length - a.length) }));

  function peopleIn(text) {
    // 长名优先、重叠掩蔽：避免短别名命中长人名中的子串而误判他人
    // （如「德怀特·沃尔多」被「怀特」命中，凭空多出一条假关系边）
    const hits = [];
    for (const c of candidates) {
      for (const n of c.names) {
        if (!n) continue;
        const ascii = /^[\x20-\x7e]+$/.test(n);
        const wordOk = (i) => {
          if (!ascii) return true;
          const before = i === 0 ? "" : text[i - 1];
          const after = i + n.length >= text.length ? "" : text[i + n.length];
          const w = (ch) => ch && /[A-Za-z0-9]/.test(ch);
          return !w(before) && !w(after);
        };
        let idx = text.indexOf(n);
        while (idx >= 0) {
          if (wordOk(idx)) hits.push({ slug: c.slug, start: idx, end: idx + n.length });
          idx = text.indexOf(n, idx + 1);
        }
      }
    }
    // 音译专名的构词噪声：命中区间若落在下列词内部，则不是对本人物的指称
    // （怀特海 Whitehead、麦克史怀特 McSwite、德怀特 Dwight 之类）
    const NOISE = ["怀特海", "麦克史怀特", "史怀特", "德怀特", "奥利安·怀特"];
    const noisy = (h) => NOISE.some((w) => {
      let i = text.indexOf(w);
      while (i >= 0) {
        if (h.start >= i && h.end <= i + w.length) return true;
        i = text.indexOf(w, i + 1);
      }
      return false;
    });
    const kept = hits.filter((h) => !noisy(h));
    kept.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
    const taken = [];
    for (const h of kept) {
      if (taken.some((t) => h.start < t.end && t.start < h.end)) continue;
      taken.push(h);
    }
    return [...new Set(taken.map((h) => h.slug))];
  }

  const relations = { origins: [], influences: [], collaborations: [], competitions: [] };
  const seen = new Set();
  const pushRel = (kindKey, type, other, note, dir) => {
    let source;
    let target;
    if (dir === "toSelf") {
      source = other;
      target = slug;
    } else if (dir === "fromSelf") {
      source = slug;
      target = other;
    } else {
      const pair = [slug, other].sort();
      source = pair[0];
      target = pair[1];
    }
    const key = dir === "both" ? `${type}|${source}|${target}` : `${type}|${source}|${target}`;
    if (seen.has(key)) return;
    seen.add(key);
    relations[kindKey].push({ slug: other, type, note, dir, source, target });
  };

  for (const kind of REL_KINDS) {
    const sub = relSec?.subs.find((s) => s.title.includes(kind.title));
    if (!sub) continue;
    for (const b of sub.blocks) {
      if (b.t !== "list") continue;
      for (const item of b.items) {
        const inl = item.inl;
        const lead = inl.filter((s) => s.bold).map((s) => s.text).join("");
        const desc = plainText(inl);
        let hits = lead ? peopleIn(lead) : [];
        if (!hits.length && CUE.test(desc)) hits = peopleIn(desc);
        for (const other of hits) {
          if (other === slug) continue;
          pushRel(kind.key, kind.type, other, desc.slice(0, 140), kind.dir);
        }
      }
    }
  }

  const repYear = representatives.find((r) => r.year !== null)?.year ?? null;
  const period = pickPeriod(cfg.periods, repYear);
  const oneLiner = subPlain(loc, "一句话定位").replace(/\s+/g, " ").trim();
  const context = subPlain(loc, "历史坐标");
  const coreQuestion = subPlain(loc, "核心问题");
  const coreContribution = subPlain(loc, "核心贡献");
  const coreQuestions = subItems(loc, "核心问题");
  const coreContributions = subItems(loc, "核心贡献");

  return {
    slug,
    name: header?.name ?? slug,
    en: header?.en ?? "",
    aliases: cfgPerson.aliases ?? [],
    pinyin: cfgPerson.pinyin ?? { full: "", initials: "" },
    birth: header?.birth ?? null,
    death: header?.death ?? null,
    yearsDisplay: header
      ? `${header.birth !== null && header.birth !== undefined ? formatYear(header.birth) : "?"}—${header.death !== null && header.death !== undefined ? formatYear(header.death) : ""}`
      : "",
    yearsPending: !header || header.death === null || header.death === undefined,
    group: cfgPerson.group,
    periodId: period?.id ?? null,
    representative: representatives,
    quote,
    oneLiner,
    context,
    coreQuestion,
    coreContribution,
    coreQuestions,
    coreContributions,
    sections,
    timeline,
    works,
    thoughts,
    relations,
    relationCount: 0,
    chars: ctx.counter.value,
    sourceFile: cfgPerson.file,
    sectionsFound: {
      loc: Boolean(loc),
      life: Boolean(lifeSec),
      works: Boolean(workSec),
      thoughts: Boolean(thoughtSec),
      relations: Boolean(relSec),
    },
  };
}

function pickPeriod(periods, year) {
  if (!year) return null;
  if (periods.length && year < periods[0].start) return null;
  for (let i = periods.length - 1; i >= 0; i--) {
    const p = periods[i];
    if (year >= p.start && (year < p.end || i === periods.length - 1)) return p;
  }
  return null;
}

export function buildSite(root) {
  const cfg = loadConfig(root);
  const files = listContentFiles(root);
  const byFile = new Map(files.map((f) => [f.name, f]));
  const people = [];
  const errors = [];
  const warnings = [];

  const usedFiles = new Set();
  for (const [slug, person] of Object.entries(cfg.people)) {
    const file = byFile.get(person.file);
    if (!file) {
      errors.push(`配置引用的档案不存在：${person.file}（${slug}）`);
      continue;
    }
    usedFiles.add(person.file);
    const md = readFileSync(file.path, "utf8");
    const parsed = parseProfile(md, slug, person, cfg);
    people.push(parsed);
    for (const key of ["loc", "life", "works", "thoughts", "relations"]) {
      if (!parsed.sectionsFound[key]) errors.push(`${person.file} 缺少「${key}」对应段落`);
    }
  }
  for (const f of files) {
    if (!usedFiles.has(f.name)) warnings.push(`未在配置中登记的档案：${f.name}`);
  }

  people.sort((a, b) => (a.birth ?? 9999) - (b.birth ?? 9999));

  const bySlug = new Map(people.map((p) => [p.slug, p]));
  const edgeMap = new Map();
  for (const p of people) {
    for (const kind of ["origins", "influences", "collaborations", "competitions"]) {
      for (const r of p.relations[kind]) {
        if (!bySlug.has(r.slug)) continue;
        const key = `${r.type}|${r.source}|${r.target}`;
        if (!edgeMap.has(key)) {
          edgeMap.set(key, { type: r.type, source: r.source, target: r.target, note: r.note });
        }
      }
    }
  }
  const edges = [...edgeMap.values()];

  for (const p of people) {
    p.relationCount = edges.filter((e) => e.source === p.slug || e.target === p.slug).length;
  }

  const totalChars = people.reduce((n, p) => n + p.chars, 0);
  const years = people.map((p) => p.birth).filter(Boolean);
  const deaths = people.map((p) => p.death ?? new Date().getFullYear()).filter(Boolean);

  const site = {
    generatedWith: "scripts/build-content.mjs",
    site: cfg.site,
    periods: cfg.periods,
    milestones: cfg.milestones,
    groups: cfg.groups,
    stats: {
      persons: people.length,
      groups: new Set(people.map((p) => p.group)).size,
      edges: edges.length,
      pairs: new Set(edges.map((e) => [e.source, e.target].sort().join("|"))).size,
      chars: totalChars,
      spanStart: cfg.periods[0]?.start ?? 1700,
      spanLabel: "至今",
      yearMin: Math.min(...years),
      yearMax: Math.max(...deaths),
    },
    people,
    edges,
  };
  return { site, errors, warnings, cfg, files };
}

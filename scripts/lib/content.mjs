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

/* 学术脉络里以整段加粗出现、但其实是概念/学派/事件的词，避免误当成库外人名 */
const REL_NAME_BAD =
  /(学派|主义|理论|运动|革命|传统|经验|会议|宣言|行政|管理|政策|研究|时代|国家|政府|社会|经济|政治|思想|观念|制度|模式|模型|方法|路径|范式|概念|问题|领域|学科|历史|著作|作品|体系|结构|过程|分析|批判|反思|转向|浪潮|计划|改革|实践|活动|事件|战争|危机)/;

const CJK_RE = /[\u3400-\u9fff]/;

/** 人名切成「首名 / 中间名… / 姓」：中文按间隔号，西文按空格。 */
function nameTokens(value) {
  let s = String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, " ");
  if (CJK_RE.test(s)) {
    return s
      .split("·")
      .map((t) => t.replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }
  return s
    .split(/\s+/)
    .map((t) => t.replace(/^[.,'’]+|[.,'’]+$/g, ""))
    .filter(Boolean);
}

/**
 * 同一人物的不同写法：首名与姓必须一致，中间名允许缩写或省略。
 * 这样「弗雷德里克·W·泰勒」能对上「弗雷德里克·温斯洛·泰勒」，
 * 而「查尔斯·泰勒」「哈丽雅特·泰勒」不会误认成泰勒本人。
 */
function samePersonName(a, b) {
  const A = nameTokens(a);
  const B = nameTokens(b);
  if (!A.length || !B.length) return false;
  if (A.join("") === B.join("")) return true;
  if (A[0] !== B[0] || A[A.length - 1] !== B[B.length - 1]) return false;
  const am = A.slice(1, -1);
  const bm = B.slice(1, -1);
  if (!am.length && !bm.length) return true;
  const isInitial = (t) => /^[a-z]\.?$/.test(t);

  if (CJK_RE.test(a) || CJK_RE.test(b)) {
    if (!am.length || !bm.length) return true;
    if (am.length === 1 && isInitial(am[0])) return true;
    if (bm.length === 1 && isInitial(bm[0])) return true;
    return am.join("|") === bm.join("|");
  }

  if (!am.length || !bm.length) {
    return (am.length ? am : bm).every(isInitial);
  }
  const n = Math.max(am.length, bm.length);
  for (let i = 0; i < n; i += 1) {
    const x = am[i];
    const y = bm[i];
    if (x === undefined || y === undefined) {
      if (!isInitial(x ?? y)) return false;
      continue;
    }
    if (x === y) continue;
    if (isInitial(x) && y.startsWith(x[0])) continue;
    if (isInitial(y) && x.startsWith(y[0])) continue;
    return false;
  }
  return true;
}

/**
 * 把「A（EN）、B（EN）与C（EN）」拆成带括注的分段。
 * 只在括号外、且不在姓名内部的连接词处切分，英文名里的连字符与缩写点不受影响。
 */
function splitRelationChunks(text) {
  const src = text
    .replace(/（（/g, "（")
    .replace(/））/g, "）")
    .replace(/\(/g, "（")
    .replace(/\)/g, "）")
    .replace(/\s+/g, " ")
    .trim();
  const chunks = [];
  let buf = "";
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "（") {
      depth++;
      buf += ch;
      continue;
    }
    if (ch === "）") {
      depth = Math.max(0, depth - 1);
      buf += ch;
      continue;
    }
    if (depth === 0) {
      const rest = src.slice(i);
      const before = buf.replace(/[\s、，,；;：:]/g, "");
      const sep =
        /^[、，,；;／/]/.test(ch) ||
        ch === "与" ||
        /^以及/.test(rest) ||
        ((ch === "和" || ch === "及") && before.length >= 2);
      if (sep) {
        if (buf.trim()) chunks.push(buf.trim());
        buf = "";
        if (/^以及/.test(rest)) i += 1;
        continue;
      }
    }
    buf += ch;
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

/** 从括注里取英文名；跳过年份，并拆开「A、B」「A & B」这类并列。 */
function englishFromParen(content) {
  const s = content
    .replace(/^(即|原名|又名|全名|英文名)\s*[:：]?\s*/, "")
    .replace(/[，,]\s*(即|原名|又名|全名|英文名).*$/, "")
    .replace(/[，,]\s*(约\s*)?(前)?\d{1,4}.*$/, "")
    .trim();
  if (!/[A-Za-z]/.test(s)) return [];
  return s
    .split(/[、;；]/)
    .flatMap((part) => part.split(/\s*&\s*/))
    .map((part) =>
      part
        .replace(/[，,]\s*(约\s*)?(前)?\d{1,4}.*$/, "")
        .replace(/^即\s*/, "")
        .replace(/的合名$/, "")
        .replace(/^[\s、，,；;：:]+|[\s、，,；;：:]+$/g, "")
        .trim(),
    )
    .filter((part) => /[A-Za-z]/.test(part));
}

/** 解析一条关系列表项的加粗引导语，返回 [{zh, en}]。 */
function parseRelationLead(lead) {
  const text = lead.trim().replace(/[：:]\s*$/, "");
  if (!text) return [];
  const parsed = splitRelationChunks(text).map((chunk) => {
    const parens = [];
    const zh = chunk
      .replace(/（([^）]*)）/g, (_, inner) => {
        parens.push(inner);
        return "";
      })
      .replace(/[（(].*$/, "")
      .replace(/^[\s、，,；;：:]+|[\s、，,；;：:]+$/g, "")
      .replace(/等$/, "")
      .trim();
    return { zh, ens: parens.flatMap(englishFromParen) };
  });

  /* 「史密斯与赫舒修斯（John K. Smith、Louis Heshusius）」：把一并括注按顺序补给前面缺英文名的分段 */
  for (let i = 0; i < parsed.length; i++) {
    const cur = parsed[i];
    if (cur.ens.length <= 1) continue;
    const pending = [];
    for (let j = 0; j < i; j++) if (!parsed[j].ens.length) pending.push(j);
    for (const j of pending) {
      if (cur.ens.length <= 1) break;
      parsed[j].ens.push(cur.ens.shift());
    }
  }

  const out = [];
  for (const item of parsed) {
    /* 「奥斯特罗姆夫妇（Vincent Ostrom、Elinor Ostrom）」不是一个人，拆成两条 */
    if (item.zh.endsWith("夫妇") && item.ens.length >= 2) {
      for (const en of item.ens) out.push({ zh: "", en });
      continue;
    }
    if (item.zh || item.ens.length) out.push({ zh: item.zh, en: item.ens.join(" / ") });
  }
  return out;
}

/** 排除学派、概念条目；保留有英文名、带间隔号或短中文名的个人。 */
function looksLikePerson(entry) {
  const { zh, en } = entry;
  if (!zh) return Boolean(en);
  if (REL_NAME_BAD.test(zh)) return false;
  if (zh.length < 2 || zh.length > 16) return false;
  if (/[的等]$/.test(zh)) return false;
  if (!en && !zh.includes("·") && zh.length > 8) return false;
  return true;
}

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

  /* 加粗引导语里的人物按「整名」匹配：首名与姓相同、中间名可缩写。
     圣西门（Saint-Simon）不应因为含 Simon 而被认成赫伯特·西蒙；
     「弗雷德里克·W·泰勒」则应认成弗雷德里克·温斯洛·泰勒。 */
  const libraryPeople = allPeople
    .filter((p) => p.slug !== slug)
    .map((p) => ({ slug: p.slug, names: aliasesOf(p) }));
  const ownNames = [cfgPerson.name, ...(cfgPerson.aliases ?? [])].filter(Boolean);
  const matchSlug = (entry) => {
    const variants = [entry.zh, entry.en]
      .filter(Boolean)
      .flatMap((v) => String(v).split(/\s*\/\s*/))
      .filter(Boolean);
    for (const p of libraryPeople) {
      for (const v of variants) {
        for (const n of p.names) {
          if (samePersonName(v, n)) return p.slug;
        }
      }
    }
    return null;
  };
  const isSelf = (entry) =>
    [entry.zh, entry.en]
      .filter(Boolean)
      .some((v) => ownNames.some((n) => samePersonName(v, n)));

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
          const w = (ch) => ch && /[A-Za-z0-9'’_-]/.test(ch);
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
  const externalRelations = { origins: [], influences: [], collaborations: [], competitions: [] };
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
    const key = `${type}|${source}|${target}`;
    if (seen.has(key)) return;
    seen.add(key);
    relations[kindKey].push({ slug: other, type, note, dir, source, target });
  };
  /* 库外人名只列出、不建边：关系数、关系网与对照表都仍按库内关系计算。 */
  const pushExternal = (kindKey, type, entry, note) => {
    const name = entry.zh || entry.en;
    if (!name) return;
    const duplicate = externalRelations[kindKey].some(
      (r) =>
        samePersonName(r.name, name) ||
        (r.en && entry.en && samePersonName(r.en, entry.en)),
    );
    if (duplicate) return;
    const query = entry.zh && entry.en && entry.zh.length <= 3 ? `${entry.zh} ${entry.en}` : name;
    externalRelations[kindKey].push({
      name,
      en: entry.en || "",
      type,
      note,
      query,
      url: `https://cn.bing.com/search?q=${encodeURIComponent(query)}`,
    });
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
        const note = desc.slice(0, 140);
        const entries = (lead ? parseRelationLead(lead) : []).filter(looksLikePerson);

        if (entries.length) {
          for (const entry of entries) {
            const other = matchSlug(entry);
            if (other && other !== slug) {
              pushRel(kind.key, kind.type, other, note, kind.dir);
              continue;
            }
            if (isSelf(entry)) continue;
            pushExternal(kind.key, kind.type, entry, note);
          }
          continue;
        }

        /* 没有可识别的人名加粗引导语时，退回原来的正文扫描（只匹配库内人物） */
        if (!CUE.test(desc)) continue;
        for (const other of peopleIn(desc)) {
          if (other === slug) continue;
          pushRel(kind.key, kind.type, other, note, kind.dir);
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
    externalRelations,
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

  /* 关系口径（唯一真源）：
     - 「关系 / 组关系」= 库内唯一人物对（无向，同一对人物无论有多少条带类型记录、方向如何，只计 1 组）；
       stats.relations 以此为准，人物 relationCount = 该人物在库内的唯一关联人物数。
     - 「关系记录」= 原始带类型记录（type|source|target 去重后的边），stats.relationRecords 另计。
     前端 src/data.tsx 的 mergePairEdges / relationsOf 使用同一口径（优先级 origin>influence>collaboration>competition）。 */
  const neighboursBySlug = new Map(people.map((p) => [p.slug, new Set()]));
  for (const e of edges) {
    neighboursBySlug.get(e.source)?.add(e.target);
    neighboursBySlug.get(e.target)?.add(e.source);
  }
  for (const p of people) {
    p.relationCount = neighboursBySlug.get(p.slug).size;
  }
  const relationPairKeys = new Set(
    edges.map((e) => (e.source < e.target ? `${e.source}|${e.target}` : `${e.target}|${e.source}`)),
  );

  const totalChars = people.reduce((n, p) => n + p.chars, 0);
  const externalTotal = people.reduce(
    (n, p) => n + Object.values(p.externalRelations).reduce((m, list) => m + list.length, 0),
    0,
  );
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
      /* 统一口径：关系数 = 唯一人物对（组关系），与关系网、人物卡、关系树一致 */
      relations: relationPairKeys.size,
      /* 原始带类型关系记录数（同一对人物可有多条），仅用于说明与校验，不参与任何“关系数”展示 */
      relationRecords: edges.length,
      externalRelations: externalTotal,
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

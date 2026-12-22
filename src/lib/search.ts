import { useSyncExternalStore } from "react";
import { dataUrl, site, groupById, personBySlug } from "../data";
import type { PersonIndex } from "../types";

/* 检索语料改为「压缩载荷 + 运行时一次性重建」：
   - 构建期 scripts/lib/search-index.mjs 只写出增量数据 public/data/search.json
     （{ rows: [[works, thoughts], ...] }，与 site.people 下标对齐；约 74 KB raw / 27 KB gzip，
     不再把 480 KB 的预归一化语料打进 JS bundle）。
   - 运行时 loadSearch() 通过 dataUrl("search.json") fetch 该静态文件（带 dataVersion 查询串），
     在 ingest() 中按旧构建循环的逐字段规则重建出完全相同的内存结构：
       · searchEntries: 档案/著作/思想/流派 扁平条目，haystack/pinyin/initials 均已归一化（小写、去空白）；
       · personDocs:    人物检索字段（Map<slug, PersonDoc>），同样已归一化。
     重建只在载荷到达时执行一次；之后每次按键只做「查询归一化一次 + 线性扫描」。
   - 其余字段（姓名、英文名、别名、一句话、拼音、流派名、人物顺序）直接复用同步加载的 index.json
     （site.people / site.groups）；载荷只携带 index 里没有的著作标题+年份、思想标题。
   - loadSearch() 的 fetch 结果由调用方（App 空闲预取、SearchOverlay 等）缓存：
     并发调用共享同一个 Promise，失败会清空以允许重试；成功 ingest 后通知 subscribeSearch 订阅者。 */

export interface SearchEntry {
  key: string;
  slug: string;
  kind: "档案" | "著作" | "思想" | "流派";
  label: string;
  haystack: string;
  pinyin: string;
  initials: string;
  rank: number;
  target?: string;
}

export interface SearchGroup {
  person: PersonIndex;
  entries: SearchEntry[];
}

interface PersonDoc {
  name: string;
  en: string;
  aliases: string[];
  oneLiner: string;
  pinyinFull: string;
  pinyinInitials: string;
  works: string[];
  group: string;
}

/** public/data/search.json 的一行：[著作 [标题, 原始年份字符串] 列表, 思想标题列表]，按 site.people 顺序。 */
type SearchRow = [[string, string][], string[]];
interface SearchPayload {
  rows: SearchRow[];
}

/** 全站检索语料（运行时由压缩载荷重建，已归一化）。search.json fetch 并 ingest 完成后填充。 */
export let searchEntries: SearchEntry[] = [];

/* 归一化检索串：ingest 时已完成 norm，这里直接引用，避免每次按键数千次正则替换。 */
const entryHay = new WeakMap<SearchEntry, string>();
/* 人物检索字段（已预归一化）：每次按键不再重复 toLowerCase/replace。 */
let personDocs = new Map<string, PersonDoc>();
let loaded = false;
let loadPromise: Promise<void> | null = null;
const listeners = new Set<() => void>();

function ingest(raw: SearchPayload): void {
  const rows = raw?.rows;
  const people = site.people;
  if (!Array.isArray(rows) || rows.length !== people.length) {
    throw new Error(
      `检索索引与站点索引不匹配（期望 ${people.length} 行，实际 ${Array.isArray(rows) ? rows.length : 0} 行）`,
    );
  }

  const entries: SearchEntry[] = [];
  const docs = new Map<string, PersonDoc>();
  const seenGroups = new Set<string>();

  /* 顺序与字段规则逐条对应旧 scripts/build-content.mjs 的预编译循环（以及旧 search.ts 的运行时构建）：
     每人 档案 → 各著作（源顺序）→ 各思想（源顺序）→ 该人所属流派首次出现时的流派条目。 */
  for (let i = 0; i < people.length; i++) {
    const person = people[i];
    const row = rows[i];
    if (!Array.isArray(row) || !Array.isArray(row[0]) || !Array.isArray(row[1])) {
      throw new Error(`检索索引第 ${i} 行格式错误`);
    }
    const [works, thoughts] = row;
    const slug = person.slug;
    const group = groupById.get(person.group);
    const pinyinFull = person.pinyin.full ? norm(person.pinyin.full) : "";
    const pinyinInitials = person.pinyin.initials ? norm(person.pinyin.initials) : "";

    entries.push({
      key: `${slug}:self`,
      slug,
      kind: "档案",
      label: person.oneLiner || `${person.name}的档案`,
      haystack: norm([person.name, person.en, ...person.aliases, person.oneLiner, group?.name ?? ""].join(" ")),
      pinyin: norm(person.pinyin.full),
      initials: norm(person.pinyin.initials),
      rank: 0,
    });
    for (const [title, year] of works) {
      entries.push({
        key: `${slug}:work:${title}`,
        slug,
        kind: "著作",
        label: title,
        haystack: norm(`${title} ${year}`),
        pinyin: "",
        initials: "",
        rank: 2,
      });
    }
    for (const title of thoughts) {
      entries.push({
        key: `${slug}:thought:${title}`,
        slug,
        kind: "思想",
        label: title,
        haystack: norm(title),
        pinyin: "",
        initials: "",
        rank: 3,
      });
    }
    if (group && !seenGroups.has(group.id)) {
      seenGroups.add(group.id);
      entries.push({
        key: `${slug}:group:${group.id}`,
        slug,
        kind: "流派",
        label: group.name,
        haystack: norm(group.name),
        pinyin: "",
        initials: "",
        rank: 4,
        target: group.id,
      });
    }
    docs.set(slug, {
      name: norm(person.name),
      en: norm(person.en),
      aliases: person.aliases.map((alias) => norm(alias)),
      oneLiner: norm(person.oneLiner),
      pinyinFull,
      pinyinInitials,
      works: works.map(([title]) => norm(title)),
      group: group ? norm(group.name) : "",
    });
  }

  searchEntries = entries;
  for (const entry of entries) entryHay.set(entry, entry.haystack);
  personDocs = docs;
  loaded = true;
  for (const listener of [...listeners]) listener();
}

/** 归一化检索串：小写并去掉所有空白。 */
function norm(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "");
}

/** 加载压缩检索载荷 public/data/search.json（约 27 KB gzip）。并发调用共享同一个 Promise；失败清空缓存以便重试。 */
export function loadSearch(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = (async () => {
      const res = await fetch(dataUrl("search.json"));
      if (!res.ok) throw new Error(`检索索引加载失败（HTTP ${res.status}）`);
      const raw = (await res.json()) as unknown as SearchPayload;
      ingest(raw);
    })().catch((error: unknown) => {
      loadPromise = null;
      throw error;
    });
  }
  return loadPromise;
}

/** 检索语料是否已就绪。 */
export function searchReady(): boolean {
  return loaded;
}

/**
 * 订阅检索语料就绪状态变化（ingest 时通知）。返回取消订阅函数。
 * 供 React 的 useSyncExternalStore 或需要响应就绪状态的非组件代码使用。
 */
export function subscribeSearch(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** React hook：检索语料就绪后触发重渲染（配合 loadSearch() 使用）。 */
export function useSearchReady(): boolean {
  return useSyncExternalStore(subscribeSearch, searchReady, searchReady);
}

let lastNormRaw: string | null = null;
let lastNormValue = "";
function normQuery(query: string): string {
  if (query !== lastNormRaw) {
    lastNormRaw = query;
    lastNormValue = query.toLowerCase().replace(/\s+/g, "");
  }
  return lastNormValue;
}

/**
 * 人物是否命中检索词：姓名/英文名/别名/一句话/拼音/首字母/著作标题/流派名。
 * 语料加载前退化为仅匹配轻量索引里已有的字段（姓名/英文名/别名/一句话/拼音/流派）；
 * 需要检索的 Timeline/Relations/Compare 会主动 loadSearch() 并订阅 useSearchReady()，
 * 语料就绪后自动重算筛选结果，因此不会长期停留在退化模式。
 */
export function personMatches(person: PersonIndex, query: string): boolean {
  const q = normQuery(query);
  if (!q) return true;
  if (!loaded) {
    const light = [
      person.name,
      person.en,
      ...person.aliases,
      person.oneLiner,
      person.pinyin.full,
      person.pinyin.initials,
      groupById.get(person.group)?.name ?? "",
    ];
    return light.some((v) => v && v.toLowerCase().replace(/\s+/g, "").includes(q));
  }
  const doc = personDocs.get(person.slug);
  if (!doc) return false;
  if (doc.name.includes(q) || doc.en.includes(q) || doc.oneLiner.includes(q)) return true;
  for (const alias of doc.aliases) if (alias.includes(q)) return true;
  if (doc.pinyinFull && doc.pinyinFull.includes(q)) return true;
  if (doc.pinyinInitials && doc.pinyinInitials.includes(q)) return true;
  for (const work of doc.works) if (work.includes(q)) return true;
  return Boolean(doc.group && doc.group.includes(q));
}

/**
 * 全站搜索：先按命中位置/拼音/首字母打分，再按 slug 稳定排序，每人最多返回 5 条。
 * 返回值中的 person 为轻量人物索引（姓名/英文名/编号），无需加载人物正文。
 * 检索语料尚未加载时返回空数组（调用方应配合 loadSearch()/searchReady() 显示加载态）。
 */
export function search(query: string): SearchGroup[] {
  const q = normQuery(query);
  if (!q || !loaded) return [];
  const matched: { entry: SearchEntry; score: number }[] = [];

  for (const entry of searchEntries) {
    const hay = entryHay.get(entry) ?? entry.haystack;
    let score = -1;
    if (hay.startsWith(q)) score = 0;
    else if (hay.includes(q)) score = 1;
    else if (entry.pinyin && entry.pinyin.startsWith(q)) score = 2;
    else if (entry.pinyin && entry.pinyin.includes(q)) score = 3;
    else if (entry.initials && entry.initials.startsWith(q)) score = 4;
    else if (entry.initials && entry.initials.includes(q)) score = 5;
    if (score >= 0) matched.push({ entry, score: score + entry.rank * 10 });
  }

  matched.sort((a, b) => a.score - b.score || a.entry.slug.localeCompare(b.entry.slug));

  const groups = new Map<string, SearchEntry[]>();
  for (const { entry } of matched) {
    const list = groups.get(entry.slug) ?? [];
    if (list.length < 5) list.push(entry);
    groups.set(entry.slug, list);
  }

  return [...groups.entries()]
    .map(([slug, entries]) => ({ person: personBySlug.get(slug)!, entries }))
    .filter((g) => Boolean(g.person));
}

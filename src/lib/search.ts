import { groupById, personBySlug } from "../data";
import type { PersonIndex } from "../types";

/* 检索语料与人物检索字段已在构建期（scripts/build-content.mjs）预编译进 search.json：
   - entries: 档案/著作/思想/流派 扁平条目，haystack/pinyin/initials 均已归一化（小写、去空白）；
   - docs:    [slug, PersonDoc] 人物检索字段，同样已归一化。
   运行时只做「查询归一化一次 + 线性扫描」，不再在每次按键时重建索引或对正文做 toLowerCase/replace。

   为了不让这块约 480 KB 的语料拖慢首屏，search.json 是独立 chunk：
   - App 在进入需要检索的页面（时间轴/关系网/对照）或空闲时与人物正文一起预取；
   - 搜索浮层首次打开时若尚未就绪，会自行触发加载并显示「正在加载检索索引…」。 */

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

interface SearchRaw {
  entries: SearchEntry[];
  docs: [string, PersonDoc][];
}

/** 全站检索语料（构建期生成，已归一化）。search.json 加载完成后填充。 */
export let searchEntries: SearchEntry[] = [];

/* 归一化检索串：构建期已完成 norm，这里直接引用，避免启动时数千次正则替换。 */
const entryHay = new WeakMap<SearchEntry, string>();
/* 人物检索字段（已预归一化）：每次按键不再重复 toLowerCase/replace。 */
let personDocs = new Map<string, PersonDoc>();
let loaded = false;
let loadPromise: Promise<void> | null = null;

function ingest(raw: SearchRaw): void {
  searchEntries = raw.entries;
  for (const entry of searchEntries) entryHay.set(entry, entry.haystack);
  personDocs = new Map(raw.docs);
  loaded = true;
}

/** 加载检索语料 chunk（约 480 KB）。并发调用共享同一个 Promise；失败清空缓存以便重试。 */
export function loadSearch(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = import("../generated/search.json")
      .then((mod) => {
        ingest((mod.default ?? mod) as unknown as SearchRaw);
      })
      .catch((error) => {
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
 * 需要检索的页面由 App 在检索语料与人物正文都就绪后才渲染，因此页面筛选不会出现这种退化。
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

import { site, groupOf, personBySlug } from "../data";
import type { Person } from "../types";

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
  person: Person;
  entries: SearchEntry[];
}

function norm(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "");
}

export const searchEntries: SearchEntry[] = [];
const seenGroups = new Set<string>();

for (const person of site.people) {
  const group = groupOf(person);
  searchEntries.push({
    key: `${person.slug}:self`,
    slug: person.slug,
    kind: "档案",
    label: person.oneLiner || `${person.name}的档案`,
    haystack: [person.name, person.en, ...person.aliases, person.oneLiner, group?.name ?? ""].join(" "),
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
      haystack: `${work.title} ${work.year}`,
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
      haystack: thought.title,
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
      haystack: group.name,
      pinyin: "",
      initials: "",
      rank: 4,
      target: group.id,
    });
  }
}

export function personMatches(person: Person, query: string): boolean {
  const q = norm(query);
  if (!q) return true;
  if (
    norm(person.name).includes(q) ||
    norm(person.en).includes(q) ||
    person.aliases.some((a) => norm(a).includes(q)) ||
    norm(person.oneLiner).includes(q)
  ) {
    return true;
  }
  if (person.pinyin.full && norm(person.pinyin.full).includes(q)) return true;
  if (person.pinyin.initials && norm(person.pinyin.initials).includes(q)) return true;
  if (person.works.some((work) => norm(work.title).includes(q))) return true;
  const group = groupOf(person);
  return Boolean(group && norm(group.name).includes(q));
}

export function search(query: string): SearchGroup[] {  const q = norm(query);
  if (!q) return [];
  const matched: { entry: SearchEntry; score: number }[] = [];

  for (const entry of searchEntries) {
    const hay = norm(entry.haystack);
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

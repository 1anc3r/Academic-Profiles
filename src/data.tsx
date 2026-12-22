import { Fragment, type JSX } from "react";
import raw from "./generated/index.json";
import type {
  Edge,
  ExternalRelation,
  Group,
  Period,
  Person,
  PersonBase,
  PersonDetails,
  PersonIndex,
  RelationKey,
  RelationType,
  RepresentativeWork,
  SiteIndex,
  TimelineChartPerson,
  TimelinePayload,
} from "./types";

/* 首屏同步加载轻量索引（index.json，随入口内联，约 60KB gzip）。
   人物正文、时间轴图表数据、检索语料都在 public/data/ 下按需加载，见下方加载函数。 */
export const site = raw as unknown as SiteIndex;

export const personBySlug = new Map<string, PersonIndex>(site.people.map((p) => [p.slug, p]));
export const periodById = new Map(site.periods.map((p) => [p.id, p]));
export const groupById = new Map(site.groups.map((g) => [g.id, g]));
export const peopleByBirth: PersonIndex[] = [...site.people].sort(
  (a, b) => (a.birth ?? 9999) - (b.birth ?? 9999),
);
const indexBySlug = new Map(peopleByBirth.map((p, i) => [p.slug, i]));

/** 人物 × 流派 / 时期 计数（首页与筛选栏共用，模块加载时算一次）。 */
export const personCountByGroup = new Map<string, number>();
export const personCountByPeriod = new Map<string, number>();
for (const p of site.people) {
  personCountByGroup.set(p.group, (personCountByGroup.get(p.group) ?? 0) + 1);
  if (p.periodId) personCountByPeriod.set(p.periodId, (personCountByPeriod.get(p.periodId) ?? 0) + 1);
}
export const totalWorkCount = site.people.reduce((n, p) => n + p.workCount, 0);

/* ───────────────────────────── 按需数据加载（public/data） ─────────────────────────────
   以前所有非首页路由都要先下载 details.json（3.79MB raw / 864KB gzip）与 search.json
   （480KB raw / 98KB gzip），移动端因此白屏 10 秒以上。现在拆成：
   · p/<slug>.json：单人正文（中位约 38KB raw / 10KB gzip），进人物页只取这一份；
   · timeline.json：时间轴图表用的紧凑著作数据（约 54KB raw / 20KB gzip）；
   · search.json：紧凑检索语料（约 74KB raw / 27KB gzip），搜索/闲时加载。
   每个文件带 ?v=dataVersion 做缓存失效；模块级缓存 + 在途 Promise 去重，失败清缓存可重试。 */

export function dataUrl(file: string): string {
  return `${import.meta.env.BASE_URL}data/${file}?v=${site.dataVersion}`;
}

async function fetchJson<T>(file: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(dataUrl(file));
  } catch {
    throw new Error("网络连接失败，请检查网络后重试");
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  try {
    return (await response.json()) as T;
  } catch {
    throw new Error("数据格式异常");
  }
}

const personDetails = new Map<string, PersonDetails>();
const personDetailPromises = new Map<string, Promise<PersonDetails>>();

/** 已缓存的人物正文（未加载时为 undefined）。 */
export function getLoadedPersonDetail(slug: string): PersonDetails | undefined {
  return personDetails.get(slug);
}

/** 加载单个人物的正文（中位约 10KB gzip）。同一人只请求一次；失败后可重试。 */
export function loadPersonDetail(slug: string): Promise<PersonDetails> {
  const cached = personDetails.get(slug);
  if (cached) return Promise.resolve(cached);
  let promise = personDetailPromises.get(slug);
  if (!promise) {
    promise = fetchJson<PersonDetails>(`p/${slug}.json`)
      .then((detail) => {
        personDetails.set(slug, detail);
        return detail;
      })
      .catch((error: unknown) => {
        personDetailPromises.delete(slug);
        throw error;
      });
    personDetailPromises.set(slug, promise);
  }
  return promise;
}

let timelinePromise: Promise<TimelinePayload> | null = null;
let timelineState: TimelinePayload | null = null;

/** 已缓存的时间轴图表数据（未加载时为 null）。 */
export function getLoadedTimelineData(): TimelinePayload | null {
  return timelineState;
}

/** 加载时间轴图表数据（约 20KB gzip）。全站只请求/解析一次；失败后可重试。 */
export function loadTimelineData(): Promise<TimelinePayload> {
  if (!timelinePromise) {
    timelinePromise = fetchJson<TimelinePayload>("timeline.json")
      .then((payload) => {
        timelineState = payload;
        return payload;
      })
      .catch((error: unknown) => {
        timelinePromise = null;
        throw error;
      });
  }
  return timelinePromise;
}

/** 轻量索引人物 + 单人正文 → 完整档案；正文未加载时返回 null。 */
export function hydratePerson(person: PersonIndex, detail: PersonDetails | null | undefined): Person | null {
  return detail ? { ...person, ...detail } : null;
}

/** 把紧凑时间轴数据挂到按生年排序的索引人物上，供 TimelineChart 渲染。 */
export function timelineChartPeople(payload: TimelinePayload): TimelineChartPerson[] {
  return peopleByBirth.map((person) => ({
    ...person,
    works: (payload.works[person.slug] ?? []).map(([year, title, sortYear, representative]) => ({
      year,
      title,
      sortYear,
      representative: representative === 1,
    })),
  }));
}

/* ───────────────────────────── 基础查询 ───────────────────────────── */

export function groupOf(person: PersonBase): Group | undefined {
  return groupById.get(person.group);
}

export function periodOf(person: PersonBase): Period | undefined {
  return person.periodId ? periodById.get(person.periodId) : undefined;
}

export function periodForYear(year: number | null): Period | undefined {
  if (year === null) return undefined;
  for (let i = site.periods.length - 1; i >= 0; i--) {
    const p = site.periods[i];
    if (year >= p.start && (year < p.end || i === site.periods.length - 1)) return p;
  }
  return site.periods[0];
}

export const relationMeta: Record<
  RelationKey,
  { type: RelationType; label: string; short: string; color: string; dashed: boolean }
> = {
  origins: { type: "origin", label: "学术渊源", short: "渊源", color: "#7a6a4f", dashed: false },
  influences: { type: "influence", label: "学术影响", short: "影响", color: "#7a6a4f", dashed: false },
  collaborations: { type: "collaboration", label: "同代学术合作", short: "合作", color: "#3e6f96", dashed: true },
  competitions: { type: "competition", label: "同代学术竞争", short: "竞争", color: "#a1483f", dashed: true },
};

export const relationKeys: RelationKey[] = [
  "origins",
  "influences",
  "collaborations",
  "competitions",
];

/* ───────────────────────────── 关系口径（唯一真源，与 scripts/lib/content.mjs 对齐） ─────────────────────────────
   1. 关系记录（Raw record）：带类型的原始边（type|source|target 去重），共 stats.relationRecords 条。
   2. 关系 / 组关系（Relation）：库内唯一人物对（无向）。同一对人物无论有几条带类型记录，只计 1 组关系。
      stats.relations、关系网「组关系」、节点/卡片上的 relationCount 全部使用这一口径。
   3. 一对人物有多条记录时，按 A 档案里的「渊源 B」/ B 档案里的「影响 A」是同一条关系的原则，
      取优先级最高的一条（origin > influence > collaboration > competition，同级保留先出现者）。
      关系网默认边、人物关系树、右侧关系分栏、对照表「学术脉络」均由 mergePairEdges 的同一结果派生。
   4. 库外人物不建边、不计入库内关系数，始终单独以「库外」标注。 */

export const relationTypeOrder: RelationType[] = ["origin", "influence", "collaboration", "competition"];
const relationTypeRank: Record<RelationType, number> = { origin: 0, influence: 1, collaboration: 2, competition: 3 };

/** 无向人物对键：与构建脚本 stats.relations 的计算方式一致。 */
export function relationPairKey(source: string, target: string): string {
  return source < target ? `${source}|${target}` : `${target}|${source}`;
}

/** 同一对人物只保留一条代表记录（优先级 origin > influence > collaboration > competition）。 */
export function mergePairEdges(edges: readonly Edge[]): Edge[] {
  const kept = new Map<string, Edge>();
  for (const edge of edges) {
    const key = relationPairKey(edge.source, edge.target);
    const prev = kept.get(key);
    if (!prev || relationTypeRank[edge.type] < relationTypeRank[prev.type]) kept.set(key, edge);
  }
  return [...kept.values()];
}

/** 把一条代表记录映射到某位当事人（slug）视角下的关系分栏。 */
export function relationKeyFor(edge: Edge, slug: string): RelationKey {
  if (edge.type === "collaboration") return "collaborations";
  if (edge.type === "competition") return "competitions";
  if (edge.type === "origin") return edge.target === slug ? "origins" : "influences";
  return edge.source === slug ? "influences" : "origins";
}

export interface RelationLink {
  slug: string;
  note: string;
  type: RelationType;
}

export type RelationsByKey = Record<RelationKey, RelationLink[]>;

function emptyRelations(): RelationsByKey {
  return { origins: [], influences: [], collaborations: [], competitions: [] };
}

/* 预计算索引：每个关系查询 O(1)，不再全表扫描 site.edges。 */
const relationIndex = new Map<string, RelationsByKey>();
const neighbourIndex = new Map<string, Set<string>>();
for (const p of site.people) {
  relationIndex.set(p.slug, emptyRelations());
  neighbourIndex.set(p.slug, new Set());
}

const mergedPairs = mergePairEdges(site.edges);
for (const edge of mergedPairs) {
  for (const slug of [edge.source, edge.target]) {
    const entry = relationIndex.get(slug);
    const neighbours = neighbourIndex.get(slug);
    if (!entry || !neighbours) continue;
    const other = slug === edge.source ? edge.target : edge.source;
    neighbours.add(other);
    entry[relationKeyFor(edge, slug)].push({ slug: other, note: edge.note ?? "", type: edge.type });
  }
}

const EMPTY_RELATIONS: RelationsByKey = emptyRelations();
const EMPTY_NEIGHBOURS: Set<string> = new Set();

/** 某人的关系（按分栏、跨类型去重、O(1)）。返回的数组为共享只读缓存，请勿原地修改。 */
export function relationsOf(slug: string): RelationsByKey {
  return relationIndex.get(slug) ?? EMPTY_RELATIONS;
}

/** 已合并的库内人物对（409 组）——关系网、对照、测试共用。 */
export const relationPairs: readonly Edge[] = mergedPairs;

export function yearRange(person: PersonBase): [number, number] {
  return [person.birth ?? 0, person.death ?? site.stats.yearMax];
}

export function formatNumber(value: number): string {
  return value.toLocaleString("zh-CN");
}

export function formatYear(year: number): string {
  year = Math.trunc(year);
  return year < 0 ? `前${-year}` : String(year);
}

/** 代表著作的统一写法：《书名》（年份）；年份待考时只写书名。 */
export function representativeLabel(rep: RepresentativeWork): string {
  return rep.year === null ? `《${rep.title}》` : `《${rep.title}》（${formatYear(rep.year)}）`;
}

/** 代表著作书名，供时间轴图例等紧凑位置使用。 */
export function representativeTitles(person: Person): string[] {
  return person.representative.map((rep) => `《${rep.title}》`);
}

export function relationNames(person: Pick<PersonIndex, "slug">, key: RelationKey): PersonIndex[] {
  const out: PersonIndex[] = [];
  for (const r of relationsOf(person.slug)[key]) {
    const other = personBySlug.get(r.slug);
    if (other) out.push(other);
  }
  return out;
}

/** 库外关联：正文里出现、但本库没有对应人物档案，因此不建边。需要该人物的正文（已加载时才有值）。 */
export function externalRelationsOf(
  person: Pick<PersonDetails, "externalRelations"> | { externalRelations?: PersonDetails["externalRelations"] },
  key: RelationKey,
): ExternalRelation[] {
  return person.externalRelations?.[key] ?? [];
}

/** 库外关联条数：构建期已汇总进索引，O(1) 且无需加载正文。 */
export function externalRelationCount(person: Pick<PersonIndex, "externalCount">): number {
  return person.externalCount ?? 0;
}

/**
 * 关系概览的纯文本版：供对照表做「异同」判断等需要字符串的地方使用。
 */
export function relationSummaryText(person: Person): string {
  const parts: string[] = [];
  for (const key of relationKeys) {
    const names = relationNames(person, key).map((p) => p.name);
    const external = externalRelationsOf(person, key).map((r) => r.name);
    if (!names.length && !external.length) continue;
    const library = names.join("、");
    const extra = external.length ? `${library ? "；" : ""}（库外：${external.join("、")}）` : "";
    parts.push(`${relationMeta[key].short}：${library}${extra}`);
  }
  return parts.length ? parts.join("；") : "档案未以列表形式列出关系。";
}

/**
 * 关系概览：库内人物名链到各自档案；库外人物标「库外」并跳转必应检索。
 * 每组关系各占一行。库内每人只出现一次（按代表关系归类）。
 */
export function relationSummary(person: Person): JSX.Element {
  const groups = relationKeys
    .map((key) => ({
      key,
      people: relationNames(person, key),
      external: externalRelationsOf(person, key),
    }))
    .filter((group) => group.people.length > 0 || group.external.length > 0);
  if (!groups.length) {
    return <span>档案未以列表形式列出关系。</span>;
  }

  return (
    <>
      {groups.map((group, index) => (
        <Fragment key={group.key}>
          {index > 0 ? <br /> : null}
          <strong>{relationMeta[group.key].short}</strong>：
          {group.people.map((other, i) => (
            <Fragment key={other.slug}>
              {i > 0 ? "、" : null}
              <a href={`#/p/${other.slug}`}>{other.name}</a>
            </Fragment>
          ))}
          {group.people.length > 0 && group.external.length > 0 ? "；" : null}
          {group.external.map((other, i) => (
            <Fragment key={`external-${other.name}-${other.en}`}>
              {i > 0 ? "、" : null}
              <a
                className="cmp-ext"
                href={other.url}
                target="_blank"
                rel="noopener noreferrer"
                title={`在必应搜索「${other.query}」`}
              >
                {other.name}
                <span className="rel-badge">库外</span>
              </a>
            </Fragment>
          ))}
        </Fragment>
      ))}
    </>
  );
}

/** 人物在按生年排序列表中的下标（O(1)）。 */
export function personIndex(person: Pick<PersonIndex, "slug">): number {
  return indexBySlug.get(person.slug) ?? -1;
}

/** 库内唯一关联人物集合（O(1) 预计算缓存）。返回共享只读 Set，请勿修改。 */
export function neighbours(slug: string): Set<string> {
  return neighbourIndex.get(slug) ?? EMPTY_NEIGHBOURS;
}

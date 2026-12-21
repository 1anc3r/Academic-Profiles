import { Fragment, type JSX } from "react";
import raw from "./generated/site.json";
import type { ExternalRelation, Group, Period, Person, RelationKey, RelationType, RepresentativeWork, Site } from "./types";

export const site = raw as unknown as Site;

export const personBySlug = new Map(site.people.map((p) => [p.slug, p]));
export const periodById = new Map(site.periods.map((p) => [p.id, p]));
export const groupById = new Map(site.groups.map((g) => [g.id, g]));

export function groupOf(person: Person): Group | undefined {
  return groupById.get(person.group);
}

export function periodOf(person: Person): Period | undefined {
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

export function yearRange(person: Person): [number, number] {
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

export function relationsOf(slug: string): Record<RelationKey, Array<{ slug: string; note: string; type: RelationType }>> {
  const out: Record<RelationKey, Array<{ slug: string; note: string; type: RelationType }>> = {
    origins: [],
    influences: [],
    collaborations: [],
    competitions: [],
  };
  const seen = new Set<string>();
  for (const edge of site.edges) {
    if (edge.source !== slug && edge.target !== slug) continue;
    let key: RelationKey;
    if (edge.type === "collaboration") key = "collaborations";
    else if (edge.type === "competition") key = "competitions";
    else if (edge.type === "origin") key = edge.target === slug ? "origins" : "influences";
    else key = edge.source === slug ? "influences" : "origins";
    const other = edge.source === slug ? edge.target : edge.source;
    const dedupe = `${key}|${other}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    out[key].push({ slug: other, note: edge.note ?? "", type: edge.type });
  }
  return out;
}

export function relationNames(person: Person, key: RelationKey): Person[] {
  return relationsOf(person.slug)[key]
    .map((r) => personBySlug.get(r.slug))
    .filter((p): p is Person => Boolean(p));
}

/** 库外关联：正文里出现、但本库没有对应人物档案，因此不建边。 */
export function externalRelationsOf(person: Person, key: RelationKey): ExternalRelation[] {
  return person.externalRelations?.[key] ?? [];
}

export function externalRelationCount(person: Person): number {
  return relationKeys.reduce((n, key) => n + externalRelationsOf(person, key).length, 0);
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
 * 每组关系各占一行。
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

export function personIndex(person: Person): number {
  return site.people.findIndex((p) => p.slug === person.slug);
}

export function neighbours(slug: string): Set<string> {
  const set = new Set<string>();
  for (const e of site.edges) {
    if (e.source === slug) set.add(e.target);
    if (e.target === slug) set.add(e.source);
  }
  return set;
}

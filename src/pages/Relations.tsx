import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { ForceGraph } from "../components/ForceGraph";
import { FilterBar } from "../components/FilterBar";
import { PeopleSearch } from "../components/PeopleSearch";
import { externalRelationCount, externalRelationsOf, groupOf, personBySlug, periodOf, relationMeta, relationsOf, site } from "../data";
import { href } from "../lib/router";
import { personMatches } from "../lib/search";
import type { Edge, RelationType } from "../types";

const RELATION_TYPES: RelationType[] = ["origin", "influence", "collaboration", "competition"];

/* 同一对人物只画一条边：A 档案里的「渊源 B」与 B 档案里的「影响 A」是同一条关系，
   同两人也可能同时出现在合作与竞争里。合并时按这个顺序取优先级最高的一条。 */
const EDGE_ORDER: RelationType[] = ["origin", "influence", "collaboration", "competition"];

function mergePairs(list: Edge[]): Edge[] {
  const kept = new Map<string, Edge>();
  for (const edge of list) {
    /* 无向键：正反方向视为同一对人物 */
    const key = edge.source < edge.target ? `${edge.source}|${edge.target}` : `${edge.target}|${edge.source}`;
    const prev = kept.get(key);
    if (!prev || EDGE_ORDER.indexOf(edge.type) < EDGE_ORDER.indexOf(prev.type)) kept.set(key, edge);
  }
  return [...kept.values()];
}

const TYPE_META: Record<RelationType, { label: string; color: string; legend: string }> = {
  origin: { label: "渊源", color: "#7a6a4f", legend: "师承、思想来源，单向箭头指向前辈" },
  influence: { label: "影响", color: "#7a6a4f", legend: "学术影响与后续批评，单向箭头指向被影响者" },
  collaboration: { label: "合作", color: "#3e6f96", legend: "同一议程上的并肩工作，双向虚线" },
  competition: { label: "竞争", color: "#a1483f", legend: "同一问题上的竞争性答案，双向点线" },
};

function norm(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "");
}

export function RelationsPage(): JSX.Element {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [types, setTypes] = useState<Set<RelationType>>(new Set(RELATION_TYPES));
  const [selected, setSelected] = useState<string | null>(null);
  /* 记住当前选中是否由搜索带出，用于清空搜索框时撤销 */
  const searchPicked = useRef(false);

  const searched = useMemo(() => site.people.filter((p) => personMatches(p, query)), [query]);
  /* 搜索不再过滤节点，只用于定位人物；节点集合只受流派/时期筛选影响 */
  const people = useMemo(
    () =>
      [...site.people]
        .sort((a, b) => (a.birth ?? 9999) - (b.birth ?? 9999))
        .filter((p) => (!group || p.group === group) && (!period || p.periodId === period)),
    [group, period],
  );

  const slugs = useMemo(() => new Set(people.map((p) => p.slug)), [people]);
  /* 当前筛选范围内（不看类型开关）的边，用于关系类型 chip 的计数 */
  const scopedEdges = useMemo(() => site.edges.filter((e) => slugs.has(e.source) && slugs.has(e.target)), [slugs]);
  const mergedScoped = useMemo(() => mergePairs(scopedEdges), [scopedEdges]);
  /* 先按类型开关过滤再合并：关掉「影响」后，同一对人物可由「渊源」顶上 */
  const edges = useMemo(() => mergePairs(scopedEdges.filter((e) => types.has(e.type))), [scopedEdges, types]);
  const pairCount = edges.length;

  useEffect(() => {
    if (selected && !slugs.has(selected)) setSelected(null);
  }, [selected, slugs]);

  /* 搜索即定位：命中唯一人物，或命中多人但姓名/英文名/别名精确相等时，直接选中他，
     并清掉流派与时期筛选，让自我中心网络完整显示。 */
  useEffect(() => {
    const q = norm(query);
    if (!q || searched.length === 0) return;
    const exact = searched.find((p) => [p.name, p.en, ...p.aliases].some((v) => norm(v) === q));
    const target = searched.length === 1 ? searched[0] : exact;
    if (!target) return;
    searchPicked.current = true;
    setSelected(target.slug);
    setGroup(null);
    setPeriod(null);
  }, [query, searched]);

  /* 清空搜索框时，把搜索带出来的选中一并取消，回到完整关系网 */
  useEffect(() => {
    if (query.trim() || !searchPicked.current) return;
    searchPicked.current = false;
    setSelected(null);
  }, [query]);

  /* 手动点筛选时才取消选中；否则上面的自动选中会被这里清掉 */
  const chooseGroup = (id: string | null) => {
    setGroup(id);
    setSelected(null);
  };
  const choosePeriod = (id: string | null) => {
    setPeriod(id);
    setSelected(null);
  };

  const person = selected ? personBySlug.get(selected) : undefined;
  const groupInfo = person ? groupOf(person) : undefined;
  const periodInfo = person ? periodOf(person) : undefined;
  const typeCount = (t: RelationType) => mergedScoped.filter((e) => e.type === t).length;

  return (
    <div className="relations-page">
      <header className="page-head">
        <p className="eyebrow">RELATIONS · {site.site.discipline}</p>
        <h1 className="page-title">关系网</h1>
        <p className="page-lead">
          在关系网中查看学术人物，根据人物关系追溯思想传播。
        </p>
      </header>

      <PeopleSearch value={query} onChange={setQuery} shown={searched.length} total={site.people.length} />
      <p className="search-hint">搜索到唯一人物时会直接选中他，关系网切换为以他为中心的网络。</p>

      <FilterBar
        people={people}
        groups={site.groups}
        periods={site.periods}
        group={group}
        period={period}
        onGroup={chooseGroup}
        onPeriod={choosePeriod}
      />

      <div className="filter-row relation-filter" role="group" aria-label="关系类型筛选">
        <span className="filter-label">关系</span>
        {RELATION_TYPES.map((t) => {
          const meta = TYPE_META[t];
          const on = types.has(t);
          return (
            <button
              key={t}
              type="button"
              className={on ? "chip is-active" : "chip"}
              aria-pressed={on}
              onClick={() => {
                setTypes((prev) => {
                  const next = new Set(prev);
                  if (next.has(t)) {
                    if (next.size === 1) return prev;
                    next.delete(t);
                  } else {
                    next.add(t);
                  }
                  return next;
                });
              }}
            >
              <span className="legend-swatch" style={{ background: meta.color }} aria-hidden="true" />
              {meta.label}
              <span className="chip-count">{typeCount(t)}</span>
            </button>
          );
        })}
      </div>

      <div className="net-layout">
        <section className="net-main" aria-label="关系网络图">
          <ForceGraph people={people} edges={edges} selected={selected} onSelect={setSelected} />
          {people.length === 0 && <p className="net-empty">当前筛选下没有人物。</p>}
        </section>

        <aside className="net-panel" aria-label="关系图信息面板">
          {person ? (
            <div className="panel-person">
              <div className="panel-row">
                {groupInfo && (
                  <span className="chip chip-plain" style={{ color: groupInfo.color }}>
                    <span className="chip-dot" style={{ background: groupInfo.color }} aria-hidden="true" />
                    {groupInfo.name}
                  </span>
                )}
                <span className="chip chip-plain" style={{ color: periodInfo?.color }}>
                  {periodInfo && <span className="chip-dot" style={{ background: periodInfo.color }} aria-hidden="true" />}
                  {periodInfo?.name ?? "未分期"}
                </span>
              </div>
              <h2 className="panel-name">{person.name}</h2>
              <p className="panel-en">{person.en}</p>
              <p className="panel-years">{person.yearsDisplay}</p>
              <p className="panel-line">{person.oneLiner}</p>
              <div className="panel-actions">
                <a className="btn btn-solid" href={href(`/p/${person.slug}`)}>
                  打开档案
                </a>
                <button type="button" className="btn btn-ghost" onClick={() => setSelected(null)}>
                  取消选中
                </button>
              </div>

              {(["origins", "influences", "collaborations", "competitions"] as const).map((key) => {
                const list = relationsOf(person.slug)[key];
                const external = externalRelationsOf(person, key);
                if (list.length === 0 && external.length === 0) return null;
                const meta = relationMeta[key];
                return (
                  <details key={key} className="panel-details" open>
                    <summary>
                      <span className="legend-swatch" style={{ background: meta.color }} aria-hidden="true" />
                      {meta.label}（{list.length + external.length}）
                    </summary>
                    <ul className="relation-list">
                      {list.map((rel) => {
                        const other = personBySlug.get(rel.slug);
                        return (
                          <li key={`${rel.type}-${rel.slug}`}>
                            <a className="rel-name" href={href(`/p/${rel.slug}`)}>
                              {other?.name ?? rel.slug}
                            </a>
                            <p className="rel-note">{rel.note}</p>
                          </li>
                        );
                      })}
                      {external.map((rel) => (
                        <li key={`external-${rel.name}-${rel.en}`} className="rel-external">
                          <a
                            className="rel-name"
                            href={rel.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`在必应搜索「${rel.query}」`}
                          >
                            {rel.name}
                            <span className="rel-badge">库外</span>
                          </a>
                          <p className="rel-note">{rel.note}</p>
                        </li>
                      ))}
                    </ul>
                  </details>
                );
              })}
              {person.relationCount === 0 && (
                <p className="panel-foot">
                  此人在库内没有可连线的明确关系。
                  {externalRelationCount(person) ? "库外关联见上，不计入关系网。" : ""}
                </p>
              )}
            </div>
          ) : (
            <div className="panel-idle">
              <p className="panel-idle-title">认识关系网</p>
              <p>
                每一节点是一位学术人物：节点颜色表示所属流派，节点大小表示其在库内的关系数。点选左侧人名或节点，右侧显示其摘要、学术脉络，并可打开完整档案。
              </p>
              <h3 className="panel-sub">四种连线</h3>
              <ul className="type-legend">
                {RELATION_TYPES.map((t) => (
                  <li key={t}>
                    <span className="legend-swatch" style={{ background: TYPE_META[t].color }} aria-hidden="true" />
                    <span>
                      <strong>{TYPE_META[t].label}</strong>
                      <span className="soft"> · {TYPE_META[t].legend}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="panel-foot">
                当前显示 {people.length} 人 · {pairCount} 组关系。同一对人物只画一条边，按渊源、影响、合作、竞争的顺序取其一。
                标「库外」的人物不在本库，点击跳转必应搜索，不画连线。
                点左侧任一节点，查看此人的关系分栏。
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

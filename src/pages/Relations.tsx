import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { ForceGraph } from "../components/ForceGraph";
import { FilterBar } from "../components/FilterBar";
import { PeopleSearch } from "../components/PeopleSearch";
import {
  externalRelationCount,
  externalRelationsOf,
  getLoadedPersonDetail,
  groupOf,
  hydratePerson,
  loadPersonDetail,
  mergePairEdges,
  peopleByBirth,
  personBySlug,
  periodOf,
  relationMeta,
  relationsOf,
  site,
} from "../data";
import { href } from "../lib/router";
import { loadSearch, personMatches, useSearchReady } from "../lib/search";
import type { PersonDetails, RelationType } from "../types";

const RELATION_TYPES: RelationType[] = ["origin", "influence", "collaboration", "competition"];

/** 筛选与图例按三组呈现：渊源、影响共用同一套单向箭头样式，合并为一组。 */
const RELATION_GROUPS: {
  key: string;
  types: RelationType[];
  label: string;
  color: string;
  legend: string;
}[] = [
  {
    key: "origin-influence",
    types: ["origin", "influence"],
    label: "渊源/影响",
    color: "#7a6a4f",
    legend: "思想传承发展，单向箭头实线",
  },
  {
    key: "collaboration",
    types: ["collaboration"],
    label: "合作",
    color: "#3e6f96",
    legend: "同一议程上的并肩合作，双向箭头虚线",
  },
  {
    key: "competition",
    types: ["competition"],
    label: "竞争",
    color: "#a1483f",
    legend: "同一问题上的竞争性答案，双向箭头点线",
  },
];

function norm(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "");
}

/**
 * 关系网页：图、节点、边、搜索与右侧人物头/库内关系全部来自入口内联的轻量索引，
 * 零额外请求即可绘制；只有选中人物需要展示「库外关联」时才按需加载该人的
 * p/<slug>.json（中位约 10KB gzip），不再等待 3.9MB 全量正文。
 */
export function RelationsPage(): JSX.Element {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [types, setTypes] = useState<Set<RelationType>>(new Set(RELATION_TYPES));
  const [selected, setSelected] = useState<string | null>(null);
  /* 记住当前选中是否由搜索带出，用于清空搜索框时撤销 */
  const searchPicked = useRef(false);
  /* 检索语料在后台加载：加载完成后触发重渲染，让按著作名/思想名的搜索完整生效。 */
  const searchReady = useSearchReady();

  useEffect(() => {
    loadSearch().catch(() => undefined);
  }, []);

  const searched = useMemo(
    () => site.people.filter((p) => personMatches(p, query)),
    [query, searchReady],
  );
  /* 搜索不再过滤节点，只用于定位人物；节点集合只受流派/时期筛选影响 */
  const people = useMemo(
    () => peopleByBirth.filter((p) => (!group || p.group === group) && (!period || p.periodId === period)),
    [group, period],
  );

  const slugs = useMemo(() => new Set(people.map((p) => p.slug)), [people]);
  /* 当前筛选范围内（不看类型开关）的边，用于关系类型 chip 的计数 */
  const scopedEdges = useMemo(() => site.edges.filter((e) => slugs.has(e.source) && slugs.has(e.target)), [slugs]);
  const mergedScoped = useMemo(() => mergePairEdges(scopedEdges), [scopedEdges]);
  /* 先按分组开关展开成原始类型再筛选，最后仍按原始优先级为每对人物保留一条代表边。 */
  const edges = useMemo(
    () => mergePairEdges(scopedEdges.filter((e) => types.has(e.type))),
    [scopedEdges, types],
  );
  const pairCount = edges.length;
  const typeCounts = useMemo(() => {
    const counts: Record<RelationType, number> = { origin: 0, influence: 0, collaboration: 0, competition: 0 };
    for (const e of mergedScoped) counts[e.type] += 1;
    return counts;
  }, [mergedScoped]);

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

  const personIndex = selected ? personBySlug.get(selected) : undefined;
  const groupInfo = personIndex ? groupOf(personIndex) : undefined;
  const periodInfo = personIndex ? periodOf(personIndex) : undefined;
  const personRelations = personIndex ? relationsOf(personIndex.slug) : null;

  /* 仅当选中人物有库外关联时，才加载其正文；无库外关联的人物面板完全由索引即时渲染。 */
  const [load, setLoad] = useState<{ slug: string; detail?: PersonDetails; error?: string } | null>(null);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const needsDetail = Boolean(personIndex && personIndex.externalCount > 0);
  useEffect(() => {
    if (!selected || !needsDetail) return;
    const cached = getLoadedPersonDetail(selected);
    if (cached) {
      setLoad({ slug: selected, detail: cached });
      return;
    }
    setLoad({ slug: selected });
    let alive = true;
    loadPersonDetail(selected)
      .then((detail) => {
        if (alive) setLoad({ slug: selected, detail });
      })
      .catch((error: unknown) => {
        if (alive) setLoad({ slug: selected, error: error instanceof Error ? error.message : "网络异常" });
      });
    return () => {
      alive = false;
    };
  }, [selected, needsDetail, detailAttempt]);

  const cachedDetail = selected ? getLoadedPersonDetail(selected) : undefined;
  const activeDetail = load && load.slug === selected ? load.detail ?? cachedDetail : cachedDetail;
  const detailError = load && load.slug === selected ? load.error ?? null : null;
  const full = personIndex ? hydratePerson(personIndex, activeDetail) : undefined;

  return (
    <div className="relations-page">
      <header className="page-head">
        <p className="eyebrow">{site.site.disciplineEn} · RELATIONS</p>
        <h1 className="page-title">关系网</h1>
        <p className="page-lead">
          在关系网中查看学术人物，根据人物关系追溯思想传播。
        </p>
      </header>

      <PeopleSearch value={query} onChange={setQuery} shown={searched.length} total={site.people.length} />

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
        {RELATION_GROUPS.map((groupMeta) => {
          const on = groupMeta.types.every((t) => types.has(t));
          const count = groupMeta.types.reduce((sum, t) => sum + typeCounts[t], 0);
          return (
            <button
              key={groupMeta.key}
              type="button"
              className={on ? "chip is-active" : "chip"}
              aria-pressed={on}
              onClick={() => {
                setTypes((prev) => {
                  const next = new Set(prev);
                  if (on) {
                    for (const t of groupMeta.types) next.delete(t);
                    if (next.size === 0) return prev;
                  } else {
                    for (const t of groupMeta.types) next.add(t);
                  }
                  return next;
                });
              }}
            >
              <span className="legend-swatch" style={{ background: groupMeta.color }} aria-hidden="true" />
              {groupMeta.label}
              <span className="chip-count">{count}</span>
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
          {personIndex ? (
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
              <h2 className="panel-name">{personIndex.name}</h2>
              <p className="panel-en">{personIndex.en}</p>
              <p className="panel-years">{personIndex.yearsDisplay}</p>
              <p className="panel-line">{personIndex.oneLiner}</p>
              <div className="panel-actions">
                <a className="btn btn-solid" href={href(`/p/${personIndex.slug}`)}>
                  打开档案
                </a>
                <button type="button" className="btn btn-ghost" onClick={() => setSelected(null)}>
                  取消选中
                </button>
              </div>

              {personRelations && (["origins", "influences", "collaborations", "competitions"] as const).map((key) => {
                const list = personRelations[key];
                const external = full ? externalRelationsOf(full, key) : [];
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
              {needsDetail && !full && (
                detailError ? (
                  <div className="panel-loading" role="alert">
                    <p>库外关联加载失败：{detailError}</p>
                    <button
                      type="button"
                      className="route-retry"
                      onClick={() => {
                        setLoad({ slug: personIndex.slug });
                        setDetailAttempt((n) => n + 1);
                      }}
                    >
                      重试
                    </button>
                  </div>
                ) : (
                  <div className="panel-loading" role="status" aria-live="polite" aria-busy="true">
                    <span className="route-loading-dot" aria-hidden="true" />
                    <p>正在加载库外关联…</p>
                  </div>
                )
              )}
              {personIndex.relationCount === 0 && (
                <p className="panel-foot">
                  此人在库内没有可连线的明确关系。
                  {externalRelationCount(personIndex) ? "库外关联见上，不计入关系网。" : ""}
                </p>
              )}
            </div>
          ) : (
            <div className="panel-idle">
              <p className="panel-idle-title">认识关系网</p>
              <p>
                每一节点是一位学术人物：节点颜色表示所属流派，节点大小表示其关系数多少。点选左侧人名或节点，右侧显示其摘要、学术脉络，并可打开完整档案。
              </p>
              <h3 className="panel-sub">三种连线</h3>
              <ul className="type-legend">
                {RELATION_GROUPS.map((groupMeta) => (
                  <li key={groupMeta.key}>
                    <span className="legend-swatch" style={{ background: groupMeta.color }} aria-hidden="true" />
                    <span>
                      <strong>{groupMeta.label}</strong>
                      <span className="soft"> · {groupMeta.legend}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="panel-foot">
                当前显示 {people.length} 人 · {pairCount} 组关系。
                同一对人物只画一条边，按渊源/影响、合作、竞争的顺序取其一，渊源/影响中优先取渊源，渊源与影响差异不大，关注渊源更有助于追溯思想传播。「库外」人物不计入关系数，点击跳转必应搜索，不画连线。
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

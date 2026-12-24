import { Fragment, useEffect, useMemo, useState } from "react";
import type { CSSProperties, JSX } from "react";
import {
  externalRelationCount,
  formatYear,
  getLoadedPersonDetail,
  groupOf,
  hydratePerson,
  loadPersonDetail,
  personBySlug,
  relationSummary,
  relationSummaryText,
  representativeLabel,
  site,
} from "../data";
import { PeopleSearch } from "../components/PeopleSearch";
import { RouteLoading } from "../components/RouteLoading";
import { navigate } from "../lib/router";
import { loadSearch, personMatches, useSearchReady } from "../lib/search";
import type { Person } from "../types";

const ROWS = [
  { key: "line", label: "一句话定位" },
  { key: "context", label: "历史坐标" },
  { key: "question", label: "核心问题" },
  { key: "contribution", label: "核心贡献" },
  { key: "thoughts", label: "学术思想" },
  { key: "works", label: "代表著作" },
  { key: "relations", label: "学术脉络" },
] as const;

type RowKey = (typeof ROWS)[number]["key"];

/** 把一条条目切成若干纯文本行（保留原始顺序，编号由渲染层补上） */
function cellLines(person: Person, key: RowKey): string[] {
  switch (key) {
    case "line":
      return [person.oneLiner];
    case "context":
      return [person.context];
    case "question":
      return person.coreQuestions.length ? person.coreQuestions : [person.coreQuestion];
    case "contribution":
      return person.coreContributions.length ? person.coreContributions : [person.coreContribution];
    case "thoughts":
      return person.thoughts.map((t) => t.title);
    case "works":
      return person.representative.length
        ? person.representative.map(representativeLabel)
        : person.works[0]
          ? [
              `《${person.works[0].title}》（${
                person.works[0].sortYear !== null ? formatYear(person.works[0].sortYear) : person.works[0].year
              }）`,
            ]
          : ["未登记"];
    default:
      return [];
  }
}

/** 逐行渲染；numbered 为真时补「1. 」这样的序号 */
function lines(items: string[], numbered: boolean): JSX.Element {
  return (
    <>
      {items.map((item, index) => (
        <Fragment key={index}>
          {index > 0 ? <br /> : null}
          {numbered && items.length > 1 ? `${index + 1}. ` : null}
          {item}
        </Fragment>
      ))}
    </>
  );
}

function cellValue(person: Person, key: RowKey): string | JSX.Element {
  switch (key) {
    case "line":
      return person.oneLiner;
    case "context":
      return person.context;
    case "question":
    case "contribution":
    case "works":
      return lines(cellLines(person, key), true);
    case "thoughts":
      // 学术思想的小标题本身带「（一）（二）」，原样保留即可
      return lines(cellLines(person, key), false);
    case "relations":
      return relationSummary(person);
    default:
      return "";
  }
}

function cellText(person: Person, key: RowKey): string {
  return key === "relations" ? relationSummaryText(person) : cellLines(person, key).join("；");
}

function normalize(value: string): string {
  return value.replace(/\s+/g, "").replace(/[《》（）()、，。；：·-]/g, "").toLowerCase();
}

/**
 * 对照页：选择器与候选列表只用轻量索引；选定 2–3 人后并行加载这几人的
 * p/<slug>.json（每人中位约 10KB gzip），不再等待 3.9MB 全量正文。
 */
export function ComparePage({ ids }: { ids: string[] }): JSX.Element {
  const selected = useMemo(
    () => ids.filter((id, i) => personBySlug.has(id) && ids.indexOf(id) === i).slice(0, 3),
    [ids],
  );
  const selectedKey = selected.join(",");
  /* 检索语料在后台加载：加载完成后触发重渲染，让按著作名/思想名的搜索完整生效。 */
  const searchReady = useSearchReady();

  useEffect(() => {
    loadSearch().catch(() => undefined);
  }, []);

  /* 已选人物的正文：已缓存的直接命中，缺失的并行拉取；失败可重试（已成功的保留在缓存里）。 */
  const [, setTick] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setLoadError(null);
    const missing = selected.filter((id) => !getLoadedPersonDetail(id));
    if (selected.length < 2 || missing.length === 0) {
      setLoading(false);
      return;
    }
    setLoading(true);
    Promise.all(missing.map((id) => loadPersonDetail(id)))
      .then(() => {
        if (!alive) return;
        setLoading(false);
        setTick((n) => n + 1);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setLoading(false);
        setLoadError(error instanceof Error ? error.message : "网络异常");
        setTick((n) => n + 1);
      });
    return () => {
      alive = false;
    };
    // selectedKey 只在已选人物集合变化时变化；attempt 由「重试」按钮递增。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey, attempt]);

  const people = selected
    .map((id) => {
      const index = personBySlug.get(id);
      return index ? hydratePerson(index, getLoadedPersonDetail(id)) : null;
    })
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  // 若 URL 里含无效 id 或超过 3 个，规范化回写
  useEffect(() => {
    if (selected.join(",") !== ids.join(",")) {
      navigate(selected.length ? `/compare?ids=${selected.join(",")}` : "/compare", true);
    }
  }, [ids, selected]);

  function toggle(slug: string): void {
    const next = selected.includes(slug)
      ? selected.filter((s) => s !== slug)
      : [...selected, slug].slice(-3);
    navigate(next.length ? `/compare?ids=${next.join(",")}` : "/compare", true);
  }

  const diffs = ROWS.map((row) => new Set(people.map((p) => normalize(cellText(p, row.key)))).size > 1);

  const [query, setQuery] = useState("");
  const matched = useMemo(
    () => site.people.filter((p) => personMatches(p, query)),
    [query, searchReady],
  );
  // 已选中的始终留在候选里，免得被搜索词挡住、无法取消
  const candidates = useMemo(
    () => site.people.filter((p) => selected.includes(p.slug) || personMatches(p, query)),
    [selected, query, searchReady],
  );

  return (
    <div className="compare-page">
      <header className="page-head">
        <p className="eyebrow">{site.site.disciplineEn} · COMPARE</p>
        <h1 className="page-title">对照</h1>
        <p className="page-lead">
          把两到三位学术人物并排放在同一张表里对照。
        </p>
      </header>

      <section className="compare-picker" aria-label="选择要对比的人物">
        <div className="picker-head">
          <span className="filter-label">选择人物</span>
          <span className="section-note">
            已选 {selected.length} / 3 {selected.length > 0 && <button type="button" className="link-btn" onClick={() => navigate("/compare", true)}>清空</button>}
          </span>
        </div>
        <PeopleSearch value={query} onChange={setQuery} shown={matched.length} total={site.people.length} />
        {candidates.length === 0 && (
          <p className="picker-empty">没有匹配「{query.trim()}」的人物，换个名字、拼音或著作试试。</p>
        )}
        <div className="picker-grid">
          {candidates.map((p) => {
            const active = selected.includes(p.slug);
            const g = groupOf(p);
            return (
              <button
                key={p.slug}
                type="button"
                className={active ? "picker-card is-active" : "picker-card"}
                aria-pressed={active}
                style={{ "--pick": g?.color } as CSSProperties}
                onClick={() => toggle(p.slug)}
              >
                <span className="picker-name">{p.name}</span>
                <span className="picker-meta">
                  {p.yearsDisplay} · {g?.name}
                </span>
                <span className="picker-mark" aria-hidden="true">
                  {active ? "✓" : "+"}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {selected.length >= 2 && (loading || loadError) ? (
        <RouteLoading
          error={loading ? null : loadError}
          message="正在准备对照表…"
          onRetry={() => {
            setLoadError(null);
            setAttempt((n) => n + 1);
          }}
        />
      ) : people.length >= 2 ? (
        <>
          <div className="compare-table-wrap" role="region" aria-label="人物对照表" tabIndex={0}>
            <table className="compare-table">
              <thead>
                <tr>
                  <th className="th-row" scope="col">
                    对照项
                  </th>
                  {people.map((p) => (
                    <th key={p.slug} scope="col">
                      <a className="ch-name" href={`#/p/${p.slug}`}>
                        {p.name}
                      </a>
                      <span className="ch-meta">{p.yearsDisplay}</span>
                      <span className="ch-meta">{groupOf(p)?.name}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ROWS.map((row, ri) => (
                  <tr key={row.key} className={diffs[ri] ? "is-diff" : undefined}>
                    <th scope="row" className="th-row">
                      {row.label}
                    </th>
                    {people.map((p) => (
                      <td key={p.slug}>{cellValue(p, row.key)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {people.some((p) => externalRelationCount(p) > 0) && (
            <p className="compare-note">
              学术脉络中标「库外」的人物不在本库，点击跳转必应搜索，不计入库内关系。
            </p>
          )}
        </>
      ) : (
        <div className="compare-hint">
          <p className="compare-hint-title">再选 {2 - people.length} 位，即可开始对照</p>
          <p>候选为完整的 {site.people.length} 位库内人物。</p>
          <p>对照表覆盖定位、历史坐标、核心问题、核心贡献、学术思想、代表著作、学术脉络。</p>
        </div>
      )}
    </div>
  );
}

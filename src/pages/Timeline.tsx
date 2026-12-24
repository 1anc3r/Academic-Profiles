import { useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import {
  getLoadedPersonDetail,
  getLoadedTimelineData,
  groupOf,
  hydratePerson,
  loadPersonDetail,
  loadTimelineData,
  personBySlug,
  periodOf,
  representativeLabel,
  site,
  timelineChartPeople,
} from "../data";
import { FilterBar } from "../components/FilterBar";
import { PeopleSearch } from "../components/PeopleSearch";
import { TimelineChart } from "../components/TimelineChart";
import { RouteLoading } from "../components/RouteLoading";
import { href } from "../lib/router";
import { loadSearch, personMatches, useSearchReady } from "../lib/search";
import type { PersonDetails, TimelinePayload } from "../types";

/**
 * 时间轴页：图表数据来自 public/data/timeline.json（约 20KB gzip，只用索引 + 每人
 * [年份, 书名, 排序年, 是否代表著作]），不再等待 3.9MB 全量正文。选中某人后，右侧头部
 * 立即用索引渲染，生平年表/著作再按需取该人的 p/<slug>.json（中位约 10KB gzip）。
 */
export function TimelinePage(): JSX.Element {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const [payload, setPayload] = useState<TimelinePayload | null>(() => getLoadedTimelineData());
  const [payloadError, setPayloadError] = useState<string | null>(null);
  const [payloadAttempt, setPayloadAttempt] = useState(0);
  /* 检索语料在后台加载：加载完成后触发重渲染，让按著作名/思想名的搜索完整生效。 */
  const searchReady = useSearchReady();

  useEffect(() => {
    loadSearch().catch(() => undefined);
  }, []);

  useEffect(() => {
    const cached = getLoadedTimelineData();
    setPayloadError(null);
    if (cached) {
      setPayload(cached);
      return;
    }
    let alive = true;
    loadTimelineData()
      .then((data) => {
        if (alive) setPayload(data);
      })
      .catch((error: unknown) => {
        if (alive) setPayloadError(error instanceof Error ? error.message : "网络异常");
      });
    return () => {
      alive = false;
    };
  }, [payloadAttempt]);

  const allPeople = useMemo(() => (payload ? timelineChartPeople(payload) : []), [payload]);
  const searched = useMemo(
    () => allPeople.filter((p) => personMatches(p, query)),
    [allPeople, query, searchReady],
  );
  const people = useMemo(
    () => searched.filter((p) => (!group || p.group === group) && (!period || p.periodId === period)),
    [searched, group, period],
  );

  useEffect(() => {
    if (selected && !people.some((p) => p.slug === selected)) setSelected(null);
  }, [people, selected]);

  /* 选中人物的正文（仅右侧面板的年表/著作需要）：带缓存，切换人物时立即用索引头部。 */
  const [load, setLoad] = useState<{ slug: string; detail?: PersonDetails; error?: string } | null>(null);
  const [detailAttempt, setDetailAttempt] = useState(0);
  useEffect(() => {
    if (!selected) return;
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
  }, [selected, detailAttempt]);

  const personIndex = selected ? personBySlug.get(selected) : undefined;
  const cachedDetail = selected ? getLoadedPersonDetail(selected) : undefined;
  const activeDetail = load && load.slug === selected ? load.detail ?? cachedDetail : cachedDetail;
  const detailError = load && load.slug === selected ? load.error ?? null : null;
  const full = personIndex ? hydratePerson(personIndex, activeDetail) : undefined;
  const groupInfo = personIndex ? groupOf(personIndex) : undefined;
  const periodInfo = personIndex ? periodOf(personIndex) : undefined;

  return (
    <div className="timeline-page">
      <header className="page-head">
        <p className="eyebrow">{site.site.disciplineEn} · TIMELINE</p>
        <h1 className="page-title">时间轴</h1>
        <p className="page-lead">
          以时间维度查看学术人物，根据历史坐标理解思想演变。
        </p>
      </header>

      <PeopleSearch value={query} onChange={setQuery} shown={people.length} total={site.people.length} />

      <FilterBar
        people={searched}
        groups={site.groups}
        periods={site.periods}
        group={group}
        period={period}
        onGroup={setGroup}
        onPeriod={setPeriod}
      />

      <div className="timeline-layout">
        <section className="timeline-main" aria-label="人物时间轴">
          {payload ? (
            <TimelineChart people={people} selected={selected} onSelect={setSelected} />
          ) : (
            <RouteLoading
              error={payloadError}
              message="正在加载时间轴数据…"
              onRetry={() => {
                setPayloadError(null);
                setPayloadAttempt((n) => n + 1);
              }}
            />
          )}
        </section>

        <aside className="timeline-panel" aria-label="时间轴信息面板">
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
              <p className="panel-years">
                {personIndex.yearsDisplay}
                {personIndex.yearsPending && <span className="soft"> · 卒年待考</span>}
              </p>
              <p className="panel-line">{personIndex.oneLiner}</p>
              {full && full.representative.length > 0 && (
                <p className="panel-rep">
                  代表著作 · {full.representative.map(representativeLabel).join("、")}
                </p>
              )}
              <div className="panel-actions">
                <a className="btn btn-solid" href={href(`/p/${personIndex.slug}`)}>
                  打开档案
                </a>
                <button type="button" className="btn btn-ghost" onClick={() => setSelected(null)}>
                  取消选中
                </button>
              </div>
              {full ? (
                <>
                  <details className="panel-details" open>
                    <summary>生平年表</summary>
                    <div className="mini-table">
                      {full.timeline.map((entry, i) => (
                        <div key={i} className="mini-row">
                          <span className="mini-year">{entry.year}</span>
                          <span>
                            {entry.event}
                            {entry.significance && <span className="soft"> · {entry.significance}</span>}
                          </span>
                        </div>
                      ))}
                    </div>
                  </details>
                  <details className="panel-details" open>
                    <summary>学术著作（{full.works.length}）</summary>
                    <div className="mini-table">
                      {full.works.map((work, i) => (
                        <div key={i} className="mini-row">
                          <span className="mini-year">{work.year}</span>
                          <span>{work.title}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                </>
              ) : detailError ? (
                <div className="panel-loading" role="alert">
                  <p>生平年表与著作加载失败：{detailError}</p>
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
                  <p>正在加载生平年表与著作…</p>
                </div>
              )}
            </div>
          ) : (
            <div className="panel-idle">
              <p className="panel-idle-title">认识时间轴</p>
              <p>
                每一行是一位学术人物：横条为生平跨度，实线为已知生卒，虚线为生卒待考；人物名始终在横条左端，随横条一起移动；横条上的圆点为其主要著作，实心为代表著作。竖虚线标注学科史上的关键锚点（时期分界线）；底色为时期带。左侧纵向滑块固定翻动十位人物，底部横向滑块移动时间视野，两者互相联动。点选左侧人名或横条，右侧显示其摘要、生平年表、代表著作，并可打开完整档案。
              </p>
              <h3 className="panel-sub">学术锚点</h3>
              <ul className="milestone-list">
                {site.milestones.map((m) => (
                  <li key={`${m.year}-${m.label}`}>
                    <span className="ms-year">{m.year}</span>
                    <span>{m.label}</span>
                  </li>
                ))}
              </ul>
              <h3 className="panel-sub">时期配色</h3>
              <ul className="period-legend">
                {site.periods.map((p) => (
                  <li key={p.id}>
                    <span className="legend-swatch" style={{ background: p.color }} aria-hidden="true" />
                    <span>
                      {p.name}
                      <span className="soft">
                        {" "}
                        {p.start}–{p.end}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="panel-foot">
                随出生年排序，跨度为{" "}
                {site.stats.yearMin < 0 ? `前${-site.stats.yearMin}` : site.stats.spanStart}—{site.stats.spanLabel}
                。时期是按代表著作发表年份归入的学理坐标，不是人物的自我认同。
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

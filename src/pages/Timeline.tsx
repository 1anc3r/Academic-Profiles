import { useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import { representativeLabel, groupOf, personBySlug, periodOf, site } from "../data";
import { FilterBar } from "../components/FilterBar";
import { PeopleSearch } from "../components/PeopleSearch";
import { TimelineChart } from "../components/TimelineChart";
import { href } from "../lib/router";
import { personMatches } from "../lib/search";

export function TimelinePage(): JSX.Element {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const searched = useMemo(() => site.people.filter((p) => personMatches(p, query)), [query]);
  const people = useMemo(
    () =>
      [...searched]
        .sort((a, b) => (a.birth ?? 9999) - (b.birth ?? 9999))
        .filter((p) => (!group || p.group === group) && (!period || p.periodId === period)),
    [searched, group, period],
  );

  useEffect(() => {
    if (selected && !people.some((p) => p.slug === selected)) setSelected(null);
  }, [people, selected]);

  const person = selected ? personBySlug.get(selected) : undefined;
  const groupInfo = person ? groupOf(person) : undefined;
  const periodInfo = person ? periodOf(person) : undefined;
  // const filterNote = query.trim()
  //   ? `搜索「${query.trim()}」：${people.length} 位人物`
  //   : group || period
  //     ? `筛选中：${people.length} / ${site.people.length} 位人物`
  //     : `全部 ${site.people.length} 位人物`;

  return (
    <div className="timeline-page">
      <header className="page-head">
        <p className="eyebrow">TIMELINE · {site.site.discipline}</p>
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
          {/* <div className="chart-head">
            <span>{filterNote}</span>
            <span className="chart-hint">
              <span className="hint-wide">
                光标拖动平移 · 滚轮缩放 · 点击查看详情
              </span>
              <span className="hint-touch">
                双指拖动平移 · 双指缩放 · 点击查看详情
              </span>
            </span>
          </div> */}
          <TimelineChart people={people} selected={selected} onSelect={setSelected} />
        </section>

        <aside className="timeline-panel" aria-label="时间轴信息面板">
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
              <p className="panel-years">
                {person.yearsDisplay}
                {person.yearsPending && <span className="soft"> · 卒年待考</span>}
              </p>
              <p className="panel-line">{person.oneLiner}</p>
              {person.representative.length > 0 && (
                <p className="panel-rep">
                  代表著作 · {person.representative.map(representativeLabel).join("、")}
                </p>
              )}
              <div className="panel-actions">
                <a className="btn btn-solid" href={href(`/p/${person.slug}`)}>
                  打开档案
                </a>
                <button type="button" className="btn btn-ghost" onClick={() => setSelected(null)}>
                  取消选中
                </button>
              </div>
              <details className="panel-details" open>
                <summary>生平年表</summary>
                <div className="mini-table">
                  {person.timeline.map((entry, i) => (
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
                <summary>学术著作（{person.works.length}）</summary>
                <div className="mini-table">
                  {person.works.map((work, i) => (
                    <div key={i} className="mini-row">
                      <span className="mini-year">{work.year}</span>
                      <span>{work.title}</span>
                    </div>
                  ))}
                </div>
              </details>
            </div>
          ) : (
            <div className="panel-idle">
              <p className="panel-idle-title">认识时间轴</p>
              <p>
                每一行是一位学术人物：横条为生平跨度，实线为已知生卒，虚线为生卒待考；人物名就写在横条左端，随横条一起移动。横条上的圆点为其主要著作，实心为代表著作。竖虚线标注学科史上的关键锚点；底色为时期带。左侧纵向滑块固定翻动十位人物，底部横向滑块移动时间视野，两者互相联动。点选人名或横条，右侧显示其摘要、生平年表、代表著作，并可打开完整档案。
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

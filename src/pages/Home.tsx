import { useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import { formatNumber, peopleByBirth, personCountByGroup, personCountByPeriod, site } from "../data";
import { FilterBar } from "../components/FilterBar";
import { PersonCard } from "../components/PersonCard";

function hashParam(name: string): string | null {
  const raw = window.location.hash.replace(/^#/, "");
  const query = raw.split("?")[1];
  if (!query) return null;
  return new URLSearchParams(query).get(name);
}

export function HomePage(): JSX.Element {
  const [group, setGroup] = useState<string | null>(() => hashParam("group"));
  const [period, setPeriod] = useState<string | null>(() => hashParam("period"));

  useEffect(() => {
    const sync = () => {
      const g = hashParam("group");
      const p = hashParam("period");
      if (g) setGroup(g);
      if (p) setPeriod(p);
      if (!g && !p && (window.location.hash === "#/" || window.location.hash === "")) {
        setGroup(null);
        setPeriod(null);
      }
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const periods = useMemo(
    () => site.periods.filter((p) => (personCountByPeriod.get(p.id) ?? 0) > 0),
    [],
  );
  const people = useMemo(
    () =>
      peopleByBirth.filter((p) => (!group || p.group === group) && (!period || p.periodId === period)),
    [group, period],
  );

  const stats = site.stats;

  return (
    <div className="home">
      <section className="hero">
        <p className="eyebrow">
          {site.site.disciplineEn} · {site.site.titleEn}
        </p>
        <h1 className="hero-title">{site.site.title}</h1>
        <p className="hero-lead">
          将 <strong>{site.site.discipline}</strong> {site.stats.persons} 位学术人物的生平、著作与关系，编成一张可以检索、可以对照、可以沿时间轴与关系网浏览的知识地图。
        </p>
        <dl className="stats">
          <div className="stat">
            <dt>人物</dt>
            <dd>{stats.persons}</dd>
          </div>
          <div className="stat">
            <dt>流派</dt>
            <dd>{stats.groups}</dd>
          </div>
          <div className="stat">
            <dt>跨度</dt>
            <dd>{stats.yearMin < 0 ? `前${-stats.yearMin}` : stats.spanStart}—{stats.spanLabel}</dd>
          </div>
          <div className="stat">
            <dt>关系</dt>
            <dd>{stats.relations}</dd>
          </div>
          <div className="stat">
            <dt>字数</dt>
            <dd>{formatNumber(stats.chars)}</dd>
          </div>
        </dl>
      </section>

      <section className="people-section" aria-labelledby="people-title">
        <div className="section-head">
          <h2 id="people-title">学术人物档案库</h2>
          <p className="section-note">
            共 {site.people.length} 位 · 按生年排序 · 以流派与时期筛选
          </p>
        </div>
        <FilterBar
          people={site.people}
          groups={site.groups}
          periods={periods}
          group={group}
          period={period}
          onGroup={setGroup}
          onPeriod={setPeriod}
          groupCounts={personCountByGroup}
          periodCounts={personCountByPeriod}
        />
        {people.length === 0 ? (
          <div className="empty-state">
            <p>没有同时符合这两个条件的人物。</p>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setGroup(null);
                setPeriod(null);
              }}
            >
              清除筛选
            </button>
          </div>
        ) : (
          <div className="card-grid">
            {people.map((person) => (
              <PersonCard key={person.slug} person={person} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

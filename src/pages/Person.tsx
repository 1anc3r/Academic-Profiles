import { useEffect, useMemo, useState } from "react";
import type { JSX, ReactNode } from "react";
import { Blocks } from "../lib/text";
import {
  getLoadedPersonDetail,
  groupOf,
  hydratePerson,
  loadPersonDetail,
  peopleByBirth,
  periodOf,
  personIndex,
} from "../data";
import { href } from "../lib/router";
import { LifeTimeline, WorksTimeline } from "../components/PersonTimelines";
import { RelationTree } from "../components/RelationTree";
import { RouteLoading } from "../components/RouteLoading";
import type { Person, PersonDetails, PersonIndex } from "../types";

function cleanTitle(title: string): string {
  return title.replace(/^（[一二三四五六七八九十]+）\s*/, "").trim();
}

interface TocEntry {
  id: string;
  label: string;
  level: 2 | 3;
}

function tocEntries(person: Person): TocEntry[] {
  const entries: TocEntry[] = [
    { id: "sec-loc", label: "定位", level: 2 },
    { id: "sec-timeline", label: "生平年表", level: 2 },
    { id: "sec-works", label: "学术著作", level: 2 },
    { id: "sec-thoughts", label: "学术思想", level: 2 },
  ];
  const thoughts = person.sections.find((s) => s.key === "thoughts");
  thoughts?.subs.forEach((sub, i) => entries.push({ id: `thought-${i}`, label: cleanTitle(sub.title), level: 3 }));
  entries.push({ id: "sec-relations", label: "学术脉络与关系", level: 2 });
  return entries;
}

function SectionTitle({ id, eyebrow, children }: { id: string; eyebrow?: string; children: ReactNode }): JSX.Element {
  return (
    <h2 id={id} className="section-title" tabIndex={-1}>
      {eyebrow && <span className="section-eyebrow">{eyebrow}</span>}
      {children}
    </h2>
  );
}

/**
 * 人物页：索引里的头部（流派、时期、姓名、生卒年）立即渲染，正文只加载当前人物的
 * p/<slug>.json（中位约 10KB gzip），到位后展开目录、年表、著作、思想与关系。
 * 若从首页/时间轴悬停预热过，这里直接命中缓存，零等待。
 */
export function PersonPage({ person, q }: { person: PersonIndex; q: string | null }): JSX.Element {
  const [load, setLoad] = useState<{ slug: string; detail?: PersonDetails; error?: string }>(() => ({
    slug: person.slug,
    detail: getLoadedPersonDetail(person.slug),
  }));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setTocOpen(false);
    const cached = getLoadedPersonDetail(person.slug);
    if (cached) {
      setLoad({ slug: person.slug, detail: cached });
      return;
    }
    setLoad({ slug: person.slug });
    let alive = true;
    loadPersonDetail(person.slug)
      .then((detail) => {
        if (alive) setLoad({ slug: person.slug, detail });
      })
      .catch((error: unknown) => {
        if (alive) setLoad({ slug: person.slug, error: error instanceof Error ? error.message : "网络异常" });
      });
    return () => {
      alive = false;
    };
  }, [person.slug, attempt]);

  const error = load.slug === person.slug ? load.error ?? null : null;
  const detail = load.slug === person.slug ? load.detail : undefined;
  const full = useMemo(() => hydratePerson(person, detail), [person, detail]);
  const entries = useMemo(() => (full ? tocEntries(full) : []), [full]);

  const group = groupOf(person);
  const period = periodOf(person);
  const [active, setActive] = useState("sec-loc");
  const [tocOpen, setTocOpen] = useState(false);

  const index = personIndex(person);
  const prev = index > 0 ? peopleByBirth[index - 1] : null;
  const next = index >= 0 && index < peopleByBirth.length - 1 ? peopleByBirth[index + 1] : null;

  useEffect(() => {
    window.scrollTo(0, 0);
    setTocOpen(false);
    if (!q || !full) return;
    const timer = window.setTimeout(() => {
      const hit = [...document.querySelectorAll<HTMLElement>("mark")][0];
      hit?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 120);
    return () => window.clearTimeout(timer);
    // 正文到位（full 由 null → 对象）时也要重新定位一次搜索词。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person.slug, q, full]);

  useEffect(() => {
    if (!full) return;
    /* 目录节点在本次人物渲染后位置固定：缓存元素引用，滚动帧里只读 getBoundingClientRect。 */
    const targets = entries
      .map((entry) => ({ id: entry.id, el: document.getElementById(entry.id) }))
      .filter((t): t is { id: string; el: HTMLElement } => Boolean(t.el));
    const onScroll = () => {
      let current = entries[0]?.id ?? "sec-loc";
      for (const target of targets) {
        if (target.el.getBoundingClientRect().top <= 140) current = target.id;
      }
      setActive(current);
    };
    let frame = 0;
    const handler = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(onScroll);
    };
    window.addEventListener("scroll", handler, { passive: true });
    handler();
    return () => {
      window.removeEventListener("scroll", handler);
      window.cancelAnimationFrame(frame);
    };
  }, [entries, full]);

  function jump(id: string): void {
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
    setTocOpen(false);
  }

  const loc = full?.sections.find((s) => s.key === "loc");
  const life = full?.sections.find((s) => s.key === "life");
  const works = full?.sections.find((s) => s.key === "works");
  const thoughts = full?.sections.find((s) => s.key === "thoughts");
  const relations = full?.sections.find((s) => s.key === "relations");

  return (
    <div className="person-page">
      <header className="person-head">
        <div className="person-meta">
          {group && (
            <span className="chip chip-plain" style={{ color: group.color }}>
              <span className="chip-dot" style={{ background: group.color }} aria-hidden="true" />
              {group.name}
            </span>
          )}
          {period && (
            <span className="chip chip-plain">
              <span className="chip-dot" style={{ background: period.color }} aria-hidden="true" />
              {period.name}
            </span>
          )}
          <span className="person-years">{person.yearsDisplay}</span>
        </div>
        <h1 className="person-name">{person.name}</h1>
        {person.en && <p className="person-en">{person.en}</p>}
        {full?.quote?.text && (
          <blockquote className="person-quote">
            <p>“{full.quote.text}”</p>
            <footer>
              {full.quote.source}
              {full.quote.paraphrased && <span className="paraphrase-badge">编者概括，非原文</span>}
            </footer>
          </blockquote>
        )}
        {q && (
          <p className="hit-banner">
            正在定位搜索词「{q}」<a href={href(`/p/${person.slug}`)}>清除</a>
          </p>
        )}
      </header>

      {full ? (
        <>
          <div className="person-layout">
            <aside className="toc" aria-label="本文目录">
              <p className="toc-title">目录</p>
              <nav>
                <ol>
                  {entries.map((entry) => (
                    <li key={entry.id} className={entry.level === 3 ? "toc-sub" : "toc-h2"}>
                      <a
                        href={`#${entry.id}`}
                        className={active === entry.id ? "is-active" : undefined}
                        aria-current={active === entry.id ? "location" : undefined}
                        onClick={(event) => {
                          event.preventDefault();
                          jump(entry.id);
                        }}
                      >
                        {entry.label}
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>
              <p className="toc-note">按段落滚动高亮</p>
            </aside>

            <article className="person-body">
              <section className="person-section" aria-labelledby="sec-loc">
                <SectionTitle id="sec-loc" eyebrow="01">
                  定位
                </SectionTitle>
                {loc?.subs.map((sub) => (
                  <div key={sub.id} className="loc-block">
                    <h3 className="loc-title">{cleanTitle(sub.title)}</h3>
                    <Blocks blocks={sub.blocks} hl={q ?? undefined} />
                  </div>
                ))}
              </section>

              <section className="person-section" aria-labelledby="sec-timeline">
                <SectionTitle id="sec-timeline" eyebrow="02">
                  生平<span className="soft">年表</span>
                </SectionTitle>
                <LifeTimeline person={full} />
                {life?.blocks.length ? <Blocks blocks={life.blocks} hl={q ?? undefined} /> : null}
                {life?.subs.map((sub) => (
                  <Blocks key={sub.id} blocks={sub.blocks} hl={q ?? undefined} />
                ))}
              </section>

              <section className="person-section" aria-labelledby="sec-works">
                <SectionTitle id="sec-works" eyebrow="03">
                  学术<span className="soft">著作</span>
                </SectionTitle>
                <WorksTimeline person={full} />
                {works?.blocks.length ? <Blocks blocks={works.blocks} hl={q ?? undefined} /> : null}
                {works?.subs.map((sub) => (
                  <Blocks key={sub.id} blocks={sub.blocks} hl={q ?? undefined} />
                ))}
              </section>

              <section className="person-section" aria-labelledby="sec-thoughts">
                <SectionTitle id="sec-thoughts" eyebrow="04">
                  学术<span className="soft">思想</span>
                </SectionTitle>
                {thoughts?.subs.map((sub, i) => (
                  <section key={sub.id} id={`thought-${i}`} className="thought-block">
                    <h3 className="thought-title">{cleanTitle(sub.title)}</h3>
                    <Blocks blocks={sub.blocks} hl={q ?? undefined} />
                  </section>
                ))}
              </section>

              <section className="person-section" aria-labelledby="sec-relations">
                <SectionTitle id="sec-relations" eyebrow="05">
                  学术<span className="soft">脉络与关系</span>
                </SectionTitle>
                <p className="section-hint">
                  仅呈现档案库内的关联；上为渊源、下为影响、左为合作、右为竞争。点击“展开”查看说明并可跳转。
                </p>
                <RelationTree person={full} />

                {relations?.subs.map((sub) => (
                  <div key={sub.id} className="relation-source-block">
                    <h3 className="relation-source-title">{cleanTitle(sub.title)}</h3>
                    <Blocks blocks={sub.blocks} hl={q ?? undefined} />
                  </div>
                ))}
              </section>

              <p className="source-note">档案来源：content/{person.sourceFile} · 编者整理，事实与评价以原始出版物为准。</p>

              <nav className="person-pager" aria-label="上一位 / 下一位">
                {prev ? (
                  <a className="pager-link prev" href={href(`/p/${prev.slug}`)}>
                    <span className="pager-dir">上一位</span>
                    <span className="pager-name">{prev.name}</span>
                    <span className="pager-years">{prev.yearsDisplay}</span>
                  </a>
                ) : (
                  <span />
                )}
                {next ? (
                  <a className="pager-link next" href={href(`/p/${next.slug}`)}>
                    <span className="pager-dir">下一位</span>
                    <span className="pager-name">{next.name}</span>
                    <span className="pager-years">{next.yearsDisplay}</span>
                  </a>
                ) : (
                  <span />
                )}
              </nav>
            </article>
          </div>

          <button type="button" className="toc-fab" onClick={() => setTocOpen(true)} aria-expanded={tocOpen}>
            目录
          </button>
          {tocOpen && (
            <div className="toc-drawer" role="dialog" aria-label="目录">
              <button type="button" className="drawer-backdrop" aria-label="关闭目录" onClick={() => setTocOpen(false)} />
              <div className="drawer-panel">
                <div className="drawer-head">
                  <span>目录</span>
                  <button type="button" className="icon-btn" onClick={() => setTocOpen(false)} aria-label="关闭">
                    ×
                  </button>
                </div>
                <nav>
                  <ol>
                    {entries.map((entry) => (
                      <li key={entry.id} className={entry.level === 3 ? "toc-sub" : "toc-h2"}>
                        <a
                          href={`#${entry.id}`}
                          onClick={(event) => {
                            event.preventDefault();
                            jump(entry.id);
                          }}
                        >
                          {entry.label}
                        </a>
                      </li>
                    ))}
                  </ol>
                </nav>
              </div>
            </div>
          )}
        </>
      ) : (
        <RouteLoading
          error={error}
          onRetry={() => {
            setLoad({ slug: person.slug });
            setAttempt((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

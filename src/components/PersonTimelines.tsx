import { memo, type JSX } from "react";
import { periodForYear, representativeTitles, site } from "../data";
import type { Person } from "../types";
import {
  AxisLine,
  AxisTicks,
  LIFE_BAR_OPACITY,
  LIFE_BAR_WIDTH,
  PENDING_DASH,
  PeriodBands,
  TimelineLegend,
  WorkDot,
  type LegendItem,
  type Scale,
} from "./TimelineKit";

const W = 760;
const H = 126;
const PAD_L = 20;
const PAD_R = 20;
const BAND_TOP = 28;
const AXIS_Y = 100;
const BAR_Y = 64;
const DOT_R = 3.4;
const MIN_SPAN = 12;

function makeScale(start: number, end: number): Scale {
  const span = Math.max(1, end - start);
  return (year: number) => PAD_L + ((year - start) / span) * (W - PAD_L - PAD_R);
}

function clampDomain(start: number, end: number, minSpan: number): [number, number] {
  return end - start >= minSpan ? [start, end] : [start, start + minSpan];
}

function yearsOf(person: Person): number[] {
  return [
    ...person.timeline.map((t) => t.sortYear),
    ...person.works.map((w) => w.sortYear),
  ].filter((y): y is number => y !== null);
}

/**
 * 两张小图共用同一个视野：生卒年、年表事件、著作年份的并集再留一点边距。
 * 这样两张图的年份刻度落在同一条垂直线上，横向可以直接对照。
 */
function domainOf(person: Person, years: number[]): [number, number] {
  const first = Math.min(...[person.birth, ...years].filter((y): y is number => y !== null));
  const last = Math.max(...[person.death, ...years].filter((y): y is number => y !== null));
  if (!Number.isFinite(first) || !Number.isFinite(last)) return clampDomain(1880, 1960, MIN_SPAN);
  return clampDomain(first - 2, last + 3, MIN_SPAN);
}

/** 生平跨度条：未知卒年时向右延伸到最后一个已知年份（或出生后 40 年），并用虚线表示待考。 */
function lifeBar(
  person: Person,
  x: Scale,
  start: number,
  end: number,
  years: number[],
): { x1: number; x2: number; dashed: boolean } {
  const birth = person.birth ?? Math.min(...years.length ? years : [start]);
  const lastKnown = Math.max(birth, ...years);
  const fin = person.death ?? Math.max(lastKnown + 2, birth + 40);
  const x1 = x(Math.max(birth, start));
  const x2 = x(Math.min(fin, end));
  return { x1, x2: Math.max(x1 + 1, x2), dashed: person.death === null };
}

/** 视野内是否真的画出了时期带（古代人物的生卒年早于 1700 就没有）。 */
function hasBand(start: number, end: number): boolean {
  return site.periods.some((period) => period.start < end && period.end > start);
}

function LifeBar({
  person,
  x,
  start,
  end,
  years,
}: {
  person: Person;
  x: Scale;
  start: number;
  end: number;
  years: number[];
}): JSX.Element {
  const bar = lifeBar(person, x, start, end, years);
  return (
    <line
      x1={bar.x1}
      y1={BAR_Y}
      x2={bar.x2}
      y2={BAR_Y}
      stroke="currentColor"
      strokeWidth={LIFE_BAR_WIDTH}
      strokeLinecap="round"
      opacity={LIFE_BAR_OPACITY}
      strokeDasharray={bar.dashed ? PENDING_DASH : undefined}
    />
  );
}

function Frame({
  person,
  start,
  end,
  x,
  years,
  label,
  children,
}: {
  person: Person;
  start: number;
  end: number;
  x: Scale;
  years: number[];
  label: string;
  children: (x: Scale) => JSX.Element;
}): JSX.Element {
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${person.name}的${label}`}>
      <PeriodBands x={x} from={start} to={end} y={BAND_TOP} height={AXIS_Y - BAND_TOP} labelOffset={14} />
      <AxisTicks x={x} from={start} to={end} y={AXIS_Y} />
      <AxisLine x1={PAD_L} x2={W - PAD_R} y={AXIS_Y} />
      <LifeBar person={person} x={x} start={start} end={end} years={years} />
      {children(x)}
    </svg>
  );
}

/**
 * 人物页的两张小图只依赖 person：滚动目录高亮会频繁重渲染 PersonPage，
 * memo 让两张纯静态 SVG 图在 person 未变时直接跳过（年表/著作年份只遍历一次）。
 */
export const LifeTimeline = memo(function LifeTimeline({ person }: { person: Person }): JSX.Element {
  const years = yearsOf(person);
  const [start, end] = domainOf(person, years);
  const x = makeScale(start, end);
  const dots = person.timeline.filter((t) => t.sortYear !== null);
  const legend: LegendItem[] = [
    { kind: "line", label: "生平跨度（待考为虚线）" },
    { kind: "dot", label: "年表事件" },
  ];
  if (hasBand(start, end)) legend.push({ kind: "band", label: "底色为时期带" });
  return (
    <figure className="mini-chart">
      <Frame person={person} start={start} end={end} x={x} years={years} label="生平时间轴">
        {() => (
          <>
            {dots.map((t, i) => (
              <g key={`${t.year}-${i}`}>
                <circle cx={x(t.sortYear!)} cy={BAR_Y} r={DOT_R} fill="var(--card)" stroke="currentColor" strokeWidth={1.4} />
                <title>{`${t.year} ${t.event}`}</title>
              </g>
            ))}
          </>
        )}
      </Frame>
      <TimelineLegend items={legend} />
    </figure>
  );
});

export const WorksTimeline = memo(function WorksTimeline({ person }: { person: Person }): JSX.Element {
  const years = yearsOf(person);
  const [start, end] = domainOf(person, years);
  const x = makeScale(start, end);
  const repTitles = representativeTitles(person);
  const legend: LegendItem[] = [
    { kind: "line", label: "生平跨度（待考为虚线）" },
    { kind: "dot", label: "著作" },
    { kind: "dot", label: repTitles.length ? `代表著作 · ${repTitles.join("")}` : "代表著作", solid: true },
  ];
  if (hasBand(start, end)) legend.push({ kind: "band", label: "底色为时期带" });
  return (
    <figure className="mini-chart">
      <Frame person={person} start={start} end={end} x={x} years={years} label="著作时间轴">
        {() => (
          <>
            {person.works.map((work, i) => {
              if (work.sortYear === null) return null;
              const representative = Boolean(work.representative);
              return (
                <WorkDot
                  key={`${work.title}-${i}`}
                  cx={x(work.sortYear)}
                  cy={BAR_Y}
                  r={DOT_R}
                  representative={representative}
                  color={periodForYear(work.sortYear)?.color}
                  title={`${work.year} 《${work.title}》${representative ? "（代表著作）" : ""}`}
                />
              );
            })}
          </>
        )}
      </Frame>
      <TimelineLegend items={legend} />
    </figure>
  );
});

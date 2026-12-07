import type { JSX } from "react";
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

function makeScale(start: number, end: number): Scale {
  const span = Math.max(1, end - start);
  return (year: number) => PAD_L + ((year - start) / span) * (W - PAD_L - PAD_R);
}

function clampDomain(start: number, end: number, minSpan: number): [number, number] {
  return end - start >= minSpan ? [start, end] : [start, start + minSpan];
}

/** 视野内是否真的画出了时期带（古代人物的生卒年早于 1700 就没有）。 */
function hasBand(start: number, end: number): boolean {
  return site.periods.some((period) => period.start < end && period.end > start);
}

export function LifeTimeline({ person }: { person: Person }): JSX.Element {
  const eventYears = person.timeline.map((t) => t.sortYear).filter((y): y is number => y !== null);
  const firstYear = eventYears.length ? Math.min(...eventYears) : null;
  const lastWork = person.works.reduce<number | null>(
    (max, w) => (w.sortYear !== null && (max === null || w.sortYear > max) ? w.sortYear : max),
    null,
  );
  const anchor = person.birth ?? firstYear ?? 1900;
  const [start, end] = clampDomain(
    anchor - 2,
    Math.max((person.death ?? person.birth ?? (eventYears.length ? Math.max(...eventYears) : anchor + 40)) + 3, (lastWork ?? anchor) + 2),
    12,
  );
  const x = makeScale(start, end);
  const dots = person.timeline.filter((t) => t.sortYear !== null);
  const legend: LegendItem[] = [
    { kind: "line", label: "生平跨度（待考为虚线）" },
    { kind: "dot", label: "年表事件" },
  ];
  if (hasBand(start, end)) legend.push({ kind: "band", label: "底色为时期带" });
  return (
    <figure className="mini-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${person.name}的生平时间轴`}>
        <PeriodBands x={x} from={start} to={end} y={BAND_TOP} height={AXIS_Y - BAND_TOP} labelOffset={14} />
        <AxisTicks x={x} from={start} to={end} y={AXIS_Y} />
        <AxisLine x1={PAD_L} x2={W - PAD_R} y={AXIS_Y} />
        <line
          x1={x(person.birth ?? start)}
          y1={BAR_Y}
          x2={x(person.death ?? end - 2)}
          y2={BAR_Y}
          stroke="currentColor"
          strokeWidth={LIFE_BAR_WIDTH}
          strokeLinecap="round"
          opacity={LIFE_BAR_OPACITY}
          strokeDasharray={person.death ? undefined : PENDING_DASH}
        />
        {dots.map((t, i) => (
          <g key={`${t.year}-${i}`}>
            <circle cx={x(t.sortYear!)} cy={BAR_Y} r={3.4} fill="var(--card)" stroke="currentColor" strokeWidth={1.4} />
            <title>{`${t.year} ${t.event}`}</title>
          </g>
        ))}
      </svg>
      <TimelineLegend items={legend} />
    </figure>
  );
}

export function WorksTimeline({ person }: { person: Person }): JSX.Element {
  const years = person.works.map((w) => w.sortYear).filter((y): y is number => y !== null);
  const fallback = person.birth ?? 1900;
  const [start, end] = clampDomain(
    (years.length ? Math.min(...years) : fallback) - 3,
    (years.length ? Math.max(...years) : (person.death ?? fallback + 40)) + 3,
    10,
  );
  const x = makeScale(start, end);
  const repTitles = representativeTitles(person);
  const legend: LegendItem[] = [
    { kind: "dot", label: "著作" },
    { kind: "dot", label: repTitles.length ? `代表著作 · ${repTitles.join("")}` : "代表著作", solid: true },
  ];
  if (hasBand(start, end)) legend.push({ kind: "band", label: "底色为时期带" });
  return (
    <figure className="mini-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${person.name}的著作时间轴`}>
        <PeriodBands x={x} from={start} to={end} y={BAND_TOP} height={AXIS_Y - BAND_TOP} labelOffset={14} />
        <AxisTicks x={x} from={start} to={end} y={AXIS_Y} />
        <AxisLine x1={PAD_L} x2={W - PAD_R} y={AXIS_Y} />
        {years.length > 1 && (
          <line
            x1={x(Math.min(...years))}
            y1={BAR_Y}
            x2={x(Math.max(...years))}
            y2={BAR_Y}
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            opacity={0.35}
          />
        )}
        {person.works.map((work, i) => {
          if (work.sortYear === null) return null;
          const representative = Boolean(work.representative);
          return (
            <WorkDot
              key={`${work.title}-${i}`}
              cx={x(work.sortYear)}
              cy={BAR_Y}
              r={3.6}
              representative={representative}
              color={periodForYear(work.sortYear)?.color}
              title={`${work.year} 《${work.title}》${representative ? "（代表著作）" : ""}`}
            />
          );
        })}
      </svg>
      <TimelineLegend items={legend} />
    </figure>
  );
}

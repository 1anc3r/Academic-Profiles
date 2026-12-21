import { memo, type JSX } from "react";
import { formatYear, site } from "../data";

/* ------------------------------------------------------------------ *
 * 时间轴基础件：全站大图（TimelineChart）与人物页小图（PersonTimelines）
 * 都从这里取刻度、时期带、点样式与图例，保证各处时间轴是同一套语法。
 * ------------------------------------------------------------------ */

/** 时期带统一透明度 */
export const BAND_OPACITY = 0.08;
/** 生平横条的统一粗细与透明度 */
export const LIFE_BAR_WIDTH = 5;
export const LIFE_BAR_OPACITY = 0.8;
/** 生卒待考的虚线段 */
export const PENDING_DASH = "2 7";
/** 刻度线长度与刻度文字基线偏移 */
export const TICK_LEN = 4;
export const TICK_LABEL_GAP = 16;
/** 时期名标签的画与不画的分界（像素宽） */
const BAND_LABEL_MIN = 78;

export type Scale = (year: number) => number;

/** 步长阶梯：按视野跨度选一个「整」年份间隔，所有时间轴共用。 */
export function tickStep(span: number): number {
  if (span > 800) return 200;
  if (span > 400) return 100;
  if (span > 160) return 50;
  if (span > 80) return 25;
  if (span > 36) return 10;
  return 5;
}

export function tickYears(from: number, to: number): number[] {
  const step = tickStep(to - from);
  const out: number[] = [];
  for (let year = Math.ceil(from / step) * step; year <= to; year += step) out.push(year);
  return out;
}

/** 时期带：底色 + 时期名。labelOffset 为标签距带顶的偏移，不传则不画标签。 */
export const PeriodBands = memo(function PeriodBands({
  x,
  from,
  to,
  y,
  height,
  labelOffset,
}: {
  x: Scale;
  from: number;
  to: number;
  y: number;
  height: number;
  labelOffset?: number;
}): JSX.Element {
  return (
    <>
      {site.periods.map((period) => {
        const a = Math.max(period.start, from);
        const b = Math.min(period.end, to);
        if (b <= a) return null;
        const width = x(b) - x(a);
        return (
          <g key={period.id}>
            <rect x={x(a)} y={y} width={width} height={height} fill={period.color} opacity={BAND_OPACITY} />
            {labelOffset !== undefined && width > BAND_LABEL_MIN && (
              <text x={x(a) + 6} y={y + labelOffset} className="chart-period-label" fill={period.color}>
                <title>{period.name}</title>
                {period.short ?? period.name}
              </text>
            )}
          </g>
        );
      })}
    </>
  );
});

/** 年份轴：等距刻度线 + 年份文字。 */
export const AxisTicks = memo(function AxisTicks({
  x,
  from,
  to,
  y,
}: {
  x: Scale;
  from: number;
  to: number;
  y: number;
}): JSX.Element {
  return (
    <>
      {tickYears(from, to).map((year) => (
        <g key={year}>
          <line x1={x(year)} y1={y} x2={x(year)} y2={y + TICK_LEN} stroke="currentColor" opacity={0.35} />
          <text x={x(year)} y={y + TICK_LABEL_GAP} textAnchor="middle" className="chart-tick">
            {formatYear(year)}
          </text>
        </g>
      ))}
    </>
  );
});

/** 年份轴基线 */
export function AxisLine({ x1, x2, y }: { x1: number; x2: number; y: number }): JSX.Element {
  return <line x1={x1} y1={y} x2={x2} y2={y} stroke="currentColor" opacity={0.3} />;
}

/**
 * 著作点：空心为一般著作，实心为代表著作（同一年代可并置多部）。
 * r 为一般著作半径，代表著作按 1.6 倍放大。
 */
export function WorkDot({
  cx,
  cy,
  r,
  representative,
  color,
  title,
}: {
  cx: number;
  cy: number;
  r: number;
  representative: boolean;
  color?: string;
  title?: string;
}): JSX.Element {
  return (
    <g className={representative ? "work-dot is-representative" : "work-dot"}>
      {representative ? (
        <circle cx={cx} cy={cy} r={r * 1.6} fill={color ?? "var(--accent)"} stroke="var(--card)" strokeWidth={1.4} />
      ) : (
        <circle cx={cx} cy={cy} r={r} fill="var(--card)" stroke={color ?? "currentColor"} strokeWidth={1.4} />
      )}
      {title && <title>{title}</title>}
    </g>
  );
}

export type LegendItem =
  | { kind: "line"; label: string; color?: string; dashed?: boolean }
  | { kind: "dot"; label: string; color?: string; solid?: boolean }
  | { kind: "band"; label: string }
  | { kind: "marker"; label: string };

/** 时间轴图例：大图与小图共用同一套图例样式。 */
export const TimelineLegend = memo(function TimelineLegend({ items }: { items: LegendItem[] }): JSX.Element {
  return (
    <div className="chart-legend">
      {items.map((item) => {
        const key = `${item.kind}-${item.label}`;
        if (item.kind === "band") {
          return (
            <span key={key}>
              <i className="lg-band" />
              {item.label}
            </span>
          );
        }
        if (item.kind === "marker") {
          return (
            <span key={key}>
              <i className="lg-marker" />
              {item.label}
            </span>
          );
        }
        if (item.kind === "dot") {
          return (
            <span key={key}>
              <i
                className={item.solid ? "lg-dot solid" : "lg-dot hollow"}
                style={
                  item.solid && item.color
                    ? { background: item.color, borderColor: item.color }
                    : item.color
                      ? { borderColor: item.color }
                      : undefined
                }
              />
              {item.label}
            </span>
          );
        }
        return (
          <span key={key}>
            <i
              className={item.dashed ? "lg-line dashed" : "lg-line"}
              style={item.dashed ? { borderTopColor: item.color ?? "var(--muted)" } : { background: item.color ?? "var(--muted)" }}
            />
            {item.label}
          </span>
        );
      })}
    </div>
  );
});

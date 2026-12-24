import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, JSX } from "react";
import type { Group, Period, PersonBase } from "../types";

interface FilterBarProps {
  people: readonly PersonBase[];
  groups: Group[];
  periods: Period[];
  group: string | null;
  period: string | null;
  onGroup: (id: string | null) => void;
  onPeriod: (id: string | null) => void;
  periodCounts?: Map<string, number>;
  groupCounts?: Map<string, number>;
}

function chipStyle(color: string): CSSProperties {
  return { "--chip": color } as CSSProperties;
}

interface FilterOption {
  key: string;
  label: string;
  count?: number;
  color?: string;
  active: boolean;
  all?: boolean;
  onSelect: () => void;
}

const COMPACT_QUERY = "(max-width: 900px)";

/** 与底部标签栏同一断点：900px 及以下使用单行可展开的筛选栏。 */
function useCompactFilters(): boolean {
  const [compact, setCompact] = useState(() => window.matchMedia(COMPACT_QUERY).matches);

  useEffect(() => {
    const media = window.matchMedia(COMPACT_QUERY);
    const sync = () => setCompact(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  return compact;
}

interface FilterRowProps {
  label: string;
  options: FilterOption[];
  compact: boolean;
}

function optionClass(option: FilterOption): string {
  return `chip${option.all ? " chip-all" : ""}${option.active ? " is-active" : ""}`;
}

/**
 * 一组筛选按钮。窄屏默认只留一行：用隐藏的等宽副本量出每个按钮的宽度，
 * 再按容器实际可用宽度算出这一行连同末尾「…」能完整放下几个按钮；
 * 展开后去掉截断，恢复自然换行。
 */
function FilterRow({ label, options, compact }: FilterRowProps): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [fit, setFit] = useState({
    count: options.length,
    overflow: false,
    widths: [] as number[],
    gap: 8,
    moreWidth: 0,
    available: 0,
  });
  const listRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);

  /* 回到宽屏时收起，下一次进入窄屏仍从单行开始。 */
  useEffect(() => {
    if (!compact) setExpanded(false);
  }, [compact]);

  /* 文案或计数变化会改变按钮宽度，也重新量一次。 */
  const signature = options.map((o) => `${o.key}\u0000${o.label}\u0000${o.count ?? ""}`).join("\u0001");
  const optionCount = options.length;

  const measure = useCallback(() => {
    if (!compact) return;
    const list = listRef.current;
    const track = measureRef.current;
    if (!list || !track) return;

    if (expanded) {
      setFit((prev) =>
        prev.count === optionCount && !prev.overflow ? prev : { ...prev, count: optionCount, overflow: false },
      );
      return;
    }

    const available = list.getBoundingClientRect().width;
    if (available <= 0) return;
    const gap = parseFloat(getComputedStyle(list).columnGap) || 8;
    const widths = Array.from(track.querySelectorAll<HTMLElement>("[data-measure-chip]")).map(
      (chip) => chip.getBoundingClientRect().width,
    );
    const more = track.querySelector<HTMLElement>("[data-measure-more]");
    if (widths.length === 0 || !more) return;
    const moreWidth = more.getBoundingClientRect().width;
    const metrics = { widths, gap, moreWidth, available };

    const allWidth = widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
    if (allWidth <= available + 0.5) {
      setFit((prev) =>
        prev.count === widths.length && !prev.overflow
          ? prev
          : { ...prev, count: widths.length, overflow: false },
      );
      return;
    }

    /* 先按自然顺序从左往右填；「…」始终留在行尾，所以每一轮都给它预留位置。 */
    let count = 0;
    let used = 0;
    for (const width of widths) {
      const nextUsed = count === 0 ? width : used + gap + width;
      if (nextUsed + gap + moreWidth > available + 0.5) break;
      used = nextUsed;
      count += 1;
    }
    setFit((prev) => {
      const sameWidths =
        prev.widths.length === widths.length &&
        prev.widths.every((width, index) => Math.abs(width - widths[index]) < 0.01);
      const unchanged =
        prev.count === count &&
        prev.overflow &&
        sameWidths &&
        Math.abs(prev.gap - gap) < 0.01 &&
        Math.abs(prev.moreWidth - moreWidth) < 0.01 &&
        Math.abs(prev.available - available) < 0.01;
      return unchanged ? prev : { count, overflow: true, ...metrics };
    });
  }, [compact, expanded, optionCount, signature]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useEffect(() => {
    if (!compact || expanded) return;
    const list = listRef.current;
    const track = measureRef.current;
    if (!list || !track) return;

    const observer = new ResizeObserver(() => measure());
    observer.observe(list);
    observer.observe(track);
    let alive = true;
    document.fonts?.ready.then(() => {
      if (alive) measure();
    });
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [compact, expanded, measure]);

  let visible = options;
  if (compact && !expanded && fit.overflow) {
    visible = options.slice(0, fit.count);
    /* 从展开列表里选中后面的项再收起时，用实测宽度把选中项换进可见位置，并重新计算还能保留几个前项。 */
    const activeIndex = options.findIndex((option) => option.active);
    if (activeIndex >= fit.count && fit.widths[activeIndex] !== undefined) {
      const { widths, gap, moreWidth, available } = fit;
      const activeWidth = widths[activeIndex];
      const fits = (width: number) => width + gap + moreWidth <= available + 0.5;
      if (fits(activeWidth)) {
        let used = activeWidth;
        const leading: FilterOption[] = [];
        for (let index = 0; index < fit.count; index += 1) {
          const nextUsed = used + gap + widths[index];
          if (!fits(nextUsed)) break;
          leading.push(options[index]);
          used = nextUsed;
        }
        visible = [...leading, options[activeIndex]];
      } else {
        /* 极窄屏幕上选中项本身就比可用宽度长时，至少保留它。 */
        visible = [options[activeIndex]];
      }
    }
  }

  return (
    <div
      className={`filter-row${compact ? " is-compact" : ""}${compact && expanded ? " is-expanded" : ""}`}
    >
      <span className="filter-label"><strong>{label}</strong></span>
      <div className="filter-items" ref={listRef} role="group" aria-label={`${label}筛选`}>
        {visible.map((option) => (
          <button
            key={option.key}
            type="button"
            className={optionClass(option)}
            style={option.color ? chipStyle(option.color) : undefined}
            onClick={option.onSelect}
            aria-pressed={option.active}
          >
            {option.label}
            {option.count !== undefined && <span className="chip-count">{option.count}</span>}
          </button>
        ))}
        {/* {compact && !expanded && (
          <p>……</p>
        )} */}
        {compact && (expanded || fit.overflow) && (
          <button
            type="button"
            className="chip filter-more"
            aria-expanded={expanded}
            aria-label={expanded ? `收起${label}筛选项` : `展开${label}全部筛选项`}
            title={expanded ? "收起筛选项" : "展开全部筛选项"}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "收起" : "展开"}
          </button>
        )}
      </div>
      {compact && (
        <div className="filter-measure" aria-hidden="true">
          <div className="filter-measure-track" ref={measureRef}>
            {options.map((option) => (
              <span key={option.key} className={optionClass(option)} data-measure-chip>
                {option.label}
                {option.count !== undefined && <span className="chip-count">{option.count}</span>}
              </span>
            ))}
            <span className="chip filter-more" data-measure-more>
              …
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export function FilterBar({
  people,
  groups,
  periods,
  group,
  period,
  onGroup,
  onPeriod,
  periodCounts,
  groupCounts,
}: FilterBarProps): JSX.Element {
  const countGroup = (id: string): number =>
    groupCounts?.get(id) ?? people.filter((p) => p.group === id).length;
  const countPeriod = (id: string): number =>
    periodCounts?.get(id) ?? people.filter((p) => p.periodId === id).length;
  const compact = useCompactFilters();

  const groupOptions: FilterOption[] = [
    { key: "all", label: "全部", active: !group, all: true, onSelect: () => onGroup(null) },
    ...groups.map((g) => ({
      key: g.id,
      label: g.name,
      count: countGroup(g.id),
      color: g.color,
      active: group === g.id,
      onSelect: () => onGroup(group === g.id ? null : g.id),
    })),
  ];
  const periodOptions: FilterOption[] = [
    { key: "all", label: "全部", active: !period, all: true, onSelect: () => onPeriod(null) },
    ...periods.map((p) => ({
      key: p.id,
      label: p.name,
      count: countPeriod(p.id),
      color: p.color,
      active: period === p.id,
      onSelect: () => onPeriod(period === p.id ? null : p.id),
    })),
  ];

  return (
    <div className="filterbar" role="group" aria-label="筛选人物">
      <FilterRow label="流派" options={groupOptions} compact={compact} />
      <FilterRow label="时期" options={periodOptions} compact={compact} />
    </div>
  );
}

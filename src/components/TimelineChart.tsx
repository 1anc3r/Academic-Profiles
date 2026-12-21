import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { JSX, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { formatYear, periodForYear, site } from "../data";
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
} from "./TimelineKit";

/** 左侧纵向人物滑块占用的窄栏 */
const LEFT = 26;
const RIGHT = 20;
const TOP = 96;
const ROW_H = 36;
/** 纵向滑块固定覆盖的人物数：视野高度不随人物总数增长 */
const VISIBLE_ROWS = 10;
const BOTTOM = 42;
const MILESTONE_ROWS = 3;
const DATA_MIN = Math.min(1700, site.stats.yearMin - 20);
const DATA_MAX = Math.max(2026, site.stats.yearMax + 10);
const DATA_SPAN = DATA_MAX - DATA_MIN;
const MIN_SPAN = 8;
/** 底部时间滑块的绘图高度与最小抓取宽度 */
const SCRUB_H = 44;
const SCRUB_MIN_W = 20;
const SCRUB_BUCKETS = 160;
/** 人物名与横条左端之间留的空隙，以及文字基线的上移量 */
const LABEL_GAP = 8;
const LABEL_DY = -10;
/** 默认视野（全站统计的年域向两端各留一点余量） */
const FIT: [number, number] = [
  Math.max(DATA_MIN, site.stats.yearMin - 12),
  Math.min(DATA_MAX, site.stats.yearMax + 14),
];

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef·]/;

/** 粗略估算文本宽度：全角字按一个字号宽，其余按 0.55 个字宽 */
function textWidth(text: string, wide: number, narrow: number): number {
  let total = 0;
  for (const char of text) total += CJK.test(char) ? wide : narrow;
  return total;
}

function clampDomain(a: number, b: number): [number, number] {
  const span = Math.min(DATA_SPAN, Math.max(MIN_SPAN, b - a));
  let start = a;
  if (start + span > DATA_MAX) start = DATA_MAX - span;
  if (start < DATA_MIN) start = DATA_MIN;
  return [start, start + span];
}

/** 以 anchorYear 为不动点缩放当前视野 */
function zoomedDomain(factor: number, anchorYear: number, base: [number, number]): [number, number] {
  const span = base[1] - base[0];
  const newSpan = Math.min(DATA_SPAN, Math.max(MIN_SPAN, span * factor));
  const ratio = (anchorYear - base[0]) / span;
  const start = anchorYear - ratio * newSpan;
  return clampDomain(start, start + newSpan);
}

/** 每人只算一次的生平区间：拖动/缩放时直接沿用，不再反复遍历著作年份 */
interface LifeSpan {
  start: number;
  /** 卒年；缺失（生卒待考）时以最晚著作年收尾，横条同时画成虚线 */
  end: number;
}

/** 生年：缺失时退回最早的著作年；卒年：缺失时以最晚著作年收尾 */
function computeSpan(person: Person): LifeSpan {
  let earliest = Infinity;
  let latest = -Infinity;
  for (const work of person.works) {
    const year = work.sortYear;
    if (year === null) continue;
    if (year < earliest) earliest = year;
    if (year > latest) latest = year;
  }
  const hasWorks = latest !== -Infinity;
  let start: number;
  if (person.birth !== null) start = person.birth;
  else if (hasWorks) start = earliest;
  else if (person.death !== null) start = person.death - 45;
  else start = DATA_MIN;
  let end: number;
  if (person.death !== null) {
    end = Math.max(person.death, start);
  } else {
    const last = hasWorks ? latest : start + 60;
    end = Math.min(2026, Math.max(last, start + 20));
  }
  return { start, end };
}

interface DotWork {
  year: number;
  representative: boolean;
  /** 原 `works` 数组下标，保证 React key 与既往实现一致 */
  key: string;
  /** 悬停提示：`${work.year} 《${work.title}》…` */
  title: string;
}

/** 人物行渲染模型：区间、时期配色、标签宽度、著作都在 people 变化时一次算好 */
interface RowModel extends LifeSpan {
  person: Person;
  period: ReturnType<typeof periodForYear>;
  works: DotWork[];
  labelWidth: number;
}

const LEGEND_ITEMS: LegendItem[] = [
  { kind: "line", label: "生平跨度（待考为虚线）" },
  { kind: "dot", label: "著作" },
  { kind: "dot", label: "代表著作", solid: true },
  { kind: "marker", label: "学术锚点" },
  { kind: "band", label: "底色为时期带" },
];

interface Props {
  people: Person[];
  selected: string | null;
  onSelect: (slug: string | null) => void;
}

function useWidth(ref: RefObject<HTMLDivElement | null>, fallback: number): number {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setWidth(Math.max(240, Math.floor(w)));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export function TimelineChart({ people, selected, onSelect }: Props): JSX.Element {
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const scrubRef = useRef<HTMLDivElement>(null);
  const width = useWidth(boxRef, 900);
  const scrubW = useWidth(scrubRef, 720);
  const clipId = `tl-plot-${useId().replace(/:/g, "")}`;
  const [domain, setDomain] = useState<[number, number]>(() => clampDomain(FIT[0], FIT[1]));
  const [firstRow, setFirstRow] = useState(0);

  const rowCount = Math.min(VISIBLE_ROWS, Math.max(1, people.length));
  const rowsHeight = rowCount * ROW_H;
  const height = TOP + rowsHeight + BOTTOM;
  const plotW = Math.max(40, width - LEFT - RIGHT);
  const plotRight = LEFT + plotW;
  const axisY = TOP + rowsHeight;
  const maxFirst = Math.max(0, people.length - rowCount);
  const safeFirst = Math.max(0, Math.min(firstRow, maxFirst));

  /** 人物行模型：生平区间、时期配色、标签宽度、可见著作预先算好，拖动时只重算 x 坐标 */
  const rows = useMemo<RowModel[]>(
    () =>
      people.map((person) => {
        const span = computeSpan(person);
        const works: DotWork[] = [];
        person.works.forEach((work, j) => {
          if (work.sortYear === null) return;
          const representative = Boolean(work.representative);
          works.push({
            year: work.sortYear,
            representative,
            key: `${work.title}-${j}`,
            title: `${work.year} 《${work.title}》${representative ? "代表著作" : ""}`,
          });
        });
        return {
          person,
          start: span.start,
          end: span.end,
          period: periodForYear(span.start),
          works,
          labelWidth: textWidth(person.name, 13, 7.2) + LABEL_GAP + textWidth(person.yearsDisplay, 9, 5.4),
        };
      }),
    [people],
  );
  const shownRows = rows.slice(safeFirst, safeFirst + rowCount);

  const x = useCallback(
    (year: number): number => LEFT + ((year - domain[0]) / (domain[1] - domain[0])) * plotW,
    [domain, plotW],
  );

  const railDragging = useRef(false);
  const domainFromPerson = useRef(false);
  const railDrag = useRef<{ startY: number; startRow: number } | null>(null);
  const scrubDrag = useRef<{ mode: "pan" | "left" | "right"; startX: number; startDomain: [number, number] } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    mode: "pan" | "pinch" | "tap";
    startX: number;
    startY: number;
    startDomain: [number, number];
    startDist: number;
    centerX: number;
    moved: boolean;
  } | null>(null);

  /* 高频事件（pointermove / wheel）每帧最多提交一次状态；latest ref 让处理函数总能读到最新目标 */
  const domainRef = useRef(domain);
  const rafRef = useRef<number | null>(null);
  const pendingDomainRef = useRef<[number, number] | null>(null);
  const pendingRowRef = useRef<number | null>(null);
  const rowsRef = useRef<RowModel[]>(rows);
  rowsRef.current = rows;
  const rowCountRef = useRef(rowCount);
  rowCountRef.current = rowCount;
  const safeFirstRef = useRef(safeFirst);
  safeFirstRef.current = safeFirst;

  useEffect(
    () => () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    },
    [],
  );

  const applyDomainNow = useCallback((next: [number, number]): void => {
    pendingDomainRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    domainRef.current = next;
    setDomain(next);
  }, []);

  /** 把时间视野移到某位人物活跃的年代（纵向滑块拖动时调用） */
  const focusPersonAt = useCallback(
    (row: number): void => {
      const list = rowsRef.current;
      if (list.length === 0) return;
      const index = Math.min(list.length - 1, Math.max(0, row + Math.floor(rowCountRef.current / 2)));
      const info = list[index];
      const next = clampDomain(info.start - 8, info.end + 8);
      const [a, b] = domainRef.current;
      if (next[0] === a && next[1] === b) return;
      domainFromPerson.current = true; // 联动 B 触发的视野变化，不再反过来推动人物窗口
      applyDomainNow(next);
    },
    [applyDomainNow],
  );

  const flushPending = useCallback((): void => {
    rafRef.current = null;
    const row = pendingRowRef.current;
    pendingRowRef.current = null;
    if (row !== null) {
      setFirstRow(row);
      focusPersonAt(row);
    }
    const next = pendingDomainRef.current;
    pendingDomainRef.current = null;
    if (next !== null) {
      domainRef.current = next;
      setDomain(next);
    }
  }, [focusPersonAt]);

  const scheduleFrame = useCallback((): void => {
    if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushPending);
  }, [flushPending]);

  /** 抬手/取消时把最后一帧待提交的位置立即落地，避免丢失最后一次移动 */
  const flushNow = useCallback((): void => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    flushPending();
  }, [flushPending]);

  const queueDomain = useCallback(
    (next: [number, number]): void => {
      domainRef.current = next;
      pendingDomainRef.current = next;
      scheduleFrame();
    },
    [scheduleFrame],
  );

  const clampRow = (row: number): number => Math.max(0, Math.min(maxFirst, Math.round(row)));

  /** 工具栏按钮：即时缩放，锚点为当前视野中点 */
  function zoomAt(factor: number, anchorYear: number): void {
    applyDomainNow(zoomedDomain(factor, anchorYear, domainRef.current));
  }

  /* 时间视野变动时，让人物窗口跟到「该时期活动的人」———— 这是两个滑块的联动 A */
  useEffect(() => {
    if (rowsRef.current.length === 0 || railDragging.current) return;
    if (domainFromPerson.current) {
      domainFromPerson.current = false;
      return;
    }
    const target = rowsRef.current.findIndex((info) => info.start <= domain[1] && info.end >= domain[0]);
    if (target < 0) return;
    setFirstRow((current) => {
      if (target >= current && target < current + rowCount) return current;
      const next = Math.min(maxFirst, Math.max(0, target - Math.floor(rowCount / 3)));
      return next === current ? current : next;
    });
  }, [domain, rows, maxFirst, rowCount]);

  useEffect(() => {
    setFirstRow((current) => Math.max(0, Math.min(current, maxFirst)));
  }, [maxFirst]);

  /* ---------------- 主图：拖动平移、滚轮/双指缩放、点击选中 ---------------- */

  /* 滚轮按指针位置缩放；监听只在宽度变化时重挂，滚轮事件同样合并到每帧一次提交 */
  useEffect(() => {
    const node = svgRef.current;
    if (!node) return;
    const handler = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const px = ((event.clientX - rect.left) / rect.width) * width;
      const [a, b] = domainRef.current;
      const anchorYear = a + ((px - LEFT) / plotW) * (b - a);
      queueDomain(zoomedDomain(event.deltaY > 0 ? 1.18 : 0.85, anchorYear, domainRef.current));
    };
    node.addEventListener("wheel", handler, { passive: false });
    return () => node.removeEventListener("wheel", handler);
  }, [width, plotW, queueDomain]);

  /* 移动端：单指留给页面滚动，双指才拖动/缩放（触屏手势不抢占竖向滑动） */
  function onPointerDown(event: ReactPointerEvent<SVGSVGElement>): void {
    const isTouch = event.pointerType === "touch";
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) {
      gesture.current = {
        mode: isTouch ? "tap" : "pan",
        startX: event.clientX,
        startY: event.clientY,
        startDomain: domainRef.current,
        startDist: 0,
        centerX: event.clientX,
        moved: false,
      };
      if (!isTouch) (event.target as Element).setPointerCapture?.(event.pointerId);
    } else if (pointers.current.size === 2) {
      const [p1, p2] = [...pointers.current.values()];
      gesture.current = {
        mode: "pinch",
        startX: event.clientX,
        startY: event.clientY,
        startDomain: domainRef.current,
        startDist: Math.max(1, Math.abs(p1.x - p2.x)),
        centerX: (p1.x + p2.x) / 2,
        moved: false,
      };
      (event.target as Element).setPointerCapture?.(event.pointerId);
    }
  }

  function onPointerMove(event: ReactPointerEvent<SVGSVGElement>): void {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const current = gesture.current;
    if (!current) return;

    if (current.mode === "tap") {
      if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > 8) current.moved = true;
      return;
    }

    if (current.mode === "pan" && pointers.current.size === 1) {
      const dx = event.clientX - current.startX;
      if (Math.abs(dx) > 3) current.moved = true;
      if (!current.moved) return;
      const span = current.startDomain[1] - current.startDomain[0];
      const shift = (-dx / plotW) * span;
      queueDomain(clampDomain(current.startDomain[0] + shift, current.startDomain[1] + shift));
    } else if (current.mode === "pinch" && pointers.current.size === 2) {
      current.moved = true;
      const [p1, p2] = [...pointers.current.values()];
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect) return;
      const toPx = (clientX: number): number => ((clientX - rect.left) / rect.width) * width;
      const startSpan = current.startDomain[1] - current.startDomain[0];
      // 起始中心处的年份保持不动，并跟随当前中心一起平移 —— 双指既能推拉也能缩放
      const anchorYear = current.startDomain[0] + ((toPx(current.centerX) - LEFT) / plotW) * startSpan;
      const dist = Math.max(1, Math.abs(p1.x - p2.x));
      const newSpan = Math.min(DATA_SPAN, Math.max(MIN_SPAN, startSpan * (current.startDist / dist)));
      const centerPx = toPx((p1.x + p2.x) / 2);
      const start = anchorYear - ((centerPx - LEFT) / plotW) * newSpan;
      queueDomain(clampDomain(start, start + newSpan));
    }
  }

  function finishPointer(event: ReactPointerEvent<SVGSVGElement>, allowSelect: boolean): void {
    flushNow();
    const current = gesture.current;
    pointers.current.delete(event.pointerId);
    if (pointers.current.size > 0) return;
    if (allowSelect && current && !current.moved && (current.mode === "pan" || current.mode === "tap")) {
      const rect = svgRef.current?.getBoundingClientRect();
      if (rect) {
        const py = ((event.clientY - rect.top) / rect.height) * height;
        const index = safeFirst + Math.floor((py - TOP) / ROW_H);
        if (index >= safeFirst && index < safeFirst + shownRows.length) {
          const slug = people[index].slug;
          onSelect(selected === slug ? null : slug);
        }
      }
    }
    gesture.current = null;
  }

  function onPointerUp(event: ReactPointerEvent<SVGSVGElement>): void {
    finishPointer(event, true);
  }

  function onPointerCancel(event: ReactPointerEvent<SVGSVGElement>): void {
    finishPointer(event, false);
  }

  /* ---------------- 左侧纵向人物滑块 ---------------- */

  const railThumbH =
    maxFirst === 0 ? rowsHeight : Math.max(26, (rowCount / Math.max(1, people.length)) * rowsHeight);
  const railTrackH = Math.max(0, rowsHeight - railThumbH);
  const railThumbTop = maxFirst > 0 && railTrackH > 0 ? (railTrackH * safeFirst) / maxFirst : 0;

  function railRowAt(clientY: number, node: HTMLElement): number {
    const rect = node.getBoundingClientRect();
    if (railTrackH <= 0) return 0;
    const ratio = (clientY - rect.top - railThumbH / 2) / railTrackH;
    return clampRow(ratio * maxFirst);
  }

  function onRailDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (maxFirst <= 0) return;
    const current = event.currentTarget;
    current.setPointerCapture?.(event.pointerId);
    const thumb = current.firstElementChild as HTMLElement | null;
    const insideThumb = thumb ? event.target === thumb || thumb.contains(event.target as Node) : false;
    let row = safeFirst;
    if (!insideThumb) {
      row = railRowAt(event.clientY, current);
      setFirstRow(row);
      focusPersonAt(row);
    }
    railDragging.current = true;
    railDrag.current = { startY: event.clientY, startRow: row };
  }

  function onRailMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const drag = railDrag.current;
    if (!drag || maxFirst <= 0 || railTrackH <= 0) return;
    const perRow = railTrackH / maxFirst;
    const row = clampRow(drag.startRow + (event.clientY - drag.startY) / perRow);
    // 与「上一次已请求的行」比较（同一帧内可能连续移动多次），而不是与尚未提交的 safeFirst 比较
    const last = pendingRowRef.current ?? safeFirstRef.current;
    if (row === last) return;
    pendingRowRef.current = row;
    scheduleFrame();
  }

  function onRailUp(event: ReactPointerEvent<HTMLDivElement>): void {
    railDrag.current = null;
    flushNow();
    railDragging.current = false;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  function onRailKey(event: React.KeyboardEvent<HTMLDivElement>): void {
    const delta = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (delta === 0) return;
    event.preventDefault();
    const row = clampRow(safeFirst + delta);
    setFirstRow(row);
    focusPersonAt(row);
  }

  /* ---------------- 底部横向时间滑块 ---------------- */

  const scrubLeft = ((domain[0] - DATA_MIN) / DATA_SPAN) * scrubW;
  const scrubBoxW = Math.max(SCRUB_MIN_W, ((domain[1] - domain[0]) / DATA_SPAN) * scrubW);

  function scrubYearAt(clientX: number, node: HTMLElement): number {
    const rect = node.getBoundingClientRect();
    const ratio = (clientX - rect.left) / Math.max(1, rect.width);
    return DATA_MIN + Math.max(0, Math.min(1, ratio)) * DATA_SPAN;
  }

  function onScrubDown(event: ReactPointerEvent<HTMLDivElement>): void {
    const node = event.currentTarget;
    node.setPointerCapture?.(event.pointerId);
    const target = event.target as HTMLElement;
    const grip = target.dataset.grip;
    if (grip === "left" || grip === "right") {
      scrubDrag.current = { mode: grip, startX: event.clientX, startDomain: domainRef.current };
      return;
    }
    if (target.dataset.window === "1") {
      scrubDrag.current = { mode: "pan", startX: event.clientX, startDomain: domainRef.current };
      return;
    }
    const [a, b] = domainRef.current;
    const span = b - a;
    const year = scrubYearAt(event.clientX, node);
    const next = clampDomain(year - span / 2, year + span / 2);
    applyDomainNow(next);
    scrubDrag.current = { mode: "pan", startX: event.clientX, startDomain: next };
  }

  function onScrubMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const drag = scrubDrag.current;
    if (!drag) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const perPx = DATA_SPAN / Math.max(1, rect.width);
    const dx = event.clientX - drag.startX;
    const [start, end] = drag.startDomain;
    if (drag.mode === "pan") {
      const shift = dx * perPx;
      queueDomain(clampDomain(start + shift, end + shift));
      return;
    }
    if (drag.mode === "left") {
      const next = Math.min(Math.max(DATA_MIN, start + dx * perPx), end - MIN_SPAN);
      queueDomain(clampDomain(next, end));
      return;
    }
    const next = Math.max(Math.min(DATA_MAX, end + dx * perPx), start + MIN_SPAN);
    queueDomain(clampDomain(start, next));
  }

  function onScrubUp(event: ReactPointerEvent<HTMLDivElement>): void {
    scrubDrag.current = null;
    flushNow();
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  function onScrubKey(event: React.KeyboardEvent<HTMLDivElement>): void {
    const [a, b] = domainRef.current;
    const span = b - a;
    const step = span * 0.12;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const shift = event.key === "ArrowLeft" ? -step : step;
      applyDomainNow(clampDomain(a + shift, b + shift));
    } else if (event.key === "Home") {
      event.preventDefault();
      applyDomainNow(clampDomain(FIT[0], FIT[1]));
    }
  }

  /* ---------------- 数据派生 ---------------- */

  const milestones = useMemo(() => {
    const rowEnds = new Array<number>(MILESTONE_ROWS).fill(-Infinity);
    const items: Array<{ year: number; label: string; cx: number; row: number | null }> = [];
    const visible = site.milestones
      .filter((milestone) => milestone.year >= domain[0] && milestone.year <= domain[1])
      .sort((a, b) => a.year - b.year);
    for (const milestone of visible) {
      const cx = LEFT + ((milestone.year - domain[0]) / (domain[1] - domain[0])) * plotW;
      const estimate = (String(milestone.year).length + 1 + milestone.label.length) * 9.6 + 14;
      const half = estimate / 2;
      let row: number | null = null;
      for (let r = 0; r < MILESTONE_ROWS; r++) {
        if (cx - half > rowEnds[r] + 8) {
          row = r;
          rowEnds[r] = cx + half;
          break;
        }
      }
      items.push({ year: milestone.year, label: milestone.label, cx, row });
    }
    return items;
  }, [domain, plotW]);

  /** 底部滑块里的活跃人数曲线：一眼看出哪个时代人物密集 */
  const density = useMemo(() => {
    const counts = new Array<number>(SCRUB_BUCKETS).fill(0);
    for (const info of rows) {
      const from = Math.max(0, Math.floor(((info.start - DATA_MIN) / DATA_SPAN) * SCRUB_BUCKETS));
      const to = Math.min(SCRUB_BUCKETS - 1, Math.floor(((info.end - DATA_MIN) / DATA_SPAN) * SCRUB_BUCKETS));
      for (let i = from; i <= to; i++) counts[i] += 1;
    }
    const peak = Math.max(1, ...counts);
    const points: string[] = [];
    for (let i = 0; i < SCRUB_BUCKETS; i++) {
      const px = ((i + 0.5) / SCRUB_BUCKETS) * scrubW;
      const py = SCRUB_H - 3 - (counts[i] / peak) * (SCRUB_H - 10);
      points.push(`${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`);
    }
    return {
      line: points.join(" "),
      area: `${points.join(" ")} L${scrubW},${SCRUB_H} L0,${SCRUB_H} Z`,
    };
  }, [rows, scrubW]);

  /** 底部滑块里的时期底色带：只随宽度重算 */
  const scrubPeriods = useMemo(
    () =>
      site.periods.flatMap((period) => {
        const a = Math.max(period.start, DATA_MIN);
        const b = Math.min(period.end, DATA_MAX);
        if (b <= a) return [];
        return [
          {
            id: period.id,
            color: period.color,
            left: ((a - DATA_MIN) / DATA_SPAN) * scrubW,
            width: ((b - a) / DATA_SPAN) * scrubW,
          },
        ];
      }),
    [scrubW],
  );

  // 刻度步长按可用宽度挑：让相邻年份标签至少间隔约 88px
  const scrubStep = (() => {
    const wanted = DATA_SPAN / Math.max(3, Math.floor(scrubW / 88));
    for (const step of [5, 10, 25, 50, 100, 200, 250, 500, 1000]) if (step >= wanted) return step;
    return 1000;
  })();
  const scrubTicks = useMemo(() => {
    const out: number[] = [];
    for (let year = Math.ceil(DATA_MIN / scrubStep) * scrubStep; year <= DATA_MAX; year += scrubStep) out.push(year);
    return out;
  }, [scrubStep]);

  const firstShown = people.length > 0 ? safeFirst + 1 : 0;

  return (
    <div className="timeline-chart" ref={boxRef}>
      <div className="chart-toolbar">
        <div className="chart-head">
          <span className="chart-hint">
            <span className="hint-wide">
              光标拖动平移 · 滚轮缩放 · 点击查看详情
            </span>
            <span className="hint-touch">
              双指拖动平移 · 双指缩放 · 点击查看详情
            </span>
          </span>
        </div>
        <div className="chart-buttons">
          <button
            type="button"
            onClick={() => zoomAt(0.8, (domainRef.current[0] + domainRef.current[1]) / 2)}
            aria-label="放大时间轴"
          >
            ＋
          </button>
          <button
            type="button"
            onClick={() => zoomAt(1.25, (domainRef.current[0] + domainRef.current[1]) / 2)}
            aria-label="缩小时间轴"
          >
            －
          </button>
          <button type="button" onClick={() => applyDomainNow(clampDomain(FIT[0], FIT[1]))}>
            复位
          </button>
          <button type="button" onClick={() => applyDomainNow([DATA_MIN, DATA_MAX])}>
            全史
          </button>
        </div>
      </div>

      <div className="tl-stage">
        <svg
          ref={svgRef}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="timeline-svg"
          role="img"
          aria-label="人物生平与著作时间轴"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onDragStart={(event) => event.preventDefault()}
          style={{ touchAction: "pan-y" }}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={LEFT} y={TOP - 8} width={plotW} height={rowsHeight + 16} />
            </clipPath>
          </defs>

          <g clipPath={`url(#${clipId})`}>
            <PeriodBands x={x} from={domain[0]} to={domain[1]} y={58} height={rowsHeight + 40} labelOffset={14} />
          </g>

          {milestones.map((milestone) => (
            <g key={`${milestone.year}-${milestone.label}`} className="milestone">
              <line
                x1={milestone.cx}
                y1={56}
                x2={milestone.cx}
                y2={axisY + 4}
                stroke="currentColor"
                strokeDasharray="3 4"
                opacity={0.28}
              />
              <circle cx={milestone.cx} cy={56} r={2} fill="currentColor" opacity={0.5} />
              {milestone.row !== null && (
                <text x={milestone.cx} y={16 + milestone.row * 15} textAnchor="middle" className="milestone-label">
                  <title>{`${milestone.year} ${milestone.label}`}</title>
                  {milestone.year} {milestone.label}
                </text>
              )}
            </g>
          ))}

          {shownRows.map((row, offset) => {
            const index = safeFirst + offset;
            const { person, period } = row;
            const cy = TOP + offset * ROW_H + ROW_H / 2;
            const isSelected = selected === person.slug;
            const dim = selected !== null && !isSelected ? 0.4 : 1;
            const x0 = x(row.start);
            const x1 = Math.max(x0 + 2, x(row.end));
            const visibleStart = Math.max(x0, LEFT);
            const visibleEnd = Math.min(x1, plotRight);
            let anchor: "start" | "end" = "start";
            let labelX = visibleStart + LABEL_GAP;
            if (labelX + row.labelWidth > plotRight - 4) {
              if (visibleEnd - LABEL_GAP - row.labelWidth >= LEFT + 2) {
                anchor = "end";
                labelX = visibleEnd - LABEL_GAP;
              } else {
                labelX = LEFT + LABEL_GAP;
              }
            }
            return (
              <g key={person.slug} opacity={dim} className={isSelected ? "tl-row is-selected" : "tl-row"}>
                {isSelected && (
                  <rect x={0} y={cy - ROW_H / 2} width={width} height={ROW_H} fill="var(--accent)" opacity={0.06} />
                )}
                <g clipPath={`url(#${clipId})`}>
                  <line
                    x1={x0}
                    y1={cy}
                    x2={x1}
                    y2={cy}
                    stroke={period?.color ?? "currentColor"}
                    strokeWidth={LIFE_BAR_WIDTH}
                    strokeLinecap="round"
                    strokeDasharray={person.death ? undefined : PENDING_DASH}
                    opacity={LIFE_BAR_OPACITY}
                  />
                  {row.works.map((work) => {
                    if (work.year < domain[0] || work.year > domain[1]) return null;
                    return (
                      <WorkDot
                        key={work.key}
                        cx={x(work.year)}
                        cy={cy}
                        r={2.75}
                        representative={work.representative}
                        color={period?.color}
                        title={work.title}
                      />
                    );
                  })}
                </g>
                <text
                  x={labelX}
                  y={cy + LABEL_DY}
                  textAnchor={anchor}
                  className="tl-name"
                  data-row={index}
                  aria-hidden="true"
                >
                  {person.name}
                  <tspan className="tl-years" dx={LABEL_GAP}>
                    {person.yearsDisplay}
                  </tspan>
                </text>
              </g>
            );
          })}

          <AxisLine x1={LEFT} x2={plotRight} y={axisY} />
          <AxisTicks x={x} from={domain[0]} to={domain[1]} y={axisY} />
        </svg>

        <div
          className={maxFirst > 0 ? "tl-rail" : "tl-rail is-static"}
          style={{ top: TOP, height: rowsHeight }}
          role="scrollbar"
          aria-label="人物滑块：拖动切换可见的十位人物"
          aria-orientation="vertical"
          aria-valuemin={1}
          aria-valuemax={Math.max(1, people.length)}
          aria-valuenow={firstShown}
          tabIndex={0}
          title="人物滑块：拖动切换可见的十位人物"
          onPointerDown={onRailDown}
          onPointerMove={onRailMove}
          onPointerUp={onRailUp}
          onPointerCancel={onRailUp}
          onDragStart={(event) => event.preventDefault()}
          onKeyDown={onRailKey}
        >
          <div className="tl-rail-thumb" style={{ height: railThumbH, transform: `translateY(${railThumbTop}px)` }} />
        </div>
      </div>

      <div className="tl-scrub">
        <div
          className="tl-scrub-track"
          ref={scrubRef}
          onPointerDown={onScrubDown}
          onPointerMove={onScrubMove}
          onPointerUp={onScrubUp}
          onPointerCancel={onScrubUp}
          onDragStart={(event) => event.preventDefault()}
        >
          <div className="tl-scrub-mini-wrap">
            <svg className="tl-scrub-mini" width={scrubW} height={SCRUB_H} viewBox={`0 0 ${scrubW} ${SCRUB_H}`} aria-hidden="true">
              {scrubPeriods.map((period) => (
                <rect
                  key={period.id}
                  x={period.left}
                  y={0}
                  width={period.width}
                  height={SCRUB_H}
                  fill={period.color}
                  opacity={0.07}
                />
              ))}
              <path d={density.area} className="tl-scrub-area" />
              <path d={density.line} className="tl-scrub-line" />
            </svg>
          </div>
          <div
            className="tl-scrub-window"
            data-window="1"
            style={{ left: scrubLeft, width: scrubBoxW }}
            role="slider"
            tabIndex={0}
            aria-label="时间滑块：拖动平移视野，拖两端缩放"
            aria-valuemin={DATA_MIN}
            aria-valuemax={DATA_MAX}
            aria-valuenow={Math.round(domain[0])}
            aria-valuetext={`${formatYear(domain[0])}–${formatYear(domain[1])}`}
            onKeyDown={onScrubKey}
          >
            <span className="tl-scrub-grip is-left" data-grip="left" />
            <span className="tl-scrub-grip is-right" data-grip="right" />
          </div>
        </div>
        <div className="tl-scrub-ticks" aria-hidden="true">
          {scrubTicks.map((year) => (
            <span key={year} style={{ left: `${((year - DATA_MIN) / DATA_SPAN) * 100}%` }}>
              {formatYear(year)}
            </span>
          ))}
        </div>
      </div>

      <TimelineLegend items={LEGEND_ITEMS} />
    </div>
  );
}

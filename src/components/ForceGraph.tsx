import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JSX, PointerEvent as ReactPointerEvent } from "react";
import { groupOf, personBySlug, relationPairKey } from "../data";
import { computeLayout, nodeRadius } from "../lib/graph";
import type { Point } from "../lib/graph";
import type { Edge, PersonIndex, RelationType } from "../types";

const EDGE_STYLE: Record<RelationType, { label: string; color: string; dash?: string; both: boolean }> = {
  origin: { label: "渊源/影响", color: "#7a6a4f", both: false },
  influence: { label: "渊源/影响", color: "#7a6a4f", both: false },
  collaboration: { label: "合作", color: "#3e6f96", dash: "6 5", both: true },
  competition: { label: "竞争", color: "#a1483f", dash: "1.5 4", both: true },
};

function edgeColor(edge: Edge): string {
  if (edge.type === "origin" || edge.type === "influence") {
    return groupOf(personBySlug.get(edge.source)!)?.color ?? EDGE_STYLE[edge.type].color;
  }
  return EDGE_STYLE[edge.type].color;
}

function markerId(color: string): string {
  return `arrow-${color.replace("#", "")}`;
}

interface Props {
  people: PersonIndex[];
  edges: Edge[];
  selected: string | null;
  onSelect: (slug: string | null) => void;
}

interface ViewState {
  x: number;
  y: number;
  k: number;
}

interface GestureState {
  mode: "pan" | "pinch" | "tap";
  startX: number;
  startY: number;
  startView: ViewState;
  startDist: number;
  centerX: number;
  centerY: number;
  /** 手势期间画布的位置不随 transform 更新而反复触发布局读取 */
  rectLeft: number;
  rectTop: number;
  scale: number;
}

interface EdgeVisual {
  key: string;
  d: string;
  stroke: string;
  strokeWidth: number;
  dash: string | undefined;
  markerEnd: string;
  markerStart: string | undefined;
  title: string;
}

/**
 * 边层：仅依赖布局坐标与边列表。
 * 同一对人物的多条边偏移量用一次分组（Map）算出，替代原先每条边 filter 全表的 O(E²)。
 */
const GraphEdges = memo(function GraphEdges({
  edges,
  positions,
  dense,
}: {
  edges: Edge[];
  positions: Map<string, Point>;
  dense: boolean;
}): JSX.Element {
  const paths = useMemo<EdgeVisual[]>(() => {
    // 第一遍：统计每一对无向人物之间的边数（与旧实现 samePair.length 等价）
    const pairCounts = new Map<string, number>();
    for (let i = 0; i < edges.length; i++) {
      const key = relationPairKey(edges[i].source, edges[i].target);
      pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    }
    // 第二遍：按出现顺序编号，算偏移与路径
    const pairSeen = new Map<string, number>();
    const list: EdgeVisual[] = [];
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      const pair = relationPairKey(edge.source, edge.target);
      const index = pairSeen.get(pair) ?? 0;
      pairSeen.set(pair, index + 1);
      const offset = (index - ((pairCounts.get(pair) ?? 1) - 1) / 2) * 30;

      const p1 = positions.get(edge.source);
      const p2 = positions.get(edge.target);
      if (!p1 || !p2) continue;

      const mx = (p1.x + p2.x) / 2;
      const my = (p1.y + p2.y) / 2;
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.max(1, Math.hypot(dx, dy));
      let nx = -dy / len;
      let ny = dx / len;
      if (nx < 0 || (nx === 0 && ny < 0)) {
        nx = -nx;
        ny = -ny;
      }
      const cx = mx + nx * offset * 1.6;
      const cy = my + ny * offset * 1.6;
      const startPerson = personBySlug.get(edge.source);
      const endPerson = personBySlug.get(edge.target);
      const r1 = startPerson ? (dense ? Math.max(7, 7 + startPerson.relationCount * 0.75) : nodeRadius(startPerson)) : 14;
      const r2 = endPerson ? (dense ? Math.max(7, 7 + endPerson.relationCount * 0.75) : nodeRadius(endPerson)) : 14;
      const u1x = (cx - p1.x) / Math.max(1, Math.hypot(cx - p1.x, cy - p1.y));
      const u1y = (cy - p1.y) / Math.max(1, Math.hypot(cx - p1.x, cy - p1.y));
      const u2x = (p2.x - cx) / Math.max(1, Math.hypot(p2.x - cx, p2.y - cy));
      const u2y = (p2.y - cy) / Math.max(1, Math.hypot(p2.x - cx, p2.y - cy));
      const sx = p1.x + u1x * (r1 + 4);
      const sy = p1.y + u1y * (r1 + 4);
      const ex = p2.x - u2x * (r2 + 4);
      const ey = p2.y - u2y * (r2 + 4);
      const color = edgeColor(edge);
      const style = EDGE_STYLE[edge.type];
      const marker = `url(#${markerId(color)})`;
      list.push({
        key: `${edge.type}-${edge.source}-${edge.target}-${i}`,
        d: `M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`,
        stroke: color,
        strokeWidth: style.both ? 1.7 : 1.5,
        dash: style.dash,
        markerEnd: marker,
        markerStart: style.both ? marker : undefined,
        title: `${style.label}：${startPerson?.name ?? edge.source} ${style.both ? "↔" : "→"} ${endPerson?.name ?? edge.target}`,
      });
    }
    return list;
  }, [edges, positions, dense]);

  return (
    <>
      {paths.map((path) => (
        <path
          key={path.key}
          d={path.d}
          fill="none"
          stroke={path.stroke}
          strokeWidth={path.strokeWidth}
          strokeDasharray={path.dash}
          strokeLinecap="round"
          opacity={0.8}
          markerEnd={path.markerEnd}
          markerStart={path.markerStart}
        >
          <title>{path.title}</title>
        </path>
      ))}
    </>
  );
});

interface GraphNodeProps {
  person: PersonIndex;
  x: number;
  y: number;
  r: number;
  selected: boolean;
  hovered: boolean;
  dense: boolean;
  wide: boolean;
  narrow: boolean;
  onSelect: (slug: string | null) => void;
  onEnter: (slug: string) => void;
  onLeave: (slug: string) => void;
  movedRef: { current: boolean };
}

/**
 * 单个节点：hover / focus 只改变 hovered 布尔值，memo 后仅受影响的两个节点重渲染。
 */
const GraphNode = memo(function GraphNode({
  person,
  x,
  y,
  r,
  selected,
  hovered,
  dense,
  wide,
  narrow,
  onSelect,
  onEnter,
  onLeave,
  movedRef,
}: GraphNodeProps): JSX.Element {
  const group = groupOf(person);
  const showLabel = !dense || selected || hovered || (person.relationCount >= 10 && wide);
  const label = narrow ? (person.name.split("·").pop() ?? person.name) : person.name;
  return (
    <g
      className={selected ? "graph-node is-selected" : "graph-node"}
      transform={`translate(${x},${y})`}
      onClick={() => {
        if (movedRef.current) return;
        onSelect(selected ? null : person.slug);
      }}
      role="button"
      tabIndex={0}
      aria-label={`${person.name}，${person.relationCount} 条关系`}
      onPointerEnter={() => onEnter(person.slug)}
      onPointerLeave={() => onLeave(person.slug)}
      onFocus={() => onEnter(person.slug)}
      onBlur={() => onLeave(person.slug)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(selected ? null : person.slug);
        }
      }}
    >
      {selected && <circle r={r + 6} fill="none" stroke="var(--accent)" strokeWidth={2} opacity={0.8} />}
      <circle r={r} fill={group?.color ?? "var(--accent)"} stroke="var(--card)" strokeWidth={2.5} />
      <circle r={r - 5} fill="none" stroke="rgba(255,255,255,.35)" strokeWidth={1} />
      {showLabel && (
        <>
          <text y={r + 17} textAnchor="middle" className="graph-node-name">
            {label}
          </text>
          {wide && !dense && (
            <text y={r + 31} textAnchor="middle" className="graph-node-years">
              {person.yearsDisplay}
            </text>
          )}
        </>
      )}
      <title>{`${person.name}（${person.en}）· ${group?.name ?? ""} · ${person.relationCount} 条关系`}</title>
    </g>
  );
});

export function ForceGraph({ people, edges, selected, onSelect }: Props): JSX.Element {
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const graphRef = useRef<SVGGElement>(null);
  const [width, setWidth] = useState(900);
  const [hovered, setHovered] = useState<string | null>(null);
  const dense = people.length > 40;
  const narrow = width < 560;
  const height = narrow ? 520 : people.length > 40 ? 800 : people.length > 24 ? 700 : 600;
  const radiusOf = (person: PersonIndex): number =>
    dense ? Math.max(7, 7 + person.relationCount * 0.75) : nodeRadius(person);

  /* 视图变换（平移/缩放）保存在 ref 中，直接写 <g transform>：拖动、滚轮不再触发 React 重渲染 */
  const viewRef = useRef<ViewState>({ x: 0, y: 0, k: 1 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<GestureState | null>(null);
  const moved = useRef(false);

  const applyView = useCallback((next: ViewState) => {
    viewRef.current = next;
    graphRef.current?.setAttribute("transform", `translate(${next.x},${next.y}) scale(${next.k})`);
  }, []);

  const resetView = useCallback(() => {
    applyView({ x: 0, y: 0, k: 1 });
  }, [applyView]);

  const { nodes, nodeEdges } = useMemo(() => {
    if (selected && people.some((p) => p.slug === selected)) {
      const neigh = new Set<string>([selected]);
      for (const e of edges) {
        if (e.source === selected) neigh.add(e.target);
        if (e.target === selected) neigh.add(e.source);
      }
      const subset = people.filter((p) => neigh.has(p.slug));
      const subEdges = edges.filter((e) => neigh.has(e.source) && neigh.has(e.target));
      return { nodes: subset, nodeEdges: subEdges };
    }
    return { nodes: people, nodeEdges: edges };
  }, [people, edges, selected]);

  useEffect(() => {
    const node = boxRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setWidth(Math.max(520, Math.floor(w)));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const positions = useMemo(
    () =>
      computeLayout(
        nodes,
        nodeEdges,
        width,
        height,
        selected && nodes.some((p) => p.slug === selected) ? selected : undefined,
      ),
    [nodes, nodeEdges, selected, width, height],
  );

  const colors = useMemo(() => [...new Set(nodeEdges.map(edgeColor))], [nodeEdges]);

  /* 选中变化时复位视图；用 layout effect 保证在浏览器绘制前写回初始 transform */
  useLayoutEffect(() => {
    resetView();
  }, [selected, resetView]);

  useEffect(() => {
    const node = svgRef.current;
    if (!node) return;
    const handler = (event: WheelEvent) => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const scale = rect.width / width;
      const lx = (event.clientX - rect.left) / scale;
      const ly = (event.clientY - rect.top) / scale;
      const v = viewRef.current;
      const k = Math.min(3.2, Math.max(0.5, v.k * (event.deltaY > 0 ? 0.9 : 1.1)));
      applyView({
        k,
        x: lx - ((lx - v.x) / v.k) * k,
        y: ly - ((ly - v.y) / v.k) * k,
      });
    };
    node.addEventListener("wheel", handler, { passive: false });
    return () => node.removeEventListener("wheel", handler);
  }, [width, applyView]);

  const onSelectRef = useRef(onSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);
  const handleSelect = useCallback((slug: string | null) => {
    onSelectRef.current(slug);
  }, []);
  const handleEnter = useCallback((slug: string) => setHovered(slug), []);
  const handleLeave = useCallback((slug: string) => setHovered((v) => (v === slug ? null : v)), []);

  /** 工具栏按钮：即时缩放，锚点为当前视野中点 */
  const zoomAt = useCallback((factor: number) => {
    const v = viewRef.current;
    const k = Math.min(3.2, Math.max(0.5, v.k * factor));
    // 视野中点（svg 用户坐标）
    const cx = width / 2;
    const cy = height / 2;
    // 保持中点下的图形坐标不变：newX = cx - (cx - v.x) / v.k * k
    applyView({
      k,
      x: cx - ((cx - v.x) / v.k) * k,
      y: cy - ((cy - v.y) / v.k) * k,
    });
  }, [width, height, applyView]);

  function onPointerDown(event: ReactPointerEvent<SVGSVGElement>): void {
    const isTouch = event.pointerType === "touch";
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const rect = svgRef.current?.getBoundingClientRect();
    const metrics = {
      rectLeft: rect?.left ?? 0,
      rectTop: rect?.top ?? 0,
      scale: rect ? rect.width / width : 1,
    };
    if (pointers.current.size === 1) {
      moved.current = false;
      gesture.current = {
        // 触屏单指留给页面滚动，只有双指才拖动/缩放关系网
        mode: isTouch ? "tap" : "pan",
        startX: event.clientX,
        startY: event.clientY,
        startView: { ...viewRef.current },
        startDist: 0,
        centerX: event.clientX,
        centerY: event.clientY,
        ...metrics,
      };
      if (!isTouch) (event.target as Element).setPointerCapture?.(event.pointerId);
    } else if (pointers.current.size === 2) {
      const [p1, p2] = [...pointers.current.values()];
      gesture.current = {
        mode: "pinch",
        startX: event.clientX,
        startY: event.clientY,
        startView: { ...viewRef.current },
        startDist: Math.max(1, Math.hypot(p1.x - p2.x, p1.y - p2.y)),
        centerX: (p1.x + p2.x) / 2,
        centerY: (p1.y + p2.y) / 2,
        ...metrics,
      };
      (event.target as Element).setPointerCapture?.(event.pointerId);
    }
  }

  function onPointerMove(event: ReactPointerEvent<SVGSVGElement>): void {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const g = gesture.current;
    if (!g) return;
    const scale = g.scale;

    if (g.mode === "tap") {
      if (Math.hypot(event.clientX - g.startX, event.clientY - g.startY) > 8) moved.current = true;
      return;
    }

    if (g.mode === "pan" && pointers.current.size === 1) {
      const dx = (event.clientX - g.startX) / scale;
      const dy = (event.clientY - g.startY) / scale;
      if (Math.hypot(dx * scale, dy * scale) > 3) moved.current = true;
      if (moved.current) applyView({ ...g.startView, x: g.startView.x + dx, y: g.startView.y + dy });
    } else if (g.mode === "pinch" && pointers.current.size === 2) {
      moved.current = true;
      const [p1, p2] = [...pointers.current.values()];
      const dist = Math.max(1, Math.hypot(p1.x - p2.x, p1.y - p2.y));
      // 以「双指起始中心」下的那张图为锚点，随当前双指中心移动 —— 双指既能推拉也能缩放
      const startLx = (g.centerX - g.rectLeft) / scale;
      const startLy = (g.centerY - g.rectTop) / scale;
      const anchorX = (startLx - g.startView.x) / g.startView.k;
      const anchorY = (startLy - g.startView.y) / g.startView.k;
      const lx = ((p1.x + p2.x) / 2 - g.rectLeft) / scale;
      const ly = ((p1.y + p2.y) / 2 - g.rectTop) / scale;
      const k = Math.min(3.2, Math.max(0.5, g.startView.k * (dist / g.startDist)));
      applyView({ k, x: lx - anchorX * k, y: ly - anchorY * k });
    }
  }

  function onPointerUp(event: ReactPointerEvent<SVGSVGElement>): void {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) gesture.current = null;
  }

  function onPointerCancel(event: ReactPointerEvent<SVGSVGElement>): void {
    // 浏览器接管滚动（单指上下滑）时会触发 cancel：此时不要把它当成点击
    moved.current = true;
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) gesture.current = null;
  }

  return (
    <div className="graph-card" ref={boxRef}>
      <div className="graph-stage">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          className="graph-svg"
          role="img"
          aria-label="关系网"
          onClick={(event) => {
            if (moved.current) return;
            if ((event.target as Element).closest(".graph-node")) return;
            handleSelect(null);
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          style={{ touchAction: "pan-y" }}
        >
          <defs>
            {colors.map((color) => (
              <marker
                key={color}
                id={markerId(color)}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
                markerUnits="userSpaceOnUse"
              >
                <path d="M0,0 L10,5 L0,10 z" fill={color} />
              </marker>
            ))}
          </defs>
          {/* transform 由 applyView 直接写入 DOM；React 不接管该属性，重渲染不会重置视图 */}
          <g ref={graphRef}>
            <GraphEdges edges={nodeEdges} positions={positions} dense={dense} />

            {nodes.map((person) => {
              const p = positions.get(person.slug);
              if (!p) return null;
              return (
                <GraphNode
                  key={person.slug}
                  person={person}
                  x={p.x}
                  y={p.y}
                  r={radiusOf(person)}
                  selected={selected === person.slug}
                  hovered={hovered === person.slug}
                  dense={dense}
                  wide={!narrow}
                  narrow={narrow}
                  onSelect={handleSelect}
                  onEnter={handleEnter}
                  onLeave={handleLeave}
                  movedRef={moved}
                />
              );
            })}
          </g>
        </svg>

        <div className="graph-hint">
          <span className="hint-wide">光标拖动平移 · 滚轮缩放 · 点击查看详情</span>
          <span className="hint-touch">双指拖动平移 · 双指缩放 · 点击查看详情</span>
        </div>
        <div className="chart-buttons graph-toolbar">
          <button type="button" onClick={() => zoomAt(1.25)} aria-label="放大">＋</button>
          <button type="button" onClick={() => zoomAt(0.8)} aria-label="缩小">－</button>
          <button type="button" className="graph-reset" onClick={resetView}>复位</button>
        </div>
        {selected && <div className="graph-badge">自我中心网络</div>}

        {!selected && (
          <div className="graph-legend">
            <span className="graph-legend-title">关系类型</span>
            <span><i className="lg-line solid" style={{ background: "#7a6a4f" }} />渊源/影响（单向，颜色随源流派）</span>
            <span><i className="lg-line dashed" style={{ borderColor: "#3e6f96" }} />合作（双向，蓝色虚线）</span>
            <span><i className="lg-line dotted" style={{ borderColor: "#a1483f" }} />竞争（双向，红色点线）</span>
            <span className="graph-legend-note">节点颜色 = 流派 · 节点大小 = 关系数</span>
          </div>
        )}
      </div>
    </div>
  );
}

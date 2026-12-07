import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX, PointerEvent as ReactPointerEvent } from "react";
import { groupOf, personBySlug } from "../data";
import { computeLayout, nodeRadius } from "../lib/graph";
import type { Edge, Person, RelationType } from "../types";

const EDGE_STYLE: Record<RelationType, { label: string; color: string; dash?: string; both: boolean }> = {
  origin: { label: "渊源", color: "#7a6a4f", both: false },
  influence: { label: "影响", color: "#7a6a4f", both: false },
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
  people: Person[];
  edges: Edge[];
  selected: string | null;
  onSelect: (slug: string | null) => void;
}

export function ForceGraph({ people, edges, selected, onSelect }: Props): JSX.Element {
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(900);
  const [hovered, setHovered] = useState<string | null>(null);
  const dense = people.length > 40;
  const height = width < 560 ? 520 : people.length > 40 ? 820 : people.length > 24 ? 700 : 600;
  const radiusOf = (person: Person): number =>
    dense ? Math.max(7, 7 + person.relationCount * 0.75) : nodeRadius(person);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    mode: "pan" | "pinch" | "tap";
    startX: number;
    startY: number;
    startView: { x: number; y: number; k: number };
    startDist: number;
    centerX: number;
    centerY: number;
  } | null>(null);
  const moved = useRef(false);

  const { nodes, nodeEdges } = useMemo(() => {    if (selected && people.some((p) => p.slug === selected)) {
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
      if (w > 0) setWidth(Math.max(300, Math.floor(w)));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const positions = useMemo(
    () => computeLayout(nodes, nodeEdges, width, height, selected && nodes.some((p) => p.slug === selected) ? selected : undefined),
    [nodes, nodeEdges, selected, width, height],
  );

  const colors = useMemo(() => [...new Set(nodeEdges.map(edgeColor))], [nodeEdges]);

  function resetView(): void {
    setView({ x: 0, y: 0, k: 1 });
  }

  useEffect(() => {
    resetView();
  }, [selected]);

  useEffect(() => {
    const node = svgRef.current;
    if (!node) return;
    const handler = (event: WheelEvent) => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const scale = rect.width / width;
      const lx = (event.clientX - rect.left) / scale;
      const ly = (event.clientY - rect.top) / scale;
      setView((v) => {
        const k = Math.min(3.2, Math.max(0.5, v.k * (event.deltaY > 0 ? 0.9 : 1.1)));
        return {
          k,
          x: lx - ((lx - v.x) / v.k) * k,
          y: ly - ((ly - v.y) / v.k) * k,
        };
      });
    };
    node.addEventListener("wheel", handler, { passive: false });
    return () => node.removeEventListener("wheel", handler);
  }, [width]);

  function onPointerDown(event: ReactPointerEvent<SVGSVGElement>): void {
    const isTouch = event.pointerType === "touch";
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) {
      moved.current = false;
      gesture.current = {
        // 触屏单指留给页面滚动，只有双指才拖动/缩放关系网
        mode: isTouch ? "tap" : "pan",
        startX: event.clientX,
        startY: event.clientY,
        startView: view,
        startDist: 0,
        centerX: event.clientX,
        centerY: event.clientY,
      };
      if (!isTouch) (event.target as Element).setPointerCapture?.(event.pointerId);
    } else if (pointers.current.size === 2) {
      const [p1, p2] = [...pointers.current.values()];
      gesture.current = {
        mode: "pinch",
        startX: event.clientX,
        startY: event.clientY,
        startView: view,
        startDist: Math.max(1, Math.hypot(p1.x - p2.x, p1.y - p2.y)),
        centerX: (p1.x + p2.x) / 2,
        centerY: (p1.y + p2.y) / 2,
      };
      (event.target as Element).setPointerCapture?.(event.pointerId);
    }
  }

  function onPointerMove(event: ReactPointerEvent<SVGSVGElement>): void {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const g = gesture.current;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!g || !rect) return;
    const scale = rect.width / width;

    if (g.mode === "tap") {
      if (Math.hypot(event.clientX - g.startX, event.clientY - g.startY) > 8) moved.current = true;
      return;
    }

    if (g.mode === "pan" && pointers.current.size === 1) {
      const dx = (event.clientX - g.startX) / scale;
      const dy = (event.clientY - g.startY) / scale;
      if (Math.hypot(dx * scale, dy * scale) > 3) moved.current = true;
      if (moved.current) setView({ ...g.startView, x: g.startView.x + dx, y: g.startView.y + dy });
    } else if (g.mode === "pinch" && pointers.current.size === 2) {
      moved.current = true;
      const [p1, p2] = [...pointers.current.values()];
      const dist = Math.max(1, Math.hypot(p1.x - p2.x, p1.y - p2.y));
      // 以「双指起始中心」下的那张图为锚点，随当前双指中心移动 —— 双指既能推拉也能缩放
      const startLx = (g.centerX - rect.left) / scale;
      const startLy = (g.centerY - rect.top) / scale;
      const anchorX = (startLx - g.startView.x) / g.startView.k;
      const anchorY = (startLy - g.startView.y) / g.startView.k;
      const lx = ((p1.x + p2.x) / 2 - rect.left) / scale;
      const ly = ((p1.y + p2.y) / 2 - rect.top) / scale;
      const k = Math.min(3.2, Math.max(0.5, g.startView.k * (dist / g.startDist)));
      setView({ k, x: lx - anchorX * k, y: ly - anchorY * k });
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
          <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
            {nodeEdges.map((edge, i) => {
              const p1 = positions.get(edge.source);
              const p2 = positions.get(edge.target);
              if (!p1 || !p2) return null;
              const samePair = nodeEdges.filter(
                (e) => (e.source === edge.source && e.target === edge.target) || (e.source === edge.target && e.target === edge.source),
              );
              const index = samePair.indexOf(edge);
              const offset = (index - (samePair.length - 1) / 2) * 30;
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
              const r1 = startPerson ? radiusOf(startPerson) : 14;
              const r2 = endPerson ? radiusOf(endPerson) : 14;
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
              return (
                <path
                  key={`${edge.type}-${edge.source}-${edge.target}-${i}`}
                  d={`M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`}
                  fill="none"
                  stroke={color}
                  strokeWidth={style.both ? 1.7 : 1.5}
                  strokeDasharray={style.dash}
                  strokeLinecap="round"
                  opacity={0.8}
                  markerEnd={`url(#${markerId(color)})`}
                  markerStart={style.both ? `url(#${markerId(color)})` : undefined}
                >
                  <title>{`${style.label}：${startPerson?.name ?? edge.source} ${style.both ? "↔" : "→"} ${endPerson?.name ?? edge.target}`}</title>
                </path>
              );
            })}

            {nodes.map((person) => {
              const p = positions.get(person.slug);
              if (!p) return null;
              const group = groupOf(person);
              const r = radiusOf(person);
              const isSelected = selected === person.slug;
              const showLabel = !dense || isSelected || hovered === person.slug || (person.relationCount >= 10 && width >= 560);
              const label = width < 560 ? (person.name.split("·").pop() ?? person.name) : person.name;
              return (
                <g
                  key={person.slug}
                  className={isSelected ? "graph-node is-selected" : "graph-node"}
                  transform={`translate(${p.x},${p.y})`}
                  onClick={() => {
                    if (moved.current) return;
                    onSelect(isSelected ? null : person.slug);
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label={`${person.name}，${person.relationCount} 条关系`}
                  onPointerEnter={() => setHovered(person.slug)}
                  onPointerLeave={() => setHovered((v) => (v === person.slug ? null : v))}
                  onFocus={() => setHovered(person.slug)}
                  onBlur={() => setHovered((v) => (v === person.slug ? null : v))}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelect(isSelected ? null : person.slug);
                    }
                  }}
                >
                  {isSelected && <circle r={r + 6} fill="none" stroke="var(--accent)" strokeWidth={2} opacity={0.8} />}
                  <circle r={r} fill={group?.color ?? "var(--accent)"} stroke="var(--card)" strokeWidth={2.5} />
                  <circle r={r - 5} fill="none" stroke="rgba(255,255,255,.35)" strokeWidth={1} />
                  {showLabel && (
                    <>
                      <text y={r + 17} textAnchor="middle" className="graph-node-name">
                        {label}
                      </text>
                      {width >= 560 && !dense && (
                        <text y={r + 31} textAnchor="middle" className="graph-node-years">
                          {person.yearsDisplay}
                        </text>
                      )}
                    </>
                  )}
                  <title>{`${person.name}（${person.en}）· ${group?.name ?? ""} · ${person.relationCount} 条关系`}</title>
                </g>
              );
            })}
          </g>
        </svg>

        <div className="graph-hint">
          <span className="hint-wide">拖动平移 · 滚轮 / 双指缩放 · 点击查看详情</span>
          <span className="hint-touch">双指拖动 / 捏合缩放 · 单指滑动页面 · 点击查看详情</span>
        </div>
        <button type="button" className="graph-reset" onClick={resetView}>
          复位
        </button>
        {selected && <div className="graph-badge">自我中心网络</div>}

        {!selected && (
          <div className="graph-legend">
            <span className="graph-legend-title">关系类型</span>
            <span><i className="lg-line solid" style={{ background: "#7a6a4f" }} />渊源、影响（单向，颜色随源流派）</span>
            <span><i className="lg-line dashed" style={{ borderColor: "#3e6f96" }} />合作（双向，蓝色虚线）</span>
            <span><i className="lg-line dotted" style={{ borderColor: "#a1483f" }} />竞争（双向，红色点线）</span>
            <span className="graph-legend-note">节点颜色 = 流派 · 节点大小 = 关系数</span>
          </div>
        )}
      </div>
    </div>
  );
}

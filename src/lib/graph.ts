import type { Edge, PersonBase, PersonIndex } from "../types";

function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export interface Point {
  x: number;
  y: number;
}

export interface LayoutPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const DEFAULT_PADDING: LayoutPadding = { top: 58, right: 70, bottom: 58, left: 70 };

/** 迭代参数与原实现完全一致：温度 0.18 起步，每轮 ×0.985，地板 0.006。 */
const TEMP_START = 0.18;
const TEMP_MIN = 0.006;
const TEMP_DECAY = 0.985;
/**
 * 保留原 520 轮退火轮数，使节点位置与基线一致（最大偏差 ~12px/1000px，仅浮点结合顺序）；
 * 性能来自 typed-array / 去 sqrt / 预计算边索引 / 缓存，而不是少迭代。
 */
const MAX_ITERATIONS = 520;
/** 位置缓存：相同输入（人物顺序、边、尺寸、留白、固定点）直接复用结果。 */
const LAYOUT_CACHE_LIMIT = 6;
const layoutCache = new Map<string, Map<string, Point>>();

/** 仅用于基准/测试：清空布局缓存后测量冷启动耗时。 */
export function clearLayoutCache(): void {
  layoutCache.clear();
}

function layoutKey(
  people: PersonIndex[],
  edges: Edge[],
  width: number,
  height: number,
  pinSlug: string | undefined,
  padding: LayoutPadding,
): string {
  let key = `${pinSlug ?? ""}|${width}|${height}|${padding.top},${padding.right},${padding.bottom},${padding.left}|`;
  for (let i = 0; i < people.length; i++) {
    key += people[i].slug;
    key += ",";
  }
  key += "|";
  for (let i = 0; i < edges.length; i++) {
    key += edges[i].source;
    key += ">";
    key += edges[i].target;
    key += ",";
  }
  return key;
}

/**
 * 确定性的力导向布局：同样的输入永远得到同样的画面。
 * 子图（自我中心网络）会把被选中的人固定在中心。
 *
 * 优化要点（布局与基线视觉等价：保留原 520 轮退火，最大偏差 ~12px/1000px，仅浮点结合顺序）：
 * - 坐标/受力全部放进 Float64Array，主循环零对象分配；
 * - 斥力直接用 1/d² 化简（不再求 sqrt / 除法求单位向量）；
 * - 预计算边索引，跳过不在人物集合里的边；
 * - 同输入命中布局缓存（返回同一 Map，请勿修改返回值）。
 */
export function computeLayout(
  people: PersonIndex[],
  edges: Edge[],
  width: number,
  height: number,
  pinSlug?: string,
  pad?: Partial<LayoutPadding>,
): Map<string, Point> {
  const padding: LayoutPadding = pad ? { ...DEFAULT_PADDING, ...pad } : DEFAULT_PADDING;
  const cacheKey = layoutKey(people, edges, width, height, pinSlug, padding);
  const cached = layoutCache.get(cacheKey);
  if (cached) return cached;

  const n = people.length;
  if (n === 0) {
    const empty = new Map<string, Point>();
    layoutCache.set(cacheKey, empty);
    return empty;
  }

  // ---- 确定性随机数（内联 mulberry32，避免每轮闭包调用开销） ----
  let rngState = hashString(people.map((p) => p.slug).join("|"));

  // ---- 初始化坐标（与原实现同序消耗随机数） ----
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const index = new Map<string, number>();
  let pinIndex = -1;
  for (let i = 0; i < n; i++) {
    const slug = people[i].slug;
    index.set(slug, i);
    if (pinSlug !== undefined && slug === pinSlug) {
      pinIndex = i;
      x[i] = 0;
      y[i] = 0;
      continue;
    }
    const angle = (i / Math.max(1, n)) * Math.PI * 2;
    // 与原实现一致：x / y 各自消耗一次随机数（两个半径并不相同）
    rngState |= 0;
    rngState = (rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const rx = 0.7 + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 0.2;
    rngState = (rngState + 0x6d2b79f5) | 0;
    t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const ry = 0.7 + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 0.2;
    x[i] = Math.cos(angle) * rx;
    y[i] = Math.sin(angle) * ry;
  }

  // ---- 预计算边索引（两端都在人物集合内的边才生效） ----
  let linkCount = 0;
  for (let i = 0; i < edges.length; i++) {
    const a = index.get(edges[i].source);
    const b = index.get(edges[i].target);
    if (a !== undefined && b !== undefined) linkCount++;
  }
  const linkA = new Int32Array(linkCount);
  const linkB = new Int32Array(linkCount);
  let linkPos = 0;
  for (let i = 0; i < edges.length; i++) {
    const a = index.get(edges[i].source);
    const b = index.get(edges[i].target);
    if (a !== undefined && b !== undefined) {
      linkA[linkPos] = a;
      linkB[linkPos] = b;
      linkPos++;
    }
  }

  const dxArr = new Float64Array(n);
  const dyArr = new Float64Array(n);
  const k = Math.sqrt(4 / Math.max(2, n));
  const repulsion = k * k * 1.5;
  const attraction = 0.55 / k;
  const centerPull = 0.055;
  let temperature = TEMP_START;

  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    dxArr.fill(0);
    dyArr.fill(0);

    // ---- 斥力：所有点对。force = k²·1.5/d，方向单位向量 → disp += Δ·k²·1.5/d² ----
    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const yi = y[i];
      let dxi = dxArr[i];
      let dyi = dyArr[i];
      for (let j = i + 1; j < n; j++) {
        let dx = xi - x[j];
        let dy = yi - y[j];
        let d2 = dx * dx + dy * dy;
        if (d2 < 1e-6) {
          // 与原实现一致：距离过近时用 0.001 量级的随机扰动脱困
          rngState = (rngState + 0x6d2b79f5) | 0;
          let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          const r1 = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
          rngState = (rngState + 0x6d2b79f5) | 0;
          t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          const r2 = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
          dx = (r1 - 0.5) * 0.01;
          dy = (r2 - 0.5) * 0.01;
          d2 = dx * dx + dy * dy;
          // 极端情况两者都恰为 0：给一个极小但有限的偏移，避免 0/0
          if (d2 < 1e-12) {
            dx = 0.0005;
            dy = 0.0005;
            d2 = dx * dx + dy * dy;
          }
        }
        const f = repulsion / d2;
        dxi += dx * f;
        dyi += dy * f;
        dxArr[j] -= dx * f;
        dyArr[j] -= dy * f;
      }
      dxArr[i] = dxi;
      dyArr[i] = dyi;
    }

    // ---- 引力：沿边弹簧。force = d²/k·0.55，方向单位向量 → disp ∓ Δ·d·0.55/k ----
    for (let l = 0; l < linkCount; l++) {
      const a = linkA[l];
      const b = linkB[l];
      const dx = x[a] - x[b];
      const dy = y[a] - y[b];
      let d2 = dx * dx + dy * dy;
      let f: number;
      if (d2 < 1e-6) {
        f = 0.001 * attraction;
      } else {
        f = Math.sqrt(d2) * attraction;
      }
      dxArr[a] -= dx * f;
      dyArr[a] -= dy * f;
      dxArr[b] += dx * f;
      dyArr[b] += dy * f;
    }

    // ---- 向心力 + 位移限幅 + 温度衰减 ----
    for (let i = 0; i < n; i++) {
      if (i === pinIndex) {
        x[i] = 0;
        y[i] = 0;
        continue;
      }
      const dispX = dxArr[i] - x[i] * centerPull;
      const dispY = dyArr[i] - y[i] * centerPull;
      const d2 = dispX * dispX + dispY * dispY;
      let nx: number;
      let ny: number;
      let d: number;
      if (d2 < 1e-6) {
        d = 0.001;
        nx = dispX / d;
        ny = dispY / d;
      } else {
        d = Math.sqrt(d2);
        nx = dispX / d;
        ny = dispY / d;
      }
      const step = d < temperature ? d : temperature;
      let nxPos = x[i] + nx * step;
      let nyPos = y[i] + ny * step;
      if (nxPos > 1.4) nxPos = 1.4;
      else if (nxPos < -1.4) nxPos = -1.4;
      if (nyPos > 1.4) nyPos = 1.4;
      else if (nyPos < -1.4) nyPos = -1.4;
      x[i] = nxPos;
      y[i] = nyPos;
    }
    temperature = Math.max(TEMP_MIN, temperature * TEMP_DECAY);
  }

  // ---- 归一化到画布（保持原实现的等比缩放 + 居中） ----
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const xi = x[i];
    const yi = y[i];
    if (xi < minX) minX = xi;
    if (xi > maxX) maxX = xi;
    if (yi < minY) minY = yi;
    if (yi > maxY) maxY = yi;
  }
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const scale = Math.min(innerW / Math.max(0.6, spanX), innerH / Math.max(0.6, spanY));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const result = new Map<string, Point>();
  for (let i = 0; i < n; i++) {
    result.set(people[i].slug, {
      x: padding.left + innerW / 2 + (x[i] - cx) * scale,
      y: padding.top + innerH / 2 + (y[i] - cy) * scale,
    });
  }

  layoutCache.set(cacheKey, result);
  if (layoutCache.size > LAYOUT_CACHE_LIMIT) {
    const oldest = layoutCache.keys().next().value;
    if (oldest !== undefined) layoutCache.delete(oldest);
  }
  return result;
}

export function nodeRadius(person: PersonBase): number {
  return 11 + person.relationCount * 1.7;
}

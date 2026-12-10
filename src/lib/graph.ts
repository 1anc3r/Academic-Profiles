import type { Edge, Person } from "../types";

function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Point {
  x: number;
  y: number;
}

/**
 * 确定性的力导向布局：同样的输入永远得到同样的画面。
 * 子图（自我中心网络）会把被选中的人固定在中心。
 */
export function computeLayout(
  people: Person[],
  edges: Edge[],
  width: number,
  height: number,
  pinSlug?: string,
  padding = { top: 58, right: 70, bottom: 58, left: 70 },
): Map<string, Point> {
  const n = people.length;
  const random = mulberry32(hashString(people.map((p) => p.slug).join("|")));
  const pos = people.map((person, i) => {
    if (person.slug === pinSlug) return { x: 0, y: 0 };
    const angle = (i / Math.max(1, n)) * Math.PI * 2;
    return {
      x: Math.cos(angle) * (0.7 + random() * 0.2),
      y: Math.sin(angle) * (0.7 + random() * 0.2),
    };
  });
  const index = new Map(people.map((p, i) => [p.slug, i]));
  const links: Array<[number, number]> = [];
  for (const e of edges) {
    const a = index.get(e.source);
    const b = index.get(e.target);
    if (a !== undefined && b !== undefined) links.push([a, b]);
  }

  const k = Math.sqrt(4 / Math.max(2, n));
  let temperature = 0.18;
  for (let iter = 0; iter < 520; iter++) {
    const disp = pos.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = pos[i].x - pos[j].x;
        let dy = pos[i].y - pos[j].y;
        let d = Math.hypot(dx, dy);
        if (d < 0.001) {
          dx = (random() - 0.5) * 0.01;
          dy = (random() - 0.5) * 0.01;
          d = Math.hypot(dx, dy);
        }
        const force = (k * k) / d * 1.5;
        const ux = dx / d;
        const uy = dy / d;
        disp[i].x += ux * force;
        disp[i].y += uy * force;
        disp[j].x -= ux * force;
        disp[j].y -= uy * force;
      }
    }
    for (const [a, b] of links) {
      const dx = pos[a].x - pos[b].x;
      const dy = pos[a].y - pos[b].y;
      const d = Math.max(0.001, Math.hypot(dx, dy));
      const force = (d * d) / k * 0.55;
      const ux = dx / d;
      const uy = dy / d;
      disp[a].x -= ux * force;
      disp[a].y -= uy * force;
      disp[b].x += ux * force;
      disp[b].y += uy * force;
    }
    for (let i = 0; i < n; i++) {
      disp[i].x += -pos[i].x * 0.055;
      disp[i].y += -pos[i].y * 0.055;
    }
    for (let i = 0; i < n; i++) {
      if (people[i].slug === pinSlug) {
        pos[i].x = 0;
        pos[i].y = 0;
        continue;
      }
      const d = Math.max(0.001, Math.hypot(disp[i].x, disp[i].y));
      const step = Math.min(d, temperature);
      pos[i].x += (disp[i].x / d) * step;
      pos[i].y += (disp[i].y / d) * step;
      pos[i].x = Math.max(-1.4, Math.min(1.4, pos[i].x));
      pos[i].y = Math.max(-1.4, Math.min(1.4, pos[i].y));
    }
    temperature = Math.max(0.006, temperature * 0.985);
  }

  const xs = pos.map((p) => p.x);
  const ys = pos.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const scale = Math.min(
    innerW / Math.max(0.6, maxX - minX),
    innerH / Math.max(0.6, maxY - minY),
  );
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const result = new Map<string, Point>();
  people.forEach((person, i) => {
    result.set(person.slug, {
      x: padding.left + innerW / 2 + (pos[i].x - cx) * scale,
      y: padding.top + innerH / 2 + (pos[i].y - cy) * scale,
    });
  });
  return result;
}

export function nodeRadius(person: Person): number {
  return 11 + person.relationCount * 1.7;
}

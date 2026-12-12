import type { Rect } from "./types.ts";

export function insideRect(r: Rect, x: number, y: number): boolean {
  return x >= r.x_min && x <= r.x_max && y >= r.y_min && y <= r.y_max;
}

export function grow(r: Rect, by: number): Rect {
  return { x_min: r.x_min - by, x_max: r.x_max + by, y_min: r.y_min - by, y_max: r.y_max + by };
}

/**
 * True when the closed segment touches the closed rectangle, touching corners included.
 * Liang-Barsky slab clipping: keep the parameter range [t0, t1] where the segment is inside
 * every slab; an empty range means it misses.
 */
export function segmentHitsRect(x1: number, y1: number, x2: number, y2: number, r: Rect): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const slabs: [number, number][] = [
    [-dx, x1 - r.x_min],
    [dx, r.x_max - x1],
    [-dy, y1 - r.y_min],
    [dy, r.y_max - y1],
  ];
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of slabs) {
    if (p === 0) {
      if (q < 0) return false; // parallel and outside this slab
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return true;
}

/** 0 when the point is inside, else the distance to the rectangle. */
export function outsideBy(r: Rect, x: number, y: number): number {
  const dx = Math.max(r.x_min - x, 0, x - r.x_max);
  const dy = Math.max(r.y_min - y, 0, y - r.y_max);
  return Math.hypot(dx, dy);
}

/** 0 when the point is outside, else the distance to the nearest edge. */
export function insideBy(r: Rect, x: number, y: number): number {
  if (!insideRect(r, x, y)) return 0;
  return Math.min(x - r.x_min, r.x_max - x, y - r.y_min, r.y_max - y);
}

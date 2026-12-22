import type { Point } from '../../engine/layout';

// Radius of the rounded corners.
const CORNER = 8;
// A wire runs straight for at least this far out of each port before its 45° run.
const STUB = 10;
const EPS = 1e-6;

// Route from a source connection point to a target connection point. The source connects on its right side and the
// target on its left, so the route leaves to the right and enters from the left. Each segment is horizontal, vertical or
// at 45°. Other nodes are not avoided. Returns the corners of the route, including both ends.
export function routeWire(source: Point, target: Point): Point[] {
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const rise = Math.abs(dy);
  if (rise < EPS) return [source, target];
  if (dx >= rise + 2 * STUB) {
    // The height difference is crossed at 45°; the rest of the width is split evenly between the two horizontal runs.
    const half = (dx - rise) / 2;
    const start = { x: source.x + half, y: source.y };
    return [source, start, { x: start.x + rise, y: target.y }, target];
  }
  // Not enough width for the 45° run: a right-angled step between the two ends.
  const mid = (source.x + target.x) / 2;
  return simplify([source, { x: mid, y: source.y }, { x: mid, y: target.y }, target]);
}

// The route as an SVG path, with each corner rounded.
export function wirePath(points: readonly Point[]): string {
  if (points.length === 0) return '';
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let k = 1; k < points.length - 1; k++) {
    const a = points[k - 1];
    const p = points[k];
    const b = points[k + 1];
    const r = Math.min(CORNER, distance(a, p) / 2, distance(p, b) / 2);
    const from = towards(p, a, r);
    const to = towards(p, b, r);
    d += ` L ${from.x} ${from.y} Q ${p.x} ${p.y} ${to.x} ${to.y}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

// Drops repeated points and the points that lie straight between their neighbours.
function simplify(points: readonly Point[]): Point[] {
  const distinct: Point[] = [];
  for (const p of points) {
    const last = distinct[distinct.length - 1];
    if (last && distance(last, p) < EPS) continue;
    distinct.push(p);
  }
  return distinct.filter((p, k) => k === 0 || k === distinct.length - 1 || !straight(distinct[k - 1], p, distinct[k + 1]));
}

function straight(a: Point, b: Point, c: Point): boolean {
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const vx = c.x - b.x;
  const vy = c.y - b.y;
  return Math.abs(ux * vy - uy * vx) < EPS && ux * vx + uy * vy > 0;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function towards(from: Point, to: Point, length: number): Point {
  const d = distance(from, to);
  return { x: from.x + ((to.x - from.x) / d) * length, y: from.y + ((to.y - from.y) / d) * length };
}

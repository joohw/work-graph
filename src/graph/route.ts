import type { Point } from '../../engine/layout';

// A node on the canvas, as an axis-aligned box.
export type Box = { x: number; y: number; width: number; height: number };

// Routes run on a lattice of this spacing and turn only at 0°, 45° and 90°.
const GRID = 20;
// A wire keeps this far from every node. It equals GRID, so one diagonal step (GRID·√2) is shorter than twice the
// clearance and cannot cut through a node between two lattice points.
const CLEARANCE = GRID;
// A wire leaves its source and enters its target straight for this long, so the first and last turns are outside the clearance.
const STUB = 2 * GRID;
// Radius of the rounded corners.
const CORNER = 8;
// Cost of a 45° change of direction, so routes prefer fewer bends.
const TURN_COST = GRID / 2;
// Lattice directions in order of angle, starting east. y grows downwards.
const DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];
const EAST = 0;
const STEP_COST = DIRS.map(([dx, dy]) => GRID * Math.hypot(dx, dy));
// Spacing of the points checked along the free-form connector segments.
const SAMPLE = 4;
const EPS = 1e-6;

// Route from a source connection point to a target connection point. The source connects on its right side and the
// target on its left, so the route leaves to the right and enters from the left. Returns the corners of the route,
// including both ends; each segment is horizontal, vertical or at 45°.
export function routeWire(source: Point, target: Point, boxes: readonly Box[]): Point[] {
  const found = findRoute(source, target, boxes);
  if (found) return simplify(found);
  // No route around the nodes: a plain step between the two ends.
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

function findRoute(source: Point, target: Point, boxes: readonly Box[]): Point[] | null {
  // The search runs from `origin`, a stub east of the source, to `end`, a stub west of the target.
  const origin = { x: source.x + STUB, y: source.y };
  const end = { x: target.x - STUB, y: target.y };

  let minX = Math.min(origin.x, end.x);
  let maxX = Math.max(origin.x, end.x);
  let minY = Math.min(origin.y, end.y);
  let maxY = Math.max(origin.y, end.y);
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    maxX = Math.max(maxX, b.x + b.width);
    minY = Math.min(minY, b.y);
    maxY = Math.max(maxY, b.y + b.height);
  }
  const pad = 4 * GRID;
  const i0 = Math.floor((minX - pad - origin.x) / GRID);
  const i1 = Math.ceil((maxX + pad - origin.x) / GRID);
  const j0 = Math.floor((minY - pad - origin.y) / GRID);
  const j1 = Math.ceil((maxY + pad - origin.y) / GRID);
  const height = j1 - j0 + 1;
  const cells = (i1 - i0 + 1) * height;
  const states = cells * DIRS.length;

  const at = (i: number, j: number): Point => ({ x: origin.x + i * GRID, y: origin.y + j * GRID });
  const cellOf = (i: number, j: number) => (i - i0) * height + (j - j0);

  const clear = new Int8Array(cells);
  const walkable = (i: number, j: number): boolean => {
    const c = cellOf(i, j);
    if (clear[c] === 0) clear[c] = isClear(at(i, j), boxes) ? 1 : -1;
    return clear[c] === 1;
  };

  // The bend that joins a lattice point to `end`: a 45° segment, then a horizontal one into `end`.
  const bendTo = (i: number, j: number): Point | null => {
    const p = at(i, j);
    const dy = end.y - p.y;
    if (Math.abs(dy) > GRID || p.x + Math.abs(dy) > end.x) return null;
    const bend = { x: p.x + Math.abs(dy), y: end.y };
    return segmentClear(p, bend, boxes) && segmentClear(bend, end, boxes) ? bend : null;
  };

  const heuristic = (i: number, j: number): number => {
    const p = at(i, j);
    const dx = Math.abs(end.x - p.x);
    const dy = Math.abs(end.y - p.y);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };

  const best = new Float64Array(states).fill(Infinity);
  const parent = new Int32Array(states).fill(-1);
  const done = new Uint8Array(states);
  const open = new MinHeap();
  const first = cellOf(0, 0) * DIRS.length + EAST;
  best[first] = 0;
  open.push(heuristic(0, 0), first);

  while (open.size > 0) {
    const s = open.pop();
    if (done[s]) continue;
    done[s] = 1;
    const d = s % DIRS.length;
    const c = Math.floor(s / DIRS.length);
    const i = i0 + Math.floor(c / height);
    const j = j0 + (c % height);

    const bend = bendTo(i, j);
    if (bend) {
      const points: Point[] = [];
      for (let t = s; t !== -1; t = parent[t]) {
        const tc = Math.floor(t / DIRS.length);
        points.push(at(i0 + Math.floor(tc / height), j0 + (tc % height)));
      }
      points.reverse();
      return [source, ...points, bend, end, target];
    }

    for (let nd = 0; nd < DIRS.length; nd++) {
      const [di, dj] = DIRS[nd];
      const ni = i + di;
      const nj = j + dj;
      if (ni < i0 || ni > i1 || nj < j0 || nj > j1 || !walkable(ni, nj)) continue;
      const ns = cellOf(ni, nj) * DIRS.length + nd;
      const g = best[s] + STEP_COST[nd] + turnCost(d, nd);
      if (g < best[ns]) {
        best[ns] = g;
        parent[ns] = s;
        open.push(g + heuristic(ni, nj), ns);
      }
    }
  }
  return null;
}

function turnCost(from: number, to: number): number {
  const turn = Math.abs(from - to) % DIRS.length;
  return Math.min(turn, DIRS.length - turn) * TURN_COST;
}

function isClear(p: Point, boxes: readonly Box[]): boolean {
  return boxes.every((b) => {
    const dx = Math.max(b.x - p.x, 0, p.x - b.x - b.width);
    const dy = Math.max(b.y - p.y, 0, p.y - b.y - b.height);
    return Math.hypot(dx, dy) > CLEARANCE;
  });
}

function segmentClear(a: Point, b: Point, boxes: readonly Box[]): boolean {
  const steps = Math.max(1, Math.ceil(distance(a, b) / SAMPLE));
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    if (!isClear({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, boxes)) return false;
  }
  return true;
}

// Drops repeated points and the points that lie straight between their neighbours.
function simplify(points: readonly Point[]): Point[] {
  const distinct: Point[] = [];
  for (const p of points) {
    const last = distinct[distinct.length - 1];
    if (last && Math.abs(last.x - p.x) < EPS && Math.abs(last.y - p.y) < EPS) continue;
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

// Binary min-heap of states, ordered by their estimated total cost.
class MinHeap {
  private readonly keys: number[] = [];
  private readonly items: number[] = [];

  get size(): number {
    return this.keys.length;
  }

  push(key: number, item: number): void {
    let k = this.keys.length;
    this.keys.push(key);
    this.items.push(item);
    while (k > 0) {
      const parent = (k - 1) >> 1;
      if (this.keys[parent] <= key) break;
      this.keys[k] = this.keys[parent];
      this.items[k] = this.items[parent];
      k = parent;
    }
    this.keys[k] = key;
    this.items[k] = item;
  }

  pop(): number {
    const top = this.items[0];
    const lastKey = this.keys.pop() as number;
    const lastItem = this.items.pop() as number;
    const n = this.keys.length;
    if (n > 0) {
      let k = 0;
      for (;;) {
        let c = 2 * k + 1;
        if (c >= n) break;
        if (c + 1 < n && this.keys[c + 1] < this.keys[c]) c++;
        if (this.keys[c] >= lastKey) break;
        this.keys[k] = this.keys[c];
        this.items[k] = this.items[c];
        k = c;
      }
      this.keys[k] = lastKey;
      this.items[k] = lastItem;
    }
    return top;
  }
}

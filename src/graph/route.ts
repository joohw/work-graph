import type { LayoutItem, Point } from '../../engine/layout';

// Axis-aligned bounding box of a node on the canvas that wires should route around.
export type ObstacleBox = Pick<LayoutItem, 'x' | 'y' | 'width' | 'height'> & { id?: string };

export interface RouteEndpoints {
  sourceId?: string;
  targetId?: string;
}

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// Radius of the rounded corners.
const CORNER = 8;
// A wire runs straight for at least this far out of each port before its 45° run.
const STUB = 10;
// Default clearance around node boxes when routing around obstacles.
const NODE_PAD = 16;
const PAD_TIERS = [NODE_PAD, 10, 4, 1] as const;
// Clearance checked along the fast-path direct route before invoking obstacle avoidance.
const DIRECT_CLEARANCE = 10;
// Cost added per 90° turn so routes prefer fewer bends over stair-stepping.
const BEND_PENALTY = 32;
// Small tie-breaker multiplier on segments hugging an obstacle boundary so centered gutter lanes win ties.
const WALL_TIE_BREAK = 0.05;
const EPS = 1e-6;

// Route from a source connection point to a target connection point. The source connects on its right side and the
// target on its left, so the route leaves to the right and enters from the left. Each segment is horizontal, vertical or
// at 45°. When obstacles are provided, routes colliding with nodes detour cleanly around them.
export function routeWire(
  source: Point,
  target: Point,
  obstacles: readonly ObstacleBox[] = [],
  endpoints?: RouteEndpoints,
): Point[] {
  const direct = directRoute(source, target);
  if (obstacles.length === 0) return direct;

  const { sourceIdx, targetIdx } = resolveEndpoints(source, target, obstacles, endpoints);
  if (directClear(direct, source, target, obstacles, sourceIdx, targetIdx)) return direct;

  for (const pad of PAD_TIERS) {
    const avoided = routeAroundObstacles(source, target, obstacles, sourceIdx, targetIdx, pad);
    if (avoided) return avoided;
  }
  return direct;
}

// Direct octilinear route without obstacle avoidance.
function directRoute(source: Point, target: Point): Point[] {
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

function resolveEndpoints(
  source: Point,
  target: Point,
  obstacles: readonly ObstacleBox[],
  endpoints?: RouteEndpoints,
): { sourceIdx: number; targetIdx: number } {
  let sourceIdx = endpoints?.sourceId ? obstacles.findIndex((o) => o.id === endpoints.sourceId) : -1;
  if (sourceIdx < 0) {
    sourceIdx = obstacles.findIndex(
      (o) =>
        Math.abs(o.x + o.width - source.x) <= 8 &&
        source.y >= o.y - 4 &&
        source.y <= o.y + o.height + 4,
    );
  }
  let targetIdx = endpoints?.targetId ? obstacles.findIndex((o) => o.id === endpoints.targetId) : -1;
  if (targetIdx < 0) {
    targetIdx = obstacles.findIndex(
      (o) =>
        Math.abs(o.x - target.x) <= 8 &&
        target.y >= o.y - 4 &&
        target.y <= o.y + o.height + 4,
    );
  }
  return { sourceIdx, targetIdx };
}

function directClear(
  route: readonly Point[],
  source: Point,
  target: Point,
  obstacles: readonly ObstacleBox[],
  sourceIdx: number,
  targetIdx: number,
): boolean {
  if (route.length >= 2) {
    if (sourceIdx >= 0 && route[1].x < route[0].x - EPS) return false;
    if (targetIdx >= 0 && route[route.length - 1].x < route[route.length - 2].x - EPS) return false;
  }
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    const isSource = i === sourceIdx;
    const isTarget = i === targetIdx;
    if (isSource && isTarget) {
      if (target.x <= source.x + EPS) return false;
      continue;
    }
    const left = isTarget ? target.x + 1 : o.x - DIRECT_CLEARANCE;
    const right = isSource ? source.x - 1 : o.x + o.width + DIRECT_CLEARANCE;
    if (left >= right) continue;
    const top = o.y - DIRECT_CLEARANCE;
    const bottom = o.y + o.height + DIRECT_CLEARANCE;
    for (let k = 0; k < route.length - 1; k++) {
      if (segmentHitsRect(route[k], route[k + 1], left, right, top, bottom)) return false;
    }
  }
  return true;
}

// Liang-Barsky open-interior segment-vs-AABB intersection.
function segmentHitsRect(a: Point, b: Point, left: number, right: number, top: number, bottom: number): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < EPS) return q > 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return (
    clip(-dx, a.x - left) &&
    clip(dx, right - a.x) &&
    clip(-dy, a.y - top) &&
    clip(dy, bottom - a.y) &&
    t0 < t1 - EPS
  );
}

function collectRelevant(
  source: Point,
  target: Point,
  obstacles: readonly ObstacleBox[],
  sourceIdx: number,
  targetIdx: number,
  pad: number,
): number[] {
  const margin = pad * 2;
  let minX = Math.min(source.x, target.x) - margin;
  let maxX = Math.max(source.x, target.x) + margin;
  let minY = Math.min(source.y, target.y) - margin;
  let maxY = Math.max(source.y, target.y) + margin;

  const picked = new Set<number>();
  const addBox = (idx: number) => {
    picked.add(idx);
    const o = obstacles[idx];
    minX = Math.min(minX, o.x - margin);
    maxX = Math.max(maxX, o.x + o.width + margin);
    minY = Math.min(minY, o.y - margin);
    maxY = Math.max(maxY, o.y + o.height + margin);
  };

  if (sourceIdx >= 0) addBox(sourceIdx);
  if (targetIdx >= 0) addBox(targetIdx);

  let grown = true;
  while (grown) {
    grown = false;
    for (let i = 0; i < obstacles.length; i++) {
      if (picked.has(i)) continue;
      const o = obstacles[i];
      if (o.x - pad <= maxX && o.x + o.width + pad >= minX && o.y - pad <= maxY && o.y + o.height + pad >= minY) {
        addBox(i);
        grown = true;
      }
    }
  }
  return [...picked];
}

function routeAroundObstacles(
  source: Point,
  target: Point,
  obstacles: readonly ObstacleBox[],
  sourceIdx: number,
  targetIdx: number,
  pad: number,
): Point[] | null {
  const stub = Math.max(2, pad);
  const srcBox = sourceIdx >= 0 ? obstacles[sourceIdx] : undefined;
  const tgtBox = targetIdx >= 0 ? obstacles[targetIdx] : undefined;

  const startAnchor: Point = {
    x: (srcBox ? Math.max(source.x, srcBox.x + srcBox.width) : source.x) + stub,
    y: source.y,
  };
  const endAnchor: Point = {
    x: (tgtBox ? Math.min(target.x, tgtBox.x) : target.x) - stub,
    y: target.y,
  };

  const indices = collectRelevant(startAnchor, endAnchor, obstacles, sourceIdx, targetIdx, pad);
  const rects: Rect[] = [];
  let srcRectIdx = -1;
  let tgtRectIdx = -1;

  for (const idx of indices) {
    const o = obstacles[idx];
    let left = o.x - pad;
    let right = o.x + o.width + pad;
    const top = o.y - pad;
    const bottom = o.y + o.height + pad;
    if (idx === sourceIdx) {
      right = startAnchor.x;
      srcRectIdx = rects.length;
    }
    if (idx === targetIdx) {
      left = endAnchor.x;
      tgtRectIdx = rects.length;
    }
    rects.push({ left, right, top, bottom });
  }

  // On cushioned tiers, require the port stubs to stay clear of foreign obstacles.
  if (pad > 1) {
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (i !== srcRectIdx && segmentHitsRect(source, startAnchor, r.left, r.right, r.top, r.bottom)) return null;
      if (i !== tgtRectIdx && segmentHitsRect(endAnchor, target, r.left, r.right, r.top, r.bottom)) return null;
      if (pointStrictlyInside(startAnchor, r) || pointStrictlyInside(endAnchor, r)) return null;
    }
  }

  const rawXs = [startAnchor.x, endAnchor.x];
  const rawYs = [startAnchor.y, endAnchor.y];
  for (const r of rects) {
    rawXs.push(r.left, r.right);
    rawYs.push(r.top, r.bottom);
  }
  const xs = withCorridorMidpoints(dedupSorted(rawXs), rects, 'x');
  const ys = withCorridorMidpoints(dedupSorted(rawYs), rects, 'y');

  const W = xs.length;
  const H = ys.length;
  const startIx = findCoordIndex(xs, startAnchor.x);
  const startIy = findCoordIndex(ys, startAnchor.y);
  const endIx = findCoordIndex(xs, endAnchor.x);
  const endIy = findCoordIndex(ys, endAnchor.y);

  const hState = buildHorizontalPassability(xs, ys, rects);
  const vState = buildVerticalPassability(xs, ys, rects);

  const totalGrid = W * H;
  const totalStates = totalGrid * 2;
  const goalState = totalStates;
  const INF = 1e18;
  const gScore = new Float64Array(totalStates + 1).fill(INF);
  const parent = new Int32Array(totalStates + 1).fill(-1);
  const closed = new Uint8Array(totalStates + 1);

  const startState = (startIy * W + startIx) * 2; // arrives moving horizontally (dir = 0)
  gScore[startState] = 0;
  const heap = new MinHeap();
  heap.push(startState, heuristic(startAnchor.x, startAnchor.y, endAnchor.x, endAnchor.y, 0));

  while (heap.size > 0) {
    const state = heap.pop();
    if (closed[state]) continue;
    closed[state] = 1;
    if (state === goalState) break;

    const dir = state & 1; // 0 = H, 1 = V
    const cell = state >> 1;
    const ix = cell % W;
    const iy = (cell - ix) / W;
    const curG = gScore[state];

    if (ix === endIx && iy === endIy) {
      const finishCost = curG + (dir === 1 ? BEND_PENALTY : 0);
      if (finishCost < gScore[goalState]) {
        gScore[goalState] = finishCost;
        parent[goalState] = state;
        heap.push(goalState, finishCost);
      }
    }

    // Step left/right (nextDir = 0)
    if (ix > 0) {
      const pass = hState[iy * (W - 1) + (ix - 1)];
      if (pass > 0) {
        const nextState = (cell - 1) * 2;
        const step = (xs[ix] - xs[ix - 1]) * (pass === 2 ? 1 + WALL_TIE_BREAK : 1) + (dir === 1 ? BEND_PENALTY : 0);
        relax(nextState, state, curG + step, xs[ix - 1], ys[iy], 0, endAnchor, gScore, parent, heap);
      }
    }
    if (ix + 1 < W) {
      const pass = hState[iy * (W - 1) + ix];
      if (pass > 0) {
        const nextState = (cell + 1) * 2;
        const step = (xs[ix + 1] - xs[ix]) * (pass === 2 ? 1 + WALL_TIE_BREAK : 1) + (dir === 1 ? BEND_PENALTY : 0);
        relax(nextState, state, curG + step, xs[ix + 1], ys[iy], 0, endAnchor, gScore, parent, heap);
      }
    }

    // Step up/down (nextDir = 1)
    if (iy > 0) {
      const pass = vState[(iy - 1) * W + ix];
      if (pass > 0) {
        const nextState = (cell - W) * 2 + 1;
        const step = (ys[iy] - ys[iy - 1]) * (pass === 2 ? 1 + WALL_TIE_BREAK : 1) + (dir === 0 ? BEND_PENALTY : 0);
        relax(nextState, state, curG + step, xs[ix], ys[iy - 1], 1, endAnchor, gScore, parent, heap);
      }
    }
    if (iy + 1 < H) {
      const pass = vState[iy * W + ix];
      if (pass > 0) {
        const nextState = (cell + W) * 2 + 1;
        const step = (ys[iy + 1] - ys[iy]) * (pass === 2 ? 1 + WALL_TIE_BREAK : 1) + (dir === 0 ? BEND_PENALTY : 0);
        relax(nextState, state, curG + step, xs[ix], ys[iy + 1], 1, endAnchor, gScore, parent, heap);
      }
    }
  }

  if (parent[goalState] === -1) return null;

  const midPoints: Point[] = [];
  let cur = parent[goalState];
  while (cur !== -1) {
    const cell = cur >> 1;
    const ix = cell % W;
    const iy = (cell - ix) / W;
    midPoints.push({ x: xs[ix], y: ys[iy] });
    cur = parent[cur];
  }
  midPoints.reverse();
  return simplify([source, ...midPoints, target]);
}

function pointStrictlyInside(p: Point, r: Rect): boolean {
  return r.left + EPS < p.x && p.x < r.right - EPS && r.top + EPS < p.y && p.y < r.bottom - EPS;
}

function dedupSorted(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length === 0 || v - out[out.length - 1] > EPS) out.push(v);
  }
  return out;
}

function withCorridorMidpoints(coords: number[], rects: readonly Rect[], axis: 'x' | 'y'): number[] {
  const out = [...coords];
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    if (b - a <= 4) continue;
    const mid = (a + b) / 2;
    const blockedSpan = rects.some((r) => (axis === 'x' ? r.left < mid && mid < r.right : r.top < mid && mid < r.bottom));
    if (!blockedSpan) out.push(mid);
  }
  return dedupSorted(out);
}

function findCoordIndex(coords: readonly number[], value: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < coords.length; i++) {
    const d = Math.abs(coords[i] - value);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

// 0 = blocked, 1 = open, 2 = grazing a rect wall (still passable, slight tie-break cost).
function buildHorizontalPassability(xs: readonly number[], ys: readonly number[], rects: readonly Rect[]): Uint8Array {
  const W = xs.length;
  const H = ys.length;
  const out = new Uint8Array(H * Math.max(0, W - 1));
  for (let iy = 0; iy < H; iy++) {
    const y = ys[iy];
    for (let ix = 0; ix < W - 1; ix++) {
      const mx = (xs[ix] + xs[ix + 1]) / 2;
      let status = 1;
      for (const r of rects) {
        if (r.left < mx && mx < r.right) {
          if (r.top + EPS < y && y < r.bottom - EPS) {
            status = 0;
            break;
          }
          if (Math.abs(y - r.top) <= EPS || Math.abs(y - r.bottom) <= EPS) status = 2;
        }
      }
      out[iy * (W - 1) + ix] = status;
    }
  }
  return out;
}

function buildVerticalPassability(xs: readonly number[], ys: readonly number[], rects: readonly Rect[]): Uint8Array {
  const W = xs.length;
  const H = ys.length;
  const out = new Uint8Array(Math.max(0, H - 1) * W);
  for (let iy = 0; iy < H - 1; iy++) {
    const my = (ys[iy] + ys[iy + 1]) / 2;
    for (let ix = 0; ix < W; ix++) {
      const x = xs[ix];
      let status = 1;
      for (const r of rects) {
        if (r.top < my && my < r.bottom) {
          if (r.left + EPS < x && x < r.right - EPS) {
            status = 0;
            break;
          }
          if (Math.abs(x - r.left) <= EPS || Math.abs(x - r.right) <= EPS) status = 2;
        }
      }
      out[iy * W + ix] = status;
    }
  }
  return out;
}

function heuristic(x: number, y: number, gx: number, gy: number, dir: number): number {
  const dx = Math.abs(gx - x);
  const dy = Math.abs(gy - y);
  let bends = 0;
  if (dir === 0 && dy > EPS) bends = BEND_PENALTY;
  else if (dir === 1 && (dx > EPS || dy < EPS)) bends = BEND_PENALTY;
  return dx + dy + bends;
}

function relax(
  nextState: number,
  prevState: number,
  nextG: number,
  nx: number,
  ny: number,
  nextDir: number,
  endAnchor: Point,
  gScore: Float64Array,
  parent: Int32Array,
  heap: MinHeap,
) {
  if (nextG < gScore[nextState]) {
    gScore[nextState] = nextG;
    parent[nextState] = prevState;
    heap.push(nextState, nextG + heuristic(nx, ny, endAnchor.x, endAnchor.y, nextDir));
  }
}

class MinHeap {
  private states: number[] = [];
  private scores: number[] = [];

  get size(): number {
    return this.states.length;
  }

  push(state: number, score: number) {
    this.states.push(state);
    this.scores.push(score);
    let i = this.states.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.scores[p] <= this.scores[i]) break;
      this.swap(i, p);
      i = p;
    }
  }

  pop(): number {
    const top = this.states[0];
    const lastState = this.states.pop()!;
    const lastScore = this.scores.pop()!;
    if (this.states.length > 0) {
      this.states[0] = lastState;
      this.scores[0] = lastScore;
      let i = 0;
      const n = this.states.length;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && this.scores[l] < this.scores[smallest]) smallest = l;
        if (r < n && this.scores[r] < this.scores[smallest]) smallest = r;
        if (smallest === i) break;
        this.swap(i, smallest);
        i = smallest;
      }
    }
    return top;
  }

  private swap(a: number, b: number) {
    const ts = this.states[a];
    this.states[a] = this.states[b];
    this.states[b] = ts;
    const tf = this.scores[a];
    this.scores[a] = this.scores[b];
    this.scores[b] = tf;
  }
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

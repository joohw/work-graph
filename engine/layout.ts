// Positions of nodes on one graph level: separation while a node is dragged, and the layered and grid layouts.
// Pure geometry. Positions are top-left corners in canvas units; the view turns its nodes into items and back.

export interface Point {
  x: number;
  y: number;
}

export interface LayoutItem extends Point {
  id: string;
  width: number;
  height: number;
}

export interface LayoutLink {
  source: string;
  target: string;
}

// The least space kept between two nodes that a drag keeps apart.
export const SEPARATION_GAP = 24;
const MAX_PASSES = 50;
const LAYER_GAP: Point = { x: 96, y: 40 };
const GRID_GAP: Point = { x: 40, y: 40 };
const BARYCENTER_PASSES = 4;

type Box = LayoutItem;

function originOf(items: LayoutItem[]): Point {
  return { x: Math.min(...items.map((i) => i.x)), y: Math.min(...items.map((i) => i.y)) };
}

// Moves `mover` along the axis of the smaller overlap until it clears `other` by `gap`. Returns false if they do not overlap.
function pushOut(mover: Box, other: Box, gap: number): boolean {
  const overlapX = Math.min(mover.x + mover.width, other.x + other.width) + gap - Math.max(mover.x, other.x);
  const overlapY = Math.min(mover.y + mover.height, other.y + other.height) + gap - Math.max(mover.y, other.y);
  if (overlapX <= 0 || overlapY <= 0) return false;
  if (overlapX <= overlapY) {
    const side = mover.x + mover.width / 2 >= other.x + other.width / 2 ? 1 : -1;
    mover.x += side * overlapX;
  } else {
    const side = mover.y + mover.height / 2 >= other.y + other.height / 2 ? 1 : -1;
    mover.y += side * overlapY;
  }
  return true;
}

// Keeps the fixed nodes (the ones a drag holds) apart from the rest. A node that overlaps a fixed node, or one that was
// pushed, is moved out of it, and the nodes it then hits are pushed in turn. Overlaps between nodes that nothing moved
// are left alone. Returns the nodes that moved, with their new positions.
export function separate(items: LayoutItem[], fixed: ReadonlySet<string>, gap = SEPARATION_GAP): Map<string, Point> {
  const boxes: Box[] = items.map((i) => ({ ...i }));
  const active = new Set(boxes.filter((b) => fixed.has(b.id)).map((b) => b.id));
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let moved = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const aFixed = fixed.has(a.id);
        const bFixed = fixed.has(b.id);
        if ((aFixed && bFixed) || (!active.has(a.id) && !active.has(b.id))) continue;
        const mover = aFixed ? b : bFixed ? a : active.has(a.id) ? b : a;
        const other = mover === a ? b : a;
        if (pushOut(mover, other, gap)) {
          active.add(mover.id);
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  const pushed = new Map<string, Point>();
  boxes.forEach((box, i) => {
    if (box.x !== items[i].x || box.y !== items[i].y) pushed.set(box.id, { x: Math.round(box.x), y: Math.round(box.y) });
  });
  return pushed;
}

// Wires that close a cycle. A depth-first walk from the top-left nodes finds them: a wire into a node still on the
// walk is one of them.
function backEdges(reading: LayoutItem[], edges: LayoutLink[]): Set<LayoutLink> {
  const out = new Map<string, LayoutLink[]>();
  for (const link of edges) out.set(link.source, [...(out.get(link.source) ?? []), link]);
  const state = new Map<string, 'open' | 'done'>();
  const back = new Set<LayoutLink>();
  const visit = (id: string) => {
    state.set(id, 'open');
    for (const link of out.get(id) ?? []) {
      const seen = state.get(link.target);
      if (seen === 'open') back.add(link);
      else if (seen === undefined) visit(link.target);
    }
    state.set(id, 'done');
  };
  for (const item of reading) if (!state.has(item.id)) visit(item.id);
  return back;
}

// Left to right by rank: a node's rank is the longest path from a node with no inputs, so every wire points to a
// later column. Within a column, nodes are ordered by their neighbours (barycentre sweeps) to cut crossings. Wires that
// close a cycle do not count for the ranks.
export function layeredLayout(items: LayoutItem[], links: LayoutLink[], gap: Point = LAYER_GAP): Map<string, Point> {
  if (items.length === 0) return new Map();
  const origin = originOf(items);
  const byId = new Map(items.map((i) => [i.id, i] as const));
  const reading = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const edges = links.filter((l) => byId.has(l.source) && byId.has(l.target) && l.source !== l.target);
  const back = backEdges(reading, edges);
  const forward = edges.filter((l) => !back.has(l));

  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const item of items) {
    preds.set(item.id, []);
    succs.set(item.id, []);
  }
  for (const link of forward) {
    succs.get(link.source)!.push(link.target);
    preds.get(link.target)!.push(link.source);
  }

  const rank = new Map<string, number>();
  const waiting = new Map(reading.map((i) => [i.id, preds.get(i.id)!.length] as const));
  const ready = reading.filter((i) => waiting.get(i.id) === 0).map((i) => i.id);
  for (let k = 0; k < ready.length; k++) {
    const id = ready[k];
    rank.set(id, Math.max(0, ...preds.get(id)!.map((p) => rank.get(p)! + 1)));
    for (const next of succs.get(id)!) {
      waiting.set(next, waiting.get(next)! - 1);
      if (waiting.get(next) === 0) ready.push(next);
    }
  }
  for (const item of reading) if (!rank.has(item.id)) rank.set(item.id, 0);

  const columns: string[][] = [];
  for (const item of reading) {
    const r = rank.get(item.id)!;
    (columns[r] ??= []).push(item.id);
  }

  const indexOf = new Map<string, number>();
  const reindex = (column: string[]) => column.forEach((id, k) => indexOf.set(id, k));
  columns.forEach(reindex);
  const order = (column: string[], neighbours: (id: string) => string[]) => {
    const keyed = column.map((id) => {
      const near = neighbours(id);
      const own = indexOf.get(id)!;
      const key = near.length === 0 ? own : near.reduce((sum, n) => sum + indexOf.get(n)!, 0) / near.length;
      return { id, key, own };
    });
    keyed.sort((a, b) => a.key - b.key || a.own - b.own);
    column.splice(0, column.length, ...keyed.map((k) => k.id));
    reindex(column);
  };
  for (let pass = 0; pass < BARYCENTER_PASSES; pass++) {
    for (let r = 1; r < columns.length; r++) {
      order(columns[r], (id) => preds.get(id)!.filter((p) => rank.get(p) === r - 1));
    }
    for (let r = columns.length - 2; r >= 0; r--) {
      order(columns[r], (id) => succs.get(id)!.filter((s) => rank.get(s) === r + 1));
    }
  }

  const positions = new Map<string, Point>();
  let x = origin.x;
  for (const column of columns) {
    const width = Math.max(...column.map((id) => byId.get(id)!.width));
    let y = origin.y;
    for (const id of column) {
      const item = byId.get(id)!;
      positions.set(id, { x: Math.round(x + (width - item.width) / 2), y: Math.round(y) });
      y += item.height + gap.y;
    }
    x += width + gap.x;
  }
  return positions;
}

// Equal cells in rows, read in the order the nodes are on the canvas now. Each node is centred in its cell.
export function gridLayout(items: LayoutItem[], gap: Point = GRID_GAP): Map<string, Point> {
  if (items.length === 0) return new Map();
  const origin = originOf(items);
  const reading = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const columns = Math.ceil(Math.sqrt(reading.length));
  const cellWidth = Math.max(...items.map((i) => i.width));
  const cellHeight = Math.max(...items.map((i) => i.height));
  const positions = new Map<string, Point>();
  reading.forEach((item, k) => {
    const row = Math.floor(k / columns);
    const column = k % columns;
    positions.set(item.id, {
      x: Math.round(origin.x + column * (cellWidth + gap.x) + (cellWidth - item.width) / 2),
      y: Math.round(origin.y + row * (cellHeight + gap.y) + (cellHeight - item.height) / 2),
    });
  });
  return positions;
}

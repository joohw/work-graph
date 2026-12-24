// Positions of nodes on one graph level: the layered layout.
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

const LAYER_GAP: Point = { x: 96, y: 40 };
const BARYCENTER_PASSES = 4;

function originOf(items: LayoutItem[]): Point {
  return { x: Math.min(...items.map((i) => i.x)), y: Math.min(...items.map((i) => i.y)) };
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

// Left to right by rank: standalone and orphan nodes (those with neither incoming nor outgoing wires) occupy the
// leftmost layer (column 0), while wired nodes follow by longest path from a wired node with no inputs, so every wire
// points to a later column. Within a column, nodes are ordered by their neighbours (barycentre sweeps) to cut crossings.
// Wires that close a cycle do not count for the ranks.
// When `fixed` items are provided (e.g., unselected nodes during a partial arrange), the placed group avoids overlapping them.
export function layeredLayout(
  items: LayoutItem[],
  links: LayoutLink[],
  gap: Point = LAYER_GAP,
  fixed: readonly LayoutItem[] = [],
): Map<string, Point> {
  if (items.length === 0) return new Map();
  const origin = originOf(items);
  const byId = new Map(items.map((i) => [i.id, i] as const));
  const reading = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const edges = links.filter((l) => byId.has(l.source) && byId.has(l.target) && l.source !== l.target);
  const connected = new Set<string>();
  for (const link of edges) {
    connected.add(link.source);
    connected.add(link.target);
  }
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

  const flowRank = new Map<string, number>();
  const waiting = new Map(reading.map((i) => [i.id, preds.get(i.id)!.length] as const));
  const ready = reading.filter((i) => connected.has(i.id) && waiting.get(i.id) === 0).map((i) => i.id);
  for (let k = 0; k < ready.length; k++) {
    const id = ready[k];
    flowRank.set(id, Math.max(0, ...preds.get(id)!.map((p) => flowRank.get(p)! + 1)));
    for (const next of succs.get(id)!) {
      waiting.set(next, waiting.get(next)! - 1);
      if (waiting.get(next) === 0) ready.push(next);
    }
  }
  for (const item of reading) {
    if (connected.has(item.id) && !flowRank.has(item.id)) flowRank.set(item.id, 0);
  }

  const shift = connected.size < items.length ? 1 : 0;
  const rank = new Map<string, number>();
  for (const item of reading) {
    rank.set(item.id, connected.has(item.id) ? flowRank.get(item.id)! + shift : 0);
  }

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
  return fixed.length > 0 ? avoidFixed(items, columns, byId, positions, fixed, gap) : positions;
}

function overlaps(ax: number, ay: number, aw: number, ah: number, b: LayoutItem, clear: Point): boolean {
  return (
    ax - clear.x < b.x + b.width &&
    b.x - clear.x < ax + aw &&
    ay - clear.y < b.y + b.height &&
    b.y - clear.y < ay + ah
  );
}

// Shifts the placed group away from fixed obstacles when possible, or pushes colliding items down within their columns.
function avoidFixed(
  items: LayoutItem[],
  columns: string[][],
  byId: Map<string, LayoutItem>,
  positions: Map<string, Point>,
  fixed: readonly LayoutItem[],
  gap: Point,
): Map<string, Point> {
  const clear: Point = { x: Math.min(gap.x, 40), y: gap.y };
  const placed = items.map((item) => ({ item, ...positions.get(item.id)! }));
  const hitsFixed = (dx: number, dy: number) =>
    placed.some((p) => fixed.some((f) => overlaps(p.x + dx, p.y + dy, p.item.width, p.item.height, f, clear)));

  if (!hitsFixed(0, 0)) return positions;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of placed) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.item.width);
    maxY = Math.max(maxY, p.y + p.item.height);
  }

  const dxs = new Set<number>([0]);
  const dys = new Set<number>([0]);
  for (const f of fixed) {
    dys.add(Math.round(f.y + f.height + clear.y - minY));
    dys.add(Math.round(f.y - clear.y - maxY));
    dxs.add(Math.round(f.x + f.width + clear.x - minX));
    dxs.add(Math.round(f.x - clear.x - maxX));
    for (const p of placed) {
      if (!overlaps(p.x, p.y, p.item.width, p.item.height, f, clear)) continue;
      dys.add(Math.round(f.y + f.height + clear.y - p.y));
      dys.add(Math.round(f.y - clear.y - p.item.height - p.y));
      dxs.add(Math.round(f.x + f.width + clear.x - p.x));
      dxs.add(Math.round(f.x - clear.x - p.item.width - p.x));
    }
  }

  const candidates: Point[] = [];
  for (const dx of dxs) {
    for (const dy of dys) {
      if (dx === 0 && dy === 0) continue;
      candidates.push({ x: dx, y: dy });
    }
  }
  candidates.sort((a, b) => Math.abs(a.x) + Math.abs(a.y) - (Math.abs(b.x) + Math.abs(b.y)));

  for (const shift of candidates) {
    if (!hitsFixed(shift.x, shift.y)) {
      const shifted = new Map<string, Point>();
      for (const p of placed) shifted.set(p.item.id, { x: p.x + shift.x, y: p.y + shift.y });
      return shifted;
    }
  }

  // Fallback when fixed items surround the group: push colliding items downward per column.
  const out = new Map(positions);
  for (const column of columns) {
    let cursor = -Infinity;
    for (const id of column) {
      const item = byId.get(id)!;
      const pos = out.get(id)!;
      let y = Math.max(pos.y, cursor);
      let bumped = true;
      while (bumped) {
        bumped = false;
        for (const f of fixed) {
          if (overlaps(pos.x, y, item.width, item.height, f, clear)) {
            y = Math.round(f.y + f.height + clear.y);
            bumped = true;
          }
        }
      }
      out.set(id, { x: pos.x, y });
      cursor = y + item.height + gap.y;
    }
  }
  return out;
}

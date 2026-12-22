import type { Edge, Node } from '@xyflow/react';
import { layeredLayout, type Point } from '../../engine/layout';
import { isNoteWire } from '../calc/calc';
import type { GraphDocument } from './store';

// Where each node sits on the canvas. It is a view of the graph, kept in its own file next to the graph file, so that
// moving or arranging nodes never changes the graph's content or its diff.
export const LAYOUT_FORMAT_NAME = 'work-graph-layout';
export const LAYOUT_FORMAT_VERSION = 1;

export interface LayoutDocument {
  format: typeof LAYOUT_FORMAT_NAME;
  version: number;
  // Keyed by node id, at every level of the graph. Ids are unique across the whole document.
  positions: Record<string, Point>;
}

// Cells for nodes that the layout does not place. They are generous, so nodes placed without measuring do not overlap.
const UNPLACED_CELL = { width: 320, height: 240 };

interface Level {
  nodes: Node[];
  edges: Edge[];
}

function innerLevel(node: Node): Level | undefined {
  const inner = (node.data as { graph?: Partial<Level> } | undefined)?.graph;
  return Array.isArray(inner?.nodes) && Array.isArray(inner?.edges) ? (inner as Level) : undefined;
}

// Positions of every node at every level, rounded and sorted by id, so the file diffs cleanly.
export function serializeLayout(doc: GraphDocument): LayoutDocument {
  const found = new Map<string, Point>();
  const walk = (nodes: Node[]) => {
    for (const node of nodes) {
      if (node.position) found.set(node.id, { x: Math.round(node.position.x), y: Math.round(node.position.y) });
      const inner = innerLevel(node);
      if (inner) walk(inner.nodes);
    }
  };
  walk(doc.nodes);
  const positions: Record<string, Point> = {};
  for (const id of [...found.keys()].sort()) positions[id] = found.get(id)!;
  return { format: LAYOUT_FORMAT_NAME, version: LAYOUT_FORMAT_VERSION, positions };
}

// Checks a parsed layout file. A missing file (null) is an empty layout.
export function readLayout(raw: unknown): Map<string, Point> {
  const out = new Map<string, Point>();
  if (raw === null || raw === undefined) return out;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('不是有效的布局文件');
  const file = raw as Partial<Record<keyof LayoutDocument, unknown>>;
  if (file.format !== LAYOUT_FORMAT_NAME) throw new Error('不是 work-graph 布局文件');
  if (file.version !== LAYOUT_FORMAT_VERSION) {
    throw new Error(`不支持的布局文件版本 ${String(file.version)}，当前支持的版本是 ${LAYOUT_FORMAT_VERSION}`);
  }
  const positions = file.positions;
  if (typeof positions !== 'object' || positions === null || Array.isArray(positions)) {
    throw new Error('布局文件缺少 positions');
  }
  for (const [id, value] of Object.entries(positions)) {
    const point = value as Partial<Point> | null;
    if (!point || typeof point.x !== 'number' || typeof point.y !== 'number' || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      throw new Error(`节点的位置无效：${id}`);
    }
    out.set(id, { x: point.x, y: point.y });
  }
  return out;
}

// Gives every node its position. A node the layout does not name keeps a position its file still carries (an older
// file), or else is laid out in layers to the right of the placed nodes of its level.
export function applyLayout(doc: GraphDocument, layout: Map<string, Point>): GraphDocument {
  return { ...doc, nodes: placeLevel(doc.nodes, doc.edges, layout) };
}

function placeLevel(nodes: Node[], edges: Edge[], layout: Map<string, Point>): Node[] {
  const known = new Map<string, Point>();
  const unplaced: Node[] = [];
  for (const node of nodes) {
    const point = layout.get(node.id) ?? (node.position as Point | undefined);
    if (point) known.set(node.id, point);
    else unplaced.push(node);
  }
  const xs = [...known.values()].map((p) => p.x);
  const ys = [...known.values()].map((p) => p.y);
  const right = xs.length > 0 ? Math.max(...xs) + UNPLACED_CELL.width : 0;
  const top = ys.length > 0 ? Math.min(...ys) : 0;
  const positions = new Map(known);
  const links = edges.filter((e) => !isNoteWire(nodes, e)).map((e) => ({ source: e.source, target: e.target }));
  const cells = layeredLayout(
    unplaced.map((node) => ({ id: node.id, x: 0, y: 0, ...UNPLACED_CELL })),
    links,
  );
  for (const [id, cell] of cells) positions.set(id, { x: right + cell.x, y: top + cell.y });

  return nodes.map((node) => {
    const at = positions.get(node.id)!;
    const placed = { ...node, position: { x: at.x, y: at.y } };
    const inner = innerLevel(node);
    if (!inner) return placed;
    return { ...placed, data: { ...node.data, graph: { ...inner, nodes: placeLevel(inner.nodes, inner.edges, layout) } } };
  });
}

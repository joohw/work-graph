import type { Edge, Node } from '@xyflow/react';
import { layeredLayout, type Point } from '../../engine/layout';
import type { GraphDocument } from './store';
import { translate } from '../i18n';
import { clampNodeHeight, MAX_NODE_HEIGHT, type HeightResizableNode } from './nodeHeight';

// Where each node sits on the canvas. It is a view of the graph, kept in its own file next to the graph file, so that
// moving or arranging nodes never changes the graph's content or its diff.
export const LAYOUT_FORMAT_NAME = 'work-graph-layout';
export const LAYOUT_FORMAT_VERSION = 1;

export interface LayoutDocument {
  format: typeof LAYOUT_FORMAT_NAME;
  version: number;
  // Keyed by node id, at every level of the graph. Ids are unique across the whole document.
  positions: Record<string, Point>;
  // Optional user-dragged minimum heights in px, keyed by node id. A missing entry keeps the kind/content height.
  heights?: Record<string, number>;
}

// The parsed layout used by applyLayout. Both maps are keyed by node id across every level.
export interface LayoutState {
  positions: Map<string, Point>;
  heights: Map<string, number>;
}

export function emptyLayout(): LayoutState {
  return { positions: new Map(), heights: new Map() };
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
  const heights = new Map<string, number>();
  const walk = (nodes: Node[]) => {
    for (const node of nodes) {
      if (node.position) found.set(node.id, { x: Math.round(node.position.x), y: Math.round(node.position.y) });
      const height = (node as Node & HeightResizableNode).heightOverride;
      if (typeof height === 'number' && Number.isFinite(height)) heights.set(node.id, clampNodeHeight(height));
      const inner = innerLevel(node);
      if (inner) walk(inner.nodes);
    }
  };
  walk(doc.nodes);
  const positions: Record<string, Point> = {};
  for (const id of [...found.keys()].sort()) positions[id] = found.get(id)!;
  const result: LayoutDocument = { format: LAYOUT_FORMAT_NAME, version: LAYOUT_FORMAT_VERSION, positions };
  if (heights.size > 0) {
    const sorted: Record<string, number> = {};
    for (const id of [...heights.keys()].sort()) sorted[id] = heights.get(id)!;
    result.heights = sorted;
  }
  return result;
}

// Checks a parsed layout file. A missing file (null) is an empty layout.
export function readLayout(raw: unknown): LayoutState {
  const positions = new Map<string, Point>();
  const heights = new Map<string, number>();
  if (raw === null || raw === undefined) return { positions, heights };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(translate('error.layoutInvalid'));
  const file = raw as Partial<Record<keyof LayoutDocument, unknown>>;
  if (file.format !== LAYOUT_FORMAT_NAME) throw new Error(translate('error.layoutNotWorkGraph'));
  if (file.version !== LAYOUT_FORMAT_VERSION) {
    throw new Error(
      translate('error.layoutUnsupportedVersion', {
        version: String(file.version),
        supported: LAYOUT_FORMAT_VERSION,
      }),
    );
  }
  const rawPositions = file.positions;
  if (typeof rawPositions !== 'object' || rawPositions === null || Array.isArray(rawPositions)) {
    throw new Error(translate('error.layoutMissingPositions'));
  }
  for (const [id, value] of Object.entries(rawPositions)) {
    const point = value as Partial<Point> | null;
    if (!point || typeof point.x !== 'number' || typeof point.y !== 'number' || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      throw new Error(translate('error.layoutInvalidPosition', { id }));
    }
    positions.set(id, { x: point.x, y: point.y });
  }
  if (file.heights !== undefined) {
    if (typeof file.heights !== 'object' || file.heights === null || Array.isArray(file.heights)) {
      throw new Error(translate('error.layoutInvalidHeight', { id: '' }));
    }
    for (const [id, value] of Object.entries(file.heights)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_NODE_HEIGHT) {
        throw new Error(translate('error.layoutInvalidHeight', { id }));
      }
      heights.set(id, Math.round(value));
    }
  }
  return { positions, heights };
}

// Gives every node its position. A node the layout does not name keeps a position its file still carries (an older
// file), or else is laid out in layers to the right of the placed nodes of its level.
export function applyLayout(doc: GraphDocument, layout: LayoutState): GraphDocument {
  return { ...doc, nodes: placeLevel(doc.nodes, doc.edges, layout) };
}

function placeLevel(nodes: Node[], edges: Edge[], layout: LayoutState): Node[] {
  const known = new Map<string, Point>();
  const unplaced: Node[] = [];
  for (const node of nodes) {
    const point = layout.positions.get(node.id) ?? (node.position as Point | undefined);
    if (point) known.set(node.id, point);
    else unplaced.push(node);
  }
  const xs = [...known.values()].map((p) => p.x);
  const ys = [...known.values()].map((p) => p.y);
  const right = xs.length > 0 ? Math.max(...xs) + UNPLACED_CELL.width : 0;
  const top = ys.length > 0 ? Math.min(...ys) : 0;
  const positions = new Map(known);
  const links = edges.map((e) => ({ source: e.source, target: e.target }));
  const cells = layeredLayout(
    unplaced.map((node) => ({ id: node.id, x: 0, y: 0, ...UNPLACED_CELL })),
    links,
  );
  for (const [id, cell] of cells) positions.set(id, { x: right + cell.x, y: top + cell.y });

  return nodes.map((node) => {
    const at = positions.get(node.id)!;
    const placed: Node = { ...node, position: { x: at.x, y: at.y } };
    const height = layout.heights.get(node.id);
    if (height !== undefined) (placed as Node & HeightResizableNode).heightOverride = height;
    const inner = innerLevel(node);
    if (!inner) return placed;
    return { ...placed, data: { ...node.data, graph: { ...inner, nodes: placeLevel(inner.nodes, inner.edges, layout) } } };
  });
}

import type { Edge, Node } from '@xyflow/react';
import { layeredLayout, separate, type LayoutItem, type Point } from '../../engine/layout';
import { isNoteWire } from '../calc/calc';

// A node's size on the canvas is measured once React Flow has drawn it; until then these stand in.
const FALLBACK_WIDTH = 260; // Matches --node-width in src/theme.css.
const FALLBACK_HEIGHT = 80;

function itemOf(node: Node): LayoutItem {
  return {
    id: node.id,
    x: node.position.x,
    y: node.position.y,
    width: node.measured?.width ?? node.width ?? FALLBACK_WIDTH,
    height: node.measured?.height ?? node.height ?? FALLBACK_HEIGHT,
  };
}

function withPositions(nodes: Node[], positions: Map<string, Point>): Node[] {
  return nodes.map((n) => {
    const p = positions.get(n.id);
    return p ? { ...n, position: { x: p.x, y: p.y } } : n;
  });
}

// Pushes the nodes that a drag landed on out of the way of the moved ones. Nodes that overlap nothing that moved stay put.
export function keepApart(nodes: Node[], moved: ReadonlySet<string>): Node[] {
  const pushed = separate(nodes.map(itemOf), moved);
  return pushed.size === 0 ? nodes : withPositions(nodes, pushed);
}

// Lays out the given nodes in layers from left to right by their data wires. Dashed note links do not count, and
// standalone or orphan nodes sit in their own leftmost column.
export function arrange(nodes: Node[], edges: Edge[]): Node[] {
  const items = nodes.map(itemOf);
  const links = edges.filter((e) => !isNoteWire(nodes, e)).map((e) => ({ source: e.source, target: e.target }));
  return withPositions(nodes, layeredLayout(items, links));
}

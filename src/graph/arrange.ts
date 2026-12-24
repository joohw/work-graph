import type { Edge, Node } from '@xyflow/react';
import { layeredLayout, type LayoutItem, type Point } from '../../engine/layout';

// A node's size on the canvas is measured once React Flow has drawn it; until then these stand in.
export const FALLBACK_WIDTH = 260; // Matches --node-width in src/theme.css.
export const FALLBACK_HEIGHT = 80;

export function nodeBox(node: Node): LayoutItem {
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

// Lays out the given nodes in layers from left to right by their data wires; standalone or orphan nodes sit in
// their own leftmost column. When `fixed` nodes are passed (the unselected nodes), arranged positions avoid overlapping them.
export function arrange(nodes: Node[], edges: Edge[], fixed: readonly Node[] = []): Node[] {
  const items = nodes.map(nodeBox);
  const links = edges.map((e) => ({ source: e.source, target: e.target }));
  return withPositions(nodes, layeredLayout(items, links, undefined, fixed.map(nodeBox)));
}

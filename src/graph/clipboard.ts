import type { Edge, Node, XYPosition } from '@xyflow/react';

// Nodes and edges copied from the canvas. It lives in memory for the current window only.
export interface Clipboard {
  nodes: Node[];
  edges: Edge[];
}

const PASTE_OFFSET = 40;

function uid(): string {
  return crypto.randomUUID().slice(0, 8);
}

// Runtime state is not copied: selection and measured sizes come back when the node is shown again.
function cloneNode(node: Node): Node {
  const { selected: _selected, dragging: _dragging, measured: _measured, ...rest } = structuredClone(node);
  return rest;
}

// Copies the given nodes and the edges between them. A cluster is copied with the graph inside it.
export function copyNodes(nodes: Node[], edges: Edge[]): Clipboard | null {
  if (nodes.length === 0) return null;
  const ids = new Set(nodes.map((n) => n.id));
  return {
    nodes: nodes.map(cloneNode),
    edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)).map((e) => structuredClone(e)),
  };
}

// Builds new nodes and edges with fresh ids. The copy's top-left corner goes to the anchor, or is offset
// from the original when there is no anchor. The pasted nodes are selected so they can be moved at once.
export function pasteClipboard(clip: Clipboard, anchor?: XYPosition): Clipboard {
  const minX = Math.min(...clip.nodes.map((n) => n.position.x));
  const minY = Math.min(...clip.nodes.map((n) => n.position.y));
  const dx = anchor ? anchor.x - minX : PASTE_OFFSET;
  const dy = anchor ? anchor.y - minY : PASTE_OFFSET;
  const ids = new Map(clip.nodes.map((n) => [n.id, `${n.type ?? 'node'}-${uid()}`] as const));
  return {
    nodes: clip.nodes.map((n) => ({
      ...structuredClone(n),
      id: ids.get(n.id)!,
      position: { x: n.position.x + dx, y: n.position.y + dy },
      selected: true,
    })),
    edges: clip.edges.map((e) => ({
      ...structuredClone(e),
      id: `e-${uid()}`,
      source: ids.get(e.source)!,
      target: ids.get(e.target)!,
    })),
  };
}

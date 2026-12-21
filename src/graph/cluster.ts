import type { Edge, Node } from '@xyflow/react';
import type { GraphDocument } from './store';

const PADDING = 24;
const HEADER = 32;
const ROW = 28;
const MIN_HEIGHT = 60;
const FALLBACK = { width: 150, height: 40 };

// A cluster port exposes one boundary connection of an inner node as a handle on the cluster.
export interface ClusterPort {
  id: string;
  direction: 'in' | 'out';
  innerNodeId: string;
  innerHandle: string | null;
}

export interface ClusterData {
  label: string;
  ports: ClusterPort[];
}

function sizeOf(node: Node) {
  return {
    width: node.measured?.width ?? node.width ?? FALLBACK.width,
    height: node.measured?.height ?? node.height ?? FALLBACK.height,
  };
}

// Bind the given top-level nodes into a cluster.
// Edges that cross the boundary are rewired to new cluster ports; edges between members stay as they are.
export function createCluster(doc: GraphDocument, ids: string[], clusterId: string, label: string): GraphDocument {
  const members = doc.nodes.filter((n) => ids.includes(n.id) && !n.parentId && n.type !== 'cluster');
  if (members.length < 2) return doc;
  const memberIds = new Set(members.map((n) => n.id));

  const ports: ClusterPort[] = [];
  const portFor = (direction: 'in' | 'out', innerNodeId: string, innerHandle: string | null) => {
    let port = ports.find(
      (p) => p.direction === direction && p.innerNodeId === innerNodeId && p.innerHandle === innerHandle,
    );
    if (!port) {
      port = { id: `${clusterId}:${direction}${ports.length}`, direction, innerNodeId, innerHandle };
      ports.push(port);
    }
    return port.id;
  };

  const edges: Edge[] = doc.edges.map((e) => {
    const srcInside = memberIds.has(e.source);
    const tgtInside = memberIds.has(e.target);
    if (srcInside === tgtInside) return e;
    if (srcInside) {
      return { ...e, source: clusterId, sourceHandle: portFor('out', e.source, e.sourceHandle ?? null) };
    }
    return { ...e, target: clusterId, targetHandle: portFor('in', e.target, e.targetHandle ?? null) };
  });

  const minX = Math.min(...members.map((n) => n.position.x));
  const minY = Math.min(...members.map((n) => n.position.y));
  const maxX = Math.max(...members.map((n) => n.position.x + sizeOf(n).width));
  const maxY = Math.max(...members.map((n) => n.position.y + sizeOf(n).height));

  const origin = { x: minX - PADDING, y: minY - PADDING - HEADER };
  const sideCount = Math.max(ports.filter((p) => p.direction === 'in').length, ports.filter((p) => p.direction === 'out').length);
  const height = Math.max(maxY - minY + PADDING * 2 + HEADER, MIN_HEIGHT, (sideCount + 1) * ROW);

  const clusterNode: Node = {
    id: clusterId,
    type: 'cluster',
    position: origin,
    style: { width: maxX - minX + PADDING * 2, height },
    data: { label, ports } satisfies ClusterData,
    selected: true,
  };

  const nodes: Node[] = doc.nodes.map((n): Node => {
    if (!memberIds.has(n.id)) return { ...n, selected: false };
    return {
      ...n,
      parentId: clusterId,
      extent: 'parent' as const,
      position: { x: n.position.x - origin.x, y: n.position.y - origin.y },
      selected: false,
    };
  });

  return { nodes: [clusterNode, ...nodes], edges };
}

// Dissolve a cluster: restore boundary edges to their inner nodes and move members back to top level.
export function dissolveCluster(doc: GraphDocument, clusterId: string): GraphDocument {
  const cluster = doc.nodes.find((n) => n.id === clusterId);
  if (!cluster) return doc;

  const ports = new Map(((cluster.data as Partial<ClusterData>).ports ?? []).map((p) => [p.id, p]));

  const edges = doc.edges.map((e): Edge => {
    let next = e;
    const target = e.targetHandle ? ports.get(e.targetHandle) : undefined;
    if (e.target === clusterId && target) {
      next = { ...next, target: target.innerNodeId, targetHandle: target.innerHandle };
    }
    const source = e.sourceHandle ? ports.get(e.sourceHandle) : undefined;
    if (e.source === clusterId && source) {
      next = { ...next, source: source.innerNodeId, sourceHandle: source.innerHandle };
    }
    return next;
  });

  const nodes = doc.nodes
    .filter((n) => n.id !== clusterId)
    .map((n): Node => {
      if (n.parentId !== clusterId) return n;
      const { parentId: _parentId, extent: _extent, ...rest } = n;
      return {
        ...rest,
        position: { x: n.position.x + cluster.position.x, y: n.position.y + cluster.position.y },
      };
    });

  return { nodes, edges };
}

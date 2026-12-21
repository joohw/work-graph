import type { Edge, Node } from '@xyflow/react';
import type { GraphDocument } from './store';

// A port exposes one boundary connection of an inner node as a handle on the cluster.
export interface ClusterPort {
  id: string;
  direction: 'in' | 'out';
  innerNodeId: string;
  innerHandle: string | null;
}

export interface ClusterData {
  label: string;
  members: string[];
  ports: ClusterPort[];
}

const MIN_HEIGHT = 40;
const PORT_ROW = 20;

// The cluster is drawn as one compact node; its height grows with the number of ports on the busier side.
export function clusterHeight(ports: ClusterPort[]): number {
  const inputs = ports.filter((p) => p.direction === 'in').length;
  const outputs = ports.filter((p) => p.direction === 'out').length;
  return Math.max(MIN_HEIGHT, Math.max(inputs, outputs) * PORT_ROW + 12);
}

// Bind the given nodes into one cluster node.
// Members stay in the document but are hidden. Edges crossing the boundary are rewired to cluster ports;
// edges between members keep their endpoints and are hidden with them.
export function createCluster(doc: GraphDocument, ids: string[], clusterId: string, label: string): GraphDocument {
  const members = doc.nodes.filter((n) => ids.includes(n.id) && !n.hidden && n.type !== 'cluster');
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

  const x = members.reduce((sum, n) => sum + n.position.x, 0) / members.length;
  const y = members.reduce((sum, n) => sum + n.position.y, 0) / members.length;

  const clusterNode: Node = {
    id: clusterId,
    type: 'cluster',
    position: { x, y },
    data: { label, members: members.map((n) => n.id), ports } satisfies ClusterData,
    selected: true,
  };

  const nodes: Node[] = doc.nodes.map((n): Node =>
    memberIds.has(n.id) ? { ...n, hidden: true, selected: false } : { ...n, selected: false },
  );

  return { nodes: [...nodes, clusterNode], edges };
}

// Dissolve a cluster: restore boundary edges to their inner nodes and show the members again.
export function dissolveCluster(doc: GraphDocument, clusterId: string): GraphDocument {
  const cluster = doc.nodes.find((n) => n.id === clusterId);
  if (!cluster) return doc;

  const { members = [], ports = [] } = cluster.data as Partial<ClusterData>;
  const portMap = new Map(ports.map((p) => [p.id, p]));
  const memberIds = new Set(members);

  const edges = doc.edges.map((e): Edge => {
    let next = e;
    const target = e.target === clusterId && e.targetHandle ? portMap.get(e.targetHandle) : undefined;
    if (target) next = { ...next, target: target.innerNodeId, targetHandle: target.innerHandle };
    const source = e.source === clusterId && e.sourceHandle ? portMap.get(e.sourceHandle) : undefined;
    if (source) next = { ...next, source: source.innerNodeId, sourceHandle: source.innerHandle };
    return next;
  });

  const nodes = doc.nodes
    .filter((n) => n.id !== clusterId)
    .map((n): Node => {
      if (!memberIds.has(n.id)) return n;
      const { hidden: _hidden, ...visible } = n;
      return visible;
    });

  return { nodes, edges };
}

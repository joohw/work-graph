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

export const BOUNDARY_IN = 'boundaryIn';
export const BOUNDARY_OUT = 'boundaryOut';

const NODE_WIDTH = 150;
const BOUNDARY_GAP = 260;

export function boundaryHeight(count: number): number {
  return Math.max(MIN_HEIGHT, count * PORT_ROW + 12);
}

// Inside view of a cluster: the members plus one entry node on the left and one exit node on the right.
// Every boundary connection becomes an edge to/from the entry/exit node, one handle per cluster port.
export function boundaryView(doc: GraphDocument, clusterId: string): { nodes: Node[]; edges: Edge[] } {
  const cluster = doc.nodes.find((n) => n.id === clusterId);
  if (!cluster) return { nodes: [], edges: [] };

  const { members = [], ports = [] } = cluster.data as Partial<ClusterData>;
  const memberSet = new Set(members);
  const inner: Node[] = doc.nodes
    .filter((n) => memberSet.has(n.id))
    .map(({ hidden: _hidden, selected: _selected, ...rest }) => rest as Node);

  const minX = Math.min(...inner.map((n) => n.position.x));
  const maxX = Math.max(...inner.map((n) => n.position.x)) + NODE_WIDTH;
  const minY = Math.min(...inner.map((n) => n.position.y));
  const maxY = Math.max(...inner.map((n) => n.position.y)) + MIN_HEIGHT;
  const centerY = (minY + maxY) / 2;

  const inPorts = ports.filter((p) => p.direction === 'in');
  const outPorts = ports.filter((p) => p.direction === 'out');
  const inId = `${clusterId}:entry`;
  const outId = `${clusterId}:exit`;

  const inHeight = boundaryHeight(inPorts.length);
  const outHeight = boundaryHeight(outPorts.length);

  const entry: Node = {
    id: inId,
    type: BOUNDARY_IN,
    position: { x: minX - BOUNDARY_GAP, y: centerY - inHeight / 2 },
    data: { ports: inPorts },
    selectable: false,
    draggable: false,
  };
  const exit: Node = {
    id: outId,
    type: BOUNDARY_OUT,
    position: { x: maxX + BOUNDARY_GAP - NODE_WIDTH, y: centerY - outHeight / 2 },
    data: { ports: outPorts },
    selectable: false,
    draggable: false,
  };

  const boundaryEdges: Edge[] = [
    ...inPorts.map((p): Edge => ({
      id: `in-${p.id}`,
      source: inId,
      sourceHandle: p.id,
      target: p.innerNodeId,
      targetHandle: p.innerHandle ?? undefined,
      animated: true,
    })),
    ...outPorts.map((p): Edge => ({
      id: `out-${p.id}`,
      source: p.innerNodeId,
      sourceHandle: p.innerHandle ?? undefined,
      target: outId,
      targetHandle: p.id,
      animated: true,
    })),
  ];

  const innerEdges = doc.edges.filter((e) => memberSet.has(e.source) && memberSet.has(e.target));

  return { nodes: [entry, ...inner, exit], edges: [...boundaryEdges, ...innerEdges] };
}

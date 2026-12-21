import type { Edge, Node } from '@xyflow/react';
import type { GraphDocument } from './store';

// A port is one handle on the cluster node (outer view). Ports are derived from the inside structure:
// heads become input ports, terminals become output ports.
export interface ClusterPort {
  id: string;
  direction: 'in' | 'out';
  innerNodeId: string;
}

export interface ClusterData {
  label: string;
  members: string[];
  ports: ClusterPort[];
}

// Original inner endpoint of a boundary edge, kept so dissolving the cluster can restore it.
export interface BoundaryEdgeData {
  innerNodeId: string;
  innerHandle: string | null;
}

export const BOUNDARY_IN = 'boundaryIn';
export const BOUNDARY_OUT = 'boundaryOut';

export interface BoundaryData {
  // One handle per inner node: heads for the entry, terminals for the exit.
  nodeIds: string[];
}

const MIN_HEIGHT = 40;
const PORT_ROW = 20;
const NODE_WIDTH = 150;
const BOUNDARY_GAP = 260;

export const inPortId = (nodeId: string) => `in:${nodeId}`;
export const outPortId = (nodeId: string) => `out:${nodeId}`;

// The cluster is drawn as one compact node; its height grows with the number of ports on the busier side.
export function clusterHeight(ports: ClusterPort[]): number {
  const inputs = ports.filter((p) => p.direction === 'in').length;
  const outputs = ports.filter((p) => p.direction === 'out').length;
  return Math.max(MIN_HEIGHT, Math.max(inputs, outputs) * PORT_ROW + 12);
}

export function boundaryHeight(count: number): number {
  return Math.max(MIN_HEIGHT, count * PORT_ROW + 12);
}

// Heads have no incoming edge from another member; terminals have no outgoing edge to another member.
export function headsAndTerminals(members: Node[], edges: Edge[]): { heads: string[]; terminals: string[] } {
  const ids = new Set(members.map((n) => n.id));
  const hasIn = new Set<string>();
  const hasOut = new Set<string>();
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target) || e.source === e.target) continue;
    hasOut.add(e.source);
    hasIn.add(e.target);
  }
  return {
    heads: members.filter((n) => !hasIn.has(n.id)).map((n) => n.id),
    terminals: members.filter((n) => !hasOut.has(n.id)).map((n) => n.id),
  };
}

// Bind the given nodes into one cluster node.
// Members stay in the document but are hidden. The cluster exposes one input port per head and one output
// port per terminal. Boundary edges are rewired to those ports; the original inner endpoint is kept on the edge.
export function createCluster(doc: GraphDocument, ids: string[], clusterId: string, label: string): GraphDocument {
  const members = doc.nodes.filter((n) => ids.includes(n.id) && !n.hidden && n.type !== 'cluster');
  if (members.length < 2) return doc;
  const memberIds = new Set(members.map((n) => n.id));

  const internalEdges = doc.edges.filter((e) => memberIds.has(e.source) && memberIds.has(e.target));
  const { heads, terminals } = headsAndTerminals(members, internalEdges);

  const ports: ClusterPort[] = [
    ...heads.map((id): ClusterPort => ({ id: inPortId(id), direction: 'in', innerNodeId: id })),
    ...terminals.map((id): ClusterPort => ({ id: outPortId(id), direction: 'out', innerNodeId: id })),
  ];
  const ensurePort = (direction: 'in' | 'out', innerNodeId: string) => {
    const id = direction === 'in' ? inPortId(innerNodeId) : outPortId(innerNodeId);
    if (!ports.some((p) => p.id === id)) ports.push({ id, direction, innerNodeId });
    return id;
  };

  const edges: Edge[] = doc.edges.map((e) => {
    const srcInside = memberIds.has(e.source);
    const tgtInside = memberIds.has(e.target);
    if (srcInside === tgtInside) return e;
    if (srcInside) {
      const data: BoundaryEdgeData = { innerNodeId: e.source, innerHandle: e.sourceHandle ?? null };
      return { ...e, source: clusterId, sourceHandle: ensurePort('out', e.source), data: { ...e.data, boundary: data } };
    }
    const data: BoundaryEdgeData = { innerNodeId: e.target, innerHandle: e.targetHandle ?? null };
    return { ...e, target: clusterId, targetHandle: ensurePort('in', e.target), data: { ...e.data, boundary: data } };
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

// Dissolve a cluster: restore boundary edges to their original inner endpoints and show the members again.
export function dissolveCluster(doc: GraphDocument, clusterId: string): GraphDocument {
  const cluster = doc.nodes.find((n) => n.id === clusterId);
  if (!cluster) return doc;

  const { members = [] } = cluster.data as Partial<ClusterData>;
  const memberIds = new Set(members);

  const edges = doc.edges.map((e): Edge => {
    const boundary = (e.data as { boundary?: BoundaryEdgeData } | undefined)?.boundary;
    if (!boundary) return e;
    const { boundary: _boundary, ...restData } = e.data as Record<string, unknown>;
    const next: Edge = { ...e, data: restData };
    if (e.target === clusterId) {
      next.target = boundary.innerNodeId;
      next.targetHandle = boundary.innerHandle ?? undefined;
    }
    if (e.source === clusterId) {
      next.source = boundary.innerNodeId;
      next.sourceHandle = boundary.innerHandle ?? undefined;
    }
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

// Inside view of a cluster: members plus a default entry node (left) and exit node (right).
// The entry connects to every head node and the exit receives from every terminal node.
export function boundaryView(doc: GraphDocument, clusterId: string): { nodes: Node[]; edges: Edge[] } {
  const cluster = doc.nodes.find((n) => n.id === clusterId);
  if (!cluster) return { nodes: [], edges: [] };

  const { members = [] } = cluster.data as Partial<ClusterData>;
  const memberSet = new Set(members);
  const innerEdges = doc.edges.filter((e) => memberSet.has(e.source) && memberSet.has(e.target));

  const inner: Node[] = doc.nodes
    .filter((n) => memberSet.has(n.id))
    .map(({ hidden: _hidden, selected: _selected, ...rest }) => ({ ...rest, type: rest.type ?? 'default' }) as Node);
  if (inner.length === 0) return { nodes: [], edges: [] };

  const { heads, terminals } = headsAndTerminals(inner, innerEdges);

  const minX = Math.min(...inner.map((n) => n.position.x));
  const maxX = Math.max(...inner.map((n) => n.position.x)) + NODE_WIDTH;
  const minY = Math.min(...inner.map((n) => n.position.y));
  const maxY = Math.max(...inner.map((n) => n.position.y)) + MIN_HEIGHT;
  const centerY = (minY + maxY) / 2;

  const inId = `${clusterId}:entry`;
  const outId = `${clusterId}:exit`;
  const inHeight = boundaryHeight(heads.length);
  const outHeight = boundaryHeight(terminals.length);

  const entry: Node = {
    id: inId,
    type: BOUNDARY_IN,
    position: { x: minX - BOUNDARY_GAP, y: centerY - inHeight / 2 },
    data: { nodeIds: heads } satisfies BoundaryData,
    selectable: false,
    draggable: false,
  };
  const exit: Node = {
    id: outId,
    type: BOUNDARY_OUT,
    position: { x: maxX + BOUNDARY_GAP - NODE_WIDTH, y: centerY - outHeight / 2 },
    data: { nodeIds: terminals } satisfies BoundaryData,
    selectable: false,
    draggable: false,
  };

  const entryEdges: Edge[] = heads.map((id) => ({
    id: `entry-${id}`,
    source: inId,
    sourceHandle: `in:${id}`,
    target: id,
    animated: true,
  }));
  const exitEdges: Edge[] = terminals.map((id) => ({
    id: `exit-${id}`,
    source: id,
    target: outId,
    targetHandle: `out:${id}`,
    animated: true,
  }));

  return { nodes: [entry, ...inner, exit], edges: [...entryEdges, ...innerEdges, ...exitEdges] };
}

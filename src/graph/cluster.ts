import type { Edge, Node } from '@xyflow/react';
import type { GraphDocument } from './store';
import { BOUNDARY_IN, BOUNDARY_OUT } from './boundary';

export { BOUNDARY_IN, BOUNDARY_OUT };

// One handle on the cluster node per boundary edge. The inner endpoint is where the edge lands inside.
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

// Original endpoint of a boundary edge, kept on the edge so dissolving the cluster can restore it.
export interface BoundaryEdgeData {
  side: 'source' | 'target';
  originalNodeId: string;
  originalHandle: string | null;
}

// Generated entry/exit inside a cluster, listing the ports that land on it.
export interface BoundaryData {
  ports: ClusterPort[];
}

const MIN_HEIGHT = 40;
const PORT_ROW = 20;
const NODE_WIDTH = 150;
const BOUNDARY_GAP = 260;

export function isPlaceholder(node: Node): boolean {
  return node.type === BOUNDARY_IN || node.type === BOUNDARY_OUT;
}

// The cluster is drawn as one compact node; its height grows with the number of ports on the busier side.
export function clusterHeight(ports: ClusterPort[]): number {
  const inputs = ports.filter((p) => p.direction === 'in').length;
  const outputs = ports.filter((p) => p.direction === 'out').length;
  return Math.max(MIN_HEIGHT, Math.max(inputs, outputs) * PORT_ROW + 12);
}

export function boundaryHeight(count: number): number {
  return Math.max(MIN_HEIGHT, count * PORT_ROW + 12);
}

// Bind the selected nodes into one cluster.
// - Every edge crossing the selection boundary becomes one port (one handle per edge).
// - Placeholder nodes (入口/出口) in the selection are hidden with the rest; they only exist inside the cluster.
// - Edges inside the selection keep their endpoints and are hidden with their members.
export function createCluster(doc: GraphDocument, ids: string[], clusterId: string, label: string): GraphDocument {
  const selected = doc.nodes.filter((n) => ids.includes(n.id) && !n.hidden && n.type !== 'cluster');
  if (selected.length < 2) return doc;
  const memberIds = new Set(selected.map((n) => n.id));

  const ports: ClusterPort[] = [];
  const edges = doc.edges.map((e): Edge => {
    const srcIn = memberIds.has(e.source);
    const tgtIn = memberIds.has(e.target);
    if (srcIn === tgtIn) return e;

    if (!srcIn) {
      const id = `in:${e.id}`;
      ports.push({ id, direction: 'in', innerNodeId: e.target, innerHandle: e.targetHandle ?? null });
      const boundary: BoundaryEdgeData = { side: 'target', originalNodeId: e.target, originalHandle: e.targetHandle ?? null };
      return { ...e, target: clusterId, targetHandle: id, data: { ...(e.data ?? {}), boundary } };
    }

    const id = `out:${e.id}`;
    ports.push({ id, direction: 'out', innerNodeId: e.source, innerHandle: e.sourceHandle ?? null });
    const boundary: BoundaryEdgeData = { side: 'source', originalNodeId: e.source, originalHandle: e.sourceHandle ?? null };
    return { ...e, source: clusterId, sourceHandle: id, data: { ...(e.data ?? {}), boundary } };
  });

  // Position the cluster at the centre of its real (non-placeholder) members when there are any.
  const anchors = selected.filter((n) => !isPlaceholder(n));
  const basis = anchors.length > 0 ? anchors : selected;
  const x = basis.reduce((sum, n) => sum + n.position.x, 0) / basis.length;
  const y = basis.reduce((sum, n) => sum + n.position.y, 0) / basis.length;

  const clusterNode: Node = {
    id: clusterId,
    type: 'cluster',
    position: { x, y },
    data: { label, members: selected.map((n) => n.id), ports } satisfies ClusterData,
    selected: true,
  };

  const nodes: Node[] = doc.nodes.map((n): Node =>
    memberIds.has(n.id) ? { ...n, hidden: true, selected: false } : { ...n, selected: false },
  );

  return { ...doc, nodes: [...nodes, clusterNode], edges };
}

// Dissolve a cluster: restore every boundary edge to its original endpoint and show the members again.
// Placeholders come back onto the canvas as ordinary nodes.
export function dissolveCluster(doc: GraphDocument, clusterId: string): GraphDocument {
  const cluster = doc.nodes.find((n) => n.id === clusterId);
  if (!cluster) return doc;

  const { members = [] } = cluster.data as Partial<ClusterData>;
  const memberIds = new Set(members);

  const edges = doc.edges.map((e): Edge => {
    const data = e.data as Record<string, unknown> | undefined;
    const boundary = data?.boundary as BoundaryEdgeData | undefined;
    if (!data || !boundary) return e;

    const { boundary: _boundary, ...restData } = data;
    const next: Edge = { ...e, data: restData };
    if (boundary.side === 'target') {
      next.target = boundary.originalNodeId;
      next.targetHandle = boundary.originalHandle ?? undefined;
    } else {
      next.source = boundary.originalNodeId;
      next.sourceHandle = boundary.originalHandle ?? undefined;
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

  return { ...doc, nodes, edges };
}

// Inside view of a cluster.
// Members are shown as they are, including any placeholders. Where a boundary edge lands on a real member,
// a generated 入口 (left) or 出口 (right) node is added, with one handle per such edge.
export function boundaryView(doc: GraphDocument, clusterId: string): { nodes: Node[]; edges: Edge[] } {
  const cluster = doc.nodes.find((n) => n.id === clusterId);
  if (!cluster) return { nodes: [], edges: [] };

  const { members = [], ports = [] } = cluster.data as Partial<ClusterData>;
  const memberSet = new Set(members);

  const inner: Node[] = doc.nodes
    .filter((n) => memberSet.has(n.id))
    .map(({ hidden: _hidden, selected: _selected, ...rest }) => ({ ...rest, type: rest.type ?? 'default' }) as Node);
  if (inner.length === 0) return { nodes: [], edges: [] };

  const innerEdges: Edge[] = doc.edges
    .filter((e) => memberSet.has(e.source) && memberSet.has(e.target))
    .map((e) => ({ ...e, hidden: undefined }));

  // A placeholder is itself the entry or exit, so ports landing on it need no generated node.
  const isPlaceholderId = (id: string) => {
    const node = inner.find((n) => n.id === id);
    return node ? isPlaceholder(node) : false;
  };
  const inPorts = ports.filter((p) => p.direction === 'in' && !isPlaceholderId(p.innerNodeId));
  const outPorts = ports.filter((p) => p.direction === 'out' && !isPlaceholderId(p.innerNodeId));

  const minX = Math.min(...inner.map((n) => n.position.x));
  const maxX = Math.max(...inner.map((n) => n.position.x)) + NODE_WIDTH;
  const minY = Math.min(...inner.map((n) => n.position.y));
  const maxY = Math.max(...inner.map((n) => n.position.y)) + MIN_HEIGHT;
  const centerY = (minY + maxY) / 2;

  const nodes: Node[] = [...inner];
  const edges: Edge[] = [...innerEdges];
  const entryId = `${clusterId}:entry`;
  const exitId = `${clusterId}:exit`;

  if (inPorts.length > 0) {
    nodes.unshift({
      id: entryId,
      type: BOUNDARY_IN,
      position: { x: minX - BOUNDARY_GAP, y: centerY - boundaryHeight(inPorts.length) / 2 },
      data: { ports: inPorts } satisfies BoundaryData,
      selectable: false,
      draggable: false,
    });
    for (const p of inPorts) {
      edges.push({
        id: `entry-${p.id}`,
        source: entryId,
        sourceHandle: p.id,
        target: p.innerNodeId,
        targetHandle: p.innerHandle ?? undefined,
        animated: true,
      });
    }
  }

  if (outPorts.length > 0) {
    nodes.push({
      id: exitId,
      type: BOUNDARY_OUT,
      position: { x: maxX + BOUNDARY_GAP - NODE_WIDTH, y: centerY - boundaryHeight(outPorts.length) / 2 },
      data: { ports: outPorts } satisfies BoundaryData,
      selectable: false,
      draggable: false,
    });
    for (const p of outPorts) {
      edges.push({
        id: `exit-${p.id}`,
        source: p.innerNodeId,
        sourceHandle: p.innerHandle ?? undefined,
        target: exitId,
        targetHandle: p.id,
        animated: true,
      });
    }
  }

  return { nodes, edges };
}

// Delete a cluster as a whole: its members and every edge touching the cluster or a member are removed.
export function deleteCluster(doc: GraphDocument, clusterId: string): GraphDocument {
  const cluster = doc.nodes.find((n) => n.id === clusterId);
  if (!cluster) return doc;
  const { members = [] } = cluster.data as Partial<ClusterData>;
  const gone = new Set<string>([clusterId, ...members]);
  return {
    ...doc,
    nodes: doc.nodes.filter((n) => !gone.has(n.id)),
    edges: doc.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target)),
  };
}
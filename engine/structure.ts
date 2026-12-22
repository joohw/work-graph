import { isGraphRecord } from './blocks';
import { Fault, type EdgeRecord, type NodeRecord } from './types';

// Structure edits on one graph level: grouping nodes into a cluster and dissolving a cluster. They work on any node and
// edge records, so the view can keep its own fields. Nothing here reads files or runs code.

export interface Level<N extends NodeRecord, E extends EdgeRecord> {
  nodes: N[];
  edges: E[];
}

export interface GroupOptions {
  // Id of the new cluster node. It must be unused in the level.
  clusterId: string;
  label: string;
}

// Horizontal distance from the group to its boundary nodes, in canvas units.
const BOUNDARY_GAP = 260;

function positionOf(node: NodeRecord): { x: number; y: number } {
  return node.position ?? { x: 0, y: 0 };
}

function portOf(handle: string | null | undefined, prefix: string): string | undefined {
  return handle && handle.startsWith(prefix) ? handle.slice(prefix.length) : undefined;
}

function isNoteLink(edge: EdgeRecord, byId: ReadonlyMap<string, NodeRecord>): boolean {
  return (
    byId.get(edge.source)?.type === 'note' ||
    byId.get(edge.target)?.type === 'note' ||
    edge.sourceHandle === 'note' ||
    edge.targetHandle === 'note'
  );
}

// Every edge that crosses the group gets a boundary node inside it, and the outer edge is rewired to the cluster's port.
// Edges inside the group move inside unchanged. Inner positions are kept, so they stay where the user put them.
export function groupNodes<N extends NodeRecord, E extends EdgeRecord>(
  level: Level<N, E>,
  ids: readonly string[],
  options: GroupOptions,
): Level<N, E> | Fault {
  const picked = level.nodes.filter((n) => ids.includes(n.id));
  if (picked.length < 2) return new Fault('block.too_small', '打组至少需要两个节点');
  if (picked.some((n) => n.type === 'cluster' || n.type === 'boundaryIn' || n.type === 'boundaryOut')) {
    return new Fault('block.nested', '打组的选择里不能有集群、入口或出口');
  }
  if (level.nodes.some((n) => n.id === options.clusterId)) {
    return new Fault('document.invalid', `节点 id 已存在：${options.clusterId}`);
  }

  const byId = new Map(level.nodes.map((n) => [n.id, n] as const));
  const inside = new Map(picked.map((n) => [n.id, n] as const));
  const xs = picked.map((n) => positionOf(n).x);
  const left = Math.min(...xs) - BOUNDARY_GAP;
  const right = Math.max(...xs) + BOUNDARY_GAP;
  const innerEdges: E[] = [];
  const outerEdges: E[] = [];
  const boundaries: N[] = [];

  for (const edge of level.edges) {
    const fromInside = inside.has(edge.source);
    const toInside = inside.has(edge.target);
    if (fromInside && toInside) {
      innerEdges.push(edge);
    } else if (!fromInside && !toInside) {
      outerEdges.push(edge);
    } else if (isNoteLink(edge, byId)) {
      // A note link is an annotation, not a data port, so crossing a cluster boundary never creates a boundary node.
      continue;
    } else if (toInside) {
      const port = `${options.clusterId}-in-${edge.id}`;
      const target = inside.get(edge.target) as N;
      boundaries.push(boundaryNode<N>(port, 'boundaryIn', { x: left, y: positionOf(target).y }));
      innerEdges.push(wire<E>(`${edge.id}-inner`, port, null, edge.target, edge.targetHandle ?? null));
      outerEdges.push({ ...edge, target: options.clusterId, targetHandle: `in-${port}` } as E);
    } else {
      const port = `${options.clusterId}-out-${edge.id}`;
      const source = inside.get(edge.source) as N;
      boundaries.push(boundaryNode<N>(port, 'boundaryOut', { x: right, y: positionOf(source).y }));
      innerEdges.push(wire<E>(`${edge.id}-inner`, edge.source, edge.sourceHandle ?? null, port, null));
      outerEdges.push({ ...edge, source: options.clusterId, sourceHandle: `out-${port}` } as E);
    }
  }

  const cx = xs.reduce((sum, x) => sum + x, 0) / picked.length;
  const cy = picked.reduce((sum, n) => sum + positionOf(n).y, 0) / picked.length;
  const cluster = {
    id: options.clusterId,
    type: 'cluster',
    position: { x: cx, y: cy },
    data: {
      label: options.label,
      graph: { nodes: [...picked.map((n) => ({ ...n })), ...boundaries], edges: innerEdges },
    },
  } as unknown as N;

  return { nodes: [...level.nodes.filter((n) => !inside.has(n.id)), cluster], edges: outerEdges };
}

// Dissolves a cluster: its inside moves back to this level, and each outer wire lands on the inner node that its
// boundary node fed. A wire into an input that nothing inside receives is dropped.
export function ungroupNode<N extends NodeRecord, E extends EdgeRecord>(
  level: Level<N, E>,
  clusterId: string,
): Level<N, E> | Fault {
  const cluster = level.nodes.find((n) => n.id === clusterId);
  if (!cluster || cluster.type !== 'cluster') return new Fault('node.not_found', `没有集群：${clusterId}`);
  const graph = (cluster.data ?? {}).graph;
  if (!isGraphRecord(graph)) return new Fault('document.invalid', '集群缺少内部图，无法拆散');
  const inner = graph.nodes as N[];
  const innerEdges = graph.edges as E[];
  const ins = new Set(inner.filter((n) => n.type === 'boundaryIn').map((n) => n.id));
  const outs = new Set(inner.filter((n) => n.type === 'boundaryOut').map((n) => n.id));

  const byId = new Map(level.nodes.map((n) => [n.id, n] as const));
  const outerEdges: E[] = [];
  for (const edge of level.edges) {
    if ((edge.target === clusterId || edge.source === clusterId) && isNoteLink(edge, byId)) {
      continue;
    }
    if (edge.target === clusterId) {
      const port = portOf(edge.targetHandle, 'in-');
      if (port === undefined || !ins.has(port)) return new Fault('port.not_found', `集群没有输入端口：${edge.targetHandle ?? ''}`);
      innerEdges
        .filter((w) => w.source === port)
        .forEach((w, k) =>
          outerEdges.push({
            ...edge,
            id: k === 0 ? edge.id : `${edge.id}-${k}`,
            target: w.target,
            targetHandle: w.targetHandle ?? null,
          } as E),
        );
    } else if (edge.source === clusterId) {
      const port = portOf(edge.sourceHandle, 'out-');
      if (port === undefined || !outs.has(port)) return new Fault('port.not_found', `集群没有输出端口：${edge.sourceHandle ?? ''}`);
      innerEdges
        .filter((w) => w.target === port)
        .forEach((w, k) =>
          outerEdges.push({
            ...edge,
            id: k === 0 ? edge.id : `${edge.id}-${k}`,
            source: w.source,
            sourceHandle: w.sourceHandle ?? null,
          } as E),
        );
    } else {
      outerEdges.push(edge);
    }
  }

  const boundary = new Set([...ins, ...outs]);
  const kept = inner.filter((n) => !boundary.has(n.id));
  const keptEdges = innerEdges.filter((w) => !boundary.has(w.source) && !boundary.has(w.target));
  return { nodes: [...level.nodes.filter((n) => n.id !== clusterId), ...kept], edges: [...outerEdges, ...keptEdges] };
}

function boundaryNode<N extends NodeRecord>(id: string, type: string, position: { x: number; y: number }): N {
  return { id, type, position, data: { label: '', type: 'any' } } as unknown as N;
}

function wire<E extends EdgeRecord>(
  id: string,
  source: string,
  sourceHandle: string | null,
  target: string,
  targetHandle: string | null,
): E {
  return { id, source, sourceHandle, target, targetHandle } as unknown as E;
}

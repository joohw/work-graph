// Node types of a cluster and of the 入口 and 出口 nodes that are its ports. Kept free of React and document code
// so that the calculator, the view, and the server can all use them.
export const CLUSTER = 'cluster';
export const BOUNDARY_IN = 'boundaryIn';
export const BOUNDARY_OUT = 'boundaryOut';

export interface ClusterPort {
  // The handle an outside edge names: `in-<boundary id>` or `out-<boundary id>`.
  id: string;
  direction: 'in' | 'out';
}

// A cluster's ports are the 入口 and 出口 nodes of its inner graph.
export function clusterPorts(data: Record<string, unknown> | undefined): ClusterPort[] {
  const nodes = (data?.graph as { nodes?: unknown } | undefined)?.nodes;
  if (!Array.isArray(nodes)) return [];
  return (nodes as { id: string; type?: string }[]).flatMap((n): ClusterPort[] => {
    if (n.type === BOUNDARY_IN) return [{ id: `in-${n.id}`, direction: 'in' }];
    if (n.type === BOUNDARY_OUT) return [{ id: `out-${n.id}`, direction: 'out' }];
    return [];
  });
}

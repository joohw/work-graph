import { Handle, Position, type NodeProps } from '@xyflow/react';
import { boundaryHeight, BOUNDARY_IN, type ClusterPort } from './graph/cluster';

// Entry (left) or exit (right) node of a cluster's inside view. Each cluster port is one handle.
export function BoundaryNode({ type, data }: NodeProps) {
  const ports = (data as { ports?: ClusterPort[] }).ports ?? [];
  const isEntry = type === BOUNDARY_IN;
  const label = isEntry ? '入口' : '出口';

  return (
    <div className="boundary-node" style={{ height: boundaryHeight(ports.length) }}>
      <span className="boundary-label">{label}</span>
      {ports.map((p, i) => (
        <Handle
          key={p.id}
          id={p.id}
          type={isEntry ? 'source' : 'target'}
          position={isEntry ? Position.Right : Position.Left}
          style={{ top: `${((i + 1) / (ports.length + 1)) * 100}%` }}
        />
      ))}
    </div>
  );
}

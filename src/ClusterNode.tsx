import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { ClusterData } from './graph/cluster';

// Renders a cluster box. Each port becomes a handle: inputs on the left, outputs on the right.
export function ClusterNode({ data }: NodeProps) {
  const { label = 'Cluster', ports = [] } = data as Partial<ClusterData>;
  const inputs = ports.filter((p) => p.direction === 'in');
  const outputs = ports.filter((p) => p.direction === 'out');

  return (
    <div className="cluster-node">
      <span className="cluster-label">{label}</span>
      {inputs.map((p, i) => (
        <Handle
          key={p.id}
          id={p.id}
          type="target"
          position={Position.Left}
          style={{ top: `${((i + 1) / (inputs.length + 1)) * 100}%` }}
        />
      ))}
      {outputs.map((p, i) => (
        <Handle
          key={p.id}
          id={p.id}
          type="source"
          position={Position.Right}
          style={{ top: `${((i + 1) / (outputs.length + 1)) * 100}%` }}
        />
      ))}
    </div>
  );
}

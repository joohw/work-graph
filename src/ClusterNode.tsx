import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { CalcContext } from './calc/context';
import { NodeElapsed } from './calc/CalcNodes';
import { clusterPorts } from './graph/boundary';
import { clusterHeight } from './graph/cluster';

// Draws a cluster as one compact node. Each port is a handle: inputs on the left, outputs on the right.
export function ClusterNode({ id, data }: NodeProps) {
  const { running } = useContext(CalcContext);
  const { label = 'Cluster' } = data as { label?: string };
  const ports = clusterPorts(data);
  const inputs = ports.filter((p) => p.direction === 'in');
  const outputs = ports.filter((p) => p.direction === 'out');
  const isRunning = running.has(id);

  return (
    <div className={`cluster-node${isRunning ? ' running' : ''}`} aria-busy={isRunning} style={{ height: clusterHeight(ports) }}>
      <span className="cluster-label">{label}</span>
      <NodeElapsed id={id} />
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

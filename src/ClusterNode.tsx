import { useContext } from 'react';
import { Position, type NodeProps } from '@xyflow/react';
import { CalcContext } from './calc/context';
import { NodeElapsed } from './calc/CalcNodes';
import { PixelIcon } from './calc/PixelIcon';
import { PortHandle } from './calc/PortHandle';
import { CLUSTER, clusterPorts } from './graph/boundary';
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
      <span className="cluster-label">
        <PixelIcon kind={CLUSTER} />
        {label}
      </span>
      <NodeElapsed id={id} />
      {inputs.map((p, i) => (
        <PortHandle
          key={p.id}
          nodeId={id}
          nodeType={CLUSTER}
          id={p.id}
          type="target"
          position={Position.Left}
          portLabel={p.id}
          portType="any"
          style={{ top: `${((i + 1) / (inputs.length + 1)) * 100}%` }}
        />
      ))}
      {outputs.map((p, i) => (
        <PortHandle
          key={p.id}
          nodeId={id}
          nodeType={CLUSTER}
          id={p.id}
          type="source"
          position={Position.Right}
          portLabel={p.id}
          portKey={p.id.startsWith('out-') ? p.id.slice(4) : p.id}
          portType="any"
          style={{ top: `${((i + 1) / (outputs.length + 1)) * 100}%` }}
        />
      ))}
    </div>
  );
}

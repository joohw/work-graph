import { useContext } from 'react';
import { Position, type NodeProps } from '@xyflow/react';
import { kindOf } from '../engine/registry';
import { CalcContext } from './calc/context';
import { NodeElapsed } from './calc/CalcNodes';
import { PixelIcon } from './calc/PixelIcon';
import { PortHandle } from './calc/PortHandle';
import { CLUSTER, clusterPorts } from './graph/boundary';
import { clusterHeight } from './graph/cluster';
import { useI18n } from './i18n';
import { customNodeLabel, localizedKindLabel } from './i18n/kinds';

// Draws a cluster as one compact node. Each port is a handle: inputs on the left, outputs on the right.
export function ClusterNode({ id, data }: NodeProps) {
  const { kinds, running, heightOverrides } = useContext(CalcContext);
  const { locale } = useI18n();
  const kind = kindOf(kinds, CLUSTER);
  const label =
    customNodeLabel(kind, data as Record<string, unknown>) ?? (localizedKindLabel(kind, locale) || 'Cluster');
  const ports = clusterPorts(data);
  const inputs = ports.filter((p) => p.direction === 'in');
  const outputs = ports.filter((p) => p.direction === 'out');
  const isRunning = running.has(id);
  const baseHeight = clusterHeight(ports);
  const height = Math.max(baseHeight, heightOverrides[id] ?? 0);

  return (
    <div className={`cluster-node${isRunning ? ' running' : ''}`} aria-busy={isRunning} style={{ height }}>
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

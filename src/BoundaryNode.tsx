import { Handle, Position, type NodeProps } from '@xyflow/react';
import { boundaryHeight, BOUNDARY_IN, type BoundaryData } from './graph/cluster';

// Default entry (left) or exit (right) of a cluster's inside view. One handle per connected inner node.
export function BoundaryNode({ type, data }: NodeProps) {
  const { nodeIds = [] } = data as Partial<BoundaryData>;
  const isEntry = type === BOUNDARY_IN;

  return (
    <div className="boundary-node" style={{ height: boundaryHeight(nodeIds.length) }}>
      <span className="boundary-label">{isEntry ? '入口' : '出口'}</span>
      {nodeIds.map((id, i) => (
        <Handle
          key={id}
          id={isEntry ? `in:${id}` : `out:${id}`}
          type={isEntry ? 'source' : 'target'}
          position={isEntry ? Position.Right : Position.Left}
          style={{ top: `${((i + 1) / (nodeIds.length + 1)) * 100}%` }}
        />
      ))}
    </div>
  );
}

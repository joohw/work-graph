import { Handle, Position, type NodeProps } from '@xyflow/react';
import { boundaryHeight, BOUNDARY_IN, type BoundaryData } from './graph/cluster';
import { PixelIcon } from './calc/PixelIcon';

// 入口 (entry) or 出口 (exit).
// - As a placeholder (user-placed, or inside a cluster as a member): entry has only an output handle, exit only an input handle.
// - As a generated boundary inside a cluster: one handle per boundary edge, named after the port.
export function BoundaryNode({ type, data }: NodeProps) {
  const isEntry = type === BOUNDARY_IN;
  const { ports } = data as Partial<BoundaryData> & { label?: string };
  const label = (data as { label?: string }).label ?? (isEntry ? '入口' : '出口');

  if (!ports) {
    return (
      <div className="boundary-node">
        <span className="boundary-label">
          <PixelIcon kind={type} />
          {label}
        </span>
        {isEntry ? (
          <Handle type="source" position={Position.Right} />
        ) : (
          <Handle type="target" position={Position.Left} />
        )}
      </div>
    );
  }

  return (
    <div className="boundary-node" style={{ height: boundaryHeight(ports.length) }}>
      <span className="boundary-label">
        <PixelIcon kind={type} />
        {label}
      </span>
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

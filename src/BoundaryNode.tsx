import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { boundaryHeight, BOUNDARY_IN, type BoundaryData } from './graph/cluster';
import { PixelIcon } from './calc/PixelIcon';
import { CalcContext } from './calc/context';
import { NodeError } from './calc/CalcNodes';
import { TEST_HANDLE, displayValue } from './calc/calc';

// 入口 (entry) or 出口 (exit).
// - As a placeholder (user-placed, or inside a cluster as a member): entry has only an output handle, exit only an input handle.
//   An entry also has a hidden handle where a test input's dashed binding lands. An exit shows the value it got in the last run.
// - As a generated boundary inside a cluster: one handle per boundary edge, named after the port.
export function BoundaryNode({ id, type, data }: NodeProps) {
  const { values } = useContext(CalcContext);
  const isEntry = type === BOUNDARY_IN;
  const { ports } = data as Partial<BoundaryData> & { label?: string };
  const label = (data as { label?: string }).label ?? (isEntry ? '入口' : '出口');

  if (!ports || ports.length === 0) {
    const out = values[id];
    return (
      <div className="boundary-node boundary-placeholder">
        <span className="boundary-label">
          <PixelIcon kind={type} />
          {label}
        </span>
        {isEntry ? (
          <>
            <Handle type="source" position={Position.Right} />
            <Handle
              id={TEST_HANDLE}
              type="target"
              position={Position.Left}
              isConnectable={false}
              className="test-handle"
            />
          </>
        ) : (
          <Handle type="target" position={Position.Left} />
        )}
        {!isEntry && out !== undefined && <output className="calc-output boundary-value">{displayValue(out)}</output>}
        <NodeError id={id} />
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

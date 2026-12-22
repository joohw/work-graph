import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { BOUNDARY_IN } from './graph/boundary';
import { PixelIcon } from './calc/PixelIcon';
import { CalcContext } from './calc/context';
import { NodeError } from './calc/CalcNodes';
import { TEST_HANDLE, displayValue } from './calc/calc';

// 入口 (entry) or 出口 (exit), as a placeholder where it sits in its graph. An entry has only an output handle, plus a
// hidden handle where a test input's dashed binding lands. An exit has only an input handle and shows the value it got
// in the last run. Inside a cluster, the boundary nodes are the cluster's ports.
export function BoundaryNode({ id, type, data }: NodeProps) {
  const { values } = useContext(CalcContext);
  const isEntry = type === BOUNDARY_IN;
  const label = (data as { label?: string }).label || (isEntry ? '入口' : '出口');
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
          <Handle id={TEST_HANDLE} type="target" position={Position.Left} isConnectable={false} className="test-handle" />
        </>
      ) : (
        <Handle type="target" position={Position.Left} />
      )}
      {!isEntry && out !== undefined && <output className="calc-output boundary-value">{displayValue(out)}</output>}
      <NodeError id={id} />
    </div>
  );
}

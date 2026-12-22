import { type NodeProps } from '@xyflow/react';
import { NodeError } from './calc/CalcNodes';

// A node whose kind this project does not have, e.g. a use case's node in a folder that is not that use case.
// It keeps its data in the file and computes nothing; the run reports it as an unknown kind.
export function UnknownNode({ id, type }: NodeProps) {
  return (
    <div className="calc-node calc-unknown">
      <span className="calc-title">未知节点</span>
      <output className="calc-output">{type}</output>
      <NodeError id={id} />
    </div>
  );
}

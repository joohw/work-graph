import type { NodeProps } from '@xyflow/react';

export function GroupNode({ data }: NodeProps) {
  const label = (data as { label?: string }).label ?? 'Group';
  return <div className="group-node">{label}</div>;
}

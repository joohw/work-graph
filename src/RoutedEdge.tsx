import { useMemo } from 'react';
import { BaseEdge, useNodes, type EdgeProps } from '@xyflow/react';
import { nodeBox } from './graph/arrange';
import { routeWire, wirePath } from './graph/route';

// A wire between its two ports, at 0°, 45° and 90°, automatically routing around nodes on the canvas.
export function RoutedEdge({ id, source, target, sourceX, sourceY, targetX, targetY, style, markerEnd }: EdgeProps) {
  const nodes = useNodes();
  const obstacles = useMemo(() => nodes.map(nodeBox), [nodes]);
  const path = wirePath(
    routeWire({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, obstacles, {
      sourceId: source,
      targetId: target,
    }),
  );
  return <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />;
}

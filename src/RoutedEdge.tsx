import { BaseEdge, type EdgeProps } from '@xyflow/react';
import { routeWire, wirePath } from './graph/route';

// A wire between its two ports, at 0°, 45° and 90°. It does not avoid the other nodes.
export function RoutedEdge({ id, sourceX, sourceY, targetX, targetY, style, markerEnd }: EdgeProps) {
  const path = wirePath(routeWire({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }));
  return <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />;
}

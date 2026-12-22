import { BaseEdge, useNodes, type EdgeProps } from '@xyflow/react';
import { useMemo } from 'react';
import { routeWire, wirePath, type Box } from './graph/route';

// A wire that goes around the other nodes at 0°, 45° and 90°. The route is computed from the node boxes, so it is not saved.
export function RoutedEdge({ id, sourceX, sourceY, targetX, targetY, style, markerEnd }: EdgeProps) {
  const nodes = useNodes();
  const path = useMemo(() => {
    const boxes: Box[] = nodes.map((n) => ({
      x: n.position.x,
      y: n.position.y,
      width: n.measured?.width ?? n.width ?? 0,
      height: n.measured?.height ?? n.height ?? 0,
    }));
    return wirePath(routeWire({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, boxes));
  }, [nodes, sourceX, sourceY, targetX, targetY]);
  return <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />;
}

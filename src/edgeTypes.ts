import type { EdgeTypes } from '@xyflow/react';
import { RoutedEdge } from './RoutedEdge';

// The edge types the canvas draws with. Wires use 'routed'.
export const edgeTypes: EdgeTypes = {
  routed: RoutedEdge,
};

import { MAX_NODE_HEIGHT } from '../../engine/registry';

// Port handles are 14px tall in styles.css and are spread evenly over the node's height. Keep at least 4px between
// neighbouring handles so nodes with several inputs or outputs grow instead of stacking their handles on top of
// each other.
export const PORT_HANDLE_SIZE = 14;
export const PORT_HANDLE_GAP = 4;
export const PORT_HANDLE_PITCH = PORT_HANDLE_SIZE + PORT_HANDLE_GAP;
export const DEFAULT_PROJECT_KIND_HEIGHT = 180;
export { MAX_NODE_HEIGHT };

// Runtime-only, layout-owned override set by dragging a node's bottom edge. The graph file never saves it; the
// layout file saves it under `heights` and applyLayout puts it back here.
export interface HeightResizableNode {
  heightOverride?: number;
}

// Minimum node height for `portCount` handles placed at (i + 1) / (portCount + 1) of the height. The widest side
// decides the height of a node that has both inputs and outputs. No ports means no extra height.
export function minHeightForPorts(portCount: number): number {
  if (!Number.isFinite(portCount) || portCount <= 0) return 0;
  return (Math.floor(portCount) + 1) * PORT_HANDLE_PITCH;
}

// Minimum height for a node that draws its own shell. A numeric height is a custom minimum; 'auto' derives it from
// the widest side's port count; an omitted height falls back to `fallback` (180px for project-defined kinds, 0 for
// built-in and use-case kinds that keep their content-driven height).
export function resolveNodeMinHeight(
  height: 'auto' | number | undefined,
  portCount: number,
  fallback = 0,
): number {
  if (height === 'auto') return minHeightForPorts(portCount);
  if (typeof height === 'number' && Number.isFinite(height) && height > 0) return height;
  return fallback;
}

export function clampNodeHeight(height: number): number {
  if (!Number.isFinite(height)) return MAX_NODE_HEIGHT;
  return Math.min(MAX_NODE_HEIGHT, Math.max(1, Math.round(height)));
}

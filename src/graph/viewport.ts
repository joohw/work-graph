import type { Viewport } from '@xyflow/react';

const VIEWPORT_KEY = 'work-graph:viewport';
const GRAPH_VIEWPORT_PREFIX = 'work-graph:viewport:';

// The view (pan and zoom) is kept in localStorage, apart from the document, so exported files do not depend on it.
// Each graph file has its own key; a standalone document uses the base key.
export function viewportKey(projectPath: string | null, graphPath: string | null): string {
  if (!projectPath || !graphPath) return VIEWPORT_KEY;
  return `${GRAPH_VIEWPORT_PREFIX}${encodeURIComponent(projectPath)}::${encodeURIComponent(graphPath)}`;
}

export function loadViewport(key = VIEWPORT_KEY): Viewport | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Viewport>;
    if (
      typeof v.x === 'number' &&
      typeof v.y === 'number' &&
      typeof v.zoom === 'number' &&
      Number.isFinite(v.x) &&
      Number.isFinite(v.y) &&
      Number.isFinite(v.zoom) &&
      v.zoom > 0
    ) {
      return { x: v.x, y: v.y, zoom: v.zoom };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveViewport(key: string, viewport: Viewport) {
  localStorage.setItem(key, JSON.stringify({ x: viewport.x, y: viewport.y, zoom: viewport.zoom }));
}

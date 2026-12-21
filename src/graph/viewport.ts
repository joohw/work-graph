import type { Viewport } from '@xyflow/react';

const VIEWPORT_KEY = 'work-graph:viewport';

// The view (pan and zoom) is kept in localStorage, apart from the document, so exported files do not depend on it.
export function loadViewport(): Viewport | null {
  try {
    const raw = localStorage.getItem(VIEWPORT_KEY);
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

export function saveViewport(viewport: Viewport) {
  localStorage.setItem(VIEWPORT_KEY, JSON.stringify({ x: viewport.x, y: viewport.y, zoom: viewport.zoom }));
}

import { useContext, useEffect, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useStore } from '@xyflow/react';
import { CalcContext } from './context';
import { clampNodeHeight, MAX_NODE_HEIGHT, PORT_HANDLE_PITCH } from '../graph/nodeHeight';
import { useI18n } from '../i18n';

interface ResizeDrag {
  pointerId: number;
  startY: number;
  startHeight: number;
  floor: number;
  zoom: number;
  hadOverride: boolean;
  last: number | undefined;
  moved: boolean;
  onMove: (event: globalThis.PointerEvent) => void;
  onEnd: (event: globalThis.PointerEvent) => void;
}

// A thin drag handle on the bottom edge of a node. It changes only a layout-owned minimum height; content and the
// automatic port-spacing minimum stay intact, so dragging smaller never clips the node's contents.
export function NodeHeightHandle({ id, minHeight }: { id: string; minHeight: number }) {
  const { readOnly, heightOverrides, setNodeHeight } = useContext(CalcContext);
  const { t } = useI18n();
  const zoom = useStore((state) => state.transform[2]);
  const drag = useRef<ResizeDrag | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const active = drag.current;
      if (active) {
        window.removeEventListener('pointermove', active.onMove, true);
        window.removeEventListener('pointerup', active.onEnd, true);
        window.removeEventListener('pointercancel', active.onEnd, true);
        drag.current = null;
      }
    };
  }, []);

  if (readOnly) return null;

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || drag.current) return;
    const card = event.currentTarget.parentElement;
    if (!card) return;
    event.preventDefault();
    event.stopPropagation();
    const startHeight = card.offsetHeight;
    const existing = heightOverrides[id];
    const active: ResizeDrag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
      // Without an override the current height is the content/auto height: never drag below it. With an override,
      // the kind's automatic port minimum is the lower bound.
      floor: existing === undefined ? Math.max(Math.max(1, minHeight), startHeight) : Math.max(1, minHeight),
      zoom: zoom || 1,
      hadOverride: existing !== undefined,
      last: existing,
      moved: false,
      onMove: () => {},
      onEnd: () => {},
    };
    active.onMove = (moveEvent) => {
      if (moveEvent.pointerId !== active.pointerId) return;
      moveEvent.preventDefault();
      moveEvent.stopPropagation();
      const raw = active.startHeight + (moveEvent.clientY - active.startY) / active.zoom;
      const desired = clampNodeHeight(Math.max(active.floor, raw));
      if (!active.hadOverride && desired <= active.startHeight) {
        active.moved = true;
        if (active.last !== undefined) {
          active.last = undefined;
          setNodeHeight(id, undefined, true);
        }
        return;
      }
      active.moved = true;
      const next = desired <= minHeight ? undefined : desired;
      if (next === active.last) return;
      active.last = next;
      setNodeHeight(id, next, true);
    };
    active.onEnd = (endEvent) => {
      if (endEvent.pointerId !== active.pointerId) return;
      window.removeEventListener('pointermove', active.onMove, true);
      window.removeEventListener('pointerup', active.onEnd, true);
      window.removeEventListener('pointercancel', active.onEnd, true);
      if (drag.current === active) drag.current = null;
      if (active.moved && mounted.current) setNodeHeight(id, active.last, false);
    };
    drag.current = active;
    window.addEventListener('pointermove', active.onMove, true);
    window.addEventListener('pointerup', active.onEnd, true);
    window.addEventListener('pointercancel', active.onEnd, true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const card = event.currentTarget.parentElement;
    if (!card) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = event.key === 'ArrowDown' ? PORT_HANDLE_PITCH : -PORT_HANDLE_PITCH;
    const existing = heightOverrides[id];
    if (existing === undefined && delta < 0) return;
    const current = existing ?? card.offsetHeight;
    const desired = clampNodeHeight(Math.max(Math.max(1, minHeight), current + delta));
    setNodeHeight(id, desired <= minHeight ? undefined : desired, false);
  };

  return (
    <div
      className="node-height-handle nodrag nopan"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('calc.resizeHeight')}
      aria-valuemin={1}
      aria-valuemax={MAX_NODE_HEIGHT}
      title={t('calc.resizeHeight')}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}

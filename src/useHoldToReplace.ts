import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useConnection } from '@xyflow/react';

export const HOLD_MS = 800;

// Shared with the editor through a ref, so drop handlers can read the latest value without re-rendering.
export interface HoldLatest {
  targetId: string | null;
  ready: boolean;
}

// Tracks how long a dragged line has stayed over one candidate node.
// progress goes 0 -> 1 over HOLD_MS. Leaving the node or switching targets resets it.
// Only the component that calls this re-renders during a drag; the editor does not.
export function useHoldToReplace(isCandidate: (targetId: string) => boolean, latest: MutableRefObject<HoldLatest>) {
  const connection = useConnection();
  const fromNote =
    connection.inProgress && (connection.fromNode?.type === 'note' || connection.fromHandle?.id === 'note');
  const hovered = connection.inProgress ? connection.toNode?.id ?? null : null;
  const toHandle = connection.inProgress ? connection.toHandle?.id ?? null : null;
  const targetId = !fromNote && hovered !== null && isCandidate(hovered) ? hovered : null;
  const [progress, setProgress] = useState(0);
  const startedAt = useRef(0);

  useEffect(() => {
    if (targetId === null) {
      setProgress(0);
      return;
    }
    startedAt.current = performance.now();
    setProgress(0);
    let frame = 0;
    const tick = (now: number) => {
      const next = Math.min(1, (now - startedAt.current) / HOLD_MS);
      setProgress(next);
      if (next < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [targetId]);

  latest.current = { targetId, ready: targetId !== null && progress >= 1 };
  return { targetId, toHandle, progress };
}

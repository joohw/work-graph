import { useEffect, useRef, useState } from 'react';
import { useConnection } from '@xyflow/react';

export const HOLD_MS = 800;

// Tracks how long a dragged line has stayed over one candidate node.
// progress goes 0 -> 1 over HOLD_MS; ready is true once it is full.
// Leaving the node or moving to another one resets it.
export function useHoldToReplace(isCandidate: (targetId: string) => boolean) {
  const connection = useConnection();
  const hovered = connection.inProgress ? connection.toNode?.id ?? null : null;
  const targetId = hovered && isCandidate(hovered) ? hovered : null;
  const [progress, setProgress] = useState(0);
  const startedAt = useRef(0);

  useEffect(() => {
    if (!targetId) {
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

  const ready = targetId !== null && progress >= 1;
  // Latest value for event handlers: React Flow may call a drop handler with a stale closure.
  const latest = useRef({ targetId: null as string | null, ready: false });
  latest.current = { targetId, ready };

  return { targetId, progress, ready, latest };
}

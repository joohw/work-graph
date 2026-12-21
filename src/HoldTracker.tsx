import type { MutableRefObject } from 'react';
import { HoldRing } from './HoldRing';
import { useHoldToReplace, type HoldLatest } from './useHoldToReplace';

// Lives inside the ReactFlow tree so connection updates re-render only this component, not the editor.
export function HoldTracker({
  isCandidate,
  latest,
}: {
  isCandidate: (targetId: string) => boolean;
  latest: MutableRefObject<HoldLatest>;
}) {
  const { targetId, toHandle, progress } = useHoldToReplace(isCandidate, latest);
  return <HoldRing targetId={targetId} handleId={toHandle} progress={progress} />;
}
import { useStore, ViewportPortal } from '@xyflow/react';

const SIZE = 22;
const RADIUS = 8;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

// Circular progress ring centred on the target input handle. It sits in ViewportPortal, so the position
// is in flow coordinates: node absolute position + handle offset inside the node.
export function HoldRing({
  targetId,
  handleId,
  progress,
}: {
  targetId: string | null;
  handleId: string | null;
  progress: number;
}) {
  const node = useStore((s) => (targetId ? s.nodeLookup.get(targetId) : undefined));
  if (!targetId || !node) return null;

  const abs = node.internals.positionAbsolute;
  const handles = node.internals.handleBounds?.target ?? [];
  // Prefer the handle the line is over; fall back to the node's first input so the ring is never lost.
  const handle = handles.find((h) => h.id === handleId) ?? handles[0];
  const hx = handle ? handle.x + handle.width / 2 : (node.measured?.width ?? 0) / 2;
  const hy = handle ? handle.y + handle.height / 2 : (node.measured?.height ?? 0) / 2;

  const x = abs.x + hx;
  const y = abs.y + hy;

  return (
    <ViewportPortal>
      <svg
        className="hold-ring"
        style={{ position: 'absolute', transform: `translate(${x - SIZE / 2}px, ${y - SIZE / 2}px)`, width: SIZE, height: SIZE, pointerEvents: 'none' }}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        aria-hidden="true"
      >
        <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill="none" stroke="var(--border)" strokeWidth="3" />
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RADIUS}
          fill="none"
          stroke="var(--ring)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - progress)}
          transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
        />
      </svg>
    </ViewportPortal>
  );
}

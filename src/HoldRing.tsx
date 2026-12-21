import { useStore, ViewportPortal } from '@xyflow/react';

const SIZE = 22;
const RADIUS = 8;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

// Circular progress ring above a candidate node. It is rendered inside ViewportPortal, so it uses
// flow coordinates and follows pan and zoom. No manual screen-space conversion is needed.
export function HoldRing({ targetId, progress }: { targetId: string | null; progress: number }) {
  const node = useStore((s) => (targetId ? s.nodeLookup.get(targetId) : undefined));
  if (!targetId || !node) return null;
  const abs = node.internals.positionAbsolute;
  const width = node.measured?.width ?? 0;
  // Centre horizontally on the node and lift it above the top edge (flow units, scaled by zoom).
  const x = abs.x + width / 2;
  const y = abs.y - 14;
  return (
    <ViewportPortal>
      <svg
        className="hold-ring"
        style={{ position: 'absolute', transform: `translate(${x - SIZE / 2}px, ${y - SIZE / 2}px)`, width: SIZE, height: SIZE }}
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

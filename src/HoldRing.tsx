import { useStore } from '@xyflow/react';

const SIZE = 22;
const RADIUS = 8;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

// Circular progress ring drawn above a candidate node while a dragged line is held over it.
export function HoldRing({ targetId, progress }: { targetId: string | null; progress: number }) {
  const transform = useStore((s) => s.transform);
  const node = useStore((s) => (targetId ? s.nodeLookup.get(targetId) : undefined));
  if (!targetId || !node) return null;
  const [tx, ty, zoom] = transform;
  const abs = node.internals?.positionAbsolute ?? node.position;
  const width = node.measured?.width ?? 0;
  const centerX = (abs.x + width / 2) * zoom + tx;
  const top = abs.y * zoom + ty - SIZE - 6;
  return (
    <svg
      className="hold-ring"
      style={{ left: centerX - SIZE / 2, top, width: SIZE, height: SIZE }}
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
  );
}

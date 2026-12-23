import { useStore } from '@xyflow/react';
import { useI18n } from './i18n';

// Shown above a node that is waiting for a replacement line. Right-click the node to apply it.
// Placed in screen space by applying the viewport transform to the node's flow position.
export function ReplaceHint({ targetId }: { targetId: string | null }) {
  const { t } = useI18n();
  const transform = useStore((s) => s.transform);
  const node = useStore((s) => (targetId ? s.nodeLookup.get(targetId) : undefined));
  if (!targetId || !node) return null;
  const [tx, ty, zoom] = transform;
  const abs = node.internals.positionAbsolute;
  const width = node.measured?.width ?? 0;
  const left = (abs.x + width / 2) * zoom + tx;
  const top = abs.y * zoom + ty - 8;
  return (
    <div className="replace-hint" style={{ left, top }}>
      {t('replaceHint')}
    </div>
  );
}

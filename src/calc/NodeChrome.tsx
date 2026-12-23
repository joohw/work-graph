import { useContext, useEffect } from 'react';
import { Position, useEdges, useUpdateNodeInternals } from '@xyflow/react';
import { kindOf } from '../../engine/registry';
import { formatElapsed, inputHandleIds } from './calc';
import { CalcContext } from './context';
import { PortHandle } from './PortHandle';

export function RunningBadge({ running }: { running: boolean }) {
  if (!running) return null;
  return <span className="calc-running" role="status" aria-label="运行中" />;
}

// Measured compute time of a node, at the end of its title once the node has settled. Nothing is shown while it runs or
// when it did not run (blocked, waiting), since there is no elapsed time for those.
export function NodeElapsed({ id }: { id: string }) {
  const { durations } = useContext(CalcContext);
  const ms = durations[id];
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  return (
    <span className="node-elapsed" title={`耗时 ${Math.round(ms * 100) / 100} 毫秒`}>
      {formatElapsed(ms)}
    </span>
  );
}

// Error from the last run, shown at the bottom of the node, as wide as the node. Long messages are clamped to three lines.
export function NodeError({ id }: { id: string }) {
  const { errors } = useContext(CalcContext);
  const message = errors[id];
  if (message === undefined) return null;
  return (
    <div className="calc-error" role="alert" title={message}>
      {message}
    </div>
  );
}

// Input handles for a multi-input node: one per incoming edge, spread down the left side.
export function InputHandles({ id, nodeType }: { id: string; nodeType: string }) {
  const edges = useEdges();
  const updateNodeInternals = useUpdateNodeInternals();
  const { kinds } = useContext(CalcContext);
  const kind = kindOf(kinds, nodeType);
  const slots = inputHandleIds(kinds, nodeType, id, edges);
  const slotKey = slots.join('|');
  // Handles come and go with the edges. React Flow only measures them on mount, so ask it to
  // re-measure whenever the slot list changes or edge endpoints would use stale handle positions.
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, slotKey, updateNodeInternals]);
  return (
    <>
      {slots.map((handleId, i) => (
        <PortHandle
          key={handleId}
          id={handleId}
          nodeId={id}
          nodeType={nodeType}
          portLabel={handleId}
          portType={kind?.variadic ?? 'any'}
          type="target"
          position={Position.Left}
          style={{ top: `${((i + 1) / (slots.length + 1)) * 100}%` }}
        />
      ))}
    </>
  );
}

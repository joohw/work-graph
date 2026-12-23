import { useContext, useEffect, useRef, useState } from 'react';
import { Handle, Position, useEdges, type NodeProps } from '@xyflow/react';
import { kindOf } from '../engine/registry';
import { BOUNDARY_IN } from './graph/boundary';
import { PixelIcon } from './calc/PixelIcon';
import { CalcContext } from './calc/context';
import { NodeElapsed, NodeError, RunningBadge } from './calc/CalcNodes';
import { PortHandle } from './calc/PortHandle';
import { TEST_HANDLE, displayValue } from './calc/calc';
import { useI18n } from './i18n';
import { customNodeLabel, localizedKindLabel } from './i18n/kinds';

// 入口 (entry) or 出口 (exit), as a placeholder where it sits in its graph. An entry has only an output handle, plus a
// hidden handle where a test input's dashed binding lands. An exit has only an input handle and shows the value it got
// in the last run. Inside a cluster, the boundary nodes are the cluster's ports.
// Double-click the label to rename it. A port's type is always any; it is not edited.
export function BoundaryNode({ id, type, data }: NodeProps) {
  const { kinds, values, running, updateNode, readOnly } = useContext(CalcContext);
  const { t, locale } = useI18n();
  const isEntry = type === BOUNDARY_IN;
  const isRunning = running.has(id);
  const kind = kindOf(kinds, type);
  const fallback = localizedKindLabel(kind, locale) || t(isEntry ? 'kind.boundaryIn' : 'kind.boundaryOut');
  const label = customNodeLabel(kind, data as Record<string, unknown>) ?? fallback;
  // A result belongs to this exit only while a wire feeds it; a disconnected exit must not keep stale data.
  const wired = useEdges().some((edge) => edge.target === id);
  const out = !isEntry && wired ? values[id] : undefined;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(label);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    field.current?.focus();
    field.current?.select();
  }, [editing]);

  const finish = (save: boolean) => {
    setEditing(false);
    if (!save) return;
    const next = draft.trim() || fallback;
    if (next !== label) updateNode(id, { label: next });
  };

  return (
    <div
      className={`boundary-node boundary-placeholder${editing ? ' editing' : ''}${isRunning ? ' running' : ''}`}
      aria-busy={isRunning}
      onDoubleClick={(event) => {
        event.stopPropagation();
        if (editing || readOnly) return;
        setDraft(label);
        setEditing(true);
      }}
    >
      <span className="boundary-label" title={editing || readOnly ? undefined : t('boundary.editName')}>
        <PixelIcon kind={type} />
        {editing ? (
          <input
            ref={field}
            className="nodrag boundary-input"
            value={draft}
            aria-label={t('boundary.portName')}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => finish(true)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                finish(true);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                finish(false);
              }
            }}
            onClick={(event) => event.stopPropagation()}
          />
        ) : (
          label
        )}
      </span>
      <RunningBadge running={isRunning} />
      <NodeElapsed id={id} />
      {isEntry ? (
        <>
          <PortHandle nodeId={id} nodeType={type} type="source" position={Position.Right} portLabel={label} portType="any" />
          <Handle id={TEST_HANDLE} type="target" position={Position.Left} isConnectable={false} className="test-handle" />
        </>
      ) : (
        <PortHandle nodeId={id} nodeType={type} id="in" type="target" position={Position.Left} portLabel={label} portType="any" />
      )}
      {!isEntry && out !== undefined && <output className="calc-output boundary-value">{displayValue(out)}</output>}
      <NodeError id={id} />
    </div>
  );
}

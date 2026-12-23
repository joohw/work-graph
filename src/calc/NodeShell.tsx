import { useContext, useEffect, type ComponentType, type ReactNode } from 'react';
import { Position, useEdges, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { kindOf, type KindSpec } from '../../engine/registry';
import { DEFAULT_PROJECT_KIND_HEIGHT, resolveNodeMinHeight } from '../graph/nodeHeight';
import { displayValue, inputModeOf, type CalcValue } from './calc';
import { CalcContext } from './context';
import { InputHandles, NodeElapsed, NodeError, RunningBadge } from './NodeChrome';
import { NodeHeightHandle } from './NodeHeightHandle';
import { PixelIcon } from './PixelIcon';
import { PortHandle } from './PortHandle';
import { useI18n } from '../i18n';
import { customNodeLabel, localizedKindLabel } from '../i18n/kinds';

export interface NodeShellProps {
  id: string;
  type: string;
  data: Record<string, unknown>;
  title?: string;
  icon?: string[];
  className?: string;
  showOutput?: boolean;
  hideInputHandles?: boolean;
  hideOutputHandle?: boolean;
  children?: ReactNode;
}

// Props passed to a Tier 2 content-only React component wrapped by `withNodeShell`.
export interface NodeContentProps {
  id: string;
  type: string;
  data: Record<string, unknown>;
  value: CalcValue;
  error?: string;
  duration?: number;
  running: boolean;
  updateNode: (patch: Record<string, unknown>) => void;
  kind?: KindSpec;
}

// Fixed node shell: card border, title bar, icon, running indicator, elapsed time, ports/handles, and error footer.
// Node kinds customize only the content inside this shell so handle measurement, dragging, selection, and theming stay consistent.
export function NodeShell({
  id,
  type,
  data,
  title,
  icon,
  className,
  showOutput = false,
  hideInputHandles = false,
  hideOutputHandle = false,
  children,
}: NodeShellProps) {
  const { kinds, values, running, heightOverrides } = useContext(CalcContext);
  const { locale } = useI18n();
  const kind = kindOf(kinds, type);
  const isRunning = running.has(id);
  const mode = hideInputHandles ? 'none' : inputModeOf(kinds, type);
  const namedInputs = mode === 'named' ? (kind?.inputs ?? []) : [];
  const namedKey = namedInputs.map((p) => p.id).join('|');
  const hasOutput = !hideOutputHandle && Boolean(kind?.output);
  const edges = useEdges();
  const inputCount =
    mode === 'single'
      ? 1
      : mode === 'named'
        ? namedInputs.length
        : mode === 'multi'
          ? edges.filter((edge) => edge.target === id).length
          : 0;
  const outputCount = hasOutput ? 1 : 0;
  const baseMinHeight = resolveNodeMinHeight(
    kind?.ui?.height,
    Math.max(inputCount, outputCount),
    kind?.hash ? DEFAULT_PROJECT_KIND_HEIGHT : 0,
  );
  const minHeight = Math.max(baseMinHeight, heightOverrides[id] ?? 0);
  const updateNodeInternals = useUpdateNodeInternals();

  useEffect(() => {
    updateNodeInternals(id);
  }, [id, mode, namedKey, hasOutput, minHeight, updateNodeInternals]);

  const customLabel = customNodeLabel(kind, data);
  const displayTitle = customLabel || title || localizedKindLabel(kind, locale) || type;
  const classes = ['calc-node', className, isRunning ? 'running' : ''].filter(Boolean).join(' ');

  return (
    <div className={classes} aria-busy={isRunning} style={minHeight > 0 ? { minHeight } : undefined}>
      {mode === 'single' && (
        <PortHandle
          nodeId={id}
          nodeType={type}
          id="in"
          type="target"
          position={Position.Left}
          portLabel="in"
          portType={kind?.inputs[0]?.type ?? 'any'}
        />
      )}
      {mode === 'multi' && <InputHandles id={id} nodeType={type} />}
      {mode === 'named' &&
        namedInputs.map((port, i) => (
          <PortHandle
            key={port.id}
            nodeId={id}
            nodeType={type}
            id={port.id}
            type="target"
            position={Position.Left}
            portLabel={port.id}
            portType={port.type}
            style={{ top: `${((i + 1) / (namedInputs.length + 1)) * 100}%` }}
          />
        ))}
      <span className="calc-title">
        <PixelIcon kind={type} rows={icon ?? kind?.icon} />
        {displayTitle}
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      {children}
      {showOutput && <output className="calc-output">{displayValue(values[id])}</output>}
      {!hideOutputHandle && kind?.output && (
        <PortHandle
          nodeId={id}
          nodeType={type}
          type="source"
          position={Position.Right}
          portLabel="out"
          portType={kind.output}
        />
      )}
      <NodeError id={id} />
      {kind?.role === 'preview' && <NodeHeightHandle id={id} minHeight={baseMinHeight} />}
    </div>
  );
}

// Wraps a content-only React component (Tier 2 escape hatch) inside the fixed NodeShell.
export function withNodeShell(
  ContentComponent: ComponentType<NodeContentProps>,
  options?: { className?: string; title?: string; icon?: string[] },
): ComponentType<NodeProps> {
  function ShelledNode({ id, type, data }: NodeProps) {
    const { kinds, values, errors, durations, running, updateNode } = useContext(CalcContext);
    const record = (data ?? {}) as Record<string, unknown>;
    const kind = kindOf(kinds, type);
    const isRunning = running.has(id);
    const className = [options?.className, kind?.ui?.width === 'wide' ? 'calc-node-wide' : ''].filter(Boolean).join(' ') || undefined;
    return (
      <NodeShell id={id} type={type} data={record} title={options?.title} icon={options?.icon} className={className}>
        <ContentComponent
          id={id}
          type={type}
          data={record}
          value={values[id]}
          error={errors[id]}
          duration={durations[id]}
          running={isRunning}
          updateNode={(patch) => updateNode(id, patch)}
          kind={kind}
        />
      </NodeShell>
    );
  }
  ShelledNode.displayName = `Shelled(${ContentComponent.displayName || ContentComponent.name || 'Node'})`;
  return ShelledNode;
}

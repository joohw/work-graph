import { useContext, useEffect } from 'react';
import { Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { PixelIcon } from './calc/PixelIcon';
import { CalcContext } from './calc/context';
import { NodeElapsed, NodeError, RunningBadge } from './calc/CalcNodes';
import { PortHandle } from './calc/PortHandle';
import { ProjectContext } from './project/context';
import { GRAPH_REF } from './graphRef';
import { graphName } from './graph/name';

// 子图: a reference to another graph file in the same project. Its handles mirror the referenced
// graph's interface: one target per 入口 on the left, one source per 出口 on the right.
// Double-click opens the referenced graph.
export function GraphRefNode({ id, data }: NodeProps) {
  const { running, updateNode } = useContext(CalcContext);
  const { graphs, active, interfaces, openGraph } = useContext(ProjectContext);
  const target = (data as { path?: string }).path ?? '';
  const name = graphName(target);
  const options = target === '' || graphs.includes(target) ? graphs : [target, ...graphs];
  const iface = interfaces.find((entry) => entry.path === target);
  const inputs = iface?.inputs ?? [];
  const outputs = iface?.outputs ?? [];
  const isRunning = running.has(id);

  // Handles arrive after the interface loads; React Flow must measure them before edges can attach.
  const updateNodeInternals = useUpdateNodeInternals();
  const portKey = [...inputs, ...outputs].map((port) => port.id).join('|');
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, portKey, updateNodeInternals]);

  return (
    <div
      className={`graph-ref-node${isRunning ? ' running' : ''}`}
      aria-busy={isRunning}
      onDoubleClick={() => {
        if (target) openGraph(target);
      }}
    >
      <span className="graph-ref-title">
        <PixelIcon kind={GRAPH_REF} />
        {name || '子图'}
        <NodeElapsed id={id} />
        {target === active && <span className="graph-ref-current">当前</span>}
        <RunningBadge running={isRunning} />
      </span>
      <select
        className="nodrag graph-ref-select"
        value={target}
        onChange={(event) => updateNode(id, { path: event.target.value })}
      >
        <option value="">选择图…</option>
        {options.map((graph) => (
          <option key={graph} value={graph}>
            {graph}
          </option>
        ))}
      </select>
      {inputs.map((port, i) => (
        <PortHandle
          key={port.id}
          nodeId={id}
          nodeType={GRAPH_REF}
          id={`in-${port.id}`}
          type="target"
          position={Position.Left}
          portLabel={port.label}
          portType="any"
          style={{ top: `${((i + 1) / (inputs.length + 1)) * 100}%` }}
        />
      ))}
      {outputs.map((port, i) => (
        <PortHandle
          key={port.id}
          nodeId={id}
          nodeType={GRAPH_REF}
          id={`out-${port.id}`}
          type="source"
          position={Position.Right}
          portLabel={port.label}
          portKey={port.id}
          portType="any"
          style={{ top: `${((i + 1) / (outputs.length + 1)) * 100}%` }}
        />
      ))}
      <NodeError id={id} />
    </div>
  );
}

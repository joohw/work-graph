import { useContext, useEffect } from 'react';
import { Handle, Position, useEdges, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import {
  CALC_DELAY,
  CALC_EXEC,
  CALC_NUMBER,
  CALC_TEST_INPUT,
  CALC_TEXT,
  TEST_HANDLE,
  displayValue,
  formatElapsed,
  inputHandleIds,
  type DelayData,
  type ExecData,
  type NumberData,
  type TestInputData,
  type TextData,
} from './calc';
import { CalcContext } from './context';
import { PixelIcon } from './PixelIcon';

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
        <Handle
          key={handleId}
          id={handleId}
          className="calc-slot"
          type="target"
          position={Position.Left}
          style={{ top: `${((i + 1) / (slots.length + 1)) * 100}%` }}
        />
      ))}
    </>
  );
}

// 数字输入: a number field with one output.
export function CalcNumberNode({ id, data }: NodeProps) {
  const { running, updateNode } = useContext(CalcContext);
  const d = data as Partial<NumberData>;
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        <PixelIcon kind={CALC_NUMBER} />
        {d.label ?? '数字'}
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <input
        className="nodrag calc-input"
        type="number"
        step="any"
        value={d.value ?? 0}
        onChange={(e) => {
          if (e.target.value === '') return;
          updateNode(id, { value: Number(e.target.value) });
        }}
      />
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 文本: a text field with one output.
export function CalcTextNode({ id, data }: NodeProps) {
  const { running, updateNode } = useContext(CalcContext);
  const d = data as Partial<TextData>;
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        <PixelIcon kind={CALC_TEXT} />
        {d.label ?? '文本'}
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <input
        className="nodrag calc-input"
        type="text"
        value={d.value ?? ''}
        onChange={(e) => updateNode(id, { value: e.target.value })}
      />
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 测试输入: a value given to one 入口 when this graph is tested. It has no wires; the dashed line to its 入口 is the binding.
export function CalcTestInputNode({ id, data }: NodeProps) {
  const { entries, running, updateNode, runTest, canRun } = useContext(CalcContext);
  const d = data as Partial<TestInputData>;
  const port = d.port ?? '';
  const isRunning = running.has(id);
  // The 入口 this input was bound to has been deleted from the graph.
  const stale = port !== '' && !entries.some((entry) => entry.id === port);
  return (
    <div className={`calc-node calc-test${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        <PixelIcon kind={CALC_TEST_INPUT} />
        {d.label ?? '测试输入'}
        <RunningBadge running={isRunning} />
      </span>
      <input
        className="nodrag calc-input"
        type="number"
        step="any"
        value={d.value ?? 0}
        onChange={(e) => {
          if (e.target.value === '') return;
          updateNode(id, { value: Number(e.target.value) });
        }}
      />
      <label className="calc-label">
        入口
        <select className="nodrag calc-input" value={port} onChange={(e) => updateNode(id, { port: e.target.value })}>
          <option value="">选择入口…</option>
          {stale && <option value={port}>（入口已删除）</option>}
          {entries.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="nodrag calc-clear" disabled={!canRun} onClick={runTest}>
        {canRun ? '测试' : '运行中…'}
      </button>
      <Handle id={TEST_HANDLE} type="source" position={Position.Right} isConnectable={false} className="test-handle" />
      <NodeError id={id} />
    </div>
  );
}

// 延迟: passes its input on unchanged, after the given number of milliseconds during a run.
export function CalcDelayNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<DelayData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <Handle id="in" type="target" position={Position.Left} />
      <span className="calc-title">
        <PixelIcon kind={CALC_DELAY} />
        延迟
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <div className="calc-row">
        <label className="calc-label">
          毫秒
          <input
            className="nodrag calc-input calc-small"
            type="number"
            min={0}
            step={100}
            value={d.ms ?? 0}
            onChange={(e) => {
              if (e.target.value === '') return;
              updateNode(id, { ms: Number(e.target.value) });
            }}
          />
        </label>
      </div>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 执行: runs the code written in the node. `inputs` holds the connected values; `return` sets the output.
// The node shows a read-only preview; the code is edited in a dialog opened from the context menu.
export function CalcExecNode({ id, data }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const d = data as Partial<ExecData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType={CALC_EXEC} />
      <span className="calc-title">
        <PixelIcon kind={CALC_EXEC} />
        执行
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <pre className="calc-code-preview" title="右键可编辑代码">
        {d.code ? d.code : '（空）'}
      </pre>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

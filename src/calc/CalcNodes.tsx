import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  CALC_DELAY,
  CALC_EXEC,
  CALC_NUMBER,
  CALC_TEST_INPUT,
  CALC_TEXT,
  TEST_HANDLE,
  displayValue,
  type DelayData,
  type ExecData,
  type NumberData,
  type TestInputData,
  type TextData,
} from './calc';
import { CalcContext } from './context';
import { InputHandles, NodeElapsed, NodeError, RunningBadge } from './NodeChrome';
import { NodeShell } from './NodeShell';
import { PixelIcon } from './PixelIcon';

export { InputHandles, NodeElapsed, NodeError, RunningBadge } from './NodeChrome';

// 数字输入: a number field with one output.
export function CalcNumberNode({ id, data }: NodeProps) {
  const { updateNode } = useContext(CalcContext);
  const d = data as Partial<NumberData>;
  return (
    <NodeShell id={id} type={CALC_NUMBER} data={(data ?? {}) as Record<string, unknown>} title="数字">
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
    </NodeShell>
  );
}

// 文本: a text field with one output.
export function CalcTextNode({ id, data }: NodeProps) {
  const { updateNode } = useContext(CalcContext);
  const d = data as Partial<TextData>;
  return (
    <NodeShell id={id} type={CALC_TEXT} data={(data ?? {}) as Record<string, unknown>} title="文本">
      <input
        className="nodrag calc-input"
        type="text"
        value={d.value ?? ''}
        onChange={(e) => updateNode(id, { value: e.target.value })}
      />
    </NodeShell>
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
  const { values, updateNode } = useContext(CalcContext);
  const d = data as Partial<DelayData>;
  const out = values[id];
  return (
    <NodeShell id={id} type={CALC_DELAY} data={(data ?? {}) as Record<string, unknown>} title="延迟">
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
    </NodeShell>
  );
}

// 执行: runs the code written in the node. `inputs` holds the connected values; `return` sets the output.
// The node shows a read-only preview; the code is edited in a dialog opened from the context menu.
export function CalcExecNode({ id, data }: NodeProps) {
  const { values } = useContext(CalcContext);
  const d = data as Partial<ExecData>;
  const out = values[id];
  return (
    <NodeShell id={id} type={CALC_EXEC} data={(data ?? {}) as Record<string, unknown>} title="执行">
      <pre className="calc-code-preview" title="右键可编辑代码">
        {d.code ? d.code : '（空）'}
      </pre>
      <output className="calc-output">{displayValue(out)}</output>
    </NodeShell>
  );
}

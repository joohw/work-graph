import { useContext, useEffect } from 'react';
import { Handle, Position, useEdges, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { CALC_ADD, CALC_EXEC, inputHandleIds, trimFloat, type DelayData, type ExecData, type FormatData, type NumberData } from './calc';
import { CalcContext } from './context';

function RunningBadge({ running }: { running: boolean }) {
  if (!running) return null;
  return (
    <span className="calc-running" role="status">
      运行中
    </span>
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
        {d.label ?? '数字'}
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
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

// Input handles for a multi-input node: one per incoming edge, spread down the left side.
function InputHandles({ id, nodeType }: { id: string; nodeType: string }) {
  const edges = useEdges();
  const updateNodeInternals = useUpdateNodeInternals();
  const slots = inputHandleIds(nodeType, id, edges);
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
          type="target"
          position={Position.Left}
          style={{ top: `${((i + 1) / (slots.length + 1)) * 100}%` }}
        />
      ))}
    </>
  );
}

// 加法: the sum of all connected inputs.
export function CalcAddNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType={CALC_ADD} />
      <span className="calc-title">
        加法 + · 多输入
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{typeof out === 'number' ? String(trimFloat(out)) : '—'}</output>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

// 格式化: renders its input with a fixed number of decimals and optional thousands separators.
export function CalcFormatNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<FormatData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <Handle id="in" type="target" position={Position.Left} />
      <span className="calc-title">
        格式化 · 单输入
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{typeof out === 'string' ? out : '—'}</output>
      <div className="calc-row">
        <label className="calc-label">
          小数位
          <input
            className="nodrag calc-input calc-small"
            type="number"
            min={0}
            max={6}
            step={1}
            value={d.precision ?? 2}
            onChange={(e) => {
              if (e.target.value === '') return;
              updateNode(id, { precision: Number(e.target.value) });
            }}
          />
        </label>
        <label className="calc-label">
          <input
            className="nodrag"
            type="checkbox"
            checked={d.grouping ?? true}
            onChange={(e) => updateNode(id, { grouping: e.target.checked })}
          />
          千分位
        </label>
      </div>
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
    <div className={`calc-node calc-exec${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType={CALC_EXEC} />
      <span className="calc-title">
        执行 · 代码
        <RunningBadge running={isRunning} />
      </span>
      <pre className="calc-code-preview" title="右键可编辑代码">
        {d.code ? d.code : '（空）'}
      </pre>
      <output className="calc-output">{typeof out === 'number' ? String(out) : (out ?? '—')}</output>
      <Handle type="source" position={Position.Right} />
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
        延迟 · 单输入
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{out === undefined ? '—' : String(out)}</output>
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
    </div>
  );
}

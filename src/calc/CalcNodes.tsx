import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { trimFloat, type FormatData, type NumberData } from './calc';
import { CalcContext } from './context';

// 数字输入: a number field with one output.
export function CalcNumberNode({ id, data }: NodeProps) {
  const { updateNode } = useContext(CalcContext);
  const d = data as Partial<NumberData>;
  return (
    <div className="calc-node">
      <span className="calc-title">{d.label ?? '数字'}</span>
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

// 加法: the sum of all connected inputs.
export function CalcAddNode({ id }: NodeProps) {
  const { values } = useContext(CalcContext);
  const out = values[id];
  return (
    <div className="calc-node">
      <Handle type="target" position={Position.Left} />
      <span className="calc-title">加法 + · 多输入</span>
      <output className="calc-output">{typeof out === 'number' ? String(trimFloat(out)) : '—'}</output>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

// 格式化: renders its input with a fixed number of decimals and optional thousands separators.
export function CalcFormatNode({ id, data }: NodeProps) {
  const { values, updateNode } = useContext(CalcContext);
  const d = data as Partial<FormatData>;
  const out = values[id];
  return (
    <div className="calc-node">
      <Handle type="target" position={Position.Left} />
      <span className="calc-title">格式化 · 单输入</span>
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

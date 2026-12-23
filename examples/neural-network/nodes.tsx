import { useContext } from 'react';
import { type NodeProps } from '@xyflow/react';
import { trimFloat } from '../../src/calc/calc';
import { CalcContext } from '../../src/calc/context';
import { NodeShell } from '../../src/calc/NodeShell';

const ICON_ADD = ['.......', '...#...', '...#...', '#######', '...#...', '...#...', '.......'];
const ICON_FORMAT = ['##....#', '##...#.', '....#..', '...#...', '..#....', '.#...##', '#....##'];

// 格式化 settings: the number of decimals and whether thousands are grouped.
interface FormatData {
  precision: number;
  grouping: boolean;
}

// 加法: the sum of all connected inputs.
export function CalcAddNode({ id, data }: NodeProps) {
  const { values } = useContext(CalcContext);
  const out = values[id];
  return (
    <NodeShell id={id} type="calcAdd" data={(data ?? {}) as Record<string, unknown>} title="加法 +" icon={ICON_ADD}>
      <output className="calc-output">{typeof out === 'number' ? String(trimFloat(out)) : '—'}</output>
    </NodeShell>
  );
}

// 格式化: renders its input with a fixed number of decimals and optional thousands separators.
export function CalcFormatNode({ id, data }: NodeProps) {
  const { values, updateNode } = useContext(CalcContext);
  const d = data as Partial<FormatData>;
  const out = values[id];
  return (
    <NodeShell id={id} type="calcFormat" data={(data ?? {}) as Record<string, unknown>} title="格式化" icon={ICON_FORMAT}>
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
    </NodeShell>
  );
}

export const NODE_COMPONENTS = {
  calcAdd: CalcAddNode,
  calcFormat: CalcFormatNode,
};

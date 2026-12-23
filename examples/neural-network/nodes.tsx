import { useContext } from 'react';
import { type NodeProps } from '@xyflow/react';
import { trimFloat } from '../../src/calc/calc';
import { CalcContext } from '../../src/calc/context';
import { NodeShell } from '../../src/calc/NodeShell';

const ICON_ADD = ['.......', '...#...', '...#...', '#######', '...#...', '...#...', '.......'];
const ICON_FORMAT = ['##....#', '##...#.', '....#..', '...#...', '..#....', '.#...##', '#....##'];

// Format settings: the number of decimals and whether thousands are grouped.
interface FormatData {
  precision: number;
  grouping: boolean;
}

// Add: the sum of all connected inputs.
export function CalcAddNode({ id, data }: NodeProps) {
  const { values } = useContext(CalcContext);
  const out = values[id];
  return (
    <NodeShell id={id} type="calcAdd" data={(data ?? {}) as Record<string, unknown>} title="Add +" icon={ICON_ADD}>
      <output className="calc-output">{typeof out === 'number' ? String(trimFloat(out)) : '—'}</output>
    </NodeShell>
  );
}

// Format: renders its input with a fixed number of decimals and optional thousands separators.
export function CalcFormatNode({ id, data }: NodeProps) {
  const { values, updateNode, readOnly } = useContext(CalcContext);
  const d = data as Partial<FormatData>;
  const out = values[id];
  return (
    <NodeShell id={id} type="calcFormat" data={(data ?? {}) as Record<string, unknown>} title="Format" icon={ICON_FORMAT}>
      <output className="calc-output">{typeof out === 'string' ? out : '—'}</output>
      <div className="calc-row">
        <label className="calc-label">
          Decimal places
          <input
            className="nodrag calc-input calc-small"
            type="number"
            min={0}
            max={6}
            step={1}
            disabled={readOnly}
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
            disabled={readOnly}
            checked={d.grouping ?? true}
            onChange={(e) => updateNode(id, { grouping: e.target.checked })}
          />
          Thousands separator
        </label>
      </div>
    </NodeShell>
  );
}

export const NODE_COMPONENTS = {
  calcAdd: CalcAddNode,
  calcFormat: CalcFormatNode,
};

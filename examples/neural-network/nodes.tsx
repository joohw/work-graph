import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { displayValue, trimFloat, type ExecData } from '../../src/calc/calc';
import { CalcContext } from '../../src/calc/context';
import { PixelArt } from '../../src/calc/PixelIcon';
import { InputHandles, NodeError, RunningBadge } from '../../src/calc/CalcNodes';

const ICON_ADD = ['.......', '...#...', '...#...', '#######', '...#...', '...#...', '.......'];
const ICON_FORMAT = ['##....#', '##...#.', '....#..', '...#...', '..#....', '.#...##', '#....##'];
const ICON_EXEC = ['#......', '.#.....', '..#....', '.#.....', '#......', '.......', '#####..'];

// 格式化 settings: the number of decimals and whether thousands are grouped.
interface FormatData {
  precision: number;
  grouping: boolean;
}

// 加法: the sum of all connected inputs.
export function CalcAddNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType="calcAdd" />
      <span className="calc-title">
        <PixelArt rows={ICON_ADD} />
        加法 +
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{typeof out === 'number' ? String(trimFloat(out)) : '—'}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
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
        <PixelArt rows={ICON_FORMAT} />
        格式化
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
      <InputHandles id={id} nodeType="calcExec" />
      <span className="calc-title">
        <PixelArt rows={ICON_EXEC} />
        执行
        <RunningBadge running={isRunning} />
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

export const NODE_COMPONENTS = {
  calcAdd: CalcAddNode,
  calcFormat: CalcFormatNode,
  calcExec: CalcExecNode,
};

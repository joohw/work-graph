import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { displayValue } from '../../src/calc/calc';
import { CalcContext } from '../../src/calc/context';
import { PixelArt } from '../../src/calc/PixelIcon';
import { NodeSelect } from '../../src/calc/NodeSelect';
import { InputHandles, NodeElapsed, NodeError, RunningBadge } from '../../src/calc/CalcNodes';

const ICON_MATRIX = ['.......', '##...##', '##...##', '.......', '##...##', '##...##', '.......'];
const ICON_TRANSPOSE = ['#######', '...#...', '...#...', '...#...', '...#...', '...#...', '.......'];
const ICON_MATMUL = ['#.....#', '.#...#.', '..#.#..', '...#...', '..#.#..', '.#...#.', '#.....#'];
const ICON_MATADD = ['#######', '#......', '.#.....', '..#....', '.#.....', '#......', '#######'];
const ICON_ACTIVATE = ['.....##', '....#..', '...#...', '..#....', '.#.....', '##.....', '.......'];

// 矩阵 settings: rows separated by ';', elements by spaces or commas.
interface MatrixData {
  label?: string;
  text: string;
}

type ActivationName = 'sigmoid' | 'relu' | 'tanh' | 'softmax';

interface ActivateData {
  fn: ActivationName;
}

// 矩阵: a matrix typed as rows separated by ';', elements by spaces or commas.
export function CalcMatrixNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<MatrixData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        <PixelArt rows={ICON_MATRIX} />
        {d.label ?? '矩阵'}
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <input
        className="nodrag calc-input"
        spellCheck={false}
        placeholder="1 0; 0 1"
        value={d.text ?? ''}
        onChange={(e) => updateNode(id, { text: e.target.value })}
      />
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 转置: the transpose of its single matrix input.
export function CalcTransposeNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <Handle id="in" type="target" position={Position.Left} />
      <span className="calc-title">
        <PixelArt rows={ICON_TRANSPOSE} />
        转置
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

const ACTIVATION_OPTIONS: ActivationName[] = ['sigmoid', 'relu', 'tanh', 'softmax'];

// 激活: applies a function to every element of its input, a number or a matrix.
export function CalcActivateNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<ActivateData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <Handle id="in" type="target" position={Position.Left} />
      <span className="calc-title">
        <PixelArt rows={ICON_ACTIVATE} />
        激活函数
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <NodeSelect
        label="函数"
        value={d.fn ?? 'sigmoid'}
        options={ACTIVATION_OPTIONS.map((f) => ({ value: f, label: f }))}
        onChange={(fn) => updateNode(id, { fn: fn as ActivationName })}
      />
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 矩阵乘: A × B, where A is the first input and B the second.
export function CalcMatMulNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType="calcMatMul" />
      <span className="calc-title">
        <PixelArt rows={ICON_MATMUL} />
        矩阵乘 · A×B
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 矩阵加: the element-wise sum of all connected matrices.
export function CalcMatAddNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType="calcMatAdd" />
      <span className="calc-title">
        <PixelArt rows={ICON_MATADD} />
        矩阵加
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

export const NODE_COMPONENTS = {
  calcMatrix: CalcMatrixNode,
  calcTranspose: CalcTransposeNode,
  calcMatMul: CalcMatMulNode,
  calcMatAdd: CalcMatAddNode,
  calcActivate: CalcActivateNode,
};

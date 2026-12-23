import { useContext } from 'react';
import { type NodeProps } from '@xyflow/react';
import { displayValue } from '../../src/calc/calc';
import { CalcContext } from '../../src/calc/context';
import { NodeSelect } from '../../src/calc/NodeSelect';
import { NodeShell } from '../../src/calc/NodeShell';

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
  const { values, updateNode } = useContext(CalcContext);
  const d = data as Partial<MatrixData>;
  return (
    <NodeShell id={id} type="calcMatrix" data={(data ?? {}) as Record<string, unknown>} title="矩阵" icon={ICON_MATRIX}>
      <input
        className="nodrag calc-input"
        spellCheck={false}
        placeholder="1 0; 0 1"
        value={d.text ?? ''}
        onChange={(e) => updateNode(id, { text: e.target.value })}
      />
      <output className="calc-output">{displayValue(values[id])}</output>
    </NodeShell>
  );
}

// 转置: the transpose of its single matrix input.
export function CalcTransposeNode({ id, data }: NodeProps) {
  return (
    <NodeShell id={id} type="calcTranspose" data={(data ?? {}) as Record<string, unknown>} title="转置" icon={ICON_TRANSPOSE} showOutput />
  );
}

const ACTIVATION_OPTIONS: ActivationName[] = ['sigmoid', 'relu', 'tanh', 'softmax'];

// 激活: applies a function to every element of its input, a number or a matrix.
export function CalcActivateNode({ id, data }: NodeProps) {
  const { values, updateNode } = useContext(CalcContext);
  const d = data as Partial<ActivateData>;
  return (
    <NodeShell id={id} type="calcActivate" data={(data ?? {}) as Record<string, unknown>} title="激活函数" icon={ICON_ACTIVATE}>
      <NodeSelect
        label="函数"
        value={d.fn ?? 'sigmoid'}
        options={ACTIVATION_OPTIONS.map((f) => ({ value: f, label: f }))}
        onChange={(fn) => updateNode(id, { fn: fn as ActivationName })}
      />
      <output className="calc-output">{displayValue(values[id])}</output>
    </NodeShell>
  );
}

// 矩阵乘: A × B, where A is the first input and B the second.
export function CalcMatMulNode({ id, data }: NodeProps) {
  return (
    <NodeShell id={id} type="calcMatMul" data={(data ?? {}) as Record<string, unknown>} title="矩阵乘 · A×B" icon={ICON_MATMUL} showOutput />
  );
}

// 矩阵加: the element-wise sum of all connected matrices.
export function CalcMatAddNode({ id, data }: NodeProps) {
  return (
    <NodeShell id={id} type="calcMatAdd" data={(data ?? {}) as Record<string, unknown>} title="矩阵加" icon={ICON_MATADD} showOutput />
  );
}

export const NODE_COMPONENTS = {
  calcMatrix: CalcMatrixNode,
  calcTranspose: CalcTransposeNode,
  calcMatMul: CalcMatMulNode,
  calcMatAdd: CalcMatAddNode,
  calcActivate: CalcActivateNode,
};

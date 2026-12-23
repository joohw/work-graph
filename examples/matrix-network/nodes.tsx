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

// Matrix settings: rows separated by ';', elements by spaces or commas.
interface MatrixData {
  label?: string;
  text: string;
}

type ActivationName = 'sigmoid' | 'relu' | 'tanh' | 'softmax';

interface ActivateData {
  fn: ActivationName;
}

// Matrix: a matrix typed as rows separated by ';', elements by spaces or commas.
export function CalcMatrixNode({ id, data }: NodeProps) {
  const { values, updateNode, readOnly } = useContext(CalcContext);
  const d = data as Partial<MatrixData>;
  return (
    <NodeShell id={id} type="calcMatrix" data={(data ?? {}) as Record<string, unknown>} title="Matrix" icon={ICON_MATRIX}>
      <input
        className="nodrag calc-input"
        spellCheck={false}
        placeholder="1 0; 0 1"
        disabled={readOnly}
        value={d.text ?? ''}
        onChange={(e) => updateNode(id, { text: e.target.value })}
      />
      <output className="calc-output">{displayValue(values[id])}</output>
    </NodeShell>
  );
}

// Transpose: the transpose of its single matrix input.
export function CalcTransposeNode({ id, data }: NodeProps) {
  return (
    <NodeShell id={id} type="calcTranspose" data={(data ?? {}) as Record<string, unknown>} title="Transpose" icon={ICON_TRANSPOSE} showOutput />
  );
}

const ACTIVATION_OPTIONS: ActivationName[] = ['sigmoid', 'relu', 'tanh', 'softmax'];

// Activation: applies a function to every element of its input, a number or a matrix.
export function CalcActivateNode({ id, data }: NodeProps) {
  const { values, updateNode, readOnly } = useContext(CalcContext);
  const d = data as Partial<ActivateData>;
  return (
    <NodeShell id={id} type="calcActivate" data={(data ?? {}) as Record<string, unknown>} title="Activation" icon={ICON_ACTIVATE}>
      <NodeSelect
        label="Function"
        value={d.fn ?? 'sigmoid'}
        options={ACTIVATION_OPTIONS.map((f) => ({ value: f, label: f }))}
        disabled={readOnly}
        onChange={(fn) => updateNode(id, { fn: fn as ActivationName })}
      />
      <output className="calc-output">{displayValue(values[id])}</output>
    </NodeShell>
  );
}

// MatMul: A × B, where A is the first input and B the second.
export function CalcMatMulNode({ id, data }: NodeProps) {
  return (
    <NodeShell id={id} type="calcMatMul" data={(data ?? {}) as Record<string, unknown>} title="MatMul · A×B" icon={ICON_MATMUL} showOutput />
  );
}

// MatAdd: the element-wise sum of all connected matrices.
export function CalcMatAddNode({ id, data }: NodeProps) {
  return (
    <NodeShell id={id} type="calcMatAdd" data={(data ?? {}) as Record<string, unknown>} title="MatAdd" icon={ICON_MATADD} showOutput />
  );
}

export const NODE_COMPONENTS = {
  calcMatrix: CalcMatrixNode,
  calcTranspose: CalcTransposeNode,
  calcMatMul: CalcMatMulNode,
  calcMatAdd: CalcMatAddNode,
  calcActivate: CalcActivateNode,
};

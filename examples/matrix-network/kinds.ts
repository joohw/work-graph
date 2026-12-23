import type { KindSpec } from '../../engine/registry';
import { activate, addMatrices, asMatrix, multiply, parseMatrix, transpose } from '../../engine/values';

// The kinds of the matrix network use case. Each use case keeps its own copy of the calculator kinds it needs.
export const KINDS: KindSpec[] = [
  {
    type: 'calcMatrix',
    label: 'Matrix',
    role: 'compute',
    inputs: [],
    output: 'matrix',
    defaultData: { label: 'Matrix', text: '1 0; 0 1' },
    compute: (data) => parseMatrix(typeof data.text === 'string' ? data.text : ''),
  },
  {
    type: 'calcTranspose',
    label: 'Transpose',
    role: 'compute',
    inputs: [{ id: 'in', type: 'matrix' }],
    output: 'matrix',
    defaultData: {},
    compute: (_data, [a]) => transpose(asMatrix(a, 'Transpose')),
  },
  {
    type: 'calcMatMul',
    label: 'MatMul',
    role: 'compute',
    inputs: [
      { id: 'a', type: 'matrix' },
      { id: 'b', type: 'matrix' },
    ],
    output: 'matrix',
    defaultData: {},
    compute: (_data, [a, b]) => multiply(asMatrix(a, 'MatMul'), asMatrix(b, 'MatMul')),
  },
  {
    type: 'calcMatAdd',
    label: 'MatAdd',
    role: 'compute',
    inputs: [],
    variadic: 'matrix',
    output: 'matrix',
    defaultData: {},
    compute: (_data, inputs) => {
      if (inputs.length === 0) throw new Error('MatAdd needs at least 1 input');
      return addMatrices(inputs.map((v) => asMatrix(v, 'MatAdd')));
    },
  },
  {
    type: 'calcActivate',
    label: 'Activation',
    role: 'compute',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'any',
    defaultData: { fn: 'sigmoid' },
    compute: (data, [a]) => activate(a, typeof data.fn === 'string' ? data.fn : 'sigmoid'),
  },
];

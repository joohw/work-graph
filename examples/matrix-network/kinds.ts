import type { KindSpec } from '../../engine/registry';
import { activate, addMatrices, asMatrix, multiply, parseMatrix, transpose } from '../../engine/values';

// The kinds of the matrix network use case. Each use case keeps its own copy of the calculator kinds it needs.
export const KINDS: KindSpec[] = [
  {
    type: 'calcMatrix',
    label: '矩阵',
    role: 'compute',
    inputs: [],
    output: 'matrix',
    defaultData: { label: '矩阵', text: '1 0; 0 1' },
    compute: (data) => parseMatrix(typeof data.text === 'string' ? data.text : ''),
  },
  {
    type: 'calcTranspose',
    label: '转置',
    role: 'compute',
    inputs: [{ id: 'in', type: 'matrix' }],
    output: 'matrix',
    defaultData: {},
    compute: (_data, [a]) => transpose(asMatrix(a, '转置')),
  },
  {
    type: 'calcMatMul',
    label: '矩阵乘',
    role: 'compute',
    inputs: [
      { id: 'a', type: 'matrix' },
      { id: 'b', type: 'matrix' },
    ],
    output: 'matrix',
    defaultData: {},
    compute: (_data, [a, b]) => multiply(asMatrix(a, '矩阵乘'), asMatrix(b, '矩阵乘')),
  },
  {
    type: 'calcMatAdd',
    label: '矩阵加',
    role: 'compute',
    inputs: [],
    variadic: 'matrix',
    output: 'matrix',
    defaultData: {},
    compute: (_data, inputs) => {
      if (inputs.length === 0) throw new Error('矩阵加需要至少 1 个输入');
      return addMatrices(inputs.map((v) => asMatrix(v, '矩阵加')));
    },
  },
  {
    type: 'calcActivate',
    label: '激活函数',
    role: 'compute',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'any',
    defaultData: { fn: 'sigmoid' },
    compute: (data, [a]) => activate(a, typeof data.fn === 'string' ? data.fn : 'sigmoid'),
  },
];

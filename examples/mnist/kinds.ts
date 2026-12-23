import { flagOf, type KindSpec } from '../../engine/registry';
import { activate, addMatrices, argmax, asMatrix, multiply } from '../../engine/values';

// Board size of the Draw node: a square grid, read out row by row.
export const DRAW_SIZE = 28;
export const DRAW_PIXELS = DRAW_SIZE * DRAW_SIZE;

// The kinds of the MNIST use case. Each use case keeps its own copy of the calculator kinds it needs.
export const KINDS: KindSpec[] = [
  {
    type: 'calcLoad',
    label: 'Load',
    role: 'load',
    inputs: [],
    defaultData: { file: '', keys: [] },
  },
  {
    type: 'calcDraw',
    label: 'Draw',
    role: 'compute',
    inputs: [],
    output: 'matrix',
    defaultData: { pixels: new Array<number>(DRAW_PIXELS).fill(0) },
    compute: (data) => {
      const pixels = Array.isArray(data.pixels) ? data.pixels : [];
      return [Array.from({ length: DRAW_PIXELS }, (_, i) => (pixels[i] ? 1 : 0))];
    },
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
  {
    type: 'calcArgmax',
    label: 'Argmax',
    role: 'compute',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'number',
    defaultData: {},
    compute: (_data, [a]) => argmax(a),
  },
];

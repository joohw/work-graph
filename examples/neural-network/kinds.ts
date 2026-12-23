import { flagOf, numberOf, type KindSpec } from '../../engine/registry';
import { asNumber, formatNumber, trimFloat } from '../../engine/values';

// The kinds of the neural network use case. Each use case keeps its own copy of the calculator kinds it needs.
export const KINDS: KindSpec[] = [
  {
    type: 'calcAdd',
    label: 'Add',
    role: 'compute',
    inputs: [],
    variadic: 'number',
    output: 'number',
    defaultData: {},
    compute: (_data, inputs) => trimFloat(inputs.reduce<number>((sum, v) => sum + asNumber(v, 'Add'), 0)),
  },
  {
    type: 'calcFormat',
    label: 'Format',
    role: 'compute',
    inputs: [{ id: 'in', type: 'number' }],
    output: 'text',
    defaultData: { precision: 2, grouping: true },
    compute: (data, [v]) =>
      formatNumber(asNumber(v, 'Format'), numberOf(data, 'precision', 2), flagOf(data, 'grouping', true)),
  },
];

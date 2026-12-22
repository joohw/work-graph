import { flagOf, numberOf, type KindSpec } from '../../engine/registry';
import { asNumber, formatNumber, trimFloat } from '../../engine/values';

// The kinds of the neural network use case. Each use case keeps its own copy of the calculator kinds it needs.
export const KINDS: KindSpec[] = [
  {
    type: 'calcAdd',
    label: '加法',
    role: 'compute',
    inputs: [],
    variadic: 'number',
    output: 'number',
    defaultData: {},
    compute: (_data, inputs) => trimFloat(inputs.reduce<number>((sum, v) => sum + asNumber(v, '加法'), 0)),
  },
  {
    type: 'calcFormat',
    label: '格式化',
    role: 'compute',
    inputs: [{ id: 'in', type: 'number' }],
    output: 'text',
    defaultData: { precision: 2, grouping: true },
    compute: (data, [v]) =>
      formatNumber(asNumber(v, '格式化'), numberOf(data, 'precision', 2), flagOf(data, 'grouping', true)),
  },
  {
    type: 'calcExec',
    label: '执行',
    role: 'compute',
    inputs: [],
    variadic: 'any',
    output: 'any',
    defaultData: { label: '执行', code: 'return inputs.reduce((sum, v) => sum + Number(v), 0);', timeoutMs: 10000 },
    compute: (data, inputs, ctx) =>
      ctx.runExec(typeof data.code === 'string' ? data.code : '', inputs, numberOf(data, 'timeoutMs', 10000)),
  },
];

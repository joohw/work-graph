import {
  activate,
  addMatrices,
  argmax,
  asMatrix,
  asNumber,
  clampDelay,
  formatNumber,
  multiply,
  parseMatrix,
  transpose,
  trimFloat,
} from './values';
import type { ConnectorRetry, Context, PortType, Value } from './types';

export type Data = Record<string, unknown>;

// What a kind does in a run. Compute kinds have ports and a compute function. The other roles are handled by the
// graph runner: a load node has one output per key, a block runs an inner graph, boundary nodes are its ports.
export type Role = 'compute' | 'connector' | 'load' | 'block' | 'boundaryIn' | 'boundaryOut' | 'testInput' | 'note' | 'preview';

export interface InputSpec {
  id: string;
  type: PortType;
}

// Capability metadata for a connector kind. The authoring surface is still a normal node; the metadata is used by
// runtimes/workers and future UI configuration.
export interface ConnectorSpec {
  driver: string;
  operation?: string;
  effects: boolean;
  idempotency?: 'none' | 'key' | 'natural';
  timeoutMs?: number;
  retry?: ConnectorRetry;
  secretRefs?: string[];
}

export interface KindSpec {
  type: string;
  role: Role;
  // Fixed input ports, in order.
  inputs: InputSpec[];
  // Type of the numbered inputs `in-0`, `in-1`, ...: each wire into them is one argument, in port order.
  variadic?: PortType;
  // Type of the single output port, `out`.
  output?: PortType;
  defaultData: Data;
  compute?: (data: Data, inputs: Value[], ctx: Context) => Value | Promise<Value>;
  // Time the node takes on the run timeline, in milliseconds. The engine does not wait for it.
  wait?: (data: Data) => number;
  // Connector capability metadata for role='connector'.
  connector?: ConnectorSpec;
}

const DRAW_PIXELS = 28 * 28;
const HTTP_RETRY: ConnectorRetry = { maxAttempts: 3, backoffMs: 250 };

const PORT_TYPES: PortType[] = ['number', 'matrix', 'text', 'any'];

export function numberOf(data: Data, key: string, fallback: number): number {
  const v = data[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function flagOf(data: Data, key: string, fallback: boolean): boolean {
  const v = data[key];
  return typeof v === 'boolean' ? v : fallback;
}

// Port type of a boundary node, from its `type` setting. An unknown type is any.
export function portTypeOf(data: Data): PortType {
  return PORT_TYPES.find((p) => p === data.type) ?? 'any';
}

export const KINDS: KindSpec[] = [
  {
    type: 'calcNumber',
    role: 'compute',
    inputs: [],
    output: 'number',
    defaultData: { value: 1, initial: 1 },
    compute: (data) => numberOf(data, 'value', 0),
  },
  {
    type: 'calcMatrix',
    role: 'compute',
    inputs: [],
    output: 'matrix',
    defaultData: { text: '1 0; 0 1' },
    compute: (data) => parseMatrix(typeof data.text === 'string' ? data.text : ''),
  },
  {
    type: 'calcDraw',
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
    type: 'calcLoad',
    role: 'load',
    inputs: [],
    defaultData: { file: '', keys: [] },
  },
  {
    type: 'calcAdd',
    role: 'compute',
    inputs: [],
    variadic: 'number',
    output: 'number',
    defaultData: {},
    compute: (_data, inputs) => trimFloat(inputs.reduce<number>((sum, v) => sum + asNumber(v, '加法'), 0)),
  },
  {
    type: 'calcMatAdd',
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
    type: 'calcMatMul',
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
    type: 'calcTranspose',
    role: 'compute',
    inputs: [{ id: 'in', type: 'matrix' }],
    output: 'matrix',
    defaultData: {},
    compute: (_data, [a]) => transpose(asMatrix(a, '转置')),
  },
  {
    type: 'calcActivate',
    role: 'compute',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'any',
    defaultData: { fn: 'sigmoid' },
    compute: (data, [a]) => activate(a, typeof data.fn === 'string' ? data.fn : 'sigmoid'),
  },
  {
    type: 'calcArgmax',
    role: 'compute',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'number',
    defaultData: {},
    compute: (_data, [a]) => argmax(a),
  },
  {
    type: 'calcFormat',
    role: 'compute',
    inputs: [{ id: 'in', type: 'number' }],
    output: 'text',
    defaultData: { precision: 2, grouping: true },
    compute: (data, [v]) =>
      formatNumber(asNumber(v, '格式化'), numberOf(data, 'precision', 2), flagOf(data, 'grouping', true)),
  },
  {
    type: 'calcDelay',
    role: 'compute',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'any',
    defaultData: { ms: 1000 },
    compute: (_data, [v]) => v,
    wait: (data) => clampDelay(numberOf(data, 'ms', 0)),
  },
  {
    type: 'calcExec',
    role: 'compute',
    inputs: [],
    variadic: 'any',
    output: 'any',
    defaultData: { code: 'return inputs.reduce((sum, v) => sum + Number(v), 0);', timeoutMs: 10000 },
    compute: (data, inputs, ctx) =>
      ctx.runExec(typeof data.code === 'string' ? data.code : '', inputs, numberOf(data, 'timeoutMs', 10000)),
  },
  {
    type: 'httpRequest',
    role: 'connector',
    inputs: [],
    variadic: 'text',
    output: 'text',
    defaultData: { label: 'HTTP 请求', method: 'GET', url: '', headers: {}, body: '', timeoutMs: 10000 },
    connector: {
      driver: 'http',
      operation: 'request',
      effects: true,
      idempotency: 'key',
      timeoutMs: 10000,
      retry: HTTP_RETRY,
    },
    compute: (data, inputs, ctx) => {
      const timeoutMs = Math.max(1, Math.round(numberOf(data, 'timeoutMs', 10000)));
      return ctx.runConnector({
        kind: 'httpRequest',
        driver: 'http',
        operation: 'request',
        data,
        inputs,
        timeoutMs,
        retry: HTTP_RETRY,
        idempotency: 'key',
        ...(ctx.control?.signal ? { signal: ctx.control.signal } : {}),
      });
    },
  },
  {
    type: 'preview',
    role: 'preview',
    inputs: [{ id: 'in', type: 'text' }],
    defaultData: { label: '预览', format: 'markdown' },
    compute: (_data, [value]) => value,
  },
  {
    type: 'cluster',
    role: 'block',
    inputs: [],
    defaultData: { label: 'Cluster' },
  },
  {
    type: 'graphRef',
    role: 'block',
    inputs: [],
    defaultData: { path: '' },
  },
  {
    type: 'boundaryIn',
    role: 'boundaryIn',
    inputs: [],
    defaultData: { label: '', type: 'any' },
  },
  {
    type: 'boundaryOut',
    role: 'boundaryOut',
    inputs: [],
    defaultData: { label: '', type: 'any' },
    compute: (_data, [v]) => v,
  },
  {
    type: 'calcTestInput',
    role: 'testInput',
    inputs: [],
    defaultData: { value: 0, port: '' },
  },
  {
    type: 'note',
    role: 'note',
    inputs: [],
    defaultData: { text: '' },
  },
];

const BY_TYPE = new Map(KINDS.map((k) => [k.type, k] as const));

export function kindOf(type: string | undefined): KindSpec | undefined {
  return BY_TYPE.get(type ?? '');
}

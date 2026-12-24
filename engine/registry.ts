import { clampDelay } from './values';
import type { ConnectorRetry, Context, PortType, Value } from './types';

export type Data = Record<string, unknown>;

// What a kind does in a run. Compute kinds have ports and a compute function. The other roles are handled by the
// graph runner: a load node has one output per key, a block runs an inner graph, boundary nodes are its ports.
export type Role =
  | 'compute'
  | 'connector'
  | 'load'
  | 'block'
  | 'boundaryIn'
  | 'boundaryOut'
  | 'testInput'
  | 'preview'
  | 'trigger'
  | 'triggerExit';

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

export interface SelectOption {
  value: string;
  label?: string;
}

export type ControlOption = string | SelectOption;

// Declarative UI controls rendered inside the fixed node shell (Tier 1 + fallback editors).
export type NodeControlSpec =
  | { type: 'number'; field: string; label?: string; min?: number; max?: number; step?: number; small?: boolean }
  | { type: 'slider'; field: string; label?: string; min: number; max: number; step?: number; unit?: string }
  | { type: 'segmented'; field: string; label?: string; options: ControlOption[] }
  | { type: 'select'; field: string; label?: string; placeholder?: string; options: ControlOption[] }
  | { type: 'text'; field: string; label?: string; placeholder?: string }
  | { type: 'textarea'; field: string; label?: string; placeholder?: string; rows?: number }
  | { type: 'checkbox'; field: string; label?: string }
  | { type: 'output'; label?: string; format?: 'value' | 'text' | 'markdown' | 'html' }
  | { type: 'markdown'; field?: string; label?: string; content?: string }
  | { type: 'html'; field?: string; label?: string; content?: string }
  | { type: 'json'; field?: string; label?: string };

export interface NodeUISpec {
  controls?: NodeControlSpec[];
  showOutput?: boolean;
  width?: 'default' | 'wide';
  // Minimum node height in px, or 'auto' to derive it from the number of ports. Project-defined kinds without a
  // height default to 180px; a number overrides the default and 'auto' keeps (ports + 1) * 18px as the minimum.
  // MAX_NODE_HEIGHT is the built-in upper bound for both the manifest value and canvas drag-resizing.
  height?: 'auto' | number;
}

export const MAX_NODE_HEIGHT = 960;

export interface KindSpec {
  type: string;
  // Optional version and content hash for project-defined dynamic kinds.
  version?: number | string;
  hash?: string;
  // Name shown in the add-node menu.
  label: string;
  role: Role;
  // Optional 7x7 pixel art rows ('#' for lit pixels) used in the node title and menu.
  icon?: string[];
  // Optional declarative UI specification for the node's content area inside NodeShell.
  ui?: NodeUISpec;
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

const PORT_TYPES: PortType[] = ['number', 'matrix', 'text', 'any'];
const HTTP_RETRY: ConnectorRetry = { maxAttempts: 3, backoffMs: 250 };

export function numberOf(data: Data, key: string, fallback: number): number {
  const v = data[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function flagOf(data: Data, key: string, fallback: boolean): boolean {
  const v = data[key];
  return typeof v === 'boolean' ? v : fallback;
}

// Port type of a boundary node, from its `type` setting. An unknown type is any.
export function portTypeOf(data: Data): PortType {
  return PORT_TYPES.find((p) => p === data.type) ?? 'any';
}

// The built-in kinds: the ones every project has, whatever its use case. Use-case kinds live in examples/<name>/.
export const SYSTEM_KINDS: KindSpec[] = [
  {
    type: 'boundaryIn',
    label: '入口',
    role: 'boundaryIn',
    inputs: [],
    defaultData: { label: '入口', type: 'any' },
  },
  {
    type: 'boundaryOut',
    label: '出口',
    role: 'boundaryOut',
    inputs: [{ id: 'in', type: 'any' }],
    defaultData: { label: '出口', type: 'any' },
    compute: (_data, [v]) => v,
  },
  {
    type: 'calcNumber',
    label: '数字',
    role: 'compute',
    inputs: [],
    output: 'number',
    defaultData: { label: '数字', value: 1, initial: 1 },
    compute: (data) => numberOf(data, 'value', 0),
  },
  {
    type: 'calcText',
    label: '文本',
    role: 'compute',
    inputs: [],
    output: 'text',
    defaultData: { label: '文本', value: '', initial: '' },
    compute: (data) => (typeof data.value === 'string' ? data.value : ''),
  },
  {
    type: 'calcDelay',
    label: '延迟',
    role: 'compute',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'any',
    defaultData: { label: '延迟', ms: 1000 },
    compute: (_data, [v]) => v,
    wait: (data) => clampDelay(numberOf(data, 'ms', 0)),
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
  {
    type: 'httpRequest',
    label: 'HTTP 请求',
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
    label: '预览',
    role: 'preview',
    inputs: [{ id: 'in', type: 'text' }],
    defaultData: { label: '预览', format: 'markdown' },
    compute: (_data, [value]) => value,
  },
  {
    type: 'graphRef',
    label: '子图',
    role: 'block',
    inputs: [],
    defaultData: { path: '' },
  },
  {
    type: 'calcTestInput',
    label: '测试输入',
    role: 'testInput',
    inputs: [],
    defaultData: { label: '测试输入', value: 1, port: '' },
  },
  {
    type: 'cluster',
    label: '集群',
    role: 'block',
    inputs: [],
    defaultData: { label: 'Cluster' },
  },
  {
    type: 'triggerTimer',
    label: '定时触发',
    role: 'trigger',
    inputs: [],
    output: 'text',
    defaultData: { label: '定时触发', intervalSec: 60, enabled: true },
  },
  {
    type: 'triggerWebhook',
    label: 'Webhook',
    role: 'trigger',
    inputs: [],
    output: 'text',
    defaultData: { label: 'Webhook', token: '', samplePayload: '{}' },
  },
  {
    type: 'triggerExit',
    label: '退出节点',
    role: 'triggerExit',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'any',
    defaultData: { label: '退出节点', onlyTruthy: false },
  },
];

// The kind a node type names in the given table. Kinds are resolved per run: a project sees the system kinds
// plus those of its use case.
export function kindOf(kinds: readonly KindSpec[], type: string | undefined): KindSpec | undefined {
  return kinds.find((k) => k.type === type);
}

import type { Edge, Node } from '@xyflow/react';
import { newId } from '../../engine/document';
import { BOUNDARY_IN, CLUSTER, clusterPorts } from '../graph/boundary';
import { GRAPH_REF } from '../graphRef';

// Node kinds for the small calculator. They are ordinary React Flow nodes, so they save and load with the graph.
// Values are computed by the engine (engine/) behind the local backend; this file holds the shared constants and types.
export const CALC_NUMBER = 'calcNumber';
export const CALC_ADD = 'calcAdd';
export const CALC_FORMAT = 'calcFormat';
export const CALC_DELAY = 'calcDelay';
export const CALC_EXEC = 'calcExec';
export const HTTP_REQUEST = 'httpRequest';
export const CALC_MATRIX = 'calcMatrix';
export const CALC_TRANSPOSE = 'calcTranspose';
export const CALC_MATMUL = 'calcMatMul';
export const CALC_MATADD = 'calcMatAdd';
export const CALC_ACTIVATE = 'calcActivate';
export const CALC_DRAW = 'calcDraw';
export const CALC_LOAD = 'calcLoad';
export const CALC_ARGMAX = 'calcArgmax';
export const PREVIEW = 'preview';
export const CALC_TEST_INPUT = 'calcTestInput';

export interface NumberData {
  label?: string;
  value: number;
  // Default value. Reset restores the node to this value; it never changes on its own.
  initial: number;
}

export interface TestInputData {
  label?: string;
  // Value given to the 入口 it is bound to when the graph is tested.
  value: number;
  // Id of the 入口 node in this graph that receives the value. Empty while unbound.
  port: string;
}

export interface FormatData {
  precision: number;
  grouping: boolean;
}

export type PreviewFormat = 'markdown' | 'text' | 'html';

export interface PreviewData {
  label?: string;
  format?: PreviewFormat;
}

export interface DelayData {
  label?: string;
  // Time the input waits before it is passed on, in milliseconds.
  ms: number;
}

export interface ExecData {
  label?: string;
  // Body of a function that receives the input values as `inputs` and returns the output.
  code: string;
}

export interface HttpRequestData {
  label?: string;
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface MatrixData {
  label?: string;
  // Rows separated by ';', elements by spaces or commas, e.g. "1 0; 0 1".
  text: string;
}

export type Matrix = number[][];

// Elementwise function applied by the activation node.
export type ActivationName = 'sigmoid' | 'relu' | 'tanh' | 'softmax';

export interface ActivateData {
  fn: ActivationName;
}

export interface LoadKey {
  // Stable id, used as this key's output handle, so edges stay attached when other keys are removed.
  id: string;
  // Name of the matrix inside the file.
  key: string;
}

export interface LoadData {
  // A JSON file in weights/, and the matrices read from it. Each key is one output.
  file: string;
  keys: LoadKey[];
}

export const DRAW_SIZE = 28;
export const DRAW_PIXELS = DRAW_SIZE * DRAW_SIZE;

export interface DrawData {
  // Ink in row order: 1 for a painted cell, 0 for an empty one. DRAW_PIXELS long.
  pixels: number[];
}

export type CalcValue = number | string | Matrix | undefined;

// Text shown on a node for a value. A matrix is shown by its shape only (rows×columns), never its elements.
export function displayValue(v: CalcValue): string {
  if (v === undefined) return '—';
  if (typeof v === 'number') return String(trimFloat(v));
  if (typeof v === 'string') return v;
  return `${v.length}×${v[0]?.length ?? 0}`;
}

export interface CalcTiming {
  // When the node has all its inputs, in milliseconds after a run starts.
  start: number;
  // When its value is ready. Only a delay node has end later than start.
  end: number;
}

// The backend's answer to a run: one value, one timing, and at most one error per node.
export interface RunResult {
  values: Record<string, CalcValue>;
  timing: Record<string, CalcTiming>;
  errors: Record<string, string>;
  // Keys of nodes that failed on their own computation (blocked nodes are not included).
  failed?: string[];
}

export const MAX_DELAY_MS = 60000;

export function clampDelay(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.min(MAX_DELAY_MS, Math.max(0, Math.round(ms)));
}

export const MAX_PRECISION = 6;

export function clampPrecision(p: number): number {
  if (!Number.isFinite(p)) return 0;
  return Math.min(MAX_PRECISION, Math.max(0, Math.round(p)));
}

// Drop binary floating-point noise, e.g. 0.1 + 0.2 -> 0.3.
export function trimFloat(n: number): number {
  return Number(n.toPrecision(12));
}

export function formatNumber(value: number, precision: number, grouping: boolean): string {
  const digits = clampPrecision(precision);
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: grouping,
  }).format(value);
}

// Reset: every number node returns to its initial value.
export function resetNumbers(nodes: Node[]): Node[] {
  return nodes.map((n) => {
    if (n.type !== CALC_NUMBER) return n;
    const d = n.data as Partial<NumberData>;
    return { ...n, data: { ...n.data, value: d.initial ?? 0 } };
  });
}

// How many incoming edges a node accepts.
// none: no inputs (a source). single: at most one input. multi: any number of inputs.
// named: a fixed set of inputs, each on its own handle listed in inputHandles.
export type InputMode = 'none' | 'single' | 'multi' | 'named';

// One entry per calculator node kind: the single place that says what a kind is called in the palette,
// what it accepts, and what a new node starts with. The browser draws kinds from this table; the backend
// computes them from its own table keyed by the same `type`. A new kind needs an entry here, a compute
// function on the backend, and a component in the browser.
export interface NodeKind {
  type: string;
  // Name shown in the palette.
  label: string;
  inputs: InputMode;
  // The handles of a named kind, in order.
  inputHandles?: string[];
  // Whether the palette offers this kind. Kinds that are not offered still load and compute.
  palette: boolean;
  defaultData: Record<string, unknown>;
}

// Palette order follows this table.
export const NODE_KINDS: NodeKind[] = [
  { type: CALC_NUMBER, label: '数字', inputs: 'none', palette: true, defaultData: { label: '数字', value: 1, initial: 1 } },
  { type: CALC_ADD, label: '加法', inputs: 'multi', palette: true, defaultData: {} },
  { type: CALC_FORMAT, label: '格式化', inputs: 'single', palette: true, defaultData: { precision: 2, grouping: true } },
  { type: PREVIEW, label: '预览', inputs: 'single', palette: true, defaultData: { label: '预览', format: 'markdown' } },
  { type: CALC_DELAY, label: '延迟', inputs: 'single', palette: true, defaultData: { label: '延迟', ms: 1000 } },
  {
    type: CALC_EXEC,
    label: '执行',
    inputs: 'multi',
    palette: true,
    defaultData: { label: '执行', code: 'return inputs.reduce((sum, v) => sum + Number(v), 0);' },
  },
  {
    type: HTTP_REQUEST,
    label: 'HTTP 请求',
    inputs: 'multi',
    palette: true,
    defaultData: {
      label: 'HTTP 请求',
      method: 'GET',
      url: '',
      headers: {},
      body: '',
      timeoutMs: 10000,
    },
  },
  { type: CALC_MATRIX, label: '矩阵', inputs: 'none', palette: true, defaultData: { label: '矩阵', text: '1 0; 0 1' } },
  { type: CALC_TRANSPOSE, label: '转置', inputs: 'single', palette: true, defaultData: {} },
  // A×B: a is the left operand and b the right one. Both are fixed inputs, one wire each.
  { type: CALC_MATMUL, label: '矩阵乘', inputs: 'named', inputHandles: ['a', 'b'], palette: true, defaultData: {} },
  { type: CALC_MATADD, label: '矩阵加', inputs: 'multi', palette: true, defaultData: {} },
  { type: CALC_ACTIVATE, label: '激活', inputs: 'single', palette: true, defaultData: { fn: 'sigmoid' } },
  {
    type: CALC_DRAW,
    label: '画板',
    inputs: 'none',
    palette: true,
    defaultData: { pixels: new Array<number>(DRAW_PIXELS).fill(0) },
  },
  { type: CALC_LOAD, label: '读取', inputs: 'none', palette: true, defaultData: { file: '', keys: [] } },
  { type: CALC_ARGMAX, label: '取最大', inputs: 'single', palette: true, defaultData: {} },
  // Placed from the toolbar while a subgraph is open, not from the palette.
  {
    type: CALC_TEST_INPUT,
    label: '测试输入',
    inputs: 'none',
    palette: false,
    defaultData: { label: '测试输入', value: 1, port: '' },
  },
];

const KIND_BY_TYPE = new Map(NODE_KINDS.map((k) => [k.type, k] as const));

export function kindOf(type: string | undefined): NodeKind | undefined {
  return KIND_BY_TYPE.get(type ?? '');
}

// Non-calc nodes (default, placeholders) keep their existing behaviour: any number of inputs.
export function inputModeOf(type: string | undefined): InputMode {
  return kindOf(type)?.inputs ?? 'multi';
}

// Whether the node's inputs are named by handle: each edge lands on the port it names, and a port takes one edge.
export function hasNamedInputs(type: string | undefined): boolean {
  return type === GRAPH_REF || type === CLUSTER || inputModeOf(type) === 'named';
}

// Whether a new edge from source to target is allowed under the target's input rule.
export function canConnect(
  nodes: Node[],
  edges: Edge[],
  connection: { source: string | null; target: string | null; targetHandle?: string | null },
): boolean {
  const { source, target } = connection;
  if (!source || !target || source === target) return false;
  const targetNode = nodes.find((n) => n.id === target);
  if (!targetNode) return false;
  // A 入口 is only a source: nothing is wired into it.
  if (targetNode.type === BOUNDARY_IN) return false;
  // A 子图 input is one 入口: it must land on that port's handle, and takes one line.
  if (targetNode.type === GRAPH_REF) {
    const port = connection.targetHandle;
    return !!port && !edges.some((e) => e.target === target && e.targetHandle === port);
  }
  // A cluster input is one of its 入口 nodes, named by the handle, and takes one line.
  if (targetNode.type === CLUSTER) {
    const port = connection.targetHandle;
    const inputs = clusterPorts(targetNode.data).filter((p) => p.direction === 'in');
    return !!port && inputs.some((p) => p.id === port) && !edges.some((e) => e.target === target && e.targetHandle === port);
  }
  const mode = inputModeOf(targetNode.type);
  if (mode === 'named') {
    const port = connection.targetHandle;
    const handles = kindOf(targetNode.type)?.inputHandles ?? [];
    return !!port && handles.includes(port) && !edges.some((e) => e.target === target && e.targetHandle === port);
  }
  if (mode === 'none') return false;
  if (mode === 'single' && edges.some((e) => e.target === target)) return false;
  return true;
}

// Handle id shared by a test input and the 入口 it feeds. Both handles are hidden and cannot be connected.
export const TEST_HANDLE = 'test';

// Dashed line from each bound test input to its 入口. It is derived from the node data each render: it is
// never saved, and it cannot be selected or removed.
export function testBindingEdges(nodes: Node[]): Edge[] {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  return nodes.flatMap((n): Edge[] => {
    const port = (n.data as Partial<TestInputData>).port ?? '';
    const entry = byId.get(port);
    if (n.type !== CALC_TEST_INPUT || !entry || entry.type !== BOUNDARY_IN) return [];
    return [
      {
        id: `test-${n.id}`,
        source: n.id,
        sourceHandle: TEST_HANDLE,
        target: entry.id,
        targetHandle: TEST_HANDLE,
        className: 'test-binding',
        selectable: false,
        deletable: false,
        focusable: false,
        reconnectable: false,
      },
    ];
  });
}

// The 入口 nodes a test input can feed, in document order. A label that several 入口 share gets a number.
export function testEntries(nodes: Node[]): { id: string; label: string }[] {
  const entries = nodes.filter((n) => n.type === BOUNDARY_IN);
  const labelOf = (n: Node) => (n.data as { label?: string }).label ?? '入口';
  const total = new Map<string, number>();
  for (const n of entries) total.set(labelOf(n), (total.get(labelOf(n)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return entries.map((n) => {
    const label = labelOf(n);
    if ((total.get(label) ?? 0) < 2) return { id: n.id, label };
    const index = (seen.get(label) ?? 0) + 1;
    seen.set(label, index);
    return { id: n.id, label: `${label} ${index}` };
  });
}

// A single-input node that already has an incoming edge. Dropping another line on it needs a replace.
export function isOccupiedSingle(nodes: Node[], edges: Edge[], targetId: string): boolean {
  const target = nodes.find((n) => n.id === targetId);
  if (!target || inputModeOf(target.type) !== 'single') return false;
  return edges.some((e) => e.target === targetId);
}

// Replace the single input of target with a new edge from source. Other edges are untouched.
export function replaceInput(edges: Edge[], source: string, target: string, targetHandle?: string): Edge[] {
  const kept = edges.filter((e) => e.target !== target);
  return [...kept, { id: newId('e'), source, target, targetHandle }];
}

// Input handles for a node. A single-input node has one handle. A multi-input node shows one handle
// per incoming edge, so no extra slot is drawn before a connection exists. A node with no inputs
// keeps one idle handle so the first line has somewhere to land.
export function inputHandleIds(nodeType: string | undefined, nodeId: string, edges: Edge[]): string[] {
  const mode = inputModeOf(nodeType);
  if (mode === 'none') return [];
  if (mode === 'single') return ['in'];
  if (mode === 'named') return kindOf(nodeType)?.inputHandles ?? [];
  const ids = new Set<string>();
  for (const e of edges) {
    if (e.target === nodeId) ids.add(e.targetHandle ?? 'in-0');
  }
  if (ids.size === 0) return ['in-0'];
  return [...ids].sort((a, b) => slotIndex(a) - slotIndex(b));
}

export function slotIndex(handleId: string): number {
  const n = Number(handleId.replace(/^in-/, ''));
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

// The handle a new edge should land on. Single: always 'in'. Multi: the first free slot. The handle
// does not need to exist before the drop; the edge is committed with this id and the node renders
// the matching handle right after.
export function nextInputHandle(nodeType: string | undefined, nodeId: string, edges: Edge[]): string {
  if (inputModeOf(nodeType) === 'single') return 'in';
  const used = new Set<string>();
  for (const e of edges) {
    if (e.target === nodeId) used.add(e.targetHandle ?? 'in-0');
  }
  let i = 0;
  while (used.has(`in-${i}`)) i += 1;
  return `in-${i}`;
}

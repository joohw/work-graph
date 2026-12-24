import type { Edge, Node } from '@xyflow/react';
import { newId } from '../../engine/document';
import { kindOf, type KindSpec } from '../../engine/registry';
import { BOUNDARY_IN, CLUSTER, clusterPorts } from '../graph/boundary';
import { GRAPH_REF } from '../graphRef';
import { getLocale, translate, type Locale } from '../i18n';
import { customNodeLabel } from '../i18n/kinds';

// Node types of the calculator's system kinds, the ones every project has. Use-case kinds are defined under examples/.
// They are ordinary React Flow nodes, so they save and load with the graph. Values are computed by the engine
// (engine/) behind the local backend; this file holds the shared constants and types.
export const CALC_NUMBER = 'calcNumber';
export const CALC_TEXT = 'calcText';
export const CALC_DELAY = 'calcDelay';
export const CALC_EXEC = 'calcExec';
export const CALC_TEST_INPUT = 'calcTestInput';
export const HTTP_REQUEST = 'httpRequest';
export const PREVIEW = 'preview';
export const TRIGGER_TIMER = 'triggerTimer';
export const TRIGGER_WEBHOOK = 'triggerWebhook';
export const TRIGGER_EXIT = 'triggerExit';

export interface NumberData {
  label?: string;
  value: number;
  // Default value. Reset restores the node to this value; it never changes on its own.
  initial: number;
  // When true (the default), clicking Save in Run mode triggers downstream execution.
  triggerOnSave?: boolean;
}

export interface TextData {
  label?: string;
  value: string;
  // Default value. Reset restores the node to this value; it never changes on its own.
  initial: string;
  // When true (the default), clicking Save in Run mode triggers downstream execution.
  triggerOnSave?: boolean;
}

export interface TimerTriggerData {
  label?: string;
  intervalSec: number;
  enabled?: boolean;
}

export interface WebhookTriggerData {
  label?: string;
  token?: string;
  samplePayload?: string;
}

export interface ExitTriggerData {
  label?: string;
  onlyTruthy?: boolean;
}

export interface TestInputData {
  label?: string;
  // Value given to the 入口 it is bound to when the graph is tested.
  value: number;
  // Id of the 入口 node in this graph that receives the value. Empty while unbound.
  port: string;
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

// Shared by every node that runs code: the code editor dialog opens for any node whose data has a `code` string.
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
  secretRefs?: string[];
}

export type Matrix = number[][];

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

// Compact display of a node's measured compute time. A real computation is never shown as "0ms" or "0s".
export function formatElapsed(ms: number): string {
  if (!(ms >= 1)) return '<1ms';
  if (ms < 1000) {
    const rounded = Math.round(ms);
    return rounded < 1000 ? `${rounded}ms` : '1.0s';
  }
  if (ms < 60_000) {
    const seconds = (ms / 1000).toFixed(1);
    return seconds === '60.0' ? '1m 0s' : `${seconds}s`;
  }
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m ${totalSeconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

// The backend's answer to a run: one value, one timing, and at most one error per node.
export interface RunResult {
  values: Record<string, CalcValue>;
  timing: Record<string, CalcTiming>;
  errors: Record<string, string>;
  // Keys of nodes that failed on their own computation (blocked nodes are not included).
  failed?: string[];
  // Real time each node spent computing, in milliseconds. Missing for nodes that did not run, and for results saved
  // before this field existed.
  durations?: Record<string, number>;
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
  return new Intl.NumberFormat(getLocale() === 'zh' ? 'zh-CN' : 'en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: grouping,
  }).format(value);
}

// Reset: every number and text node returns to its initial value.
export function resetInputs(nodes: Node[]): Node[] {
  return nodes.map((n) => {
    if (n.type === CALC_NUMBER) {
      const d = n.data as Partial<NumberData>;
      return { ...n, data: { ...n.data, value: d.initial ?? 0 } };
    }
    if (n.type === CALC_TEXT) {
      const d = n.data as Partial<TextData>;
      return { ...n, data: { ...n.data, value: d.initial ?? '' } };
    }
    return n;
  });
}

// How many incoming edges a node accepts, read from its kind's ports.
// none: no inputs (a source). single: one fixed input. multi: any number of inputs (variadic).
// named: several fixed inputs, each on its own handle named by the port id.
export type InputMode = 'none' | 'single' | 'multi' | 'named';

// A node type missing from the kinds of this project takes any number of inputs, as the engine would refuse it anyway.
export function inputModeOf(kinds: readonly KindSpec[], type: string | undefined): InputMode {
  const kind = kindOf(kinds, type);
  if (!kind) return 'multi';
  if (kind.variadic) return 'multi';
  if (kind.inputs.length > 1) return 'named';
  return kind.inputs.length === 1 ? 'single' : 'none';
}

// Whether the node's inputs are named by handle: each edge lands on the port it names, and a port takes one edge.
export function hasNamedInputs(kinds: readonly KindSpec[], type: string | undefined): boolean {
  return type === GRAPH_REF || type === CLUSTER || inputModeOf(kinds, type) === 'named';
}

// Whether a new edge from source to target is allowed under the target's input rule.
export function canConnect(
  kinds: readonly KindSpec[],
  nodes: Node[],
  edges: Edge[],
  connection: { source: string | null; target: string | null; targetHandle?: string | null },
): boolean {
  const { source, target } = connection;
  if (!source || !target || source === target) return false;
  const sourceNode = nodes.find((n) => n.id === source);
  const targetNode = nodes.find((n) => n.id === target);
  if (!sourceNode || !targetNode) return false;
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
  const mode = inputModeOf(kinds, targetNode.type);
  if (mode === 'named') {
    const port = connection.targetHandle;
    const handles = kindOf(kinds, targetNode.type)?.inputs.map((p) => p.id) ?? [];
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
export function testEntries(nodes: Node[], locale: Locale = getLocale()): { id: string; label: string }[] {
  const entries = nodes.filter((n) => n.type === BOUNDARY_IN);
  const fallback = translate('kind.boundaryIn', undefined, locale);
  const entryKind = { type: BOUNDARY_IN, label: fallback };
  const labelOf = (n: Node) => customNodeLabel(entryKind, n.data as Record<string, unknown>) ?? fallback;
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

// A single-input node that already has an incoming data edge. Dropping another line on it needs a replace.
export function isOccupiedSingle(kinds: readonly KindSpec[], nodes: Node[], edges: Edge[], targetId: string): boolean {
  const target = nodes.find((n) => n.id === targetId);
  if (!target || inputModeOf(kinds, target.type) !== 'single') return false;
  return edges.some((e) => e.target === targetId);
}

// Replace the single data input of target with a new edge from source.
export function replaceInput(
  edges: Edge[],
  source: string,
  target: string,
  targetHandle?: string,
): Edge[] {
  const kept = edges.filter((e) => e.target !== target);
  return [...kept, { id: newId('e'), source, target, targetHandle }];
}

// Input handles for a node. A single-input node has one handle. A multi-input node shows one handle
// per incoming edge, so no extra slot is drawn before a connection exists. A node with no inputs
// keeps one idle handle so the first line has somewhere to land.
export function inputHandleIds(kinds: readonly KindSpec[], nodeType: string | undefined, nodeId: string, edges: Edge[]): string[] {
  const mode = inputModeOf(kinds, nodeType);
  if (mode === 'none') return [];
  if (mode === 'single') return ['in'];
  if (mode === 'named') return kindOf(kinds, nodeType)?.inputs.map((p) => p.id) ?? [];
  const ids = new Set<string>();
  for (const e of edges) {
    if (e.target === nodeId) {
      ids.add(e.targetHandle ?? 'in-0');
    }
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
export function nextInputHandle(kinds: readonly KindSpec[], nodeType: string | undefined, nodeId: string, edges: Edge[]): string {
  if (inputModeOf(kinds, nodeType) === 'single') return 'in';
  const used = new Set<string>();
  for (const e of edges) {
    if (e.target === nodeId) {
      used.add(e.targetHandle ?? 'in-0');
    }
  }
  let i = 0;
  while (used.has(`in-${i}`)) i += 1;
  return `in-${i}`;
}

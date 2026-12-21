import type { Edge, Node } from '@xyflow/react';

// Node kinds for the small calculator. They are ordinary React Flow nodes, so they save and load with the graph.
// Values are computed by the local backend (server/evaluate.ts); this file holds the shared constants and types.
export const CALC_NUMBER = 'calcNumber';
export const CALC_ADD = 'calcAdd';
export const CALC_FORMAT = 'calcFormat';
export const CALC_DELAY = 'calcDelay';
export const CALC_EXEC = 'calcExec';
export const CALC_MATRIX = 'calcMatrix';
export const CALC_TRANSPOSE = 'calcTranspose';
export const CALC_MATMUL = 'calcMatMul';
export const CALC_MATADD = 'calcMatAdd';
export const CALC_ACTIVATE = 'calcActivate';
export const CALC_DRAW = 'calcDraw';
export const CALC_LOAD = 'calcLoad';
export const CALC_ARGMAX = 'calcArgmax';

export interface NumberData {
  label?: string;
  value: number;
  // Default value. Reset restores the node to this value; it never changes on its own.
  initial: number;
}

export interface FormatData {
  precision: number;
  grouping: boolean;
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
export type InputMode = 'none' | 'single' | 'multi';

export const INPUT_MODE: Record<string, InputMode> = {
  [CALC_NUMBER]: 'none',
  [CALC_ADD]: 'multi',
  [CALC_FORMAT]: 'single',
  [CALC_DELAY]: 'single',
  [CALC_EXEC]: 'multi',
  [CALC_MATRIX]: 'none',
  [CALC_TRANSPOSE]: 'single',
  // A×B: the first input is A and the second is B, in handle order.
  [CALC_MATMUL]: 'multi',
  [CALC_MATADD]: 'multi',
  [CALC_ACTIVATE]: 'single',
  [CALC_DRAW]: 'none',
  [CALC_LOAD]: 'none',
  [CALC_ARGMAX]: 'single',
};

// Non-calc nodes (default, cluster, placeholders) keep their existing behaviour: any number of inputs.
export function inputModeOf(type: string | undefined): InputMode {
  return INPUT_MODE[type ?? ''] ?? 'multi';
}

// Whether a new edge from source to target is allowed under the target's input rule.
export function canConnect(
  nodes: Node[],
  edges: Edge[],
  connection: { source: string | null; target: string | null },
): boolean {
  const { source, target } = connection;
  if (!source || !target || source === target) return false;
  const targetNode = nodes.find((n) => n.id === target);
  if (!targetNode) return false;
  const mode = inputModeOf(targetNode.type);
  if (mode === 'none') return false;
  if (mode === 'single' && edges.some((e) => e.target === target)) return false;
  return true;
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
  return [...kept, { id: `${source}-${target}-${Date.now()}`, source, target, targetHandle }];
}

// Input handles for a node. A single-input node has one handle. A multi-input node shows one handle
// per incoming edge, so no extra slot is drawn before a connection exists. A node with no inputs
// keeps one idle handle so the first line has somewhere to land.
export function inputHandleIds(nodeType: string | undefined, nodeId: string, edges: Edge[]): string[] {
  const mode = inputModeOf(nodeType);
  if (mode === 'none') return [];
  if (mode === 'single') return ['in'];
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

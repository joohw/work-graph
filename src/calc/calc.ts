import type { Edge, Node } from '@xyflow/react';

// Node kinds for the small calculator. They are ordinary React Flow nodes, so they save and load with the graph.
export const CALC_NUMBER = 'calcNumber';
export const CALC_ADD = 'calcAdd';
export const CALC_FORMAT = 'calcFormat';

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

export type CalcValue = number | string | undefined;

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

function compute(node: Node, inputs: CalcValue[]): CalcValue {
  switch (node.type) {
    case CALC_NUMBER:
      return (node.data as Partial<NumberData>).value ?? 0;
    case CALC_ADD:
      return trimFloat(inputs.reduce<number>((sum, v) => (typeof v === 'number' ? sum + v : sum), 0));
    case CALC_FORMAT: {
      const { precision = 2, grouping = true } = node.data as Partial<FormatData>;
      // Single-input node: anything other than exactly one input has no value.
      if (inputs.length !== 1) return '—';
      const v = inputs[0];
      return typeof v === 'number' ? formatNumber(v, precision, grouping) : '—';
    }
    default:
      return undefined;
  }
}

// Evaluate every node from its incoming edges. Values flow along edges from source to target.
// Cluster nodes are not computable, so edges touching a cluster are skipped.
// A cycle is cut where it closes, so evaluation always terminates.
export function evaluateCalc(nodes: Node[], edges: Edge[]): Record<string, CalcValue> {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const incoming = new Map<string, string[]>();
  for (const e of edges) {
    const source = byId.get(e.source);
    const target = byId.get(e.target);
    if (!source || !target || source.type === 'cluster' || target.type === 'cluster') continue;
    const list = incoming.get(e.target) ?? [];
    list.push(e.source);
    incoming.set(e.target, list);
  }

  const memo = new Map<string, CalcValue>();
  const visiting = new Set<string>();
  const resolve = (id: string): CalcValue => {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) return undefined;
    visiting.add(id);
    const node = byId.get(id);
    const inputs = (incoming.get(id) ?? []).map(resolve);
    const value = node ? compute(node, inputs) : undefined;
    visiting.delete(id);
    memo.set(id, value);
    return value;
  };

  for (const n of nodes) resolve(n.id);
  return Object.fromEntries(memo);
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

// Input handles for a node. A single-input node has one handle. A multi-input node has one handle per
// connected input plus one empty slot, so the next line has somewhere to land.
export function inputHandleIds(nodeType: string | undefined, nodeId: string, edges: Edge[]): string[] {
  const mode = inputModeOf(nodeType);
  if (mode === 'none') return [];
  if (mode === 'single') return ['in'];
  const connected = edges.filter((e) => e.target === nodeId).length;
  return Array.from({ length: connected + 1 }, (_, i) => `in-${i}`);
}

// The handle a new edge should land on. Single: always 'in'. Multi: the first free slot.
export function nextInputHandle(nodeType: string | undefined, nodeId: string, edges: Edge[]): string {
  if (inputModeOf(nodeType) === 'single') return 'in';
  const used = new Set(edges.filter((e) => e.target === nodeId).map((e) => e.targetHandle));
  let i = 0;
  while (used.has(`in-${i}`)) i += 1;
  return `in-${i}`;
}
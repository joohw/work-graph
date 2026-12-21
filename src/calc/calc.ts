import type { Edge, Node } from '@xyflow/react';

// Node kinds for the small calculator. They are ordinary React Flow nodes, so they save and load with the graph.
export const CALC_NUMBER = 'calcNumber';
export const CALC_ADD = 'calcAdd';
export const CALC_FORMAT = 'calcFormat';

export interface NumberData {
  label?: string;
  value: number;
  // Value restored by reset.
  initial: number;
  // Amount added on each playback tick.
  step: number;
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

// One playback tick: every number node moves by its step.
export function stepNumbers(nodes: Node[]): Node[] {
  return nodes.map((n) => {
    if (n.type !== CALC_NUMBER) return n;
    const d = n.data as Partial<NumberData>;
    return { ...n, data: { ...n.data, value: trimFloat((d.value ?? 0) + (d.step ?? 0)) } };
  });
}

// Reset: every number node returns to its initial value.
export function resetNumbers(nodes: Node[]): Node[] {
  return nodes.map((n) => {
    if (n.type !== CALC_NUMBER) return n;
    const d = n.data as Partial<NumberData>;
    return { ...n, data: { ...n.data, value: d.initial ?? 0 } };
  });
}

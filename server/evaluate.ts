import fs from 'node:fs';
import path from 'node:path';
import type { Edge, Node } from '@xyflow/react';
import { BOUNDARY_IN, BOUNDARY_OUT } from '../src/graph/boundary';
import { GRAPH_REF } from '../src/graphRef';
import { listProjectJsonFiles, projectDir, readGraph, resolveProjectFile } from './project';
import {
  CALC_ACTIVATE,
  CALC_ADD,
  CALC_ARGMAX,
  CALC_LOAD,
  CALC_DELAY,
  CALC_DRAW,
  DRAW_PIXELS,
  CALC_EXEC,
  CALC_FORMAT,
  CALC_MATADD,
  CALC_MATMUL,
  CALC_MATRIX,
  CALC_NUMBER,
  CALC_TRANSPOSE,
  clampDelay,
  displayValue,
  formatNumber,
  slotIndex,
  trimFloat,
  type ActivateData,
  type ActivationName,
  type CalcTiming,
  type DrawData,
  type LoadData,
  type CalcValue,
  type Matrix,
  type MatrixData,
  type DelayData,
  type ExecData,
  type FormatData,
  type NumberData,
  type RunResult,
} from '../src/calc/calc';

// Runs the user's code as a local program. A thrown error propagates to evaluateCalc, which records it on the node.
function runExec(code: string, inputs: CalcValue[]): CalcValue {
  const fn = new Function('inputs', code) as (inputs: CalcValue[]) => unknown;
  const result = fn(inputs);
  if (typeof result === 'number') return trimFloat(result);
  if (result === undefined || typeof result === 'string') return result;
  return JSON.stringify(result) ?? String(result);
}

function dims(m: Matrix): string {
  return `${m.length}×${m[0].length}`;
}

// Parses "1 0; 0 1" into rows. Every row must have the same number of elements.
function parseMatrix(text: string): Matrix {
  const rows = text
    .split(';')
    .map((row) => row.split(/[\s,]+/).filter((x) => x !== ''))
    .filter((row) => row.length > 0);
  if (rows.length === 0) throw new Error('矩阵为空');
  const width = rows[0].length;
  if (rows.some((row) => row.length !== width)) throw new Error('每行的元素个数必须相同');
  return rows.map((row) =>
    row.map((x) => {
      const v = Number(x);
      if (!Number.isFinite(v)) throw new Error(`不是数字: ${x}`);
      return v;
    }),
  );
}

// Checks that a node has exactly n inputs and that none of them is missing (an upstream node failed).
function requireInputs(inputs: CalcValue[], n: number, name: string): CalcValue[] {
  if (inputs.length !== n || inputs.some((v) => v === undefined)) throw new Error(`${name}需要 ${n} 个有效输入`);
  return inputs;
}

function asMatrix(v: CalcValue, name: string): Matrix {
  if (!Array.isArray(v)) throw new Error(`${name}需要矩阵输入`);
  return v as Matrix;
}

function transpose(m: Matrix): Matrix {
  return m[0].map((_, j) => m.map((row) => row[j]));
}

function multiply(a: Matrix, b: Matrix): Matrix {
  if (a[0].length !== b.length) throw new Error(`维度不匹配：${dims(a)} 与 ${dims(b)}`);
  return a.map((row) => b[0].map((_, j) => trimFloat(row.reduce((sum, x, k) => sum + x * b[k][j], 0))));
}

function addMatrices(ms: Matrix[]): Matrix {
  const [first, ...rest] = ms;
  for (const m of rest) {
    if (dims(m) !== dims(first)) throw new Error(`矩阵形状不一致：${dims(first)} 与 ${dims(m)}`);
  }
  return first.map((row, i) => row.map((x, j) => trimFloat(ms.reduce((sum, m) => sum + m[i][j], 0))));
}

const ACTIVATIONS: Record<Exclude<ActivationName, 'softmax'>, (x: number) => number> = {
  sigmoid: (x) => 1 / (1 + Math.exp(-x)),
  relu: (x) => Math.max(0, x),
  tanh: (x) => Math.tanh(x),
};

// Applies f to a number, or to every element of a matrix.
function mapElements(v: CalcValue, f: (x: number) => number, name: string): CalcValue {
  if (typeof v === 'number') return trimFloat(f(v));
  if (Array.isArray(v)) return (v as Matrix).map((row) => row.map((x) => trimFloat(f(x))));
  throw new Error(`${name}需要数字或矩阵输入`);
}

// Softmax over each row: every row becomes probabilities that sum to 1.
function softmaxRows(m: Matrix): Matrix {
  return m.map((row) => {
    const top = Math.max(...row);
    const exps = row.map((x) => Math.exp(x - top));
    const sum = exps.reduce((a, b) => a + b, 0);
    return exps.map((e) => trimFloat(e / sum));
  });
}

// Weights are JSON files in the project folder when one is open, else in weights/ next to the server
// (written by scripts/train_mnist.py). A 读取 node only ever reads .json files.
const WEIGHTS_DIR = path.resolve(process.cwd(), 'weights');
const WEIGHTS_NAME = /^[\w.-]+\.json$/;

// Names a 读取 node can pick from: files in the project folder, or in weights/ without a project.
export function listWeightFiles(): string[] {
  if (projectDir()) return listProjectJsonFiles();
  try {
    return fs
      .readdirSync(WEIGHTS_DIR)
      .filter((name) => WEIGHTS_NAME.test(name))
      .sort();
  } catch {
    return [];
  }
}

// Parsed weight files, keyed by full path. A file is read again only when its modification time changes,
// so several 读取 nodes over the same file parse it once.
const weightsCache = new Map<string, { mtimeMs: number; data: Record<string, unknown> }>();

function weightsPath(file: string): string {
  if (projectDir()) return resolveProjectFile(file);
  if (!WEIGHTS_NAME.test(file)) throw new Error('文件必须是 weights 文件夹里的 .json 文件名');
  return path.join(WEIGHTS_DIR, file);
}

function readWeights(file: string): Record<string, unknown> {
  const full = weightsPath(file);
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(full).mtimeMs;
  } catch {
    throw new Error(
      projectDir()
        ? `读不到 ${file}，请确认文件在项目文件夹里`
        : `读不到 weights/${file}，请先运行 scripts/train_mnist.py`,
    );
  }
  const cached = weightsCache.get(full);
  if (cached && cached.mtimeMs === mtimeMs) return cached.data;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    throw new Error(`${file} 不是有效的 JSON`);
  }
  const data = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  weightsCache.set(full, { mtimeMs, data });
  return data;
}

function loadMatrix(file: string, key: string): Matrix {
  const m = readWeights(file)[key];
  const rectangular =
    Array.isArray(m) &&
    m.length > 0 &&
    m.every((row) => Array.isArray(row) && row.length === m[0].length && row.every((x) => typeof x === 'number'));
  if (!rectangular) throw new Error(`${file} 里没有矩阵 ${key}`);
  return m as Matrix;
}

// How each kind is computed, keyed by the same type as NODE_KINDS in src/calc/calc.ts.
// A kind without an entry has no value (for example a note, or a cluster).
type Compute = (node: Node, inputs: CalcValue[]) => CalcValue;

const COMPUTE: Record<string, Compute> = {
  [CALC_ARGMAX]: (_node, inputs) => {
    const [a] = requireInputs(inputs, 1, '取最大');
    // Position of the largest value, counted from 0 over all elements in row order.
    const flat = typeof a === 'number' ? [a] : asMatrix(a, '取最大').flat();
    let best = 0;
    flat.forEach((x, i) => {
      if (x > flat[best]) best = i;
    });
    return best;
  },
  [CALC_DRAW]: (node) => {
    // The painted grid as one row of DRAW_PIXELS values, ready for a matrix product.
    const pixels = (node.data as Partial<DrawData>).pixels ?? [];
    return [Array.from({ length: DRAW_PIXELS }, (_, i) => (pixels[i] ? 1 : 0))];
  },
  [CALC_ACTIVATE]: (node, inputs) => {
    const [a] = requireInputs(inputs, 1, '激活');
    const fn = (node.data as Partial<ActivateData>).fn ?? 'sigmoid';
    if (fn === 'softmax') return softmaxRows(asMatrix(a, '激活'));
    return mapElements(a, ACTIVATIONS[fn], '激活');
  },
  [CALC_MATRIX]: (node) => parseMatrix((node.data as Partial<MatrixData>).text ?? ''),
  [CALC_TRANSPOSE]: (_node, inputs) => {
    const [a] = requireInputs(inputs, 1, '转置');
    return transpose(asMatrix(a, '转置'));
  },
  [CALC_MATMUL]: (_node, inputs) => {
    const [a, b] = requireInputs(inputs, 2, '矩阵乘');
    return multiply(asMatrix(a, '矩阵乘'), asMatrix(b, '矩阵乘'));
  },
  [CALC_MATADD]: (_node, inputs) => {
    if (inputs.length === 0 || inputs.some((v) => v === undefined)) throw new Error('矩阵加需要至少 1 个有效输入');
    return addMatrices(inputs.map((v) => asMatrix(v, '矩阵加')));
  },
  [CALC_NUMBER]: (node) => (node.data as Partial<NumberData>).value ?? 0,
  [CALC_ADD]: (_node, inputs) =>
    trimFloat(inputs.reduce<number>((sum, v) => (typeof v === 'number' ? sum + v : sum), 0)),
  [CALC_FORMAT]: (node, inputs) => {
    const { precision = 2, grouping = true } = node.data as Partial<FormatData>;
    // Single-input node: anything other than exactly one input has no value.
    if (inputs.length !== 1) return '—';
    const v = inputs[0];
    return typeof v === 'number' ? formatNumber(v, precision, grouping) : '—';
  },
  // The value is passed through unchanged; the wait is applied by scheduleCalc.
  [CALC_DELAY]: (_node, inputs) => (inputs.length === 1 ? inputs[0] : undefined),
  [CALC_EXEC]: (node, inputs) => runExec((node.data as Partial<ExecData>).code ?? '', inputs),
};

function compute(node: Node, inputs: CalcValue[]): CalcValue {
  const fn = COMPUTE[node.type ?? ''];
  return fn ? fn(node, inputs) : undefined;
}

// Incoming edges for each node, in input-slot order: the first input is the edge on in-0, then in-1, and so on.
// Cluster nodes are not computable, so edges touching a cluster are skipped.
function upstreamOf(nodes: Node[], edges: Edge[]): Map<string, Edge[]> {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const incoming = new Map<string, Edge[]>();
  for (const e of edges) {
    const source = byId.get(e.source);
    const target = byId.get(e.target);
    if (!source || !target || source.type === 'cluster' || target.type === 'cluster') continue;
    const list = incoming.get(e.target) ?? [];
    list.push(e);
    incoming.set(e.target, list);
  }
  const ordered = new Map<string, Edge[]>();
  for (const [target, list] of incoming) {
    ordered.set(
      target,
      [...list].sort((a, b) => slotIndex(a.targetHandle ?? 'in-0') - slotIndex(b.targetHandle ?? 'in-0')),
    );
  }
  return ordered;
}

// Evaluate every node from its incoming edges. Values flow along edges from source to target.
// A cycle is cut where it closes, so evaluation always terminates. A node that throws gets an error and no value.
// A 读取 node has one output per key; each key's value is stored under `${nodeId}:${keyId}`.
function evaluateCalc(nodes: Node[], edges: Edge[]): { values: Record<string, CalcValue>; errors: Record<string, string> } {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const incoming = upstreamOf(nodes, edges);

  const memo = new Map<string, CalcValue>();
  const keyMemo = new Map<string, CalcValue>();
  const errors = new Map<string, string>();
  const visiting = new Set<string>();

  const keyValue = (node: Node, keyId: string): CalcValue => {
    const token = `${node.id}:${keyId}`;
    if (keyMemo.has(token)) return keyMemo.get(token);
    const { file = '', keys = [] } = node.data as Partial<LoadData>;
    const entry = keys.find((k) => k.id === keyId);
    let value: CalcValue;
    try {
      value = entry ? loadMatrix(file, entry.key) : undefined;
    } catch (err) {
      errors.set(node.id, err instanceof Error ? err.message : String(err));
      value = undefined;
    }
    keyMemo.set(token, value);
    return value;
  };

  const outputOf = (edge: Edge): CalcValue => {
    const source = byId.get(edge.source);
    if (source?.type === CALC_LOAD) return edge.sourceHandle ? keyValue(source, edge.sourceHandle) : undefined;
    return resolve(edge.source);
  };

  const resolve = (id: string): CalcValue => {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) return undefined;
    visiting.add(id);
    const node = byId.get(id);
    const inputs = (incoming.get(id) ?? []).map(outputOf);
    let value: CalcValue;
    try {
      value = node ? compute(node, inputs) : undefined;
    } catch (err) {
      errors.set(id, err instanceof Error ? err.message : String(err));
      value = undefined;
    }
    visiting.delete(id);
    memo.set(id, value);
    return value;
  };

  for (const n of nodes) resolve(n.id);
  for (const n of nodes) {
    if (n.type !== CALC_LOAD) continue;
    for (const k of (n.data as Partial<LoadData>).keys ?? []) keyValue(n, k.id);
  }
  return {
    values: { ...Object.fromEntries(memo), ...Object.fromEntries(keyMemo) },
    errors: Object.fromEntries(errors),
  };
}

// Timing of each node in a run. A delay node waits between start and end; every other node is ready as
// soon as its inputs are. A cycle is cut where it closes.
function scheduleCalc(nodes: Node[], edges: Edge[]): Record<string, CalcTiming> {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const incoming = upstreamOf(nodes, edges);

  const memo = new Map<string, CalcTiming>();
  const visiting = new Set<string>();
  const ready = (id: string): number => {
    const known = memo.get(id);
    if (known) return known.end;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const start = Math.max(0, ...(incoming.get(id) ?? []).map((e) => ready(e.source)));
    const node = byId.get(id);
    const wait = node?.type === CALC_DELAY ? clampDelay((node.data as Partial<DelayData>).ms ?? 0) : 0;
    visiting.delete(id);
    memo.set(id, { start, end: start + wait });
    return start + wait;
  };

  for (const n of nodes) ready(n.id);
  return Object.fromEntries(memo);
}

// Matrices go back to the browser as their shape only, since the browser never shows elements.
function summarize(values: Record<string, CalcValue>): Record<string, CalcValue> {
  return Object.fromEntries(Object.entries(values).map(([id, v]) => [id, Array.isArray(v) ? displayValue(v) : v]));
}

export function evaluateGraph(nodes: Node[], edges: Edge[]): RunResult {
  const { values, errors } = evaluateCalc(nodes, edges);
  return { values: summarize(values), errors, timing: scheduleCalc(nodes, edges) };
}

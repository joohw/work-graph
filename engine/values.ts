import type { Matrix, Value } from './types';

export function trimFloat(n: number): number {
  return Number(n.toPrecision(12));
}

export function clampDelay(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.min(60000, Math.max(0, Math.round(ms)));
}

export function formatNumber(value: number, precision: number, grouping: boolean): string {
  const digits = Math.min(6, Math.max(0, Math.round(Number.isFinite(precision) ? precision : 0)));
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: grouping,
  }).format(value);
}

export function isMatrix(v: unknown): v is Matrix {
  if (!Array.isArray(v) || v.length === 0) return false;
  const width = Array.isArray(v[0]) ? v[0].length : -1;
  return v.every((row) => Array.isArray(row) && row.length === width && row.every((x) => typeof x === 'number'));
}

function dims(m: Matrix): string {
  return `${m.length}×${m[0].length}`;
}

// Parses "1 0; 0 1" into rows. Every row must have the same number of elements.
export function parseMatrix(text: string): Matrix {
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

export function asNumber(v: Value, name: string): number {
  if (typeof v !== 'number') throw new Error(`${name}需要数字输入`);
  return v;
}

export function asMatrix(v: Value, name: string): Matrix {
  if (!Array.isArray(v)) throw new Error(`${name}需要矩阵输入`);
  return v;
}

export function transpose(m: Matrix): Matrix {
  return m[0].map((_, j) => m.map((row) => row[j]));
}

export function multiply(a: Matrix, b: Matrix): Matrix {
  if (a[0].length !== b.length) throw new Error(`维度不匹配：${dims(a)} 与 ${dims(b)}`);
  return a.map((row) => b[0].map((_, j) => trimFloat(row.reduce((sum, x, k) => sum + x * b[k][j], 0))));
}

export function addMatrices(ms: Matrix[]): Matrix {
  const [first, ...rest] = ms;
  for (const m of rest) {
    if (dims(m) !== dims(first)) throw new Error(`矩阵形状不一致：${dims(first)} 与 ${dims(m)}`);
  }
  return first.map((row, i) => row.map((_, j) => trimFloat(ms.reduce((sum, m) => sum + m[i][j], 0))));
}

const ELEMENTWISE: Record<string, (x: number) => number> = {
  sigmoid: (x) => 1 / (1 + Math.exp(-x)),
  relu: (x) => Math.max(0, x),
  tanh: (x) => Math.tanh(x),
};

// Softmax over each row: every row becomes probabilities that sum to 1.
function softmaxRows(m: Matrix): Matrix {
  return m.map((row) => {
    const top = Math.max(...row);
    const exps = row.map((x) => Math.exp(x - top));
    const sum = exps.reduce((a, b) => a + b, 0);
    return exps.map((e) => trimFloat(e / sum));
  });
}

export function activate(v: Value, fn: string): Value {
  if (fn === 'softmax') return softmaxRows(asMatrix(v, '激活'));
  const f = ELEMENTWISE[fn];
  if (!f) throw new Error(`未知的激活函数：${fn}`);
  if (typeof v === 'number') return trimFloat(f(v));
  if (Array.isArray(v)) return v.map((row) => row.map((x) => trimFloat(f(x))));
  throw new Error('激活需要数字或矩阵输入');
}

// Position of the largest value, counted from 0 over all elements in row order.
export function argmax(v: Value): number {
  const flat = typeof v === 'number' ? [v] : asMatrix(v, '取最大').flat();
  let best = 0;
  flat.forEach((x, i) => {
    if (x > flat[best]) best = i;
  });
  return best;
}

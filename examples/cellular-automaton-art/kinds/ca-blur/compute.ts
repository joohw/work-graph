interface BlurData {
  sigma?: unknown;
}

function asMatrix(value: unknown): number[][] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !Array.isArray(value[0]) ||
    value[0].length === 0
  ) {
    throw new Error('Gaussian blur needs a non-empty 2D matrix input');
  }
  const cols = value[0].length;
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== cols) {
    throw new Error('Matrix rows must all have the same length');
    }
  }
  return value as number[][];
}

function floatInRange(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
}

function buildGaussianKernel(sigma: number): { radius: number; weights: Float64Array } {
  const radius = Math.max(1, Math.ceil(4 * sigma));
  const weights = new Float64Array(2 * radius + 1);
  const denom = 2 * sigma * sigma;
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) / denom);
    weights[i + radius] = w;
    sum += w;
  }
  for (let i = 0; i < weights.length; i++) {
    weights[i] /= sum;
  }
  return { radius, weights };
}

export default function compute(data: BlurData, inputs: unknown[]): number[][] {
  const grid = asMatrix(inputs[0]);
  const sigma = floatInRange(data.sigma, 0, 0, 20);
  if (sigma <= 0) {
    return grid.map((row) => row.slice());
  }

  const rows = grid.length;
  const cols = grid[0].length;
  const total = rows * cols;
  const flat = new Uint8Array(total);
  let maxState = 0;

  for (let r = 0; r < rows; r++) {
    const row = grid[r];
    const base = r * cols;
    for (let c = 0; c < cols; c++) {
      const v = Math.round(Number(row[c]));
      if (!Number.isFinite(v) || v < 0 || v > 255) {
    throw new Error('Grid states must be non-negative integers in 0–255');
      }
      flat[base + c] = v;
      if (v > maxState) maxState = v;
    }
  }

  const nStates = maxState + 1;
  const { radius, weights } = buildGaussianKernel(sigma);
  const horiz = new Float64Array(total);
  const bestVal = new Float64Array(total).fill(-1);
  const bestState = new Uint8Array(total);

  // Precompute wrap-around index maps so inner loops avoid modulo.
  const colIdx = new Int32Array(cols * (2 * radius + 1));
  for (let c = 0; c < cols; c++) {
    const off = c * (2 * radius + 1);
    for (let k = -radius; k <= radius; k++) {
      colIdx[off + k + radius] = (((c + k) % cols) + cols) % cols;
    }
  }
  const rowIdx = new Int32Array(rows * (2 * radius + 1));
  for (let r = 0; r < rows; r++) {
    const off = r * (2 * radius + 1);
    for (let k = -radius; k <= radius; k++) {
      rowIdx[off + k + radius] = ((((r + k) % rows) + rows) % rows) * cols;
    }
  }

  const kLen = 2 * radius + 1;
  for (let s = 0; s < nStates; s++) {
    for (let r = 0; r < rows; r++) {
      const base = r * cols;
      for (let c = 0; c < cols; c++) {
        let acc = 0;
        const off = c * kLen;
        for (let k = 0; k < kLen; k++) {
          if (flat[base + colIdx[off + k]] === s) acc += weights[k];
        }
        horiz[base + c] = acc;
      }
    }

    for (let r = 0; r < rows; r++) {
      const base = r * cols;
      const off = r * kLen;
      for (let c = 0; c < cols; c++) {
        let acc = 0;
        for (let k = 0; k < kLen; k++) {
          acc += horiz[rowIdx[off + k] + c] * weights[k];
        }
        const idx = base + c;
        if (acc > bestVal[idx]) {
          bestVal[idx] = acc;
          bestState[idx] = s;
        }
      }
    }
  }

  const out: number[][] = new Array(rows);
  for (let r = 0; r < rows; r++) {
    const row = new Array<number>(cols);
    const base = r * cols;
    for (let c = 0; c < cols; c++) {
      row[c] = bestState[base + c];
    }
    out[r] = row;
  }
  return out;
}

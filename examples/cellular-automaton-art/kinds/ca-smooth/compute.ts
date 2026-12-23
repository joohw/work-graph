interface SmoothData {
  radius?: unknown;
}

function asMatrix(value: unknown): number[][] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !Array.isArray(value[0]) ||
    value[0].length === 0
  ) {
    throw new Error('Mode smoothing needs a non-empty 2D matrix input');
  }
  const cols = value[0].length;
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== cols) {
    throw new Error('Matrix rows must all have the same length');
    }
  }
  return value as number[][];
}

function intInRange(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

export default function compute(data: SmoothData, inputs: unknown[]): number[][] {
  const grid = asMatrix(inputs[0]);
  const radius = intInRange(data.radius, 6, 0, 32);
  if (radius === 0) {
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
  const bestState = new Uint8Array(total);
  const bestCount = new Int32Array(total).fill(-1);
  const horiz = new Int32Array(total);
  const vert = new Int32Array(total);
  const win = 2 * radius + 1;

  for (let s = 0; s < nStates; s++) {
    // 1. Horizontal wrap-around box sum
    for (let r = 0; r < rows; r++) {
      const base = r * cols;
      if (win >= cols) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
          const idx = ((k % cols) + cols) % cols;
          if (flat[base + idx] === s) sum++;
        }
        horiz[base] = sum;
        for (let c = 1; c < cols; c++) {
          const removeCol = (((c - radius - 1) % cols) + cols) % cols;
          const addCol = (((c + radius) % cols) + cols) % cols;
          if (flat[base + removeCol] === s) sum--;
          if (flat[base + addCol] === s) sum++;
          horiz[base + c] = sum;
        }
      } else {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
          const idx = k < 0 ? k + cols : k;
          if (flat[base + idx] === s) sum++;
        }
        horiz[base] = sum;
        for (let c = 1; c < cols; c++) {
          const removeCol = c - radius - 1 < 0 ? c - radius - 1 + cols : c - radius - 1;
          const addCol = c + radius >= cols ? c + radius - cols : c + radius;
          if (flat[base + removeCol] === s) sum--;
          if (flat[base + addCol] === s) sum++;
          horiz[base + c] = sum;
        }
      }
    }

    // 2. Vertical wrap-around box sum
    for (let c = 0; c < cols; c++) {
      if (win >= rows) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
          const rr = ((k % rows) + rows) % rows;
          sum += horiz[rr * cols + c];
        }
        vert[c] = sum;
        for (let r = 1; r < rows; r++) {
          const removeRow = (((r - radius - 1) % rows) + rows) % rows;
          const addRow = (((r + radius) % rows) + rows) % rows;
          sum += horiz[addRow * cols + c] - horiz[removeRow * cols + c];
          vert[r * cols + c] = sum;
        }
      } else {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
          const rr = k < 0 ? k + rows : k;
          sum += horiz[rr * cols + c];
        }
        vert[c] = sum;
        for (let r = 1; r < rows; r++) {
          const removeRow = r - radius - 1 < 0 ? r - radius - 1 + rows : r - radius - 1;
          const addRow = r + radius >= rows ? r + radius - rows : r + radius;
          sum += horiz[addRow * cols + c] - horiz[removeRow * cols + c];
          vert[r * cols + c] = sum;
        }
      }
    }

    // 3. Argmax over state counts (lowest index wins ties)
    for (let i = 0; i < total; i++) {
      if (vert[i] > bestCount[i]) {
        bestCount[i] = vert[i];
        bestState[i] = s;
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

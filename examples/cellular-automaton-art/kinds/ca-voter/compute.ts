interface VoterData {
  seed?: unknown;
  nStates?: unknown;
  gridSize?: unknown;
  steps?: unknown;
  blockSize?: unknown;
}

function intInRange(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

function createRng(seed: number): () => number {
  let state = (seed | 0) ^ 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export default function compute(data: VoterData): number[][] {
  const seed = intInRange(data.seed, 42, 0, 1_000_000);
  const nStates = intInRange(data.nStates, 14, 2, 64);
  const size = intInRange(data.gridSize, 200, 4, 600);
  const steps = intInRange(data.steps, 280, 0, 2000);
  const blockSize = intInRange(data.blockSize, 1, 1, 64);

  const rand = createRng(seed);
  const total = size * size;
  let grid = new Uint8Array(total);

  if (blockSize > 1) {
    const smallSize = Math.floor(size / blockSize) + 1;
    const small = new Uint8Array(smallSize * smallSize);
    for (let i = 0; i < small.length; i++) {
      small[i] = (rand() * nStates) | 0;
    }
    for (let r = 0; r < size; r++) {
      const sr = Math.floor(r / blockSize) * smallSize;
      const rowBase = r * size;
      for (let c = 0; c < size; c++) {
        grid[rowBase + c] = small[sr + Math.floor(c / blockSize)];
      }
    }
  } else {
    for (let i = 0; i < total; i++) {
      grid[i] = (rand() * nStates) | 0;
    }
  }

  let next = new Uint8Array(total);
  for (let step = 0; step < steps; step++) {
    for (let r = 0; r < size; r++) {
      const rm = r === 0 ? size - 1 : r - 1;
      const rp = r === size - 1 ? 0 : r + 1;
      const rowBase = r * size;
      for (let c = 0; c < size; c++) {
        const cm = c === 0 ? size - 1 : c - 1;
        const cp = c === size - 1 ? 0 : c + 1;
        const d = (rand() * 8) | 0;
        let nr = r;
        let nc = c;
        if (d < 3) nr = rm;
        else if (d >= 5) nr = rp;
        if (d === 0 || d === 3 || d === 5) nc = cm;
        else if (d === 2 || d === 4 || d === 7) nc = cp;
        next[rowBase + c] = grid[nr * size + nc];
      }
    }
    const tmp = grid;
    grid = next;
    next = tmp;
  }

  const out: number[][] = new Array(size);
  for (let r = 0; r < size; r++) {
    const row = new Array<number>(size);
    const rowBase = r * size;
    for (let c = 0; c < size; c++) {
      row[c] = grid[rowBase + c];
    }
    out[r] = row;
  }
  return out;
}

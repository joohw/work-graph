import { deflateSync } from 'node:zlib';

interface RenderData {
  palette?: unknown;
  alpha?: unknown;
}

type RGB = [number, number, number];

const PALETTES: Record<string, string[]> = {
  'Blue-Cream-Red': [
    '#3060ff',
    '#50a0ff',
    '#60d0ff',
    '#80eeff',
    '#c0ffff',
    '#fffff0',
    '#ffee60',
    '#ffb040',
    '#ff6060',
    '#ff4040',
    '#ee2020',
  ],
  'Ocean-Earth': [
    '#2080ff',
    '#00c8f0',
    '#00f0d0',
    '#40ffa0',
    '#a0ff60',
    '#ffff50',
    '#ffc020',
    '#ff7030',
    '#ff4060',
    '#f020a0',
  ],
  Neon: [
    '#8040ff',
    '#c040ff',
    '#ff40ff',
    '#ff40a0',
    '#ff4060',
    '#ff8020',
    '#ffc000',
    '#e0ff00',
    '#40ff40',
    '#00ffc0',
  ],
  Viridis: [
    '#440154',
    '#482878',
    '#3e4989',
    '#31688e',
    '#26828e',
    '#1f9e89',
    '#35b779',
    '#6ece58',
    '#b5de2b',
    '#fde725',
  ],
  Twilight: [
    '#e2d9e2',
    '#9ebbc9',
    '#6785b7',
    '#5c539e',
    '#4d2b73',
    '#2f1436',
    '#621d48',
    '#973d59',
    '#bf6b69',
    '#d49e8e',
    '#e2d9e2',
  ],
};

function asMatrix(value: unknown, name: string): number[][] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !Array.isArray(value[0]) ||
    value[0].length === 0
  ) {
    throw new Error(`Palette render input "${name}" must be a non-empty 2D matrix`);
  }
  const cols = value[0].length;
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== cols) {
    throw new Error(`${name} matrix rows must all have the same length`);
    }
  }
  return value as number[][];
}

function parseHex(hex: string): RGB {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function buildColormap(name: string, nStates: number): RGB[] {
  const stops = (PALETTES[name] ?? PALETTES['Blue-Cream-Red']).map(parseHex);
  const colors: RGB[] = new Array(nStates);
  const segs = stops.length - 1;
  for (let i = 0; i < nStates; i++) {
    const t = nStates <= 1 ? 0 : i / (nStates - 1);
    const pos = t * segs;
    const idx = Math.min(segs - 1, Math.floor(pos));
    const frac = pos - idx;
    const a = stops[idx];
    const b = stops[idx + 1];
    colors[i] = [
      Math.round(a[0] + (b[0] - a[0]) * frac),
      Math.round(a[1] + (b[1] - a[1]) * frac),
      Math.round(a[2] + (b[2] - a[2]) * frac),
    ];
  }
  return colors;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

function encodePngRgb(width: number, height: number, rawScanlines: Buffer): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(rawScanlines, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export default function compute(data: RenderData, inputs: unknown[]): string {
  const base = asMatrix(inputs[0], 'base');
  const overlay = asMatrix(inputs[1], 'overlay');
  const rows = base.length;
  const cols = base[0].length;
  if (overlay.length !== rows || overlay[0].length !== cols) {
    throw new Error(
      `base (${rows}×${cols}) and overlay (${overlay.length}×${overlay[0].length}) dimensions do not match`,
    );
  }

  let maxState = 0;
  for (let r = 0; r < rows; r++) {
    const bRow = base[r];
    const oRow = overlay[r];
    for (let c = 0; c < cols; c++) {
      const bv = Math.round(Number(bRow[c]));
      const ov = Math.round(Number(oRow[c]));
      if (bv < 0 || ov < 0 || !Number.isFinite(bv) || !Number.isFinite(ov)) {
    throw new Error('Grid states must be non-negative integers');
      }
      if (bv > maxState) maxState = bv;
      if (ov > maxState) maxState = ov;
    }
  }

  const palette = typeof data.palette === 'string' && PALETTES[data.palette] ? data.palette : 'Blue-Cream-Red';
  const alpha =
    typeof data.alpha === 'number' && Number.isFinite(data.alpha)
      ? Math.min(1, Math.max(0, data.alpha))
      : 0.65;
  const invAlpha = 1 - alpha;
  const cmap = buildColormap(palette, maxState + 1);

  const stride = 1 + cols * 3;
  const raw = Buffer.allocUnsafe(rows * stride);
  for (let r = 0; r < rows; r++) {
    const rowOff = r * stride;
    raw[rowOff] = 0;
    const bRow = base[r];
    const oRow = overlay[r];
    for (let c = 0; c < cols; c++) {
      const bc = cmap[Math.round(Number(bRow[c]))];
      const oc = cmap[Math.round(Number(oRow[c]))];
      const px = rowOff + 1 + c * 3;
      raw[px] = Math.round(bc[0] * invAlpha + oc[0] * alpha);
      raw[px + 1] = Math.round(bc[1] * invAlpha + oc[1] * alpha);
      raw[px + 2] = Math.round(bc[2] * invAlpha + oc[2] * alpha);
    }
  }

  const b64 = encodePngRgb(cols, rows, raw).toString('base64');
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8"><style>',
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#ffffff;display:flex;align-items:center;justify-content:center;}',
    'img{width:100%;height:100%;object-fit:contain;image-rendering:pixelated;display:block;}',
    '</style></head>',
    `<body><img alt="Cellular Automaton Art (${rows}×${cols}, ${palette})" src="data:image/png;base64,${b64}"></body></html>`,
  ].join('');
}

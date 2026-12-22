import { BOUNDARY_IN, BOUNDARY_OUT } from '../graph/boundary';
import { GRAPH_REF } from '../graphRef';
import {
  CALC_ACTIVATE,
  CALC_ARGMAX,
  CALC_DRAW,
  CALC_LOAD,
  CALC_TEST_INPUT,
  CALC_ADD,
  CALC_DELAY,
  CALC_EXEC,
  CALC_FORMAT,
  CALC_MATADD,
  CALC_MATMUL,
  CALC_MATRIX,
  CALC_NUMBER,
  CALC_TRANSPOSE,
  HTTP_REQUEST,
  PREVIEW,
} from './calc';

// Each icon is a 7×7 grid; '#' is a lit pixel. Every node kind has its own pattern.
const ICON_ROWS: Record<string, string[]> = {
  [CALC_NUMBER]: ['...#...', '..##...', '...#...', '...#...', '...#...', '...#...', '..###..'],
  [CALC_ADD]: ['.......', '...#...', '...#...', '#######', '...#...', '...#...', '.......'],
  [CALC_FORMAT]: ['##....#', '##...#.', '....#..', '...#...', '..#....', '.#...##', '#....##'],
  [CALC_DELAY]: ['#######', '.#####.', '..###..', '...#...', '..###..', '.#####.', '#######'],
  [CALC_EXEC]: ['#......', '.#.....', '..#....', '.#.....', '#......', '.......', '#####..'],
  [CALC_MATRIX]: ['.......', '##...##', '##...##', '.......', '##...##', '##...##', '.......'],
  [CALC_TRANSPOSE]: ['#######', '...#...', '...#...', '...#...', '...#...', '...#...', '.......'],
  [CALC_MATMUL]: ['#.....#', '.#...#.', '..#.#..', '...#...', '..#.#..', '.#...#.', '#.....#'],
  [CALC_MATADD]: ['#######', '#......', '.#.....', '..#....', '.#.....', '#......', '#######'],
  [CALC_ACTIVATE]: ['.....##', '....#..', '...#...', '..#....', '.#.....', '##.....', '.......'],
  [CALC_DRAW]: ['......#', '.....#.', '....#..', '...#...', '..#....', '.#.....', '#......'],
  [CALC_LOAD]: ['...#...', '...#...', '...#...', '#.#.#.#', '.#####.', '..###..', '...#...'],
  [CALC_ARGMAX]: ['...#...', '..###..', '.#####.', '#######', '.......', '.......', '.......'],
  [CALC_TEST_INPUT]: ['..###..', '...#...', '...#...', '..#.#..', '.#...#.', '#.....#', '#######'],
  [BOUNDARY_IN]: ['#......', '#....#.', '#...##.', '#######', '#...##.', '#....#.', '#......'],
  [BOUNDARY_OUT]: ['......#', '.#....#', '.##...#', '#######', '.##...#', '.#....#', '......#'],
  [GRAPH_REF]: ['#######', '#.....#', '#.###.#', '#.#.#.#', '#.###.#', '#.....#', '#######'],
  [HTTP_REQUEST]: ['#.....#', '##...##', '#.#.#.#', '#..#..#', '#.#.#.#', '##...##', '#.....#'],
  [PREVIEW]: ['#######', '#.....#', '#.###.#', '#.#.#.#', '#.###.#', '#.....#', '#.###.#'],
};

// Pixel icon for a node kind. Renders nothing for a kind without an icon.
// The view is the square around the lit pixels, centred, so every icon fills the same square.
export function PixelIcon({ kind }: { kind: string }) {
  const rows = ICON_ROWS[kind];
  if (!rows) return null;
  const lit: [number, number][] = rows.flatMap((row, y) => [...row].flatMap((c, x) => (c === '#' ? [[x, y] as [number, number]] : [])));
  if (lit.length === 0) return null;
  const minX = Math.min(...lit.map(([x]) => x));
  const maxX = Math.max(...lit.map(([x]) => x));
  const minY = Math.min(...lit.map(([, y]) => y));
  const maxY = Math.max(...lit.map(([, y]) => y));
  const size = Math.max(maxX - minX + 1, maxY - minY + 1);
  const x0 = minX - (size - (maxX - minX + 1)) / 2;
  const y0 = minY - (size - (maxY - minY + 1)) / 2;
  const d = lit.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join('');
  return (
    <svg className="pixel-icon" width="14" height="14" viewBox={`${x0} ${y0} ${size} ${size}`} shapeRendering="crispEdges" aria-hidden="true">
      <path d={d} fill="currentColor" />
    </svg>
  );
}

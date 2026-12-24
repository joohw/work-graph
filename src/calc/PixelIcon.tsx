import { useContext } from 'react';
import { kindOf } from '../../engine/registry';
import { BOUNDARY_IN, BOUNDARY_OUT, CLUSTER } from '../graph/boundary';
import { GRAPH_REF } from '../graphRef';
import {
  CALC_DELAY,
  CALC_EXEC,
  CALC_NUMBER,
  CALC_TEST_INPUT,
  CALC_TEXT,
  HTTP_REQUEST,
  PREVIEW,
  TRIGGER_EXIT,
  TRIGGER_TIMER,
  TRIGGER_WEBHOOK,
} from './calc';
import { CalcContext } from './context';

// Each icon is a 7×7 grid; '#' is a lit pixel. Every node kind has its own pattern. These are the system kinds' icons;
// custom and dynamic kinds can supply `icon` directly on their KindSpec.
const ICON_ROWS: Record<string, string[]> = {
  [CALC_NUMBER]: ['...#...', '..##...', '...#...', '...#...', '...#...', '...#...', '..###..'],
  [CALC_TEXT]: ['#######', '...#...', '...#...', '...#...', '...#...', '...#...', '...#...'],
  [CALC_DELAY]: ['#######', '.#####.', '..###..', '...#...', '..###..', '.#####.', '#######'],
  [CALC_EXEC]: ['#......', '.#.....', '..#....', '.#.....', '#......', '.......', '#####..'],
  [HTTP_REQUEST]: ['#.....#', '##...##', '#.#.#.#', '#..#..#', '#.#.#.#', '##...##', '#.....#'],
  [CALC_TEST_INPUT]: ['..###..', '...#...', '...#...', '..#.#..', '.#...#.', '#.....#', '#######'],
  [BOUNDARY_IN]: ['#......', '#....#.', '#...##.', '#######', '#...##.', '#....#.', '#......'],
  [BOUNDARY_OUT]: ['......#', '.#....#', '.##...#', '#######', '.##...#', '.#....#', '......#'],
  [GRAPH_REF]: ['#######', '#.....#', '#.###.#', '#.#.#.#', '#.###.#', '#.....#', '#######'],
  [CLUSTER]: ['###.###', '#.#.#.#', '###.###', '.......', '###.###', '#.#.#.#', '###.###'],
  [PREVIEW]: ['#######', '#.....#', '#.###.#', '#.#.#.#', '#.###.#', '#.....#', '#.###.#'],
  [TRIGGER_TIMER]: ['..###..', '.#...#.', '#..#..#', '#..##.#', '#.....#', '.#...#.', '..###..'],
  [TRIGGER_WEBHOOK]: ['..###..', '.#...#.', '.#..#..', '..###..', '#.#..#.', '.#...#.', '..###..'],
  [TRIGGER_EXIT]: ['#####..', '#......', '#..#...', '#####..', '#..#...', '#......', '#####..'],
};

// Pixel icon for a kind: prefers an explicit rows override, then KindSpec.icon, then the built-in table.
export function PixelIcon({ kind, rows }: { kind: string; rows?: string[] }) {
  const { kinds } = useContext(CalcContext);
  return <PixelArt rows={rows ?? kindOf(kinds, kind)?.icon ?? ICON_ROWS[kind]} />;
}

// Draws a pattern of lit pixels. The view is the square around the lit pixels, centred, so every icon fills the same square.
export function PixelArt({ rows }: { rows: string[] | undefined }) {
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

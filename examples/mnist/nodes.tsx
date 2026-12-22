import { useContext, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { displayValue } from '../../src/calc/calc';
import { listWeights } from '../../src/calc/api';
import { CalcContext } from '../../src/calc/context';
import { PixelArt } from '../../src/calc/PixelIcon';
import { NodeSelect } from '../../src/calc/NodeSelect';
import { InputHandles, NodeElapsed, NodeError, RunningBadge } from '../../src/calc/CalcNodes';
import { DRAW_PIXELS, DRAW_SIZE } from './kinds';

const ICON_DRAW = ['......#', '.....#.', '....#..', '...#...', '..#....', '.#.....', '#......'];
const ICON_LOAD = ['...#...', '...#...', '...#...', '#.#.#.#', '.#####.', '..###..', '...#...'];
const ICON_ARGMAX = ['...#...', '..###..', '.#####.', '#######', '.......', '.......', '.......'];
const ICON_MATMUL = ['#.....#', '.#...#.', '..#.#..', '...#...', '..#.#..', '.#...#.', '#.....#'];
const ICON_MATADD = ['#######', '#......', '.#.....', '..#....', '.#.....', '#......', '#######'];
const ICON_ACTIVATE = ['.....##', '....#..', '...#...', '..#....', '.#.....', '##.....', '.......'];

// 画板 ink: 1 for a painted cell, 0 for an empty one, in row order. DRAW_PIXELS long.
interface DrawData {
  pixels: number[];
}

type ActivationName = 'sigmoid' | 'relu' | 'tanh' | 'softmax';

interface ActivateData {
  fn: ActivationName;
}

// A key of a 读取 node: its id is the output handle, and key is the matrix name inside the file.
interface LoadKey {
  id: string;
  key: string;
}

interface LoadData {
  file: string;
  keys: LoadKey[];
}

// 画板: the user paints on a DRAW_SIZE grid; the node outputs the grid as one row of values.
const CELL_PX = 8;
const CANVAS_PX = DRAW_SIZE * CELL_PX;
const BRUSH: [number, number][] = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export function CalcDrawNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<DrawData>;
  const pixels = d.pixels ?? [];
  const out = values[id];
  const isRunning = running.has(id);
  const canvas = useRef<HTMLCanvasElement>(null);
  // Latest ink, so quick pointer moves paint on top of each other before React re-renders.
  const latest = useRef(pixels);
  latest.current = pixels;
  const drawing = useRef(false);

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);
    ctx.fillStyle = '#000';
    pixels.forEach((p, i) => {
      if (p) ctx.fillRect((i % DRAW_SIZE) * CELL_PX, Math.floor(i / DRAW_SIZE) * CELL_PX, CELL_PX, CELL_PX);
    });
  }, [pixels]);

  const paint = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const col = Math.floor(((event.clientX - rect.left) / rect.width) * DRAW_SIZE);
    const row = Math.floor(((event.clientY - rect.top) / rect.height) * DRAW_SIZE);
    if (col < 0 || row < 0 || col >= DRAW_SIZE || row >= DRAW_SIZE) return;
    const next = Array.from({ length: DRAW_PIXELS }, (_, i) => latest.current[i] ?? 0);
    for (const [dc, dr] of BRUSH) {
      const c = col + dc;
      const r = row + dr;
      if (c >= 0 && r >= 0 && c < DRAW_SIZE && r < DRAW_SIZE) next[r * DRAW_SIZE + c] = 1;
    }
    latest.current = next;
    updateNode(id, { pixels: next });
  };

  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        <PixelArt rows={ICON_DRAW} />
        画板
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <canvas
        ref={canvas}
        className="nodrag calc-canvas"
        width={CANVAS_PX}
        height={CANVAS_PX}
        aria-label="手写画板"
        onPointerDown={(e) => {
          drawing.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          paint(e);
        }}
        onPointerMove={(e) => {
          if (drawing.current) paint(e);
        }}
        onPointerUp={() => {
          drawing.current = false;
        }}
        onPointerCancel={() => {
          drawing.current = false;
        }}
      />
      <div className="calc-row">
        <button
          type="button"
          className="nodrag calc-clear"
          onClick={() => updateNode(id, { pixels: new Array<number>(DRAW_PIXELS).fill(0) })}
        >
          清空
        </button>
      </div>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

const ACTIVATION_OPTIONS: ActivationName[] = ['sigmoid', 'relu', 'tanh', 'softmax'];

// 激活: applies a function to every element of its input, a number or a matrix.
export function CalcActivateNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<ActivateData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <Handle id="in" type="target" position={Position.Left} />
      <span className="calc-title">
        <PixelArt rows={ICON_ACTIVATE} />
        激活函数
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <NodeSelect
        label="函数"
        value={d.fn ?? 'sigmoid'}
        options={ACTIVATION_OPTIONS.map((f) => ({ value: f, label: f }))}
        onChange={(fn) => updateNode(id, { fn: fn as ActivationName })}
      />
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// A new key's id is its output handle. It only has to be unique within this node.
function newKeyId(): string {
  return Math.random().toString(36).slice(2, 10);
}

// 读取: matrices from one JSON file in weights/. The file is picked from the list in that folder;
// each key is one matrix, with its own output on the right.
export function CalcLoadNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<LoadData>;
  const keys = d.keys ?? [];
  const file = d.file ?? '';
  const isRunning = running.has(id);
  const [files, setFiles] = useState<string[]>([]);
  const refreshFiles = () => {
    listWeights().then(setFiles, () => setFiles([]));
  };
  useEffect(refreshFiles, []);
  const options = file === '' || files.includes(file) ? files : [file, ...files];
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        <PixelArt rows={ICON_LOAD} />
        读取
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <NodeSelect
        label="文件"
        placeholder="选择文件…"
        value={file}
        options={options.map((f) => ({ value: f, label: f }))}
        onOpenChange={(open) => {
          if (open) refreshFiles();
        }}
        onChange={(next) => updateNode(id, { file: next })}
      />
      {keys.map((k) => (
        <div className="calc-key-row" key={k.id}>
          <input
            className="nodrag calc-input calc-small"
            spellCheck={false}
            placeholder="键"
            value={k.key}
            onChange={(e) =>
              updateNode(id, { keys: keys.map((x) => (x.id === k.id ? { ...x, key: e.target.value } : x)) })
            }
          />
          <output className="calc-output">{displayValue(values[`${id}:${k.id}`])}</output>
          <button
            type="button"
            className="nodrag calc-clear"
            aria-label="删除这个键"
            onClick={() => updateNode(id, { keys: keys.filter((x) => x.id !== k.id) })}
          >
            ×
          </button>
          <Handle id={k.id} type="source" position={Position.Right} />
        </div>
      ))}
      <button
        type="button"
        className="nodrag calc-clear"
        onClick={() => updateNode(id, { keys: [...keys, { id: newKeyId(), key: '' }] })}
      >
        + 键
      </button>
      <NodeError id={id} />
    </div>
  );
}

// 取最大: the position of the largest value, counted from 0 over all elements in row order.
export function CalcArgmaxNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <Handle id="in" type="target" position={Position.Left} />
      <span className="calc-title">
        <PixelArt rows={ICON_ARGMAX} />
        取最大
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 矩阵乘: A × B, where A is the first input and B the second.
export function CalcMatMulNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType="calcMatMul" />
      <span className="calc-title">
        <PixelArt rows={ICON_MATMUL} />
        矩阵乘 · A×B
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 矩阵加: the element-wise sum of all connected matrices.
export function CalcMatAddNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType="calcMatAdd" />
      <span className="calc-title">
        <PixelArt rows={ICON_MATADD} />
        矩阵加
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

export const NODE_COMPONENTS = {
  calcDraw: CalcDrawNode,
  calcLoad: CalcLoadNode,
  calcArgmax: CalcArgmaxNode,
  calcMatMul: CalcMatMulNode,
  calcMatAdd: CalcMatAddNode,
  calcActivate: CalcActivateNode,
};

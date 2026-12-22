import { useContext, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Handle, Position, useEdges, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import {
  CALC_ACTIVATE,
  CALC_ARGMAX,
  CALC_DRAW,
  CALC_LOAD,
  CALC_TEST_INPUT,
  HTTP_REQUEST,
  DRAW_PIXELS,
  DRAW_SIZE,
  CALC_ADD,
  CALC_DELAY,
  CALC_EXEC,
  CALC_FORMAT,
  CALC_MATADD,
  CALC_MATMUL,
  CALC_MATRIX,
  CALC_NUMBER,
  CALC_TRANSPOSE,
  TEST_HANDLE,
  displayValue,
  inputHandleIds,
  trimFloat,
  type ActivateData,
  type ActivationName,
  type DelayData,
  type DrawData,
  type LoadData,
  type ExecData,
  type FormatData,
  type HttpRequestData,
  type MatrixData,
  type NumberData,
  type TestInputData,
} from './calc';
import { listWeights } from './api';
import { CalcContext } from './context';
import { PixelIcon } from './PixelIcon';

function RunningBadge({ running }: { running: boolean }) {
  if (!running) return null;
  return (
    <span className="calc-running" role="status">
      运行中
    </span>
  );
}

// Error from the last run, shown at the bottom of the node, as wide as the node. Long messages are clamped to three lines.
export function NodeError({ id }: { id: string }) {
  const { errors } = useContext(CalcContext);
  const message = errors[id];
  if (message === undefined) return null;
  return (
    <div className="calc-error" role="alert" title={message}>
      {message}
    </div>
  );
}

// Input handles for a multi-input node: one per incoming edge, spread down the left side.
function InputHandles({ id, nodeType }: { id: string; nodeType: string }) {
  const edges = useEdges();
  const updateNodeInternals = useUpdateNodeInternals();
  const slots = inputHandleIds(nodeType, id, edges);
  const slotKey = slots.join('|');
  // Handles come and go with the edges. React Flow only measures them on mount, so ask it to
  // re-measure whenever the slot list changes or edge endpoints would use stale handle positions.
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, slotKey, updateNodeInternals]);
  return (
    <>
      {slots.map((handleId, i) => (
        <Handle
          key={handleId}
          id={handleId}
          className="calc-slot"
          type="target"
          position={Position.Left}
          style={{ top: `${((i + 1) / (slots.length + 1)) * 100}%` }}
        />
      ))}
    </>
  );
}

// 数字输入: a number field with one output.
export function CalcNumberNode({ id, data }: NodeProps) {
  const { running, updateNode } = useContext(CalcContext);
  const d = data as Partial<NumberData>;
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        <PixelIcon kind={CALC_NUMBER} />
        {d.label ?? '数字'}
        <RunningBadge running={isRunning} />
      </span>
      <input
        className="nodrag calc-input"
        type="number"
        step="any"
        value={d.value ?? 0}
        onChange={(e) => {
          if (e.target.value === '') return;
          updateNode(id, { value: Number(e.target.value) });
        }}
      />
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 测试输入: a value given to one 入口 when this graph is tested. It has no wires; the dashed line to its 入口 is the binding.
export function CalcTestInputNode({ id, data }: NodeProps) {
  const { entries, updateNode, runTest, canRun } = useContext(CalcContext);
  const d = data as Partial<TestInputData>;
  const port = d.port ?? '';
  // The 入口 this input was bound to has been deleted from the graph.
  const stale = port !== '' && !entries.some((entry) => entry.id === port);
  return (
    <div className="calc-node calc-test">
      <span className="calc-title">
        <PixelIcon kind={CALC_TEST_INPUT} />
        {d.label ?? '测试输入'}
      </span>
      <input
        className="nodrag calc-input"
        type="number"
        step="any"
        value={d.value ?? 0}
        onChange={(e) => {
          if (e.target.value === '') return;
          updateNode(id, { value: Number(e.target.value) });
        }}
      />
      <label className="calc-label">
        入口
        <select className="nodrag calc-input" value={port} onChange={(e) => updateNode(id, { port: e.target.value })}>
          <option value="">选择入口…</option>
          {stale && <option value={port}>（入口已删除）</option>}
          {entries.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="nodrag calc-clear" disabled={!canRun} onClick={runTest}>
        {canRun ? '测试' : '运行中…'}
      </button>
      <Handle id={TEST_HANDLE} type="source" position={Position.Right} isConnectable={false} className="test-handle" />
      <NodeError id={id} />
    </div>
  );
}

// 加法: the sum of all connected inputs.
export function CalcAddNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType={CALC_ADD} />
      <span className="calc-title">
        <PixelIcon kind={CALC_ADD} />
        加法 +
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{typeof out === 'number' ? String(trimFloat(out)) : '—'}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 格式化: renders its input with a fixed number of decimals and optional thousands separators.
export function CalcFormatNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<FormatData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <Handle id="in" type="target" position={Position.Left} />
      <span className="calc-title">
        <PixelIcon kind={CALC_FORMAT} />
        格式化
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{typeof out === 'string' ? out : '—'}</output>
      <div className="calc-row">
        <label className="calc-label">
          小数位
          <input
            className="nodrag calc-input calc-small"
            type="number"
            min={0}
            max={6}
            step={1}
            value={d.precision ?? 2}
            onChange={(e) => {
              if (e.target.value === '') return;
              updateNode(id, { precision: Number(e.target.value) });
            }}
          />
        </label>
        <label className="calc-label">
          <input
            className="nodrag"
            type="checkbox"
            checked={d.grouping ?? true}
            onChange={(e) => updateNode(id, { grouping: e.target.checked })}
          />
          千分位
        </label>
      </div>
      <NodeError id={id} />
    </div>
  );
}

// 执行: runs the code written in the node. `inputs` holds the connected values; `return` sets the output.
// The node shows a read-only preview; the code is edited in a dialog opened from the context menu.
export function CalcExecNode({ id, data }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const d = data as Partial<ExecData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node calc-exec${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType={CALC_EXEC} />
      <span className="calc-title">
        <PixelIcon kind={CALC_EXEC} />
        执行
        <RunningBadge running={isRunning} />
      </span>
      <pre className="calc-code-preview" title="右键可编辑代码">
        {d.code ? d.code : '（空）'}
      </pre>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// HTTP 请求: the connector node kind. `method`, `url`, and timeout are edited here; headers/body can be edited in the
// JSON document or provided by an input wire (the first text input becomes the request body).
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];

export function CalcHttpRequestNode({ id, data }: NodeProps) {
  const { values, updateNode } = useContext(CalcContext);
  const d = data as Partial<HttpRequestData>;
  const out = values[id];
  return (
    <div className="calc-node calc-http">
      <InputHandles id={id} nodeType={HTTP_REQUEST} />
      <span className="calc-title">
        <PixelIcon kind={HTTP_REQUEST} />
        {d.label ?? 'HTTP 请求'}
      </span>
      <div className="calc-row">
        <label className="calc-label">
          方法
          <select
            className="nodrag calc-input calc-http-method"
            value={d.method ?? 'GET'}
            onChange={(event) => updateNode(id, { method: event.target.value })}
          >
            {HTTP_METHODS.map((method) => (
              <option key={method} value={method}>
                {method}
              </option>
            ))}
          </select>
        </label>
        <label className="calc-label">
          超时
          <input
            className="nodrag calc-input calc-small"
            type="number"
            min={1}
            step={500}
            value={d.timeoutMs ?? 10000}
            onChange={(event) => {
              if (event.target.value === '') return;
              updateNode(id, { timeoutMs: Number(event.target.value) });
            }}
          />
        </label>
      </div>
      <label className="calc-label">
        URL
        <input
          className="nodrag calc-input"
          value={d.url ?? ''}
          placeholder="https://..."
          onChange={(event) => updateNode(id, { url: event.target.value })}
        />
      </label>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 延迟: passes its input on unchanged, after the given number of milliseconds during a run.
export function CalcDelayNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<DelayData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <Handle id="in" type="target" position={Position.Left} />
      <span className="calc-title">
        <PixelIcon kind={CALC_DELAY} />
        延迟
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <div className="calc-row">
        <label className="calc-label">
          毫秒
          <input
            className="nodrag calc-input calc-small"
            type="number"
            min={0}
            step={100}
            value={d.ms ?? 0}
            onChange={(e) => {
              if (e.target.value === '') return;
              updateNode(id, { ms: Number(e.target.value) });
            }}
          />
        </label>
      </div>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 矩阵: a matrix typed as rows separated by ';', elements by spaces or commas.
export function CalcMatrixNode({ id, data }: NodeProps) {
  const { values, running, updateNode } = useContext(CalcContext);
  const d = data as Partial<MatrixData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        <PixelIcon kind={CALC_MATRIX} />
        {d.label ?? '矩阵'}
        <RunningBadge running={isRunning} />
      </span>
      <input
        className="nodrag calc-input"
        spellCheck={false}
        placeholder="1 0; 0 1"
        value={d.text ?? ''}
        onChange={(e) => updateNode(id, { text: e.target.value })}
      />
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

// 转置: the transpose of its single matrix input.
export function CalcTransposeNode({ id }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <Handle id="in" type="target" position={Position.Left} />
      <span className="calc-title">
        <PixelIcon kind={CALC_TRANSPOSE} />
        转置
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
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
        <PixelIcon kind={CALC_DRAW} />
        画板
        <RunningBadge running={isRunning} />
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
        <PixelIcon kind={CALC_ACTIVATE} />
        激活
        <RunningBadge running={isRunning} />
      </span>
      <div className="calc-row">
        <label className="calc-label">
          函数
          <select
            className="nodrag calc-input"
            value={d.fn ?? 'sigmoid'}
            onChange={(e) => updateNode(id, { fn: e.target.value as ActivationName })}
          >
            {ACTIVATION_OPTIONS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>
      </div>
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
        <PixelIcon kind={CALC_LOAD} />
        读取
        <RunningBadge running={isRunning} />
      </span>
      <label className="calc-label">
        文件
        <select
          className="nodrag calc-input"
          value={file}
          onFocus={refreshFiles}
          onChange={(e) => updateNode(id, { file: e.target.value })}
        >
          <option value="">选择文件…</option>
          {options.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </label>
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
        <PixelIcon kind={CALC_ARGMAX} />
        取最大
        <RunningBadge running={isRunning} />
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
      <InputHandles id={id} nodeType={CALC_MATMUL} />
      <span className="calc-title">
        <PixelIcon kind={CALC_MATMUL} />
        矩阵乘 · A×B
        <RunningBadge running={isRunning} />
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
      <InputHandles id={id} nodeType={CALC_MATADD} />
      <span className="calc-title">
        <PixelIcon kind={CALC_MATADD} />
        矩阵加
        <RunningBadge running={isRunning} />
      </span>
      <output className="calc-output">{displayValue(out)}</output>
      <Handle type="source" position={Position.Right} />
      <NodeError id={id} />
    </div>
  );
}

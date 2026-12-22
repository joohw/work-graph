import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { displayValue, type ExecData } from '../../src/calc/calc';
import { CalcContext } from '../../src/calc/context';
import { PixelArt } from '../../src/calc/PixelIcon';
import { InputHandles, NodeError, RunningBadge } from '../../src/calc/CalcNodes';

const ICON_EXEC = ['#......', '.#.....', '..#....', '.#.....', '#......', '.......', '#####..'];
const ICON_HTTP_REQUEST = ['#.....#', '##...##', '#.#.#.#', '#..#..#', '#.#.#.#', '##...##', '#.....#'];

// HTTP 请求 settings: the method, the URL, and the timeout in milliseconds.
interface HttpRequestData {
  label?: string;
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

// 执行: runs the code written in the node. `inputs` holds the connected values; `return` sets the output.
// The node shows a read-only preview; the code is edited in a dialog opened from the context menu.
export function CalcExecNode({ id, data }: NodeProps) {
  const { values, running } = useContext(CalcContext);
  const d = data as Partial<ExecData>;
  const out = values[id];
  const isRunning = running.has(id);
  return (
    <div className={`calc-node${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <InputHandles id={id} nodeType="calcExec" />
      <span className="calc-title">
        <PixelArt rows={ICON_EXEC} />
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
    <div className="calc-node">
      <InputHandles id={id} nodeType="httpRequest" />
      <span className="calc-title">
        <PixelArt rows={ICON_HTTP_REQUEST} />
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

export const NODE_COMPONENTS = {
  calcExec: CalcExecNode,
  httpRequest: CalcHttpRequestNode,
};

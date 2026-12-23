import { useContext } from 'react';
import { type NodeProps } from '@xyflow/react';
import { displayValue } from '../../src/calc/calc';
import { CalcContext } from '../../src/calc/context';
import { NodeShell } from '../../src/calc/NodeShell';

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

// HTTP 请求: the connector node kind. `method`, `url`, and timeout are edited here; headers/body can be edited in the
// JSON document or provided by an input wire (the first text input becomes the request body).
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];

export function CalcHttpRequestNode({ id, data }: NodeProps) {
  const { values, updateNode } = useContext(CalcContext);
  const d = data as Partial<HttpRequestData>;
  const out = values[id];
  return (
    <NodeShell id={id} type="httpRequest" data={(data ?? {}) as Record<string, unknown>} title="HTTP 请求" icon={ICON_HTTP_REQUEST}>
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
    </NodeShell>
  );
}

export const NODE_COMPONENTS = {
  httpRequest: CalcHttpRequestNode,
};

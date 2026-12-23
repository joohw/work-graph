import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  CALC_DELAY,
  CALC_EXEC,
  CALC_NUMBER,
  CALC_TEST_INPUT,
  CALC_TEXT,
  HTTP_REQUEST,
  TEST_HANDLE,
  displayValue,
  type DelayData,
  type ExecData,
  type HttpRequestData,
  type NumberData,
  type TestInputData,
  type TextData,
} from './calc';
import { CalcContext } from './context';
import { InputHandles, NodeElapsed, NodeError, RunningBadge } from './NodeChrome';
import { NodeShell } from './NodeShell';
import { PixelIcon } from './PixelIcon';
import { useI18n } from '../i18n';
import { kindOf } from '../../engine/registry';
import { nodeDisplayTitle } from '../i18n/kinds';

export { InputHandles, NodeElapsed, NodeError, RunningBadge } from './NodeChrome';

// 数字输入: a number field with one output.
export function CalcNumberNode({ id, data }: NodeProps) {
  const { updateNode, readOnly } = useContext(CalcContext);
  const d = data as Partial<NumberData>;
  return (
    <NodeShell id={id} type={CALC_NUMBER} data={(data ?? {}) as Record<string, unknown>}>
      <input
        className="nodrag calc-input"
        type="number"
        step="any"
        disabled={readOnly}
        value={d.value ?? 0}
        onChange={(e) => {
          if (e.target.value === '') return;
          updateNode(id, { value: Number(e.target.value) });
        }}
      />
    </NodeShell>
  );
}

// 文本: a text field with one output.
export function CalcTextNode({ id, data }: NodeProps) {
  const { updateNode, readOnly } = useContext(CalcContext);
  const d = data as Partial<TextData>;
  return (
    <NodeShell id={id} type={CALC_TEXT} data={(data ?? {}) as Record<string, unknown>}>
      <input
        className="nodrag calc-input"
        type="text"
        disabled={readOnly}
        value={d.value ?? ''}
        onChange={(e) => updateNode(id, { value: e.target.value })}
      />
    </NodeShell>
  );
}

// 测试输入: a value given to one 入口 when this graph is tested. It has no wires; the dashed line to its 入口 is the binding.
export function CalcTestInputNode({ id, data }: NodeProps) {
  const { entries, running, updateNode, runTest, canRun, kinds, readOnly } = useContext(CalcContext);
  const { t, locale } = useI18n();
  const d = data as Partial<TestInputData>;
  const title = nodeDisplayTitle(kindOf(kinds, CALC_TEST_INPUT), data as Record<string, unknown>, undefined, locale);
  const port = d.port ?? '';
  const isRunning = running.has(id);
  // The 入口 this input was bound to has been deleted from the graph.
  const stale = port !== '' && !entries.some((entry) => entry.id === port);
  return (
    <div className={`calc-node calc-test${isRunning ? ' running' : ''}`} aria-busy={isRunning}>
      <span className="calc-title">
        <PixelIcon kind={CALC_TEST_INPUT} />
        {title}
        <RunningBadge running={isRunning} />
      </span>
      <input
        className="nodrag calc-input"
        type="number"
        step="any"
        disabled={readOnly}
        value={d.value ?? 0}
        onChange={(e) => {
          if (e.target.value === '') return;
          updateNode(id, { value: Number(e.target.value) });
        }}
      />
      <label className="calc-label">
        {t('kind.boundaryIn')}
        <select
          className="nodrag calc-input"
          disabled={readOnly}
          value={port}
          onChange={(e) => updateNode(id, { port: e.target.value })}
        >
          <option value="">{t('calc.selectEntry')}</option>
          {stale && <option value={port}>{t('calc.entryDeleted')}</option>}
          {entries.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="nodrag calc-clear" disabled={!canRun} onClick={runTest}>
        {canRun ? t('calc.test') : t('calc.running')}
      </button>
      <Handle id={TEST_HANDLE} type="source" position={Position.Right} isConnectable={false} className="test-handle" />
      <NodeError id={id} />
    </div>
  );
}

// 延迟: passes its input on unchanged, after the given number of milliseconds during a run.
export function CalcDelayNode({ id, data }: NodeProps) {
  const { values, updateNode, readOnly } = useContext(CalcContext);
  const { t } = useI18n();
  const d = data as Partial<DelayData>;
  const out = values[id];
  return (
    <NodeShell id={id} type={CALC_DELAY} data={(data ?? {}) as Record<string, unknown>}>
      <output className="calc-output">{displayValue(out)}</output>
      <div className="calc-row">
        <label className="calc-label">
          {t('calc.ms')}
          <input
            className="nodrag calc-input calc-small"
            type="number"
            min={0}
            step={100}
            disabled={readOnly}
            value={d.ms ?? 0}
            onChange={(e) => {
              if (e.target.value === '') return;
              updateNode(id, { ms: Number(e.target.value) });
            }}
          />
        </label>
      </div>
    </NodeShell>
  );
}

// 执行: runs the code written in the node. `inputs` holds the connected values; `return` sets the output.
// The node shows a read-only preview; the code is edited in a dialog opened from the context menu.
export function CalcExecNode({ id, data }: NodeProps) {
  const { values, readOnly } = useContext(CalcContext);
  const { t } = useI18n();
  const d = data as Partial<ExecData>;
  const out = values[id];
  return (
    <NodeShell id={id} type={CALC_EXEC} data={(data ?? {}) as Record<string, unknown>}>
      <pre className="calc-code-preview" title={readOnly ? undefined : t('calc.editCodeHint')}>
        {d.code ? d.code : t('calc.empty')}
      </pre>
      <output className="calc-output">{displayValue(out)}</output>
    </NodeShell>
  );
}

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];

// HTTP 请求: system HTTP connector node. Method, URL, and timeout are edited here; headers and body can be set in
// graph data or passed from an input wire (inputs[0] becomes the request body), supporting {{secret:KEY}} placeholders.
export function HttpRequestNode({ id, data }: NodeProps) {
  const { values, updateNode, readOnly } = useContext(CalcContext);
  const { t } = useI18n();
  const d = data as Partial<HttpRequestData>;
  const out = values[id];
  return (
    <NodeShell id={id} type={HTTP_REQUEST} data={(data ?? {}) as Record<string, unknown>}>
      <div className="calc-row">
        <label className="calc-label">
          {t('calc.httpMethod')}
          <select
            className="nodrag calc-input calc-http-method"
            disabled={readOnly}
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
          {t('calc.httpTimeout')}
          <input
            className="nodrag calc-input calc-small"
            type="number"
            min={1}
            step={500}
            disabled={readOnly}
            value={d.timeoutMs ?? 10000}
            onChange={(event) => {
              if (event.target.value === '') return;
              updateNode(id, { timeoutMs: Number(event.target.value) });
            }}
          />
        </label>
      </div>
      <label className="calc-label">
        {t('calc.httpUrl')}
        <input
          className="nodrag calc-input"
          disabled={readOnly}
          value={d.url ?? ''}
          placeholder="https://..."
          onChange={(event) => updateNode(id, { url: event.target.value })}
        />
      </label>
      <output className="calc-output">{displayValue(out)}</output>
    </NodeShell>
  );
}

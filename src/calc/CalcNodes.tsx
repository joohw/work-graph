import { useContext, useEffect, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  CALC_DELAY,
  CALC_EXEC,
  CALC_NUMBER,
  CALC_TEST_INPUT,
  CALC_TEXT,
  HTTP_REQUEST,
  TEST_HANDLE,
  TRIGGER_EXIT,
  TRIGGER_TIMER,
  TRIGGER_WEBHOOK,
  displayValue,
  type DelayData,
  type ExecData,
  type ExitTriggerData,
  type HttpRequestData,
  type NumberData,
  type TestInputData,
  type TextData,
  type TimerTriggerData,
  type WebhookTriggerData,
} from './calc';
import { CalcContext } from './context';
import { InputHandles, NodeElapsed, NodeError, RunningBadge } from './NodeChrome';
import { NodeShell } from './NodeShell';
import { PixelIcon } from './PixelIcon';
import { useI18n } from '../i18n';
import { kindOf } from '../../engine/registry';
import { nodeDisplayTitle } from '../i18n/kinds';

export { InputHandles, NodeElapsed, NodeError, RunningBadge } from './NodeChrome';

// 数字输入: a number field with one output and an explicit Save action (triggers downstream in Run mode).
export function CalcNumberNode({ id, data }: NodeProps) {
  const { updateNode, onTriggerNode, readOnly, isRunMode } = useContext(CalcContext);
  const { t } = useI18n();
  const d = data as Partial<NumberData>;
  const saved = d.value ?? 0;
  const triggerEnabled = d.triggerOnSave !== false;
  const [draft, setDraft] = useState(String(saved));

  useEffect(() => {
    setDraft(String(saved));
  }, [saved]);

  const parsed = draft.trim() === '' ? NaN : Number(draft);
  const dirty = !Number.isFinite(parsed) ? draft !== String(saved) : parsed !== saved;

  const commit = () => {
    if (readOnly) return;
    const nextValue = Number.isFinite(parsed) ? parsed : saved;
    setDraft(String(nextValue));
    const patch = { value: nextValue };
    updateNode(id, patch);
    if (isRunMode && triggerEnabled) onTriggerNode(id, patch);
  };

  return (
    <NodeShell id={id} type={CALC_NUMBER} data={(data ?? {}) as Record<string, unknown>}>
      <div className="calc-save-row">
        <input
          className="nodrag calc-input"
          type="number"
          step="any"
          disabled={readOnly}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            }
          }}
        />
        <button
          type="button"
          className={`nodrag calc-clear calc-save-btn${dirty ? ' dirty' : ''}`}
          disabled={readOnly || !Number.isFinite(parsed)}
          onClick={commit}
        >
          {isRunMode && triggerEnabled ? t('calc.saveAndTrigger') : t('calc.save')}
        </button>
      </div>
      <label className="calc-label calc-trigger-toggle">
        <input
          className="nodrag"
          type="checkbox"
          disabled={readOnly}
          checked={triggerEnabled}
          onChange={(e) => updateNode(id, { triggerOnSave: e.target.checked })}
        />
        <span>{t('calc.triggerOnSave')}</span>
      </label>
    </NodeShell>
  );
}

// 文本: a text field with one output and an explicit Save action (triggers downstream in Run mode).
export function CalcTextNode({ id, data }: NodeProps) {
  const { updateNode, onTriggerNode, readOnly, isRunMode } = useContext(CalcContext);
  const { t } = useI18n();
  const d = data as Partial<TextData>;
  const saved = d.value ?? '';
  const triggerEnabled = d.triggerOnSave !== false;
  const [draft, setDraft] = useState(saved);

  useEffect(() => {
    setDraft(saved);
  }, [saved]);

  const dirty = draft !== saved;

  const commit = () => {
    if (readOnly) return;
    const patch = { value: draft };
    updateNode(id, patch);
    if (isRunMode && triggerEnabled) onTriggerNode(id, patch);
  };

  return (
    <NodeShell id={id} type={CALC_TEXT} data={(data ?? {}) as Record<string, unknown>}>
      <div className="calc-save-row">
        <input
          className="nodrag calc-input"
          type="text"
          disabled={readOnly}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            }
          }}
        />
        <button
          type="button"
          className={`nodrag calc-clear calc-save-btn${dirty ? ' dirty' : ''}`}
          disabled={readOnly}
          onClick={commit}
        >
          {isRunMode && triggerEnabled ? t('calc.saveAndTrigger') : t('calc.save')}
        </button>
      </div>
      <label className="calc-label calc-trigger-toggle">
        <input
          className="nodrag"
          type="checkbox"
          disabled={readOnly}
          checked={triggerEnabled}
          onChange={(e) => updateNode(id, { triggerOnSave: e.target.checked })}
        />
        <span>{t('calc.triggerOnSave')}</span>
      </label>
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

// 定时触发: fires periodically on the backend in Run mode, emitting a JSON trigger payload.
export function TriggerTimerNode({ id, data }: NodeProps) {
  const { values, updateNode, readOnly, isRunMode } = useContext(CalcContext);
  const { t } = useI18n();
  const d = data as Partial<TimerTriggerData>;
  const enabled = d.enabled !== false;
  const out = values[id];
  return (
    <NodeShell id={id} type={TRIGGER_TIMER} data={(data ?? {}) as Record<string, unknown>}>
      <div className="calc-row">
        <label className="calc-label">
          {t('calc.intervalSec')}
          <input
            className="nodrag calc-input calc-small"
            type="number"
            min={1}
            step={1}
            disabled={readOnly}
            value={d.intervalSec ?? 60}
            onChange={(e) => {
              if (e.target.value === '') return;
              updateNode(id, { intervalSec: Math.max(1, Math.round(Number(e.target.value))) });
            }}
          />
        </label>
        <label className="calc-label">
          <input
            className="nodrag"
            type="checkbox"
            disabled={readOnly}
            checked={enabled}
            onChange={(e) => updateNode(id, { enabled: e.target.checked })}
          />
          <span>{t('calc.enabled')}</span>
        </label>
      </div>
      <div className={`trigger-status${isRunMode && enabled ? ' active' : ''}`}>
        {isRunMode && enabled ? t('calc.triggerListening') : t('calc.triggerPaused')}
      </div>
      <output className="calc-output">{displayValue(out)}</output>
    </NodeShell>
  );
}

// Webhook: exposes an HTTP endpoint on the backend that triggers a downstream run in Run mode.
export function TriggerWebhookNode({ id, data }: NodeProps) {
  const { values, updateNode, readOnly, isRunMode, projectId, projectPath } = useContext(CalcContext);
  const { t } = useI18n();
  const d = data as Partial<WebhookTriggerData>;
  const [copied, setCopied] = useState(false);
  const out = values[id];
  const endpointPath = projectId
    ? `/api/projects/${encodeURIComponent(projectId)}/hooks/${encodeURIComponent(id)}`
    : projectPath
      ? `/api/hooks/${encodeURIComponent(id)}?project=${encodeURIComponent(projectPath)}`
      : `/api/hooks/${encodeURIComponent(id)}`;
  const fullUrl = typeof window !== 'undefined' ? `${window.location.origin}${endpointPath}` : endpointPath;

  const copyUrl = () => {
    void navigator.clipboard?.writeText(fullUrl).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <NodeShell id={id} type={TRIGGER_WEBHOOK} data={(data ?? {}) as Record<string, unknown>}>
      <span className="calc-label">{t('calc.webhookUrl')}</span>
      <div className="calc-save-row">
        <input className="nodrag calc-input calc-webhook-url" type="text" readOnly value={endpointPath} />
        <button type="button" className="nodrag calc-clear calc-save-btn" onClick={copyUrl}>
          {copied ? t('calc.copied') : t('calc.copyUrl')}
        </button>
      </div>
      <label className="calc-label">
        {t('calc.webhookToken')}
        <input
          className="nodrag calc-input"
          type="text"
          disabled={readOnly}
          value={d.token ?? ''}
          placeholder="x-wg-webhook-token"
          onChange={(e) => updateNode(id, { token: e.target.value })}
        />
      </label>
      <div className={`trigger-status${isRunMode ? ' active' : ''}`}>
        {isRunMode ? t('calc.triggerListening') : t('calc.triggerPaused')}
      </div>
      <output className="calc-output">{displayValue(out)}</output>
    </NodeShell>
  );
}

// 退出节点: when reached with an input (optionally requiring a truthy value), stops Run mode back to Edit mode.
export function TriggerExitNode({ id, data }: NodeProps) {
  const { values, updateNode, readOnly } = useContext(CalcContext);
  const { t } = useI18n();
  const d = data as Partial<ExitTriggerData>;
  const out = values[id];
  return (
    <NodeShell id={id} type={TRIGGER_EXIT} data={(data ?? {}) as Record<string, unknown>}>
      <label className="calc-label calc-trigger-toggle" title={t('calc.exitHint')}>
        <input
          className="nodrag"
          type="checkbox"
          disabled={readOnly}
          checked={Boolean(d.onlyTruthy)}
          onChange={(e) => updateNode(id, { onlyTruthy: e.target.checked })}
        />
        <span>{t('calc.onlyTruthyExit')}</span>
      </label>
      <output className="calc-output">{displayValue(out)}</output>
    </NodeShell>
  );
}

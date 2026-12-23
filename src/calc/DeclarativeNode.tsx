import { useContext, useEffect, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { kindOf, type KindSpec, type NodeControlSpec } from '../../engine/registry';
import { previewDocumentHtml } from '../preview';
import { displayValue, type CalcValue } from './calc';
import { CalcContext } from './context';
import {
  clampControlNumber,
  editableJsonObject,
  normalizeOptions,
  parseJsonPatch,
  resolveDeclarativeControls,
} from './declarative';
import { NodeSelect } from './NodeSelect';
import { NodeShell } from './NodeShell';
import { useI18n } from '../i18n';

function JsonControl({
  control,
  data,
  kind,
  onPatch,
  readOnly,
}: {
  control: Extract<NodeControlSpec, { type: 'json' }>;
  data: Record<string, unknown>;
  kind?: KindSpec;
  onPatch: (patch: Record<string, unknown>) => void;
  readOnly: boolean;
}) {
  const targetValue = control.field ? data[control.field] : editableJsonObject(data, kind?.defaultData);
  const serialized = JSON.stringify(targetValue ?? {}, null, 2);
  const [draft, setDraft] = useState(serialized);
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(serialized);
      setError(null);
    }
  }, [serialized, focused]);

  const commit = (text: string) => {
    const parsed = parseJsonPatch(text, control.field);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    onPatch(parsed.patch);
  };

  return (
    <div className="calc-control-field">
      {control.label && <span className="calc-control-label">{control.label}</span>}
      <textarea
        className="nodrag nokey calc-textarea calc-json-editor"
        rows={4}
        spellCheck={false}
        disabled={readOnly}
        value={draft}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          commit(draft);
        }}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          commit(next);
        }}
      />
      {error && <span className="calc-json-error">{error}</span>}
    </div>
  );
}

function OutputView({
  value,
  format,
  label,
}: {
  value: CalcValue;
  format: 'value' | 'text' | 'markdown' | 'html';
  label?: string;
}) {
  const { t } = useI18n();
  if (format === 'value') {
    return (
      <div className="calc-control-field">
        {label && <span className="calc-control-label">{label}</span>}
        <output className="calc-output">{displayValue(value)}</output>
      </div>
    );
  }
  const text = value === undefined ? undefined : typeof value === 'string' ? value : displayValue(value);
  if (text === undefined || text === '') {
    return (
      <div className="calc-control-field">
        {label && <span className="calc-control-label">{label}</span>}
        <div className="preview-empty">{text === '' ? t('calc.empty') : t('calc.noOutput')}</div>
      </div>
    );
  }
  if (format === 'text') {
    return (
      <div className="calc-control-field">
        {label && <span className="calc-control-label">{label}</span>}
        <pre className="preview-text">{text}</pre>
      </div>
    );
  }
  return (
    <div className="calc-control-field">
      {label && <span className="calc-control-label">{label}</span>}
      <iframe
        className="preview-frame"
        title={label ?? t('kind.preview')}
        sandbox=""
        srcDoc={previewDocumentHtml(text, format)}
      />
    </div>
  );
}

function DeclarativeControl({
  control,
  data,
  value,
  kind,
  onPatch,
  readOnly,
}: {
  control: NodeControlSpec;
  data: Record<string, unknown>;
  value: CalcValue;
  kind?: KindSpec;
  onPatch: (patch: Record<string, unknown>) => void;
  readOnly: boolean;
}) {
  switch (control.type) {
    case 'number': {
      const raw = data[control.field];
      const current = typeof raw === 'number' && Number.isFinite(raw) ? raw : control.min ?? 0;
      const input = (
        <input
          className={`nodrag nokey calc-input${control.small ? ' calc-small' : ''}`}
          type="number"
          min={control.min}
          max={control.max}
          step={control.step ?? 'any'}
          disabled={readOnly}
          value={current}
          onChange={(e) => {
            if (e.target.value === '') return;
            onPatch({ [control.field]: clampControlNumber(Number(e.target.value), control.min, control.max) });
          }}
        />
      );
      if (!control.label) return input;
      return (
        <label className="calc-control-field">
          <span className="calc-control-label">{control.label}</span>
          {input}
        </label>
      );
    }

    case 'slider': {
      const raw = data[control.field];
      const current = clampControlNumber(typeof raw === 'number' ? raw : control.min, control.min, control.max);
      return (
        <label className="calc-control-field">
          <div className="calc-slider-head">
            <span className="calc-control-label">{control.label ?? control.field}</span>
            <span className="calc-slider-value">
              {current}
              {control.unit ?? ''}
            </span>
          </div>
          <input
            className="nodrag nokey calc-slider"
            type="range"
            min={control.min}
            max={control.max}
            step={control.step ?? 1}
            disabled={readOnly}
            value={current}
            onChange={(e) => onPatch({ [control.field]: Number(e.target.value) })}
          />
        </label>
      );
    }

    case 'segmented': {
      const options = normalizeOptions(control.options);
      const raw = data[control.field];
      const current = typeof raw === 'string' ? raw : options[0]?.value ?? '';
      return (
        <div className="calc-control-field">
          {control.label && <span className="calc-control-label">{control.label}</span>}
          <div className="calc-segmented" role="radiogroup" aria-label={control.label ?? control.field}>
            {options.map((opt) => {
              const active = current === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-pressed={active}
                  disabled={readOnly}
                  className="nodrag nokey calc-segmented-btn"
                  onClick={() => onPatch({ [control.field]: opt.value })}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    case 'select': {
      const options = normalizeOptions(control.options);
      const raw = data[control.field];
      const current = typeof raw === 'string' ? raw : '';
      return (
        <div className="calc-control-field">
          {control.label && <span className="calc-control-label">{control.label}</span>}
          <NodeSelect
            label={control.label ?? control.field}
            placeholder={control.placeholder}
            value={current}
            options={options}
            disabled={readOnly}
            onChange={(next) => onPatch({ [control.field]: next })}
          />
        </div>
      );
    }

    case 'text': {
      const raw = data[control.field];
      const current = typeof raw === 'string' ? raw : '';
      const input = (
        <input
          className="nodrag nokey calc-input"
          type="text"
          placeholder={control.placeholder}
          disabled={readOnly}
          value={current}
          onChange={(e) => onPatch({ [control.field]: e.target.value })}
        />
      );
      if (!control.label) return input;
      return (
        <label className="calc-control-field">
          <span className="calc-control-label">{control.label}</span>
          {input}
        </label>
      );
    }

    case 'textarea': {
      const raw = data[control.field];
      const current = typeof raw === 'string' ? raw : '';
      const area = (
        <textarea
          className="nodrag nokey calc-textarea"
          rows={control.rows ?? 3}
          placeholder={control.placeholder}
          disabled={readOnly}
          value={current}
          onChange={(e) => onPatch({ [control.field]: e.target.value })}
        />
      );
      if (!control.label) return area;
      return (
        <label className="calc-control-field">
          <span className="calc-control-label">{control.label}</span>
          {area}
        </label>
      );
    }

    case 'checkbox': {
      const checked = Boolean(data[control.field]);
      return (
        <label className="calc-label">
          <input
            className="nodrag nokey"
            type="checkbox"
            disabled={readOnly}
            checked={checked}
            onChange={(e) => onPatch({ [control.field]: e.target.checked })}
          />
          {control.label ?? control.field}
        </label>
      );
    }

    case 'output':
      return <OutputView value={value} format={control.format ?? 'value'} label={control.label} />;

    case 'markdown':
    case 'html': {
      const raw = control.field ? data[control.field] : control.content;
      const text = typeof raw === 'string' ? raw : '';
      return <OutputView value={text} format={control.type} label={control.label} />;
    }

    case 'json':
      return <JsonControl control={control} data={data} kind={kind} onPatch={onPatch} readOnly={readOnly} />;
  }
}

// Tier 1 declarative node renderer (plus JSON/Markdown/HTML fallbacks) wrapped in the fixed NodeShell.
export function DeclarativeNode({ id, type, data }: NodeProps) {
  const { kinds, values, updateNode, readOnly } = useContext(CalcContext);
  useI18n();
  const record = (data ?? {}) as Record<string, unknown>;
  const kind = kindOf(kinds, type);
  const controls = resolveDeclarativeControls(kind, record);
  const hasWideControl =
    kind?.ui?.width === 'wide' ||
    controls.some((c) => c.type === 'markdown' || c.type === 'html' || (c.type === 'output' && (c.format === 'markdown' || c.format === 'html')));

  return (
    <NodeShell id={id} type={type} data={record} className={hasWideControl ? 'calc-node-wide' : undefined}>
      {controls.map((control, index) => (
        <DeclarativeControl
          key={`${control.type}-${'field' in control && control.field ? control.field : index}`}
          control={control}
          data={record}
          value={values[id]}
          kind={kind}
          readOnly={readOnly}
          onPatch={(patch) => updateNode(id, patch)}
        />
      ))}
    </NodeShell>
  );
}

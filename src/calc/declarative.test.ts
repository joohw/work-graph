import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { KindSpec } from '../../engine/registry';
import { nodeTypesFor } from '../nodeTypes';
import {
  clampControlNumber,
  editableJsonObject,
  normalizeOptions,
  parseJsonPatch,
  resolveDeclarativeControls,
} from './declarative';
import { withNodeShell, type NodeContentProps } from './NodeShell';

test('normalizeOptions accepts strings and labeled option objects', () => {
  assert.deepEqual(normalizeOptions(['等额本息', { value: 'equal_principal', label: '等额本金' }]), [
    { value: '等额本息', label: '等额本息' },
    { value: 'equal_principal', label: '等额本金' },
  ]);
});

test('clampControlNumber respects bounds and rejects non-finite numbers', () => {
  assert.equal(clampControlNumber(3.5, 0, 10), 3.5);
  assert.equal(clampControlNumber(-2, 0, 10), 0);
  assert.equal(clampControlNumber(15, 0, 10), 10);
  assert.equal(clampControlNumber(Number.NaN, 1, 5), 1);
});

test('resolveDeclarativeControls keeps declared slider and segmented controls and appends output for transform kinds', () => {
  const rateKind: KindSpec = {
    type: 'loanConfig',
    label: '贷款设置',
    role: 'compute',
    inputs: [{ id: 'in', type: 'number' }],
    output: 'number',
    defaultData: { method: '等额本息', rate: 3.2 },
    ui: {
      controls: [
        { type: 'segmented', field: 'method', label: '还款方式', options: ['等额本息', '等额本金'] },
        { type: 'slider', field: 'rate', label: '年利率', min: 1, max: 10, step: 0.1, unit: '%' },
      ],
    },
  };
  const controls = resolveDeclarativeControls(rateKind, rateKind.defaultData);
  assert.equal(controls.length, 3);
  assert.equal(controls[0].type, 'segmented');
  assert.equal(controls[1].type, 'slider');
  assert.deepEqual(controls[2], { type: 'output', format: 'value' });

  const sourceKind: KindSpec = {
    ...rateKind,
    inputs: [],
    variadic: undefined,
  };
  assert.equal(resolveDeclarativeControls(sourceKind, sourceKind.defaultData).length, 2);
});

test('resolveDeclarativeControls falls back to JSON editor when ui controls are omitted', () => {
  const rawKind: KindSpec = {
    type: 'customFilter',
    label: '自定义过滤',
    role: 'compute',
    inputs: [{ id: 'in', type: 'any' }],
    output: 'any',
    defaultData: { label: '自定义过滤', threshold: 0.5, mode: 'strict' },
  };
  const controls = resolveDeclarativeControls(rawKind, { threshold: 0.8 });
  assert.deepEqual(controls, [
    { type: 'json', label: '配置 (JSON)' },
    { type: 'output', format: 'value' },
  ]);
  assert.deepEqual(editableJsonObject({ label: '自定义过滤', threshold: 0.8 }, rawKind.defaultData), {
    threshold: 0.8,
    mode: 'strict',
  });
});

test('parseJsonPatch validates JSON objects and field-targeted values', () => {
  assert.deepEqual(parseJsonPatch('{"a":1,"b":"x"}'), { ok: true, patch: { a: 1, b: 'x' } });
  assert.equal(parseJsonPatch('[1,2]').ok, false);
  assert.equal(parseJsonPatch('{bad').ok, false);
  assert.deepEqual(parseJsonPatch('[1,2]', 'items'), { ok: true, patch: { items: [1, 2] } });
});

test('nodeTypesFor resolves custom components, declarative kinds, and unknown fallback', () => {
  const declarativeKind: KindSpec = {
    type: 'repaymentMethod',
    label: '还款方式',
    role: 'compute',
    inputs: [],
    output: 'text',
    defaultData: { value: '等额本息' },
    ui: {
      controls: [{ type: 'segmented', field: 'value', options: ['等额本息', '等额本金'] }],
    },
  };
  function CustomCanvasContent({ data }: NodeContentProps) {
    return String(data.label ?? '');
  }
  const ShelledCustom = withNodeShell(CustomCanvasContent);

  const types = nodeTypesFor(null, [declarativeKind], { canvasBoard: ShelledCustom });
  assert.ok(types.calcNumber);
  assert.ok(types.repaymentMethod);
  assert.ok(types.canvasBoard);
  assert.notEqual(types.repaymentMethod, types.notARealKind);
  assert.notEqual(types.canvasBoard, types.repaymentMethod);
  // Unknown types still resolve through the Proxy to AnnotatedUnknownNode.
  assert.equal(types.notARealKind, types.anotherMissingKind);
});

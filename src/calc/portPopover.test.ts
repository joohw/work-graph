import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Edge, Node } from '@xyflow/react';
import { SYSTEM_KINDS, type KindSpec } from '../../engine/registry';
import { buildPortHoverInfo, formatPortValue, resolveSourceValue } from './portPopover';

test('formatPortValue summarizes numbers, multiline text, and matrices', () => {
  assert.equal(formatPortValue(undefined), undefined);
  assert.deepEqual(formatPortValue(0.1 + 0.2), { summary: '0.3' });
  assert.deepEqual(formatPortValue('391'), { summary: '391' });

  const multi = formatPortValue('deepseek-v4.1-flash\nglm-5.3\nkimi-k3');
  assert.equal(multi?.summary, '3 行，35 字符');
  assert.match(multi?.detail ?? '', /kimi-k3/);

  const mat = formatPortValue([
    [1, 0],
    [0, 1],
  ]);
  assert.equal(mat?.summary, '2 × 2 矩阵');
  assert.equal(mat?.detail, '[1, 0]\n[0, 1]');
});

test('resolveSourceValue resolves single output and multi-port block/load outputs', () => {
  const values = {
    n1: 42,
    'benchFast:scoreOut': 100,
    'load1:k1': [[1, 2]],
  };
  assert.equal(resolveSourceValue(values, 'n1', null), 42);
  assert.equal(resolveSourceValue(values, 'n1', 'out'), 42);
  assert.equal(resolveSourceValue(values, 'benchFast', 'out-scoreOut'), 100);
  assert.deepEqual(resolveSourceValue(values, 'load1', 'k1'), [[1, 2]]);
});

test('buildPortHoverInfo shows upstream value, connection peer, and errors on input/output ports', () => {
  const customKind: KindSpec = {
    type: 'modelLines',
    label: '多行模型输入',
    role: 'compute',
    inputs: [],
    output: 'text',
    defaultData: { label: '模型列表', value: '' },
  };
  const kinds = [...SYSTEM_KINDS, customKind];
  const nodes: Node[] = [
    { id: 'models', type: 'modelLines', position: { x: 0, y: 0 }, data: { label: '模型列表' } },
    { id: 'model1', type: 'calcExec', position: { x: 200, y: 0 }, data: { label: '模型 1' } },
  ];
  const edges: Edge[] = [
    { id: 'e1', source: 'models', target: 'model1', targetHandle: 'in-0' },
  ];
  const values = {
    models: 'deepseek-v4.1-flash\nglm-5.3',
    model1: 'deepseek-v4.1-flash',
  };
  const errors = {
    models: 'upstream boom',
  };

  const outInfo = buildPortHoverInfo({
    nodeId: 'models',
    direction: 'out',
    portLabel: 'out',
    portType: 'text',
    nodes,
    edges,
    kinds,
    values,
    errors,
  });
  assert.equal(outInfo.directionText, '输出');
  assert.equal(outInfo.connected, true);
  assert.deepEqual(outInfo.peers, ['模型 1 (in-0)']);
  assert.equal(outInfo.value?.summary, '2 行，27 字符');
  assert.equal(outInfo.error, 'upstream boom');

  const inInfo = buildPortHoverInfo({
    nodeId: 'model1',
    direction: 'in',
    handleId: 'in-0',
    portLabel: 'in-0',
    portType: 'any',
    nodes,
    edges,
    kinds,
    values,
    errors,
  });
  assert.equal(inInfo.directionText, '输入');
  assert.equal(inInfo.connected, true);
  assert.deepEqual(inInfo.peers, ['模型列表 (out)']);
  assert.equal(inInfo.value?.summary, '2 行，27 字符');
  assert.equal(inInfo.error, 'upstream boom');
});

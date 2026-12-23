import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Node } from '@xyflow/react';
import { SYSTEM_KINDS } from '../engine/registry';
import { testEntries } from './calc/calc';
import { getLocale, setLocale, translate } from './i18n';
import { nodeDisplayTitle } from './i18n/kinds';
import { en, zh, type MessageKey } from './i18n/messages';

test('both locales define every message', () => {
  const keys = Object.keys(en).sort();
  assert.deepEqual(Object.keys(zh).sort(), keys);
  for (const key of keys as MessageKey[]) {
    assert.ok(en[key].length > 0, `en ${key}`);
    assert.ok(zh[key].length > 0, `zh ${key}`);
  }
});

test('translate fills placeholders and reads the active locale', () => {
  assert.equal(translate('app.calcFailed', { message: 'boom' }, 'en'), 'Calculation failed: boom');
  assert.equal(translate('app.calcFailed', { message: 'boom' }, 'zh'), '计算失败：boom');
  setLocale('en');
  assert.equal(getLocale(), 'en');
  assert.equal(translate('app.play'), 'Play');
  setLocale('zh');
  assert.equal(getLocale(), 'zh');
  assert.equal(translate('app.play'), '播放');
});

test('system kind titles follow the locale while authored labels stay untouched', () => {
  const numberKind = SYSTEM_KINDS.find((kind) => kind.type === 'calcNumber');
  assert.ok(numberKind);
  assert.equal(nodeDisplayTitle(numberKind, { label: '数字' }, undefined, 'en'), 'Number');
  assert.equal(nodeDisplayTitle(numberKind, { label: '数字' }, undefined, 'zh'), '数字');
  assert.equal(nodeDisplayTitle(numberKind, { label: 'My input' }, undefined, 'en'), 'My input');
  assert.equal(nodeDisplayTitle(numberKind, {}, undefined, 'zh'), '数字');
});

test('test input entry labels use the localized default and keep custom names', () => {
  const nodes = [
    { id: 'a', type: 'boundaryIn', data: { label: '入口' } },
    { id: 'b', type: 'boundaryIn', data: { label: 'Custom question' } },
  ] as unknown as Node[];
  assert.deepEqual(testEntries(nodes, 'en'), [
    { id: 'a', label: 'Entry' },
    { id: 'b', label: 'Custom question' },
  ]);
  assert.deepEqual(testEntries(nodes, 'zh'), [
    { id: 'a', label: '入口' },
    { id: 'b', label: 'Custom question' },
  ]);
});

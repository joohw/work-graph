import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunResult } from '../calc/calc';
import { lastRunKey, loadLastRun, saveLastRun, type StoredRun } from './lastRun';

function storage(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

const result: RunResult = {
  values: { a: '1.0', b: 2 },
  timing: { a: { start: 0, end: 10 } },
  errors: {},
  failed: [],
};

test('lastRunKey isolates project graphs and falls back to an ad-hoc slot', () => {
  assert.equal(lastRunKey('D:/p', 'main.wg.json'), 'work-graph:last-run:D:/p::main.wg.json');
  assert.equal(lastRunKey(null, null), 'work-graph:last-run:ad-hoc');
  assert.equal(lastRunKey('D:/p', null), 'work-graph:last-run:ad-hoc');
});

test('a stored run is restored only for the same document signature', () => {
  const store = storage();
  const key = lastRunKey('D:/p', 'main.wg.json');
  const stored: StoredRun = { signature: 'sig-1', mode: 'play', at: 123, result };
  saveLastRun(key, stored, store);

  const loaded = loadLastRun(key, 'sig-1', store);
  assert.equal(loaded?.mode, 'play');
  assert.equal(loaded?.at, 123);
  assert.deepEqual(loaded?.result, result);
  assert.equal(loadLastRun(key, 'sig-2', store), null);
  assert.equal(loadLastRun(lastRunKey('D:/p', 'other.wg.json'), 'sig-1', store), null);
});

test('malformed or unavailable storage does not throw', () => {
  const store = storage();
  store.setItem('bad', '{not json');
  assert.equal(loadLastRun('bad', 'sig', store), null);
  assert.equal(loadLastRun('missing', 'sig', store), null);
  saveLastRun('missing', { signature: 's', mode: 'play', at: 0, result }, { setItem: () => { throw new Error('quota'); } });
  assert.equal(loadLastRun('missing', 's', { getItem: () => { throw new Error('blocked'); } }), null);
});

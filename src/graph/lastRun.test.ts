import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allKinds } from '../../examples/kinds';
import type { EdgeRecord, GraphRecord, NodeRecord } from '../../engine/types';
import type { RunResult } from '../calc/calc';
import {
  allNodesSettled,
  clearLastRun,
  filterDirtyResult,
  lastRunKey,
  loadLastRun,
  saveLastRun,
  type StoredRun,
} from './lastRun';

const kinds = allKinds();

function storage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function node(id: string, type: string, data: Record<string, unknown> = {}): NodeRecord {
  return { id, type, data };
}

function wire(id: string, source: string, target: string, targetHandle?: string, sourceHandle?: string): EdgeRecord {
  return { id, source, target, sourceHandle: sourceHandle ?? null, targetHandle: targetHandle ?? null };
}

const sampleGraph: GraphRecord = {
  nodes: [
    node('a', 'calcNumber', { label: 'A', value: 2, initial: 2 }),
    node('b', 'calcExec', { code: 'return inputs[0] + 1;' }),
    node('c', 'calcFormat', { precision: 1 }),
    node('side', 'calcFormat', { precision: 0 }),
  ],
  edges: [wire('e1', 'a', 'b', 'in-0'), wire('e2', 'b', 'c', 'in'), wire('e3', 'a', 'side', 'in')],
};

const result: RunResult = {
  values: { a: 2, b: 3, c: '3.0', side: '2' },
  timing: {
    a: { start: 0, end: 0 },
    b: { start: 0, end: 0 },
    c: { start: 0, end: 0 },
    side: { start: 0, end: 0 },
  },
  errors: {},
  failed: [],
  durations: { a: 12, b: 34, c: 56, side: 78 },
};

test('lastRunKey isolates project graphs and falls back to an ad-hoc slot', () => {
  assert.equal(lastRunKey('D:/p', 'main.wg.json'), 'work-graph:last-run:D:/p::main.wg.json');
  assert.equal(lastRunKey(null, null), 'work-graph:last-run:ad-hoc');
  assert.equal(lastRunKey('D:/p', null), 'work-graph:last-run:ad-hoc');
});

test('a stored run persists its base graph and runId across edits until explicitly cleared', () => {
  const store = storage();
  const key = lastRunKey('D:/p', 'main.wg.json');
  const stored: StoredRun = { runId: 'run-1', mode: 'play', graph: sampleGraph, at: 123, result };
  saveLastRun(key, stored, store);

  const loaded = loadLastRun(key, store);
  assert.equal(loaded?.runId, 'run-1');
  assert.equal(loaded?.mode, 'play');
  assert.equal(loaded?.at, 123);
  assert.deepEqual(loaded?.result, result);
  assert.equal(loadLastRun(lastRunKey('D:/p', 'other.wg.json'), store), null);

  clearLastRun(key, store);
  assert.equal(loadLastRun(key, store), null);
});

test('filterDirtyResult clears only the edited node and its downstream, and restores them on undo', () => {
  const stored: StoredRun = { runId: 'run-1', mode: 'play', graph: sampleGraph, at: 123, result };
  const edited: GraphRecord = {
    ...sampleGraph,
    nodes: sampleGraph.nodes.map((n) => (n.id === 'b' ? node('b', 'calcExec', { code: 'return inputs[0] + 5;' }) : n)),
  };

  const view = filterDirtyResult(stored, { graph: edited }, kinds);
  assert.deepEqual(view.values, { a: 2, side: '2' });
  assert.deepEqual(view.durations, { a: 12, side: 78 }, 'the edited node and what depends on it lose their duration');
  assert.deepEqual([...view.settled].sort(), ['a', 'side']);
  assert.equal(allNodesSettled(stored, { graph: edited }, kinds), false);

  // Undoing back to sampleGraph restores b and c without re-running.
  const restored = filterDirtyResult(stored, { graph: sampleGraph }, kinds);
  assert.deepEqual(restored.values, result.values);
  assert.deepEqual(restored.durations, result.durations);
  assert.deepEqual([...restored.settled].sort(), ['a', 'b', 'c', 'side']);
  assert.equal(allNodesSettled(stored, { graph: sampleGraph }, kinds), true);
});

test('partially dirty multi-port blocks unmark the block shell while preserving clean output branches', () => {
  const sub = (scoreCode: string): GraphRecord => ({
    nodes: [
      node('in1', 'boundaryIn', { type: 'number' }),
      node('pass', 'calcFormat', { precision: 0 }),
      node('score', 'calcExec', { code: scoreCode }),
      node('outPass', 'boundaryOut', { type: 'text' }),
      node('outScore', 'boundaryOut', { type: 'number' }),
    ],
    edges: [
      wire('s1', 'in1', 'pass', 'in'),
      wire('s2', 'pass', 'outPass', 'in'),
      wire('s3', 'in1', 'score', 'in-0'),
      wire('s4', 'score', 'outScore', 'in'),
    ],
  });
  const main: GraphRecord = {
    nodes: [
      node('n', 'calcNumber', { value: 5 }),
      node('ref', 'graphRef', { path: 'sub.wg.json' }),
      node('p', 'preview', { format: 'text' }),
      node('fmt', 'calcFormat', { precision: 1 }),
    ],
    edges: [
      wire('e1', 'n', 'ref', 'in-in1'),
      wire('e2', 'ref', 'p', 'in', 'out-outPass'),
      wire('e3', 'ref', 'fmt', 'in', 'out-outScore'),
    ],
  };
  const stored: StoredRun = {
    runId: 'run-sub',
    mode: 'play',
    graph: main,
    modules: { 'sub.wg.json': sub('return inputs[0] * 10;') },
    at: 1,
    result: {
      values: {
        n: 5,
        'ref:outPass': '5',
        'ref:outScore': 50,
        p: '5',
        fmt: '50.0',
      },
      timing: {},
      errors: {},
      failed: [],
    },
  };

  const view = filterDirtyResult(stored, { graph: main, modules: { 'sub.wg.json': sub('return inputs[0] * 20;') } }, kinds);
  assert.equal(view.values.n, 5);
  assert.equal(view.values['ref:outPass'], '5');
  assert.equal(view.values.p, '5', 'downstream of clean port stays visible');
  assert.equal(view.values['ref:outScore'], undefined, 'dirty port is cleared');
  assert.equal(view.values.fmt, undefined, 'downstream of dirty port is cleared');
  assert.equal(view.settled.has('ref'), false, 'partially dirty block shell loses settled green border');
  assert.equal(view.settled.has('p'), true);
  assert.deepEqual(view.durations, {}, 'a result saved before durations existed loads without them');
});

test('malformed, legacy or unavailable storage does not throw', () => {
  const store = storage();
  store.setItem('bad', '{not json');
  store.setItem('legacy', JSON.stringify({ signature: 'old', mode: 'play', at: 1, result }));
  assert.equal(loadLastRun('bad', store), null);
  assert.equal(loadLastRun('legacy', store), null);
  assert.equal(loadLastRun('missing', store), null);
  saveLastRun('missing', { mode: 'play', graph: sampleGraph, at: 0, result }, { setItem: () => { throw new Error('quota'); } });
  assert.equal(loadLastRun('missing', { getItem: () => { throw new Error('blocked'); } }), null);
});

import { allKinds } from '../../examples/kinds';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MemoryRunStore,
  RUN_STORE_FAILED,
  RunManager,
  type GraphRecord,
  type Host,
  type NodeRecord,
  type RunEvent,
  type RunRecord,
} from '../../engine';
import { runProgress } from '../progress';
import { closeProject, openProject, readAllGraphs } from '../project';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const host: Host = {
  readModule: (file) => {
    throw new Error(`no module ${file}`);
  },
  kinds: allKinds(),
  readWeights: (file) => {
    throw new Error(`no weights ${file}`);
  },
};

function node(id: string, type: string, data: Record<string, unknown> = {}): NodeRecord {
  return { id, type, position: { x: 0, y: 0 }, data };
}

const single: GraphRecord = { nodes: [node('n', 'calcNumber', { value: 2 })], edges: [] };

// Accepts the first four event writes, then fails like a full disk.
class FullDiskStore extends MemoryRunStore {
  private writes = 0;

  override async append(event: RunEvent): Promise<void> {
    this.writes += 1;
    if (this.writes > 4) throw new Error('disk full');
    return super.append(event);
  }
}

test('an active run reports no error while it waits', async () => {
  const runs = new RunManager({ store: new MemoryRunStore(), host });
  const started = await runs.start('play', single, { paused: true });
  const progress = await runProgress(runs, started.id);
  assert.equal(progress?.run.status, 'paused');
  assert.equal(progress?.error, undefined);
  assert.deepEqual(progress?.running, []);
  await runs.stop(started.id);
  await runs.wait(started.id);
});

test('a failed node is reported by its result, not as the run error', async () => {
  const runs = new RunManager({ store: new MemoryRunStore(), host });
  const graph: GraphRecord = {
    nodes: [...single.nodes, node('ex', 'calcExec', { code: 'throw new Error("boom")' })],
    edges: [],
  };
  const started = await runs.start('play', graph);
  await runs.wait(started.id);
  const progress = await runProgress(runs, started.id);
  assert.equal(progress?.run.status, 'failed');
  assert.equal(progress?.error, undefined);
  assert.ok(Object.keys(progress?.result.timing ?? {}).includes('n'));
  assert.equal(typeof progress?.result.durations?.n, 'number');
  assert.equal(typeof progress?.result.durations?.ex, 'number', 'a failed node still reports how long it ran');
});

test('a run whose event log cannot be written reports the storage error with its settled results', async () => {
  const runs = new RunManager({ store: new FullDiskStore(), host });
  const started = await runs.start('play', single);
  await runs.wait(started.id);
  const progress = await runProgress(runs, started.id);
  assert.equal(progress?.run.status, 'failed');
  assert.equal(progress?.run.error?.code, RUN_STORE_FAILED);
  assert.match(progress?.error ?? '', /无法写入.*disk full/);
  assert.ok(Object.keys(progress?.result.timing ?? {}).includes('n'));
});

test('a run that is no longer active and has not ended is reported as interrupted', async () => {
  const store = new MemoryRunStore();
  const lost: RunRecord = {
    id: 'run-lost',
    mode: 'play',
    status: 'running',
    graph: { nodes: [], edges: [] },
    createdAt: 1,
    seq: 1,
  };
  await store.save(lost);
  const runs = new RunManager({ store, host });
  const progress = await runProgress(runs, 'run-lost');
  assert.equal(progress?.run.status, 'running');
  assert.equal(progress?.error, '运行已中断，服务端不再执行它');
});

test('a stopped run reports that it stopped', async () => {
  const runs = new RunManager({ store: new MemoryRunStore(), host });
  const started = await runs.start('play', single, { paused: true });
  await runs.stop(started.id);
  await runs.wait(started.id);
  const progress = await runProgress(runs, started.id);
  assert.equal(progress?.run.status, 'stopped');
  assert.equal(progress?.error, '运行已停止');
});

test('an unknown run has no progress', async () => {
  const runs = new RunManager({ store: new MemoryRunStore(), host });
  assert.equal(await runProgress(runs, 'run-missing'), undefined);
});


test('an incremental run that fails planning with a cycle still reports the run-level error alongside seeded nodes', async () => {
  const runs = new RunManager({ store: new MemoryRunStore(), host });
  const first = await runs.wait((await runs.start('play', single)).id);
  assert.equal(first?.status, 'succeeded');

  const cyclic: GraphRecord = {
    nodes: [...single.nodes, node('x', 'calcTranspose'), node('y', 'calcTranspose')],
    edges: [
      { id: 'e1', source: 'x', target: 'y', targetHandle: 'in' },
      { id: 'e2', source: 'y', target: 'x', targetHandle: 'in' },
    ],
  };
  const second = await runs.wait((await runs.start('play', cyclic, { baseRunId: first!.id })).id);
  assert.equal(second?.status, 'failed');
  const progress = await runProgress(runs, second!.id);
  assert.equal(progress?.result.values.n, 2);
  assert.match(progress?.error ?? '', /环/);
});

test('readAllGraphs loads every graph module in an open project folder', () => {
  const root = fileURLToPath(new URL('../../examples/llm-benchmark', import.meta.url));
  openProject(path.resolve(root));
  try {
    const graphs = readAllGraphs();
    assert.ok(graphs['main.wg.json']);
    assert.ok(graphs['model-benchmark.wg.json']);
    assert.ok(graphs['model-benchmark.wg.json'].nodes.some((n) => n.id === 'call'));
  } finally {
    closeProject();
  }
});
